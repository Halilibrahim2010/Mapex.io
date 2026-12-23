// Çevrimdışı oyuncu hasar geri bildirimi testi: düşman/hayvan vuruşunda
// hasar sayısı ve darbe sesi (260 ms kısıtlı), ölümcül vuruşta sayı/ses yok,
// ölüm bildirimi onLocalHealthChanged üzerinden korunur.
// Çalıştır: node test/offline-hurt-feedback.test.mjs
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
const { ensureGameData, getEnemyDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const enemyDefs = getEnemyDefs() || {};
const enemyDamage = Number(enemyDefs['Mor Canavar'].stats.damage);

function makeLocal(startHealth = 100) {
  const feedback = { damageTexts: [], hurts: 0, causes: [] };
  const scene = {
    playerName: 'Test',
    player: {
      x: 100, y: 80, health: startHealth, maxHealth: 100,
      setHealth(v, m, cause) {
        this.health = Math.max(0, Math.min(m || 100, v));
        feedback.causes.push(cause || null);
        if (this.health <= 0 && scene.onLocalHealthChanged) {
          scene.onLocalHealthChanged(this.health, this.maxHealth, cause || null);
        }
      }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
    layer: { colliders: [] },
    spawnDamageText(x, y, amount, kind) {
      feedback.damageTexts.push({ x, y, amount, kind });
    },
    sfx: { hurt() { feedback.hurts++; } },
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
  local.localEnemies.push({
    id: 'e1', name: 'Mor Canavar', charKey: 'char2', x: 130, y: 80,
    vx: 0, vy: 0, facingLeft: false, anim: 'idle', attackSeq: 0,
    health: 500, maxHealth: 500, leaving: false, aiState: 'IDLE',
    targetId: null, targetName: null, lastAttackAt: 0
  });
  return { local, scene, feedback };
}

// --- 1. Yakın dövüş düşman vuruşu -------------------------------------------
{
  const { local, scene, feedback } = makeLocal();
  local._updateLocalEnemies(50);
  check('çevrimdışı düşman vuruşu hasar sayısı gösterir',
    scene.player.health === 100 - enemyDamage && feedback.damageTexts.length === 1
      && feedback.damageTexts[0].amount === enemyDamage
      && feedback.damageTexts[0].kind === 'player'
      && feedback.damageTexts[0].y === scene.player.y - 44,
    { health: scene.player.health, texts: feedback.damageTexts });
  check('çevrimdışı düşman vuruşu darbe sesi çalar ve nedeni taşır',
    feedback.hurts === 1 && feedback.causes[0]
      && feedback.causes[0].kind === 'enemy' && feedback.causes[0].name === 'Mor Canavar',
    { hurts: feedback.hurts, cause: feedback.causes[0] });

  // 260 ms içindeki ikinci vuruş: hasar sayısı var, ses tekrar etmez.
  local.localEnemies[0].lastAttackAt = 0;
  local._updateLocalEnemies(50);
  check('kısa aralıklı ikinci vuruşta ses tekrar etmez ama hasar sayısı görünür',
    feedback.hurts === 1 && feedback.damageTexts.length === 2,
    { hurts: feedback.hurts, texts: feedback.damageTexts.length });

  // Kısıtlama süresi geçince ses yeniden çalar.
  local._lastHurtFeedbackAt = 0;
  local.localEnemies[0].lastAttackAt = 0;
  local._updateLocalEnemies(50);
  check('kısıtlama süresi geçince darbe sesi yeniden çalar',
    feedback.hurts === 2 && feedback.damageTexts.length === 3,
    { hurts: feedback.hurts, texts: feedback.damageTexts.length });
}

// --- 2. Ölümcül vuruş -------------------------------------------------------
{
  const { local, scene, feedback } = makeLocal(enemyDamage);
  local._updateLocalEnemies(50);
  check('ölümcül vuruş canı sıfırlar ve neden bildirilir',
    scene.player.health === 0 && feedback.causes[0]
      && feedback.causes[0].kind === 'enemy',
    { health: scene.player.health, cause: feedback.causes[0] });
  check('ölümcül vuruşta hasar sayısı ve darbe sesi üretilmez',
    feedback.damageTexts.length === 0 && feedback.hurts === 0,
    feedback);
}

// --- 3. Menzilli mermi + zırh -------------------------------------------------
{
  const { local, scene, feedback } = makeLocal();
  scene.player.armorUntil = Date.now() + 5000;
  scene.player.armorMultiplier = 0.5;
  local.localProjectiles.push({
    id: 'p1', kind: 'enemy', x: scene.player.x, y: scene.player.y,
    vx: 0, vy: 0, radius: 8, damage: 20, enemyName: 'Kırağı Cadısı',
    expiresAt: Date.now() + 5000
  });
  local._updateLocalProjectiles(16);
  check('çevrimdışı düşman mermisi zırhlı hasarı uygular ve geri bildirim verir',
    scene.player.health === 90 && feedback.damageTexts.length === 1
      && feedback.damageTexts[0].amount === 10
      && feedback.hurts === 1 && feedback.causes[0].name === 'Kırağı Cadısı',
    { health: scene.player.health, texts: feedback.damageTexts, hurts: feedback.hurts });
}

// --- 4. Hayvan vuruşu --------------------------------------------------------
{
  const { local, scene, feedback } = makeLocal();
  const wildlife = readJson('wildlife.json');
  const boarName = Object.keys(wildlife.animals || {})
    .find((name) => wildlife.animals[name].temperament === 'aggressive'
      && wildlife.animals[name].attack
      && Number(wildlife.animals[name].stats && wildlife.animals[name].stats.damage) > 0);
  if (boarName) {
    const boarDamage = Number(wildlife.animals[boarName].stats.damage);
    local.localAnimals = [{
      id: 'a1', name: boarName, x: scene.player.x + 20, y: scene.player.y,
      homeX: scene.player.x + 20, homeY: scene.player.y,
      targetX: scene.player.x, targetY: scene.player.y,
      vx: 0, vy: 0, speed: 80, facingLeft: false,
      health: 100, maxHealth: 100, anim: 'attack', dead: false,
      state: 'hunt', nextStateAt: 0, panicUntil: 0, angryUntil: Date.now() + 5000,
      stuckMs: 0, detourUntil: 0, detourAngle: 0, lastAttackAt: 0, seed: 0.5
    }];
    local._updateLocalAnimals(50);
    check('çevrimdışı hayvan vuruşu hasar sayısı ve darbe sesi tetikler',
      scene.player.health === 100 - boarDamage && feedback.damageTexts.length === 1
        && feedback.hurts === 1 && feedback.causes[0].kind === 'animal',
      { health: scene.player.health, texts: feedback.damageTexts, hurt: feedback.hurts });
  } else {
    check('test için saldırgan hayvan tanımı bulundu', false);
  }
}

// Kaynak: tüm üç hasar yolu ortak yardımcıyı kullanır.
{
  const src = fs.readFileSync(path.join(root, 'src/network/LocalServer.js'), 'utf8');
  const uses = (src.match(/this\._damageLocalPlayer\(/g) || []).length;
  check('üç çevrimdışı hasar yolu da _damageLocalPlayer kullanır', uses === 3, uses);
}

console.log(failed === 0 ? '\nÇevrimdışı hasar geri bildirimi testi geçti' : `\nÇevrimdışı hasar geri bildirimi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
