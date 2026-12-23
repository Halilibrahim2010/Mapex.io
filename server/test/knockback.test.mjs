// Taş Balyoz geri itme testi: ortak kural, sunucu düşman vuruşu, engel/su
// durdurması, çevrimdışı eşlik, ipucu ve yardım metni.
// Çalıştır: node test/knockback.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

global.window = { addEventListener() {}, removeEventListener() {} };
global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, 'shared', name), 'utf8'));
const sharedFiles = {
  'world.json': readJson('world.json'),
  'gameplay.json': readJson('gameplay.json'),
  'economy.json': readJson('economy.json'),
  'wildlife.json': readJson('wildlife.json'),
  'creatures.json': readJson('creatures.json'),
  'environment.json': readJson('environment.json')
};
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const require = createRequire(import.meta.url);
const Rules = require('../../shared/worldRules.js');
const { ensureGameData, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const { EnemySystem } = require('../game/EnemySystem.js');

// --- 1. Tanım + yardım + ipucu ---------------------------------------------
{
  const maul = getObjectDef('stone_maul');
  check('Taş Balyoz 72px geri itme tanımlar',
    Boolean(maul && maul.weapon && maul.weapon.knockback === 72), maul && maul.weapon);
  check('diğer silahlarda geri itme yok',
    ['wood_sword', 'stone_sword', 'stone_spear', 'frost_dagger'].every((id) => {
      const def = getObjectDef(id);
      return !(def && def.weapon && Number(def.weapon.knockback) > 0);
    }));
  const helpLine = sharedFiles['gameplay.json'].help.sections
    .flatMap((section) => section.lines || [])
    .find((line) => line.includes('Taş Balyoz'));
  check('yardım metni Taş Balyoz geri itmesini açıklar',
    Boolean(helpLine && helpLine.includes('72px geri iter')), helpLine);
  const invView = fs.readFileSync(path.join(root, 'src/ui/InventoryView.js'), 'utf8');
  check('envanter ipucu geri itmeyi gösterir',
    invView.includes('def.weapon.knockback') && invView.includes('geri iter'));
}

// --- 2. Paylaşılan geri itme kuralı ----------------------------------------
{
  const free = { x: 10, y: 0 };
  const result = Rules.applyKnockback(free, 0, 0, 30, () => false);
  check('geri itme hedefi kaynaktan uzağa iter',
    Math.abs(free.x - 40) < 1e-6 && Math.abs(free.y) < 1e-6
      && Math.abs(result.moved - 30) < 1e-6,
    { x: free.x, y: free.y, moved: result.moved });
  const blocked = { x: 10, y: 0 };
  Rules.applyKnockback(blocked, 0, 0, 30, (x) => x >= 20);
  check('engel/su önünde geri itme durur', blocked.x < 20 && blocked.x > 10, blocked.x);
  const diagonal = { x: 6, y: 8 };
  Rules.applyKnockback(diagonal, 0, 0, 10, () => false);
  check('çapraz geri itme aynı mesafeyi korur',
    Math.abs(Math.hypot(diagonal.x, diagonal.y) - 20) < 0.05,
    { x: diagonal.x, y: diagonal.y });
  const noop = { x: 5, y: 5 };
  Rules.applyKnockback(noop, 0, 0, 0, () => false);
  check('sıfır mesafede konum değişmez', noop.x === 5 && noop.y === 5);
}

// --- 3. Sunucu: EnemySystem.handlePlayerAttack -----------------------------
{
  const makePlayer = (heldItem) => ({
    id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
    heldItem, heldBroken: false, lastAttackAt: 0, lastEnergyUseAt: 0
  });
  const makeEnemy = (id) => ({
    id, name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500,
    speed: 64, fitness: 0, attackUntil: 0
  });
  const runHit = (heldItem, collision) => {
    const system = new EnemySystem();
    if (collision) system.worldCollision = collision;
    const enemy = makeEnemy('e1');
    system.enemies.set('e1', enemy);
    const player = makePlayer(heldItem);
    const hit = system.handlePlayerAttack(
      { emit() {} },
      { get: (id) => (id === 'p1' ? player : null) },
      'p1',
      { enemyId: 'e1' }
    );
    return { hit, enemy };
  };

  const free = runHit('stone_maul', { isBlockedAt: () => false, isWaterAt: () => false });
  check('sunucuda Taş Balyoz düşmana hasar verir ve geri iter',
    free.hit === true && free.enemy.health === 500 - 65
      && Math.abs(free.enemy.x - 112) < 1e-6,
    { x: free.enemy.x, health: free.enemy.health });
  check('geri itme sırasında düşmanın dikey konumu bozulmaz',
    Math.abs(free.enemy.y) < 1e-6, free.enemy.y);

  const sword = runHit('stone_sword', { isBlockedAt: () => false, isWaterAt: () => false });
  check('geri itmesi olmayan silah düşmanı itmez',
    sword.hit === true && sword.enemy.x === 40, sword.enemy.x);

  const blocked = runHit('stone_maul', {
    isBlockedAt: (x) => x >= 55,
    isWaterAt: () => false
  });
  check('sunucuda engel önünde geri itme durur',
    blocked.enemy.x === 48, blocked.enemy.x);

  const water = runHit('stone_maul', {
    isBlockedAt: () => false,
    isWaterAt: (x) => x >= 55
  });
  check('sunucuda su önünde geri itme durur',
    water.enemy.x === 48, water.enemy.x);
}

// --- 4. Çevrimdışı LocalServer parity ---------------------------------------
{
  const makeLocal = (heldItem, wallX) => {
    const fired = [];
    const terrain = {
      isWaterAt: (x) => wallX !== null && x >= wallX,
      biomeAt: () => 'plains'
    };
    const scene = {
      playerName: 'Test',
      player: {
        x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
        heldItemId: heldItem,
        setHealth(v, m) { this.health = Math.max(0, Math.min(m || 100, v)); }
      },
      terrain,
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
    local.inventory[0] = { itemId: heldItem, count: 1, durability: 170 };
    local.localEnemies = [{ id: 'e1', name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500 }];
    local._lastAttackAt = 0;
    local._playerAttack({ enemyId: 'e1' });
    return { local, fired };
  };

  const free = makeLocal('stone_maul', null);
  const enemy = free.local.localEnemies[0];
  check('çevrimdışı Taş Balyoz düşmana hasar verir ve geri iter',
    enemy.health === 500 - 65 && Math.abs(enemy.x - 112) < 1e-6,
    { x: enemy.x, health: enemy.health });
  const update = free.fired.filter((entry) => entry.event === 'enemiesUpdate').pop();
  check('geri itilmiş konum enemiesUpdate ile istemciye yansır',
    Boolean(update && Math.abs(update.payload.enemies[0].x - 112) < 1e-6),
    update && update.payload.enemies[0].x);

  const sword = makeLocal('stone_sword', null);
  check('çevrimdışı geri itmesiz silah düşmanı itmez',
    sword.local.localEnemies[0].x === 40 && sword.local.localEnemies[0].health === 500 - 45,
    { x: sword.local.localEnemies[0].x, health: sword.local.localEnemies[0].health });

  const blocked = makeLocal('stone_maul', 55);
  check('çevrimdışı su/engel önünde geri itme durur',
    blocked.local.localEnemies[0].x === 48,
    blocked.local.localEnemies[0].x);

  // Ölen düşman geri itilmez (ceset fiziği yok); hasar ve ölüm akışı korunur.
  const lethal = makeLocal('stone_maul', null);
  lethal.local.localEnemies[0].health = 40;
  lethal.local.localEnemies[0].x = 40;
  lethal.local._lastAttackAt = 0;
  lethal.local._playerAttack({ enemyId: 'e1' });
  check('öldürücü vuruşta düşman geri itilmeden ölüm akışı işler',
    lethal.local.localEnemies.length === 0 && !lethal.local.localEnemies.some((e) => e.id === 'e1'));
}

console.log(failed === 0 ? '\nGeri itme testi geçti' : `\nGeri itme testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
