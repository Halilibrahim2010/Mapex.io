// Canavar zaman pencereleri ve felsefeleri: ortak kurallar, JSON verisi,
// sunucu EnemySystem ve çevrimdışı LocalServer davranış eşliği.
// Sunucu gerektirmez: node test/enemy-philosophy.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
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
  if (!body) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => body };
};
const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const EnemyRules = require('../../shared/enemyRules.js');
const GameData = require('../game/GameData.js');
const { EnemySystem } = require('../game/EnemySystem.js');

// --- 1. Zaman penceresi kuralları -------------------------------------------
{
  const spawn = (startTime, endTime, extra = {}) => ({ startTime, endTime, ...extra });
  check('geçersiz saat null döner', EnemyRules.parseClockMinutes('abc') === null
    && EnemyRules.parseClockMinutes(null) === null);
  check('gece yarısını aşan pencere (18:30-04:00) gece aktiftir',
    EnemyRules.isWindowActive(spawn('18:30', '04:00'), 23 * 60)
      && EnemyRules.isWindowActive(spawn('18:30', '04:00'), 3 * 60 + 59)
      && !EnemyRules.isWindowActive(spawn('18:30', '04:00'), 4 * 60)
      && !EnemyRules.isWindowActive(spawn('18:30', '04:00'), 12 * 60));
  check('gündüz penceresi (12:00-15:30) sınırlarda doğru',
    !EnemyRules.isWindowActive(spawn('12:00', '15:30'), 11 * 60 + 59)
      && EnemyRules.isWindowActive(spawn('12:00', '15:30'), 12 * 60)
      && EnemyRules.isWindowActive(spawn('12:00', '15:30'), 15 * 60 + 29)
      && !EnemyRules.isWindowActive(spawn('12:00', '15:30'), 15 * 60 + 30));
  check('başlangıç == bitiş kapalı penceredir (aktif sayılmaz)',
    !EnemyRules.isWindowActive(spawn('00:00', '00:00'), 0));
  check('harabe bekçisi her saat aktiftir',
    EnemyRules.isWindowActive(spawn('00:00', '00:00', { ruinGuardian: true }), 12 * 60));
  check('kanlı ay tüm doğal pencereleri açar',
    EnemyRules.isWindowActive(spawn('18:30', '04:00'), 12 * 60, { bloodMoon: true }));
  check('pencere metni kapalı/yuva/aralık üretir',
    EnemyRules.windowText(spawn('00:00', '00:00')) === 'kapalı'
      && EnemyRules.windowText(spawn('00:00', '00:00', { ruinGuardian: true })) === 'yuva'
      && EnemyRules.windowText(spawn('05:30', '09:00')) === '05:30-09:00');
}

// --- 2. JSON verisi: her canavarın penceresi ve felsefesi var ----------------
{
  const types = sharedFiles['creatures.json'].enemies.enemies;
  const expected = {
    'Kırmızı Beyin': ['dawnPack', '05:30', '09:00'],
    'Mor Canavar': ['nightStalker', '18:30', '04:00'],
    'Ateş Canavarı': ['emberArtillery', '12:00', '15:30'],
    'Kırağı Cadısı': ['frostWeaver', '15:30', '18:30'],
    'Kum Hayaleti': ['sandMirage', '10:00', '16:00'],
    'Harabe Bekçisi': ['ruinGuardian', '00:00', '00:00']
  };
  for (const [name, [id, start, end]] of Object.entries(expected)) {
    const def = types[name];
    check(`${name} felsefesi ${id} ve penceresi ${start}-${end}`,
      Boolean(def && def.philosophy && def.philosophy.id === id
        && def.spawn && def.spawn.startTime === start && def.spawn.endTime === end),
      def && { philosophy: def.philosophy, spawn: def.spawn });
  }
  check('global doğal yaratık tavanı 12', sharedFiles['creatures.json'].enemies.global.maxNaturalAlive === 12);
}

// --- 3. Felsefe hasar çarpanları --------------------------------------------
{
  const types = sharedFiles['creatures.json'].enemies.enemies;
  const packCfg = types['Kırmızı Beyin'];
  check('şafak sürüsü tek başına normal hasar',
    EnemyRules.meleeDamageMultiplier(packCfg, { x: 0 }, { packCount: 1 }) === 1);
  check('şafak sürüsü kalabalıkta hasar çarpanı kazanır',
    Math.abs(EnemyRules.meleeDamageMultiplier(packCfg, { x: 0 }, { packCount: 3 }) - 1.2) < 1e-9);
  const enemies = [
    { id: 'a', name: 'Kırmızı Beyin', x: 0, y: 0 },
    { id: 'b', name: 'Kırmızı Beyin', x: 60, y: 0 },
    { id: 'c', name: 'Kırmızı Beyin', x: 140, y: 0 },
    { id: 'd', name: 'Kırmızı Beyin', x: 900, y: 0 },
    { id: 'e', name: 'Mor Canavar', x: 10, y: 0 }
  ];
  check('sürü sayımı yarıçap içindeki aynı türü sayar',
    EnemyRules.packCountOf(enemies, enemies[0], packCfg) === 3,
    EnemyRules.packCountOf(enemies, enemies[0], packCfg));

  const stalkerCfg = types['Mor Canavar'];
  const target = { x: 0, y: 0, facingLeft: false };
  check('gece avcısı arkadan vuruşu 1.35x yapar',
    EnemyRules.isBehindTarget({ x: -30, y: 0 }, target)
      && !EnemyRules.isBehindTarget({ x: 30, y: 0 }, target)
      && Math.abs(EnemyRules.meleeDamageMultiplier(stalkerCfg, { x: -30, y: 0 }, { target }) - 1.35) < 1e-9);
  const guardianCfg = types['Harabe Bekçisi'];
  check('harabe bekçisi yuvasında daha sert vurur',
    EnemyRules.meleeDamageMultiplier(guardianCfg, { x: 0 }, { withinHome: true }) === 1.25
      && EnemyRules.meleeDamageMultiplier(guardianCfg, { x: 0 }, { withinHome: false }) === 1);
}

