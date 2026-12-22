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

console.log(failed === 0 ? '\nKırağı Cadısı testi geçti' : `\nKırağı Cadısı testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
