// Çevrimdışı düşman "leaving" parity testi: zaman penceresi kapanınca doğal
// düşman hemen silinmez, oyuncudan uzaklaşarak ayrılır ve saldırmaz; pencere
// yeniden açıldığında takibe/saldırıya döner.
// Çalıştır: node test/local-enemy-leaving.test.mjs
import fs from 'node:fs';
import path from 'node:path';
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
const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

function makeLocal() {
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100,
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
  local.localEnemies.push({
    id: 'e1', name: 'Mor Canavar', charKey: 'char2', x: 50, y: 0, vx: 0, vy: 0,
    facingLeft: false, anim: 'idle', attackSeq: 0, health: 300, maxHealth: 300,
    leaving: false, aiState: 'CHASE', targetId: null, targetName: null,
    lastAttackAt: 0, natural: true, createdAt: Date.now(), seenInside: true,
    outsideSince: null
  });
  return { local, fired, scene };
}

// Öğlen 12:00: Mor Canavar penceresi (18:30-04:00) kapalı.
{
  const { local, fired, scene } = makeLocal();
  local._gameMinutes = () => 12 * 60;
  local._updateLocalEnemySpawns(50);
  const enemy = local.localEnemies[0];
  check('zaman penceresi kapanınca doğal düşman leaving işaretlenir',
    enemy.leaving === true && local.localEnemies.length === 1,
    { leaving: enemy.leaving, count: local.localEnemies.length });
  const update = fired.filter((entry) => entry.event === 'enemiesUpdate').pop();
  check('leaving durumu istemciye enemiesUpdate ile yayınlanır',
    Boolean(update && update.payload.enemies[0].leaving === true),
    update && update.payload.enemies[0].leaving);

  // Bir sonraki tick: oyuncudan uzaklaşır, saldırmaz, walk animasyonu.
  const healthBefore = scene.player.health;
  local._lastLocalEnemyBroadcastAt = 0;
  local._lastAttackAt = 0;
  local._updateLocalEnemies(100);
  check('leaving düşman oyuncudan uzaklaşır',
    enemy.x > 50 && Math.abs(enemy.y) < 1e-6, { x: enemy.x, y: enemy.y });
  check('leaving düşman saldırmaz ve oyuncuya hasar vermez',
    enemy.attackSeq === 0 && scene.player.health === healthBefore && enemy.anim === 'walk',
    { seq: enemy.attackSeq, health: scene.player.health, anim: enemy.anim });

  // Pencere yeniden açılınca (gece 20:00) leaving kalkar, takip/saldırı başlar.
  local._gameMinutes = () => 20 * 60;
  local._updateLocalEnemySpawns(50);
  check('zaman penceresi yeniden açılınca leaving kalkar',
    enemy.leaving === false, enemy.leaving);
  enemy.x = 50;
  enemy.y = 0;
  enemy.lastAttackAt = 0;
  local._lastLocalEnemyBroadcastAt = 0;
  local._updateLocalEnemies(50);
  check('pencere açıkken düşman yeniden saldırır',
    enemy.attackSeq === 1 && enemy.anim === 'punch' && scene.player.health < healthBefore,
    { seq: enemy.attackSeq, anim: enemy.anim, health: scene.player.health });
}

// Kanlı ay: tüm pencereler etkin, düşman ayrılmaz.
{
  const { local } = makeLocal();
  local._gameMinutes = () => 12 * 60;
  const originalTimeState = local._timeState.bind(local);
  local._timeState = () => ({ ...originalTimeState(), bloodMoon: true });
  local._updateLocalEnemySpawns(50);
  check('kanlı ayda doğal düşman penceresi kapansa da ayrılmaz',
    local.localEnemies[0].leaving === false, local.localEnemies[0].leaving);
}

// Yalnızca doğal olmayan (manuel/bekçi) düşmanlar etkilenmez.
{
  const { local } = makeLocal();
  local._gameMinutes = () => 12 * 60;
  local.localEnemies[0].natural = false;
  local._updateLocalEnemySpawns(50);
  check('manuel/el ile doğurulmuş düşman leaving olmaz',
    local.localEnemies[0].leaving === false, local.localEnemies[0].leaving);
}

console.log(failed === 0 ? '\nÇevrimdışı düşman ayrılma testi geçti' : `\nÇevrimdışı düşman ayrılma testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
