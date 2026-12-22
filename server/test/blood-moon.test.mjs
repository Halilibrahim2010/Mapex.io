// Kanlı ay + sunucu yetkili saat/hava durumu kuralları testi.
// Çalıştır: node test/blood-moon.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

const timeRules = require('../../shared/timeRules.js');
const { dayInfoAt, isBloodMoonAt, WeatherTimeline, DEFAULT_DAY_LENGTH_MS, BLOOD_MOON_EVERY_DAYS } = timeRules;
const DAY = DEFAULT_DAY_LENGTH_MS;
const atHour = (dayNumber, hour) => (dayNumber - 1) * DAY + (hour / 24) * DAY;

// --- 1. Paylaşılan gün / kanlı ay kuralları --------------------------------
check('varsayılan gün uzunluğu 15 dakika', DAY === 15 * 60 * 1000);
check('kanlı ay her 5. gece', BLOOD_MOON_EVERY_DAYS === 5);
check('1. gün gecesi kanlı ay değil', !isBloodMoonAt(atHour(1, 22), DAY));
check('4. gün gecesi kanlı ay değil', !isBloodMoonAt(atHour(4, 22), DAY));
check('5. gün gecesi (22:00) kanlı ay', isBloodMoonAt(atHour(5, 22), DAY));
check('5. gün öğleni kanlı ay değil', !isBloodMoonAt(atHour(5, 12), DAY));
check('5. gün 19:00 sınırında kanlı ay', isBloodMoonAt(atHour(5, 19), DAY));
check('5. gün 04:59 kanlı ay', isBloodMoonAt(atHour(5, 4.9), DAY));
check('6. gün 05:00 kanlı ay bitti', !isBloodMoonAt(atHour(6, 5), DAY));
check('10. gün gecesi de kanlı ay', isBloodMoonAt(atHour(10, 21), DAY));
const info = dayInfoAt(atHour(5, 22), DAY);
check('dayInfoAt gün/saat/gece alanları', info.dayNumber === 5 && info.night && info.bloodMoon
  && Math.abs(info.hour - 22) < 0.001, info);

// --- 2. Deterministik hava durumu çizelgesi --------------------------------
const env = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'environment.json'), 'utf8'));
const cycle = env.weather.cycle;
const t1 = new WeatherTimeline(cycle, { seed: 7919 });
const t2 = new WeatherTimeline(cycle, { seed: 7919 });
const s0 = t1.stateAt(0);
const s0b = t2.stateAt(0);
check('hava çizelgesi başlangıçta açık', s0.type === 'clear' && s0.until > 0, s0);
check('aynı tohumla iki çizelge aynı', JSON.stringify(s0) === JSON.stringify(s0b));
let sawRain = false;
let sawSnow = false;
let transitions = 0;
let prevType = s0.type;
let prevUntil = s0.until;
for (let ms = 1000; ms <= 20 * 60 * 1000; ms += 1000) {
  const a = t1.stateAt(ms);
  const b = t2.stateAt(ms);
  if (a.type !== b.type || a.until !== b.until || a.since !== b.since) {
    check('çizelgeler zamanda ayrışmadı', false, { ms, a, b });
    break;
  }
  if (a.type === 'rain') sawRain = true;
  if (a.type === 'snow') sawSnow = true;
  if (a.type !== prevType || a.until !== prevUntil) transitions++;
  prevType = a.type;
  prevUntil = a.until;
}
check('hava çizelgesi yağmura geçti', sawRain);
check('hava çizelgesi kara da geçti', sawSnow);
check('hava çizelgesi birden çok kez değişti', transitions >= 2, transitions);
// Yağmur ve kar birbirinin ardına değil, arada açık havayla gelir.
const t3 = new WeatherTimeline(cycle, { seed: 7919 });
const snowState = (() => {
  for (let ms = 0; ms <= 20 * 60 * 1000; ms += 1000) {
    const s = t3.stateAt(ms);
    if (s.type === 'snow') return s;
  }
  return null;
})();
check('kar durumu geçerli süre aralığında', Boolean(snowState) && snowState.until > snowState.since
  && snowState.until - snowState.since >= cycle.minSnowMs
  && snowState.until - snowState.since <= cycle.maxSnowMs, snowState);

