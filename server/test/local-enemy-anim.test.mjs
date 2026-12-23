// Çevrimdışı düşman saldırı/yürüme animasyonu testi: sunucudaki
// startEnemyAttack alanları (attackSeq, anim, attackUntil) ve enemiesUpdate.
// Çalıştır: node test/local-enemy-anim.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
const { ensureGameData, getEnemyDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const defs = getEnemyDefs() || {};

function makeLocal(enemyName, enemyX, playerHealth = 100) {
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: playerHealth, maxHealth: 100,
      setHealth(v, m, cause) {
        this.health = Math.max(0, Math.min(m || 100, v));
        this.lastCause = cause || null;
      }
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
    id: 'e1', name: enemyName, charKey: defs[enemyName].charKey || 'char1',
    x: enemyX, y: 0, vx: 0, vy: 0, facingLeft: false, anim: 'idle',
    attackSeq: 0, health: 500, maxHealth: 500, leaving: false, aiState: 'IDLE',
    targetId: null, targetName: null, lastAttackAt: 0
  });
  return { local, fired, scene };
}

// --- 1. Yakın dövüş saldırısı: animasyon + hasar ----------------------------
{
  const { local, fired, scene } = makeLocal('Mor Canavar', 45);
  local._updateLocalEnemies(50);
  const enemy = local.localEnemies[0];
  check('çevrimdışı düşman saldırıda attackSeq artırır ve animasyonu açar',
    enemy.attackSeq === 1 && enemy.anim === 'punch'
      && Number(enemy.attackUntil) > Date.now(),
    { seq: enemy.attackSeq, anim: enemy.anim, until: enemy.attackUntil });
  check('çevrimdışı yakın dövüş saldırısı hasarı aynı tickte uygular',
    scene.player.health < 100 && scene.player.lastCause
      && scene.player.lastCause.kind === 'enemy'
      && scene.player.lastCause.name === 'Mor Canavar',
    { health: scene.player.health, cause: scene.player.lastCause });
  const update = fired.filter((entry) => entry.event === 'enemiesUpdate').pop();
  const serialized = update && update.payload.enemies[0];
  check('saldırı animasyonu enemiesUpdate yükünde istemciye gider',
    Boolean(serialized && serialized.attackSeq === 1 && serialized.anim === 'punch'),
    serialized && { seq: serialized.attackSeq, anim: serialized.anim });
  check('saldırıda AI durumu ATTACK ve hedef yerel oyuncu',
    enemy.aiState === 'ATTACK' && enemy.targetId === 'local',
    { aiState: enemy.aiState, targetId: enemy.targetId, targetName: enemy.targetName });

  // Animasyon süresi dolunca idle'a döner ve bu da yayınlanır.
  enemy.attackUntil = Date.now() - 10;
  enemy.lastAttackAt = Date.now();
  enemy.x = 45;
  fired.length = 0;
  // Yayın kısıtlamasını sıfırla ki bu tick'in enemiesUpdate'i hemen çıksın.
  local._lastLocalEnemyBroadcastAt = 0;
  local._updateLocalEnemies(50);
  check('saldırı süresi bitince düşman idle animasyonuna döner',
    enemy.anim === 'idle'
      && fired.some((entry) => entry.event === 'enemiesUpdate'
        && entry.payload.enemies[0].anim === 'idle'),
    { anim: enemy.anim, events: fired.map((entry) => entry.event) });
  check('saldırı sonrası bekleme süresinde AI durumu COOLDOWN olur',
    enemy.aiState === 'COOLDOWN', enemy.aiState);
}

// --- 2. Menzilli büyücü saldırısı: throw animasyonu + mermi ------------------
{
  const { local } = makeLocal('Kırağı Cadısı', 160);
  local._updateLocalEnemies(50);
  const enemy = local.localEnemies[0];
  check('çevrimdışı menzilli düşman throw animasyonuyla saldırır',
    enemy.attackSeq === 1 && enemy.anim === 'throw'
      && local.localProjectiles.some((p) => p.kind === 'enemy'),
    { seq: enemy.attackSeq, anim: enemy.anim, projectiles: local.localProjectiles.length });
}

// --- 3. Takip: walk animasyonu ----------------------------------------------
{
  const { local } = makeLocal('Mor Canavar', 320);
  local._updateLocalEnemies(100);
  const enemy = local.localEnemies[0];
  check('çevrimdışı düşman oyuncuya yaklaşırken walk animasyonundadır',
    enemy.anim === 'walk' && enemy.x < 320, { anim: enemy.anim, x: enemy.x });
}

// --- 4. Menzil dışı: idle animasyonu ----------------------------------------
{
  const { local } = makeLocal('Mor Canavar', 3000);
  local._updateLocalEnemies(100);
  const enemy = local.localEnemies[0];
  check('menzil dışındaki çevrimdışı düşman idle kalır',
    enemy.anim === 'idle' && enemy.attackSeq === 0 && enemy.x === 3000,
    { anim: enemy.anim, x: enemy.x });
}

// Kaynak: sunucu saldırı animasyonu alanlarının eşlendiğini doğrula.
{
  const src = fs.readFileSync(path.join(root, 'src/network/LocalServer.js'), 'utf8');
  check('LocalServer saldırıda attackSeq, attackUntil ve anim alanlarını yazar',
    src.includes('enemy.attackSeq = (Number(enemy.attackSeq) || 0) + 1')
      && src.includes('enemy.attackUntil = attackNow + duration')
      && src.includes('attackCfg.animation || (ranged ? \'throw\' : \'punch\')'));
}

await sleep(1);
console.log(failed === 0 ? '\nÇevrimdışı düşman animasyon testi geçti' : `\nÇevrimdışı düşman animasyon testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
