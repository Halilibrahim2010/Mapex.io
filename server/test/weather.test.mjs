// Hava durumu sistemi testi: açık -> yağmur geçişi, yağmur çizgileri,
// şimşek parlaması ve süre bitince açılma. Çalıştır: node test/weather.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED = path.join(__dirname, '..', '..', 'shared');
let failed = 0;
const results = [];
function check(label, ok, detail) {
  results.push({ label, ok: Boolean(ok) });
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

global.localStorage = {
  store: {},
  getItem(k) { return this.store[k] ?? null; },
  setItem(k, v) { this.store[k] = String(v); }
};
global.Phaser = { Input: { Keyboard: { KeyCodes: { ESC: 27, E: 69, I: 73, Q: 81, SHIFT: 16, P: 80, K: 75, QUOTES: 222 } } } };
global.window = { addEventListener() {} };
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(SHARED, file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

const { ensureGameData, getWeatherDefs } = await import('../../src/core/ObjectDefs.js');
await ensureGameData();
const { WeatherSystem } = await import('../../src/systems/WeatherSystem.js');

check('weatherDefs.json yüklendi', getWeatherDefs().cycle && getWeatherDefs().rain.dropCount === 150);

const lines = [];
const graphics = {
  depth: 0,
  clearCount: 0,
  lineCount: 0,
  setScrollFactor() { return this; },
  setDepth(d) { this.depth = d; return this; },
  clear() { this.clearCount++; this.lineCount = 0; },
  lineStyle() { return this; },
  lineBetween() { this.lineCount++; lines.push(1); },
  destroy() { this.destroyed = true; }
};
const flash = {
  visible: false, alpha: 0,
  setOrigin() { return this; },
  setScrollFactor() { return this; },
  setDepth() { return this; },
  setSize() { return this; },
  setDisplaySize() { return this; },
  setVisible(v) { this.visible = v; return this; },
  setAlpha(a) { this.alpha = a; return this; },
  destroy() { this.destroyed = true; }
};
const scene = {
  scale: { width: 1280, height: 720 },
  sfx: null,
  add: {
    graphics: () => graphics,
    rectangle: () => flash
  }
};

const originalRandom = Math.random;
try {
  Math.random = () => 0.01;
  const weather = new WeatherSystem(scene);
  weather.create();
  check('başlangıçta açık hava', weather.enabled && weather.state === 'clear' && weather.intensity === 0);

  // Açık hava süresi dolunca yağmur başlar (chanceRain 0.45 > 0.01).
  weather.timer = 0;
  weather.update(100);
  check('süre dolunca yağmur başladı', weather.state === 'rain' && weather.drops.length === 150,
    `${weather.state} ${weather.drops.length}`);
  for (let i = 0; i < 60; i++) weather.update(100);
  check('yağmur yoğunluğu 1e ulaştı', weather.intensity >= 0.999, weather.intensity);
  check('yağmur çizgileri çizildi', graphics.lineCount > 100, graphics.lineCount);
  check('yağmur damlaları aşağı aktı', weather.drops.some((d) => d.y > 0));

  // Şimşek: gök gürültüsü zamanlayıcısı 0 iken parlama açılır.
  weather.thunderTimer = 0;
  weather.update(16);
  check('şimşek parlaması görünür oldu', flash.visible === true && flash.alpha > 0.2,
    `${flash.visible} ${flash.alpha}`);
  for (let i = 0; i < 20; i++) weather.update(50);
  check('şimşek parlaması söndü', flash.visible === false && weather.flashAlpha === 0);

  // Yağmur süresi dolup açık havaya dönüş (Math.random yüksek -> yağmur seçilmez).
  Math.random = () => 0.99;
  weather.timer = 0;
  weather.update(100);
  check('yağmur bitince açık havaya geçti', weather.state === 'clear' && weather.targetIntensity === 0);
  for (let i = 0; i < 50; i++) weather.update(100);
  check('yoğunluk sıfıra indi', weather.intensity === 0, weather.intensity);
  graphics.clearCount = 0;
  weather.update(100);
  check('açık havada grafik temizlenir', graphics.clearCount >= 1 && graphics.lineCount === 0);

  weather.destroy();
  check('destroy kaynakları bıraktı', weather.graphics === null && weather.flash === null);
} finally {
  Math.random = originalRandom;
}

console.log(failed === 0 ? `Hava durumu testi geçti (${results.length} kontrol)` : `Hava durumu testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