// --- 3. Sunucu GameClock yetkili durum --------------------------------------
const GameData = require('../game/GameData.js');
const { GameClock } = require('../game/GameClock.js');

const sent = [];
const io = { emit: (event, data) => sent.push({ event, data }) };
const clock = new GameClock(io);
clock.now = () => atHour(5, 22);
const state = clock.state();
check('GameClock sunucu saati/gün/kanlı ay yayınlar',
  state.serverNow === atHour(5, 22) && state.dayLength === DAY
    && state.dayNumber === 5 && state.bloodMoon === true, state);
check('GameClock hava durumu içerir',
  Boolean(state.weather) && (state.weather.type === 'clear' || state.weather.type === 'rain'
    || state.weather.type === 'snow')
    && Number(state.weather.until) > 0, state.weather);
clock.broadcast();
check('GameClock broadcast timeState yayınlar',
  sent.length === 1 && sent[0].event === 'timeState' && sent[0].data.bloodMoon === true, sent);

// Aynı sunucu zamanında hava durumu deterministik.
const clock2 = new GameClock({ emit() {} });
clock2.now = () => atHour(5, 22);
const refTimeline = new WeatherTimeline(cycle, { seed: 7919 });
const refWeather = refTimeline.stateAt(Math.max(0, clock2.now() - (10 / 24) * DAY));
check('GameClock hava durumu paylaşılan çizelgeyle aynı',
  JSON.stringify(state.weather) === JSON.stringify(refWeather), { a: state.weather, b: refWeather });
check('GameClock weatherDefs erişilebilir', GameData.weatherDefs().rain.dropCount === 150);

// --- 4. Sunucu EnemySystem kanlı ay davranışı -------------------------------
const { EnemySystem } = require('../game/EnemySystem.js');
const enemySystem = new EnemySystem();
const players = {
  all: () => ({
    p1: { id: 'p1', x: 0, y: 0, health: 100, viewport: { width: 960, height: 540 } }
  })
};
const makeClock = (bloodMoon, timeString) => ({
  getTimeString: () => timeString,
  state: () => ({ bloodMoon })
});
const noopIo = { emit() {} };
enemySystem.update(noopIo, makeClock(true, '12:00'), players, 16, 1000, {});
const names = GameData.enemyNames().filter((name) => {
  const def = GameData.enemyDef(name);
  return !(def && def.spawn && def.spawn.ruinGuardian);
});
const spawnedAll = names.every((name) => enemySystem.countAlive(name) > 0);
check('kanlı ayda tüm doğal yaratık türleri hemen doğar', spawnedAll,
  names.map((name) => `${name}:${enemySystem.countAlive(name)}`));
check('kanlı ayda tüm zaman pencereleri etkin',
  names.every((name) => enemySystem.isWindowActive(name)));
check('kanlı ay gecesi ilerledikçe baskı artar',
  (() => {
    const early = new EnemySystem();
    const late = new EnemySystem();
    const p = { id: 'p1', x: 0, y: 0, health: 100, viewport: { width: 960, height: 540 } };
    const ps = { all: () => ({ p1: p }) };
    const earlyNow = (4) * DAY + (19.2 / 24) * DAY;
    const lateNow = (4) * DAY + (3.5 / 24) * DAY;
    early.update(noopIo, { getTimeString: () => '19:12', state: () => ({ bloodMoon: true, serverNow: earlyNow, dayLength: DAY }) }, ps, 16, earlyNow, {});
    late.update(noopIo, { getTimeString: () => '03:30', state: () => ({ bloodMoon: true, serverNow: lateNow, dayLength: DAY }) }, ps, 16, lateNow, {});
    return late.bloodMoonPressure > early.bloodMoonPressure
      && late.bloodMoonRateMult > early.bloodMoonRateMult
      && late.bloodMoonMaxAliveMult > early.bloodMoonMaxAliveMult
      && early.bloodMoonPressure >= 0 && late.bloodMoonPressure <= 1;
  })());
const brain = Array.from(enemySystem.enemies.values()).find((e) => e.name === names[0]);
const baseBrain = GameData.enemyDef(names[0]).stats;
check('kanlı ayda yaratıklar güçlenir',
  brain && brain.bloodMoon === true
    && brain.maxHealth === Math.round(baseBrain.health * 1.15)
    && brain.damage === Math.round(baseBrain.damage * 1.15),
  brain && { hp: brain.maxHealth, dmg: brain.damage, base: baseBrain });