// --- 4. Sunucu EnemySystem davranışları --------------------------------------
function makePlayer(extra = {}) {
  return {
    id: 'p1', name: 'Oyuncu', x: 0, y: 0, vx: 0, vy: 0,
    health: 100, maxHealth: 100, facingLeft: false,
    viewport: { width: 960, height: 540 }, ...extra
  };
}
function makeSystem() {
  const system = new EnemySystem();
  system.worldCollision.isBlockedAt = () => false;
  system.worldCollision.isWaterAt = () => false;
  return system;
}

// 4a. Gece Avcısı: arkadan vuruşta geri çekilme, önden vuruşta yok.
{
  const system = makeSystem();
  const cfg = GameData.enemyDef('Mor Canavar');
  const io = { emit() {} };
  const front = system.createEnemy('Mor Canavar', cfg, 30, 0, 1000);
  system.enemies.set(front.id, front);
  const p = makePlayer({ facingLeft: false });
  front.pendingAttack = { targetId: 'p1', type: 'melee' };
  system.resolveEnemyAttack(io, front, [p], 5000);
  check('gece avcısı önden vuruşta geri çekilmez', !front.retreatUntil, front.retreatUntil);

  const behind = system.createEnemy('Mor Canavar', cfg, -30, 0, 1000);
  behind.damage = 10;
  system.enemies.set(behind.id, behind);
  const p2 = makePlayer({ facingLeft: false });
  behind.pendingAttack = { targetId: 'p1', type: 'melee' };
  system.resolveEnemyAttack(io, behind, [p2], 5000);
  check('gece avcısı arkadan vuruşta 600ms geri çekilir',
    behind.retreatUntil === 5600 && Math.abs((100 - p2.health) - 13.5) < 1e-6,
    { retreatUntil: behind.retreatUntil, damage: 100 - p2.health });
}

// 4b. Kor Topçusu: uzaktan 3'lü yelpaze, yakından tek mermi.
{
  const system = makeSystem();
  const cfg = GameData.enemyDef('Ateş Canavarı');
  const io = { emit() {} };
  const far = system.createEnemy('Ateş Canavarı', cfg, 0, 0, 1000);
  far.damage = 10;
  system.enemies.set(far.id, far);
  const p = makePlayer({ x: 350, y: 0 });
  far.pendingAttack = { targetId: 'p1', type: 'ranged' };
  system.resolveEnemyAttack(io, far, [p], 5000);
  const shots = Array.from(system.projectiles.values());
  check('kor topçusu uzaktan 3 mermilik yelpaze atar',
    shots.length === 3 && shots.every((s) => Math.abs(s.damage - 7) < 1e-9),
    shots.map((s) => s.damage));
  const angles = shots.map((s) => Math.atan2(s.vy, s.vx));
  check('yelpaze mermileri farklı açılara yayılır',
    Math.max(...angles) - Math.min(...angles) > 0.1, angles);

  system.projectiles.clear();
  const near = system.createEnemy('Ateş Canavarı', cfg, 0, 0, 1000);
  near.damage = 10;
  system.enemies.set(near.id, near);
  near.pendingAttack = { targetId: 'p1', type: 'ranged' };
  system.resolveEnemyAttack(io, near, [makePlayer({ x: 120, y: 0 })], 5000);
  const nearShots = Array.from(system.projectiles.values());
  check('kor topçusu yakından tek mermi atar',
    nearShots.length === 1 && Math.abs(nearShots[0].damage - 10) < 1e-9,
    nearShots.map((s) => s.damage));
}

