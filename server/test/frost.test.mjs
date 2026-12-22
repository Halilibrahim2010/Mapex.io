// Kırağı Cadısı, Buz Hançeri ve Kırağı Parçası testleri: varlıklar/tanımlar,
// tarif + başarım, yavaşlatıcı buz mermisi (paylaşılan kural, sunucu ve
// çevrimdışı LocalServer paritesi) ve silah profili.
// Sunucu gerektirmez: node test/frost.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, 'shared', name), 'utf8'));
const objectSource = readJson('world.json');
const gameplaySource = readJson('gameplay.json');
const economySource = readJson('economy.json');
const creaturesSource = readJson('creatures.json');
const sharedFiles = {
  'world.json': objectSource,
  'gameplay.json': gameplaySource,
  'economy.json': economySource,
  'wildlife.json': readJson('wildlife.json'),
  'creatures.json': creaturesSource
};
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(gameplaySource.crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { EnemySystem } = require('../game/EnemySystem.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const Rules = require('../../shared/worldRules.js');

// --- 1. Tanımlar ve varlıklar ------------------------------------------------
{
  check('Char 19 sprite listesinde ve diskte',
    objectSource.characters.files.includes('19.png')
      && fs.existsSync(path.join(root, 'assets/Characters/Char 19/19.png')));
  check('seçilebilir karakter sayısı değişmedi (14)', objectSource.characters.count === 14);

  const def = GameData.enemyDef('Kırağı Cadısı');
  check('Kırağı Cadısı yaratık tanımında var', Boolean(def));
  check('Kırağı Cadısı char19 kullanır ve akşam üstü doğar',
    Boolean(def && def.charKey === 'char19' && def.spawn
      && def.spawn.startTime === '15:30' && def.spawn.endTime === '18:30'
      && def.spawn.maxAlive > 0 && def.spawn.ratePerSecond > 0),
    def && def.spawn);
  check('Kırağı Cadısı menzilli buz mermisi atar',
    Boolean(def && def.attack && def.attack.type === 'ranged'
      && def.attack.projectile && def.attack.projectile.slow
      && def.attack.projectile.slow.multiplier > 0
      && def.attack.projectile.slow.multiplier < 1
      && def.attack.projectile.slow.durationMs >= 1500),
    def && def.attack && def.attack.projectile);
  check('buz mermisi kendi görselini kullanır',
    Boolean(def && def.attack.projectile.texture
      && fs.existsSync(path.join(root, def.attack.projectile.texture))
      && def.attack.projectile.scale > 0),
    def && def.attack.projectile);
  check('Kırağı Cadısı Kırağı Parçası düşürür',
    Boolean(def && Array.isArray(def.loot)
      && def.loot.some((entry) => entry.itemId === 'frost_shard' && Number(entry.count) > 0)));
  check('Kırağı Cadısı ölüm mesajları tanımlı',
    gameplaySource.events.deathMessages.enemy['Kırağı Cadısı'].length >= 3);

  const shard = GameData.def('frost_shard');
  const dagger = GameData.def('frost_dagger');
  check('Kırağı Parçası tanımlı ve ikonu var',
    Boolean(shard && shard.name === 'Kırağı Parçası'
      && fs.existsSync(path.join(root, shard.sprite.textures[0]))));
  check('Buz Hançeri tanımlı ve ikonu var',
    Boolean(dagger && dagger.name === 'Buz Hançeri' && dagger.weapon
      && fs.existsSync(path.join(root, dagger.sprite.textures[0]))));

  const recipe = CraftingData.getRecipe('frost_dagger');
  const repair = CraftingData.getRecipe('repair_frost_dagger');
  check('Buz Hançeri tarifi Kırağı Parçası ister',
    Boolean(recipe && recipe.inputs.some((input) => input.itemId === 'frost_shard')
      && recipe.output.itemId === 'frost_dagger'), recipe);
  check('Buz Hançeri onarım tarifi tanımlı',
    Boolean(repair && repair.repair === true && repair.repairAmount === 40), repair);

  const buy = (GameData.shopDefs() || []).find((entry) => entry.itemId === 'frost_dagger');
  const sellShard = (GameData.shopSellDefs() || []).find((entry) => entry.itemId === 'frost_shard');
  const sellDagger = (GameData.shopSellDefs() || []).find((entry) => entry.itemId === 'frost_dagger');
  check('Buz Hançeri satın alınabilir, Kırağı Parçası satılabilir',
    Boolean(buy && buy.price > 0 && sellShard && sellShard.price > 0
      && sellDagger && sellDagger.price > 0), { buy, sellShard, sellDagger });
  check('Kırağı Parçası dükkanda satın alınamaz',
    !(GameData.shopDefs() || []).some((entry) => entry.itemId === 'frost_shard'));

  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, defn) => unlocked.push(defn.id);
  ach.register('p1', { now: () => Date.now() });
  ach.recordCraft('p1', 'stone_knife');
  check('sıradan bıçak Buz Ustası başarımını açmaz', !unlocked.includes('frost_smith'));
  ach.recordCraft('p1', 'frost_dagger');
  check('Buz Hançeri üretimi Buz Ustası başarımını açar', unlocked.includes('frost_smith'));

  // Kar yağarken balık tutma: Kar Balıkçısı başarımı.
  const snowAch = new AchievementSystem();
  const snowUnlocked = [];
  snowAch.onUnlock = (socketId, defn) => snowUnlocked.push(defn.id);
  snowAch.register('p2', { now: () => Date.now() });
  snowAch.recordFish('p2', 'fish', 'clear');
  snowAch.recordFish('p2', 'fish', 'rain');
  check("açık havada/yağmurda tutulan balık Kar Balıkçısı'nı açmaz",
    !snowUnlocked.includes('snow_angler'));
  snowAch.recordFish('p2', 'fish', 'snow');
  check('kar yağarken tutulan balık Kar Balıkçısı başarımını açar',
    snowUnlocked.includes('snow_angler'), snowUnlocked);
}

// --- 2. Silah profili --------------------------------------------------------
{
  const combat = (gameplaySource.combat || creaturesSource.combat || {});
  const playerCombat = combat.player || {};
  const profile = Rules.meleeAttackProfile(
    playerCombat.attack || {},
    GameData.def('frost_dagger'),
    playerCombat.energy || {}
  );
  check('Buz Hançeri hızlı ve enerji dostu melee profili üretir',
    profile && profile.damage === 43 && profile.range === 107
      && profile.cooldownMs === 360 && profile.energyCost === 9,
    profile);
  const daggerDef = GameData.def('frost_dagger');
  check('Buz Hançeri vuruşta yavaşlatma etkisi taşır',
    Boolean(daggerDef.weapon.slow
      && daggerDef.weapon.slow.multiplier === 0.55
      && daggerDef.weapon.slow.durationMs === 1800),
    daggerDef.weapon);
}

// --- 2b. Buz Hançeri melee yavaşlatması (sunucu + çevrimdışı) ---------------
{
  const system = new EnemySystem();
  const makePlayer = (heldItem) => ({
    id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
    heldItem, heldBroken: false, lastAttackAt: 0, lastEnergyUseAt: 0
  });
  const makeEnemy = (id) => ({
    id, name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500,
    speed: 64, config: { stats: { speed: 64 } }, stats: { speed: 64 },
    fitness: 0, attackUntil: 0, seed: 0.3, slm: undefined
  });
  const daggerEnemy = makeEnemy('e1');
  system.enemies.set('e1', daggerEnemy);
  const daggerPlayer = makePlayer('frost_dagger');
  const before = Date.now();
  const hit = system.handlePlayerAttack(
    { emit() {} },
    { get: (id) => (id === 'p1' ? daggerPlayer : null) },
    'p1',
    { enemyId: 'e1' }
  );
  check('Buz Hançeri sunucuda düşmana hasar verir',
    hit === true && daggerEnemy.health === 500 - 43, daggerEnemy.health);
  check('Buz Hançeri vuruşu düşmanı yavaşlatır',
    daggerEnemy.slowMultiplier === 0.55
      && daggerEnemy.slowUntil >= before + 1800,
    { mult: daggerEnemy.slowMultiplier, until: daggerEnemy.slowUntil, before });
  const serializedEnemy = system.serializeEnemies().find((entry) => entry.id === 'e1');
  check('yavaşlatılmış düşman istemciye slowed işaretiyle bildirilir',
    Boolean(serializedEnemy && serializedEnemy.slowed === true), serializedEnemy);

  const swordEnemy = makeEnemy('e2');
  system.enemies.set('e2', swordEnemy);
  const swordPlayer = makePlayer('stone_sword');
  system.handlePlayerAttack(
    { emit() {} },
    { get: (id) => (id === 'p1' ? swordPlayer : null) },
    'p1',
    { enemyId: 'e2' }
  );
  check('yavaşlatması olmayan silah düşmanı yavaşlatmaz',
    swordEnemy.slowUntil === undefined && swordEnemy.slowMultiplier === undefined,
    { until: swordEnemy.slowUntil, mult: swordEnemy.slowMultiplier });

  // Çevrimdışı (LocalServer): aynı silah etkisi ve hız düşüşü.
  const fired = [];
  const makeLocal = (slowed) => {
    const scene = {
      playerName: 'Test',
      player: {
        x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
        heldItemId: 'frost_dagger',
        setHealth(v, m) { this.health = Math.max(0, Math.min(m || 100, v)); }
      },
      terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
      session: {
        xp: 0, gold: 0,
        addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
        addGold(amount) { this.gold += amount; return { ok: true }; },
        snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
      },
      onLocalHealthChanged() {}
    };
    const local = new LocalServer(scene);
    local._fire = (event, payload) => fired.push({ event, payload });
    local.inventory[0] = { itemId: 'frost_dagger', count: 1, durability: 120 };
    local._lastAttackAt = 0;
    return local;
  };
  const local = makeLocal(false);
  local.localEnemies = [{ id: 'e1', name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500 }];
  local._playerAttack({ enemyId: 'e1' });
  const slowedEnemy = local.localEnemies[0];
  check('çevrimdışı Buz Hançeri düşmana hasar verir ve yavaşlatır',
    slowedEnemy.health === 500 - 43 && slowedEnemy.slowMultiplier === 0.55
      && slowedEnemy.slowUntil > Date.now(),
    slowedEnemy);
  const lastUpdate = fired.filter((entry) => entry.event === 'enemiesUpdate').pop();
  check('çevrimdışı düşman güncellemesi yavaşlatma alanlarını taşır',
    Boolean(lastUpdate && lastUpdate.payload.enemies[0]
      && lastUpdate.payload.enemies[0].slowMultiplier === 0.55));

  // Yavaşlatılmış düşman aynı sürede daha az yol alır.
  const runMove = (slow) => {
    const l = makeLocal(slow);
    l.scene.player.x = 400;
    l.scene.player.y = 0;
    l.scene.player.heldItemId = null;
    const enemy = { id: 'e1', name: 'Mor Canavar', x: 0, y: 0, health: 130, maxHealth: 130 };
    if (slow) {
      enemy.slowUntil = Date.now() + 5000;
      enemy.slowMultiplier = 0.55;
    }
    l.localEnemies = [enemy];
    l._updateLocalEnemies(100);
    return l.localEnemies[0].x;
  };
  const normalX = runMove(false);
  const slowedX = runMove(true);
  check('yavaşlatılmış düşman daha yavaş hareket eder',
    normalX > slowedX && slowedX > 0
      && Math.abs(slowedX / normalX - 0.55) < 0.08,
    { normalX, slowedX });
}

// --- 3. Paylaşılan yavaşlatma kuralı ----------------------------------------
{
  const now = 10000;
  const target = {};
  const first = Rules.applySlowEffect({ multiplier: 0.62, durationMs: 2600 }, now, target);
  check('yavaşlatma etkisi hedefe yazılır',
    Boolean(first && target.slowUntil === now + 2600 && target.slowMultiplier === 0.62),
    { first, target });
  const weaker = Rules.applySlowEffect({ multiplier: 0.85, durationMs: 3000 }, now + 500, target);
  check('daha zayıf yavaşlatma güçlü çarpanı ezmez, süreyi uzatır',
    Boolean(weaker && target.slowMultiplier === 0.62 && target.slowUntil === now + 3500),
    { weaker, target });
  const stronger = Rules.applySlowEffect({ multiplier: 0.4, durationMs: 500 }, now + 400, target);
  check('daha güçlü yavaşlatma çarpanı düşürür',
    Boolean(stronger && target.slowMultiplier === 0.4), { stronger, target });
  check('geçersiz yavaşlatma tanımı yok sayılır',
    Rules.applySlowEffect({ multiplier: 1.2, durationMs: 1000 }, now, target) === null
      && Rules.applySlowEffect({ multiplier: 0.5, durationMs: 0 }, now, target) === null
      && Rules.applySlowEffect(null, now, target) === null);
}

// --- 4. Sunucu: buz mermisi hasar + yavaşlatma ------------------------------
{
  const system = new EnemySystem();
  const now = 50000;
  const emitted = [];
  const io = { emit(event, payload) { emitted.push({ event, payload }); } };
  const player = { id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100 };
  const def = GameData.enemyDef('Kırağı Cadısı');
  system.projectiles.set('p1', {
    id: 'p1',
    ownerId: null,
    enemyName: 'Kırağı Cadısı',
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: def.attack.projectile.radius,
    hitRadius: def.attack.projectile.hitRadius,
    damage: def.stats.damage,
    slow: def.attack.projectile.slow,
    expiresAt: now + 5000
  });
  system.updateProjectiles(io, [player], 0.016, now);
  const hit = emitted.find((entry) => entry.event === 'playerHealthUpdate');
  check('buz mermisi oyuncuya hasar verir',
    player.health === 100 - def.stats.damage && system.projectiles.size === 0,
    { health: player.health, left: system.projectiles.size });
  check('buz mermisi oyuncuyu yavaşlatır',
    player.slowMultiplier === def.attack.projectile.slow.multiplier
      && player.slowUntil === now + def.attack.projectile.slow.durationMs,
    { slowMultiplier: player.slowMultiplier, slowUntil: player.slowUntil });
  check('hasar paketi yavaşlatma bilgisini istemciye taşır',
    Boolean(hit && hit.payload.slow
      && hit.payload.slow.multiplier === player.slowMultiplier
      && hit.payload.slow.durationMs === def.attack.projectile.slow.durationMs),
    hit && hit.payload);

  // Buz mermisi serileştirmesinde renk/çizgi bilgileri istemciye gider.
  system.projectiles.set('p2', {
    id: 'p2', ownerId: 'e1', kind: undefined, x: 10, y: 20, vx: 1, vy: 2,
    radius: 10, color: 8379634, outlineColor: 14087935
  });
  const serialized = system.serializeProjectiles()[0];
  check('serileştirilen düşman mermisi renk ve tür bilgisini taşır',
    Boolean(serialized && serialized.kind === 'enemy'
      && serialized.color === 8379634 && serialized.outlineColor === 14087935),
    serialized);
}

// --- 5. Çevrimdışı (LocalServer) menzilli düşman + yavaşlatma ---------------
{
  const fired = [];
  let slowCalls = 0;
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, xp: 0,
      setHealth(next, max, cause) {
        this.health = next;
        this.maxHealth = max;
        this.cause = cause;
      },
      applySlow(mult, ms) {
        slowCalls += 1;
        this.slowMultiplier = mult;
        this.slowUntil = ms;
      }
    },
    terrain: { isWaterAt: () => false },
    layer: { colliders: [] },
    session: {
      xp: 0, gold: 0,
      addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
      addGold(amount) { this.gold += amount; return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local._fire = (event, payload) => fired.push({ event, payload });
  const def = GameData.enemyDef('Kırağı Cadısı');
  local.localEnemies = [{
    id: 'local_e1', name: 'Kırağı Cadısı', charKey: 'char19',
    x: 220, y: 0, health: def.stats.health, maxHealth: def.stats.health,
    lastAttackAt: 0, anim: 'idle', aiState: 'IDLE'
  }];
  local._updateLocalEnemies(16);
  const enemyShot = local.localProjectiles.find((p) => p.kind === 'enemy');
  check('çevrimdışı Kırağı Cadısı menzilden buz mermisi atar',
    Boolean(enemyShot && enemyShot.enemyName === 'Kırağı Cadısı'
      && enemyShot.slow && enemyShot.slow.multiplier === def.attack.projectile.slow.multiplier),
    enemyShot);
  const serialized = local._serializeLocalProjectiles().find((p) => p.kind === 'enemy');
  check('çevrimdışı düşman mermisi renkleriyle serileştirilir',
    Boolean(serialized && serialized.color === 8379634 && serialized.outlineColor === 14087935),
    serialized);

  // Mermiyi oyuncunun üstüne getirip bir kare ilerlet: hasar + yavaşlatma.
  enemyShot.x = 0;
  enemyShot.y = 0;
  enemyShot.vx = 0;
  enemyShot.vy = 0;
  local._updateLocalProjectiles(16);
  check('çevrimdışı buz mermisi oyuncuya hasar verir',
    scene.player.health === 100 - def.stats.damage, scene.player.health);
  check('çevrimdışı buz mermisi oyuncuyu yavaşlatır',
    slowCalls === 1 && scene.player.slowMultiplier === def.attack.projectile.slow.multiplier
      && scene.player.slowUntil === def.attack.projectile.slow.durationMs,
    { slowCalls, mult: scene.player.slowMultiplier, until: scene.player.slowUntil });
  check('çevrimdışı hasar nedeni Kırağı Cadısı olarak bildirilir',
    scene.player.cause && scene.player.cause.kind === 'enemy'
      && scene.player.cause.name === 'Kırağı Cadısı', scene.player.cause);

  // Çok yaklaşan oyuncudan uzaklaşır (kiter davranışı).
  scene.player.health = 100;
  local.localEnemies[0].x = 60;
  local.localEnemies[0].lastAttackAt = Date.now();
  local._updateLocalEnemies(50);
  check('çevrimdışı Kırağı Cadısı çok yaklaşan oyuncudan uzaklaşır',
    local.localEnemies[0].x > 60, local.localEnemies[0].x);
}

// --- 6. Kırağı Totemi: yerleştirilebilir yavaşlatma aurası ------------------
{
  const totem = GameData.def('frost_totem');
  const aura = totem && totem.placeable && totem.placeable.aura;
  check('Kırağı Totemi yavaşlatma aurası taşıyan yerleştirilebilir nesne',
    Boolean(totem && totem.placeable && aura && aura.kind === 'slowEnemies'
      && aura.radius > 100 && aura.slow && aura.slow.multiplier > 0
      && aura.slow.multiplier < 1 && aura.slow.durationMs > 0
      && fs.existsSync(path.join(root, totem.sprite.textures[0]))),
    totem && totem.placeable);
  const recipe = CraftingData.getRecipe('frost_totem');
  check('Kırağı Totemi tarifi Kırağı Parçası ister',
    Boolean(recipe && recipe.inputs.some((input) => input.itemId === 'frost_shard')
      && recipe.output.itemId === 'frost_totem'), recipe);
  check('Kırağı Totemi dükkanda alınır/satılır',
    (GameData.shopDefs() || []).some((entry) => entry.itemId === 'frost_totem')
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'frost_totem'));

  // Sunucu EnemySystem: totem menzilindeki düşmanı yavaşlatır, dışındakini değil.
  const system = new EnemySystem();
  const placedTotem = { id: 'pl1', itemId: 'frost_totem', x: 0, y: 0 };
  system.placed = [placedTotem];
  const nearEnemy = { id: 'near', name: 'Mor Canavar', x: 120, y: 0, health: 100, maxHealth: 100 };
  const farEnemy = { id: 'far', name: 'Mor Canavar', x: 600, y: 0, health: 100, maxHealth: 100 };
  system.enemies.set('near', nearEnemy);
  system.enemies.set('far', farEnemy);
  const now = 90000;
  system.lastServerTime = now;
  system.applyPlacedAuras(now);
  check('totem menzilindeki düşmanı yavaşlatır',
    nearEnemy.slowMultiplier === aura.slow.multiplier
      && nearEnemy.slowUntil === now + aura.slow.durationMs,
    nearEnemy);
  check('totem menzili dışındaki düşmanı etkilemez',
    farEnemy.slowUntil === undefined && farEnemy.slowMultiplier === undefined, farEnemy);
  const nearSerialized = system.serializeEnemies().find((entry) => entry.id === 'near');
  check('totem etkisindeki düşman istemciye slowed ile bildirilir',
    Boolean(nearSerialized && nearSerialized.slowed === true), nearSerialized);

  // Çevrimdışı (LocalServer): totem menzilindeki düşman daha yavaş ilerler.
  const makeLocalWithTotem = (withTotem) => {
    const scene = {
      playerName: 'Test',
      player: { x: 600, y: 0, health: 100, maxHealth: 100 },
      terrain: { isWaterAt: () => false },
      session: {
        xp: 0, gold: 0,
        addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
        addGold(amount) { this.gold += amount; return { ok: true }; },
        snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
      },
      onLocalHealthChanged() {}
    };
    const local = new LocalServer(scene);
    local._fire = () => {};
    if (withTotem) local.placed.push({ id: 'pl1', itemId: 'frost_totem', x: 0, y: 0 });
    local.localEnemies = [{
      id: 'e1', name: 'Mor Canavar', x: 100, y: 0, health: 130, maxHealth: 130
    }];
    local._updateLocalEnemies(100);
    return local.localEnemies[0];
  };
  const plainEnemy = makeLocalWithTotem(false);
  const totemEnemy = makeLocalWithTotem(true);
  check('çevrimdışı totem düşmanı yavaşlatır ve daha az yol aldırır',
    totemEnemy.slowMultiplier === aura.slow.multiplier
      && totemEnemy.x < plainEnemy.x,
    { plainX: plainEnemy.x, totemX: totemEnemy.x, slow: totemEnemy.slowMultiplier });
}

// --- 7. Kırağı Bombası: alan etkili yavaşlatma tüketilebiliri ---------------
{
  const bomb = GameData.def('frost_bomb');
  const area = bomb && bomb.consume && bomb.consume.areaSlow;
  check('Kırağı Bombası alan yavaşlatma tüketilebiliri olarak tanımlı',
    Boolean(bomb && bomb.consume && area
      && area.radius > 100 && area.multiplier > 0 && area.multiplier < 1
      && area.durationMs >= 2000
      && fs.existsSync(path.join(root, bomb.sprite.textures[0]))),
    bomb && bomb.consume);
  const recipe = CraftingData.getRecipe('frost_bomb');
  check('Kırağı Bombası tarifi Kırağı Parçası ister',
    Boolean(recipe && recipe.inputs.some((input) => input.itemId === 'frost_shard')
      && recipe.output.itemId === 'frost_bomb'), recipe);
  check('Kırağı Bombası dükkanda alınır/satılır',
    (GameData.shopDefs() || []).some((entry) => entry.itemId === 'frost_bomb')
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'frost_bomb'));

  // Sunucu EnemySystem: menzildeki düşman yavaşlar, dışındaki etkilenmez.
  const system = new EnemySystem();
  const nearEnemy = { id: 'near', name: 'Mor Canavar', x: 150, y: 0, health: 100, maxHealth: 100 };
  const farEnemy = { id: 'far', name: 'Mor Canavar', x: 900, y: 0, health: 100, maxHealth: 100 };
  system.enemies.set('near', nearEnemy);
  system.enemies.set('far', farEnemy);
  const now = 120000;
  system.lastServerTime = now;
  const count = system.applyAreaSlow(0, 0, area, now);
  check('Kırağı Bombası menzildeki düşmanı yavaşlatır, uzağı etkilemez',
    count === 1 && nearEnemy.slowMultiplier === area.multiplier
      && nearEnemy.slowUntil === now + area.durationMs
      && farEnemy.slowUntil === undefined && farEnemy.slowMultiplier === undefined,
    { count, nearEnemy, farEnemy });
  const serialized = system.serializeEnemies().find((entry) => entry.id === 'near');
  check('bomba etkisindeki düşman istemciye slowed=true ile bildirilir',
    Boolean(serialized && serialized.slowed === true), serialized);

  // Çevrimdışı (LocalServer): bomba tüketilir, yakın düşman yavaşlar, uzak kalmaz.
  const localScene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(localScene);
  const consumed = [];
  local.on('itemConsumed', (payload) => consumed.push(payload));
  local.inventory[0] = { itemId: 'frost_bomb', count: 1 };
  local.localEnemies = [
    { id: 'near', name: 'Mor Canavar', x: 140, y: 20, health: 130, maxHealth: 130 },
    { id: 'far', name: 'Mor Canavar', x: 800, y: 0, health: 130, maxHealth: 130 }
  ];
  local._consume({ itemId: 'frost_bomb' });
  const nearLocal = local.localEnemies.find((enemy) => enemy.id === 'near');
  const farLocal = local.localEnemies.find((enemy) => enemy.id === 'far');
  check('çevrimdışı bomba envanterden düşer ve yakın düşmanı yavaşlatır',
    !local.inventory.some((slot) => slot && slot.itemId === 'frost_bomb')
      && nearLocal && nearLocal.slowMultiplier === area.multiplier
      && Number(nearLocal.slowUntil) > Date.now(),
    { inventory: local.inventory, nearLocal });
  check('çevrimdışı bomba uzaktaki düşmanı etkilemez',
    farLocal && farLocal.slowUntil === undefined && farLocal.slowMultiplier === undefined,
    farLocal);
  check('bomba kullanımı istemciye alan bilgisiyle bildirilir',
    consumed.length === 1 && consumed[0].areaSlow && consumed[0].slowedEnemies === 1,
    consumed);
}

console.log(failed === 0 ? '\nKırağı Cadısı testi geçti' : `\nKırağı Cadısı testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
