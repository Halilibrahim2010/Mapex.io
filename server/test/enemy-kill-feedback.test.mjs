// Düşman yenilme geri bildirimi testi: sunucu enemyKilled yayını, istemci
// dinleyicisi, yenilme sesi ve dağılma efekti, çevrimdışı olay eşliği.
// Çalıştır: node test/enemy-kill-feedback.test.mjs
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

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const { SoundFX } = await import(new URL('../../src/core/SoundFX.js', import.meta.url).href);
const require = createRequire(import.meta.url);
const { EnemySystem } = require('../game/EnemySystem.js');

// --- 1. Yenilme sesi (AudioContext yoksa sessizce geçer) --------------------
{
  const sfx = new SoundFX();
  const src = fs.readFileSync(path.join(root, 'src/core/SoundFX.js'), 'utf8');
  check('SoundFX enemyDown metodu tanımlı',
    typeof sfx.enemyDown === 'function' && src.includes('enemyDown()'));
  let threw = false;
  try { sfx.enemyDown(); } catch (error) { threw = true; }
  check('ses bağlamı yokken enemyDown hata fırlatmaz', !threw);
}

// --- 2. Sunucu EnemySystem.killEnemy enemyKilled yayını ---------------------
{
  const system = new EnemySystem();
  const config = require('../game/GameData.js').enemyDef('Mor Canavar');
  const enemy = system.createEnemy('Mor Canavar', config, 120, -80, 1000);
  system.enemies.set(enemy.id, enemy);
  const emitted = [];
  const io = { emit: (event, payload) => emitted.push({ event, payload }) };
  system.killEnemy(io, enemy, 'socket-1', { weaponId: 'stone_sword' });
  const kill = emitted.find((entry) => entry.event === 'enemyKilled');
  check('sunucu düşman ölünce enemyKilled yayınlar',
    Boolean(kill && kill.payload.id === enemy.id && kill.payload.name === 'Mor Canavar'
      && kill.payload.x === 120 && kill.payload.y === -80 && kill.payload.by === 'socket-1'),
    kill && kill.payload);
  check('öldürülen düşman sunucu haritasından çıkar', !system.enemies.has(enemy.id));
}

// --- 3. İstemci ağı: dinleyici ve sahne bağlantısı -------------------------
{
  const net = fs.readFileSync(path.join(root, 'src/network/NetworkManager.js'), 'utf8');
  check('NetworkManager enemyKilled olayını dinler ve sahneye iletir',
    net.includes('this.on("enemyKilled"') && net.includes('this.scene.onEnemyKilled'));
  const scene = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('MainScene yenilme sesi, tıklama halkası ve dağılma efekti çalıştırır',
    scene.includes('onEnemyKilled(data)') && scene.includes('this.sfx.enemyDown()')
      && scene.includes('spawnKillBurst(x, y)')
      && /onEnemyKilled\(data\)[\s\S]*?spawnClickEffect\(x, y\)/.test(scene));
}

// --- 4. Çevrimdışı LocalServer: enemyKilled olayı + ganimet -----------------
{
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100 },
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
  const enemy = { id: 'local_e7', name: 'Mor Canavar', x: 48, y: -24 };
  local._recordEnemyKill(enemy, 'stone_sword');
  const kill = fired.find((entry) => entry.event === 'enemyKilled');
  check('çevrimdışı düşman ölünce enemyKilled olayı yayınlanır',
    Boolean(kill && kill.payload.id === 'local_e7' && kill.payload.name === 'Mor Canavar'
      && kill.payload.x === 48 && kill.payload.y === -24 && kill.payload.by === 'local'),
    kill && kill.payload);
  check('çevrimdışı yenilme olayı sonrası altın ve XP akışı korunur',
    fired.some((entry) => entry.event === 'goldGained')
      && fired.some((entry) => entry.event === 'dropsSpawned'),
    fired.map((entry) => entry.event));
}

console.log(failed === 0 ? '\nDüşman yenilme geri bildirimi testi geçti' : `\nDüşman yenilme geri bildirimi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