// 4c. Kırağı Cadısı: yaklaşan oyuncudan ışınlanarak uzaklaşır.
{
  const system = makeSystem();
  const cfg = GameData.enemyDef('Kırağı Cadısı');
  const enemy = system.createEnemy('Kırağı Cadısı', cfg, 60, 0, 1000);
  enemy.manual = true;
  enemy.aggro = true;
  enemy.nextBlinkAt = 0;
  system.enemies.set(enemy.id, enemy);
  const p = makePlayer({ x: 0, y: 0 });
  system.updateEnemies({ emit() {} }, [p], 0.05, 1000);
  const dist = Math.hypot(enemy.x - p.x, enemy.y - p.y);
  check('kırağı cadısı yaklaşınca ışınlanır ve uzaklaşır',
    dist > 100 && enemy.nextBlinkAt > 1000, { x: enemy.x, y: enemy.y, dist, next: enemy.nextBlinkAt });
}

// 4d. Kum Hayaleti: oyuncunun yanına sıçrar.
{
  const system = makeSystem();
  const cfg = GameData.enemyDef('Kum Hayaleti');
  const enemy = system.createEnemy('Kum Hayaleti', cfg, 250, 0, 1000);
  enemy.manual = true;
  enemy.aggro = true;
  enemy.nextMirageAt = 0;
  system.enemies.set(enemy.id, enemy);
  const p = makePlayer({ x: 0, y: 0 });
  const before = Math.hypot(enemy.x - p.x, enemy.y - p.y);
  system.updateEnemies({ emit() {} }, [p], 0.05, 1000);
  const after = Math.hypot(enemy.x - p.x, enemy.y - p.y);
  check('kum hayaleti oyuncunun yanına sıçrar',
    before === 250 && after < 140 && enemy.nextMirageAt > 1000,
    { before, after, next: enemy.nextMirageAt });
}

// 4e. Şafak Sürüsü: kalabalık vuruşu tek başına vuruştan güçlü.
{
  const system = makeSystem();
  const cfg = GameData.enemyDef('Kırmızı Beyin');
  const io = { emit() {} };
  const single = system.createEnemy('Kırmızı Beyin', cfg, 20, 0, 1000);
  single.damage = 10;
  system.enemies.set(single.id, single);
  const pSingle = makePlayer();
  single.pendingAttack = { targetId: 'p1', type: 'melee' };
  system.resolveEnemyAttack(io, single, [pSingle], 5000);
  const soloDamage = 100 - pSingle.health;

  const a = system.createEnemy('Kırmızı Beyin', cfg, 20, 0, 1000);
  const b = system.createEnemy('Kırmızı Beyin', cfg, 40, 0, 1000);
  a.damage = 10;
  system.enemies.clear();
  system.enemies.set(a.id, a);
  system.enemies.set(b.id, b);
  const pPack = makePlayer();
  a.pendingAttack = { targetId: 'p1', type: 'melee' };
  system.resolveEnemyAttack(io, a, [pPack], 5000);
  const packDamage = 100 - pPack.health;
  check('şafak sürüsü kalabalıkta %20 daha fazla hasar verir',
    Math.abs(soloDamage - 10) < 1e-9 && Math.abs(packDamage - 12) < 1e-9,
    { soloDamage, packDamage });
}

// --- 5. Çevrimdışı LocalServer eşliği ---------------------------------------
function makeLocal() {
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, facingLeft: false,
      setHealth(v, m, cause) { this.health = Math.max(0, Math.min(m || 100, v)); this.lastCause = cause || null; }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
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
  return { local, fired, scene };
}
{
  const { local } = makeLocal();
  const created = local._spawnLocalEnemy('Kum Hayaleti', 1, 250, 0);
  const enemy = created[0];
  check('çevrimdışı düşman felsefe kimliği ve etiketi taşır',
    enemy && enemy.philosophy === 'sandMirage' && enemy.philosophyLabel === 'Çöl Serabı',
    enemy && { p: enemy.philosophy, l: enemy.philosophyLabel });
  enemy.lastAttackAt = 0;
  enemy.nextMirageAt = 0;
  const before = Math.hypot(enemy.x, enemy.y);
  local._updateLocalEnemies(50);
  const after = Math.hypot(enemy.x, enemy.y);
  check('çevrimdışı kum hayaleti oyuncuya sıçrar',
    before === 250 && after < 140, { before, after });
}
{
  const { local } = makeLocal();
  const [enemy] = local._spawnLocalEnemy('Mor Canavar', 1, -30, 0);
  enemy.lastAttackAt = 0;
  local._updateLocalEnemies(50);
  check('çevrimdışı gece avcısı arkadan vurup geri çekilir',
    Boolean(enemy.retreatUntil) && enemy.retreatUntil > Date.now() - 1000,
    { retreatUntil: enemy.retreatUntil });
}
{
  const { local } = makeLocal();
  local._gameMinutes = () => 12 * 60;
  check('çevrimdışı pencere kontrolü paylaşılan kuralla aynı',
    local._enemyWindowActive(GameData.enemyDef('Mor Canavar').spawn, 12 * 60, false) === false
      && local._enemyWindowActive(GameData.enemyDef('Mor Canavar').spawn, 20 * 60, false) === true);
}

console.log(failed ? `\n${failed} kontrol başarısız` : '\nCanavar felsefeleri testleri geçti');
process.exit(failed ? 1 : 0);
