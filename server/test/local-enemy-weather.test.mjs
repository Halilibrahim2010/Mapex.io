// Çevrimdışı düşman fark etme menzilinin hava durumuna göre değişmesi:
// sunucudaki EnemySystem.weatherDetectionMult kuralının LocalServer eşliği.
// Çalıştır: node test/local-enemy-weather.test.mjs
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
const { ensureGameData, getEnemyDefs, getWeatherDefs } = await import(
  new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const defs = getEnemyDefs() || {};
const effects = getWeatherDefs().effects || {};
check('yağmur ve kar fark etme çarpanı 1 altında',
  effects.rain.enemyDetectionMultiplier < 1 && effects.snow.enemyDetectionMultiplier < 1
    && effects.rain.enemyDetectionMultiplier < effects.snow.enemyDetectionMultiplier, effects);

// Tespit menzili 700 olan Mor Canavar ile test et.
const name = 'Mor Canavar';
check('test için Mor Canavar (700 menzil) tanımlı',
  Boolean(defs[name] && Number(defs[name].ai && defs[name].ai.detectionRange) === 700), defs[name] && defs[name].ai);

function makeLocal(weatherType, enemyDistance) {
  const scene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false },
    layer: { colliders: [] },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local._fire = () => {};
  local._timeState = () => ({ weather: { type: weatherType } });
  local.localEnemies.push({
    id: 'e1', name, charKey: 'char1', x: enemyDistance, y: 0, vx: 0, vy: 0,
    facingLeft: false, anim: 'idle', attackSeq: 0, health: 100, maxHealth: 100,
    leaving: false, aiState: 'IDLE', targetId: null, targetName: null
  });
  return local;
}

// 650px mesafe: açık havada 700 menzil içinde (kovalar), yağmurda 574 ve
// karda 630 menzil dışında (yerinde kalır).
const clear = makeLocal('clear', 650);
clear._updateLocalEnemies(100);
const clearX = clear.localEnemies[0].x;
check('açık havada menzildeki düşman oyuncuya yaklaşır', clearX < 650, clearX);

const rain = makeLocal('rain', 650);
rain._updateLocalEnemies(100);
const rainX = rain.localEnemies[0].x;
check('yağmurda aynı mesafedeki düşman oyuncuyu fark etmez', rainX === 650, rainX);

const snow = makeLocal('snow', 650);
snow._updateLocalEnemies(100);
check('karda fark etme menzili dışındaki (650px) düşman yerinde kalır',
  snow.localEnemies[0].x === 650, snow.localEnemies[0].x);

// 600px: kar menzili (700*0.9=630) içinde kalır, kovalar; yağmur (574) dışı.
const snowNear = makeLocal('snow', 600);
snowNear._updateLocalEnemies(100);
check('karda menzil içindeki düşman kovalar', snowNear.localEnemies[0].x < 600,
  snowNear.localEnemies[0].x);
const rainFar = makeLocal('rain', 600);
rainFar._updateLocalEnemies(100);
check('yağmurda 600px dışarıda kalır (menzil yağmurda daha kısa)',
  rainFar.localEnemies[0].x === 600, rainFar.localEnemies[0].x);

console.log(failed === 0 ? '\nÇevrimdışı hava-düşman testi geçti' : `\nÇevrimdışı hava-düşman testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