// Kanlı ay olmayan öğlen: yalnızca gündüz penceresindeki tür etkin.
const normalSystem = new EnemySystem();
normalSystem.update(noopIo, makeClock(false, '12:00'), players, 16, 2000, {});
check('normal öğlede tüm türler etkin değil',
  !names.every((name) => normalSystem.isWindowActive(name))
    && names.some((name) => normalSystem.isWindowActive(name)),
  names.map((name) => [name, normalSystem.isWindowActive(name)]));

// --- 5. İstemci DayNightCycle kanlı ay efekti + üst şerit -------------------
global.localStorage = { getItem: () => null, setItem: () => {} };
global.Phaser = { Input: { Keyboard: { KeyCodes: { ESC: 27, E: 69, I: 73, Q: 81, SHIFT: 16, P: 80, K: 75, QUOTES: 222 } } } };
global.window = { addEventListener() {} };
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};
const { ensureGameData } = await import('../../src/core/ObjectDefs.js');
await ensureGameData();
const { DayNightCycle } = await import('../../src/world/DayNightCycle.js');

const pushes = [];
const imageStub = () => ({
  visible: true, alpha: 1,
  setOrigin() { return this; }, setScrollFactor() { return this; }, setDepth() { return this; },
  setDisplaySize() { return this; }, setVisible(v) { this.visible = v; return this; },
  setAlpha(a) { this.alpha = a; return this; }, setTexture() { return this; }
});
const dayScene = {
  scale: { width: 1280, height: 720 },
  cameras: { main: { scrollX: 0, scrollY: 0 } },
  player: { x: 0, y: 0 },
  eventBanner: { push: (data) => pushes.push(data) },
  textures: {
    exists: () => false,
    remove: () => {},
    createCanvas: () => ({
      context: {
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {}, beginPath() {}, arc() {}, fill() {},
        setTransform() {}, clearRect() {}, save() {}, restore() {}
      },
      refresh() {}
    })
  },
  add: { image: imageStub, text: () => ({ ...imageStub(), setText() { return this; }, setScale() { return this; } }) }
};
const dayNight = new DayNightCycle(dayScene);
dayNight._createBloodMoonEdge(1280, 720);
dayNight.syncTime({ serverNow: atHour(5, 22), dayLength: DAY });
dayNight._updateBloodMoon();
check('istemci kanlı ayı sunucu saatinden türetir', dayNight.bloodMoon === true
  && dayNight.bloodMoonEdge && dayNight.bloodMoonEdge.visible === true);
check('kanlı ay üst şeridi tetiklendi',
  pushes.length === 1 && pushes[0].kind === 'bloodMoon'
    && String(pushes[0].title).toUpperCase().includes('KANLI AY'), pushes);
dayNight._updateBloodMoon();
check('kanlı ay şeridi aynı gün tekrar eklenmez', pushes.length === 1);
dayNight.syncTime({ serverNow: atHour(5, 12), dayLength: DAY });
dayNight._updateBloodMoon();
check('gündüz kanlı ay efekti kapanır', dayNight.bloodMoon === false
  && dayNight.bloodMoonEdge.visible === false);

// --- 6. LocalServer (offline) aynı saat/hava/kanlı ay durumunu üretir --------
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};
const { LocalServer } = await import('../../src/network/LocalServer.js');
const local = new LocalServer({ playerName: 'Test', player: null });
local._localNowMs = () => atHour(5, 22);
const localState = local._timeState();
check('LocalServer kanlı ay durumunu aynı kuralla hesaplar',
  localState.bloodMoon === true && localState.dayNumber === 5, localState);
check('LocalServer hava durumu GameClock ile aynı',
  JSON.stringify(localState.weather) === JSON.stringify(state.weather),
  { local: localState.weather, server: state.weather });
const localEvents = [];
local.on('timeState', (data) => localEvents.push(data));
local._lastTimeStateKey = null;
local.tick(16);
check('LocalServer timeState değişimini yayınlar', localEvents.length === 1
  && localEvents[0].bloodMoon === true && Boolean(localEvents[0].weather), localEvents);

console.log(failed === 0 ? 'Kanlı ay / saat / hava testi geçti' : `Kanlı ay testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
