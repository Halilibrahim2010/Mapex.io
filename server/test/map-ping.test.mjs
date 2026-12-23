// Harita işaretçisi (ping) testleri: JSON tanımı, çevrimdışı LocalServer
// doğrulaması (menzil/bekleme/ölü), istemci orta fare bağlantısı ve mini
// haritada işaretçi çizimi.
// Sunucu gerektirmez: node test/map-ping.test.mjs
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
const fetchStub = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => body };
};
globalThis.fetch = fetchStub;
global.fetch = fetchStub;

const { ensureGameData, getPingDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const { Minimap } = await import(new URL('../../src/ui/Minimap.js', import.meta.url).href);

// --- 1. JSON tanımı ve istemci/sunucu bağlantısı ----------------------------
{
  const cfg = getPingDefs();
  const raw = sharedFiles['gameplay.json'].ping || {};
  check('ping tanımı gameplay.json içinde etkin ve sayısal alanlar geçerli',
    raw.enabled === true && cfg.enabled === true && cfg.range === 1200
      && cfg.cooldownMs === 800 && cfg.durationMs === 4500 && cfg.color === 0xffe066,
    { raw, cfg });

  const sceneSrc = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('MainScene orta fareyle ping gönderir ve gelen işaretçiyi işler',
    sceneSrc.includes('sendPing(x, y)')
      && /pointer\.button === 1[\s\S]*?_sendMapPing\(/.test(sceneSrc)
      && sceneSrc.includes('onMapPing(data)')
      && sceneSrc.includes('this.mapPingGraphics')
      && sceneSrc.includes('_updateMapPings()'));
  check('MainScene orta tıklamanın tarayıcı kaydırmasını engeller ve temizler',
    sceneSrc.includes('_installMiddleClickGuard()')
      && sceneSrc.includes("window.addEventListener('mousedown', this._domBlockMiddle")
      && sceneSrc.includes("window.removeEventListener('mousedown', this._domBlockMiddle")
      && sceneSrc.includes("this.events.once('shutdown'"));
  const netSrc = fs.readFileSync(path.join(root, 'src/network/NetworkManager.js'), 'utf8');
  check('NetworkManager ping isteğini yollar ve mapPing olayını sahneye iletir',
    netSrc.includes('sendPing(x, y)')
      && netSrc.includes("this.emit(\"mapPingRequest\", { x, y })")
      && netSrc.includes('this.on("mapPing"')
      && netSrc.includes('this.scene.onMapPing(data)'));
  const serverSrc = fs.readFileSync(path.join(root, 'server/game/SocketHandlers.js'), 'utf8');
  check('sunucu ping isteğinde ölü oyuncuyu, menzili ve bekleme süresini denetler',
    serverSrc.includes("socket.on('mapPingRequest'")
      && serverSrc.includes('deadPlayers.has(socket.id)')
      && serverSrc.includes('if (dist > range) return;')
      && serverSrc.includes('lastPingAt.get(socket.id)')
      && serverSrc.includes('name: player.name'));
  check('yardım metninde orta fare ping kısayolu Türkçe anlatılır',
    fs.readFileSync(path.join(root, 'shared/gameplay.json'), 'utf8').includes('Orta fare tuşu: haritada işaretçi bırak'));
}

// --- 2. Çevrimdışı LocalServer davranışı ------------------------------------
{
  const fired = [];
  const scene = {
    playerName: 'Ali',
    player: { x: 100, y: 100, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local.on('mapPing', (payload) => fired.push(payload));

  local.emit('mapPingRequest', { x: 300, y: 250, name: 'SahteAdmin' });
  const first = fired[0];
  check('geçerli ping mapPing olayı yayınlar ve gönderenin sunucu adını taşır',
    fired.length === 1 && first && first.name === 'Ali'
      && first.x === 300 && first.y === 250 && first.id === 'local'
      && first.durationMs === 4500 && first.color === 0xffe066,
    first);
  check('istemcinin gönderdiği sahte isim yok sayılır', first && first.name !== 'SahteAdmin');

  local.emit('mapPingRequest', { x: 310, y: 260 });
  check('bekleme süresi dolmadan ikinci ping yok sayılır', fired.length === 1, fired.length);

  local._lastPingAt = Date.now() - 2000;
  local.emit('mapPingRequest', { x: 100 + 1201, y: 100 });
  check('menzil dışındaki ping yok sayılır', fired.length === 1, fired.length);

  local._lastPingAt = Date.now() - 2000;
  local.emit('mapPingRequest', { x: 100 + 1200, y: 100 });
  check('tam menzil sınırındaki ping kabul edilir', fired.length === 2, fired.length);

  local._lastPingAt = Date.now() - 2000;
  local.emit('mapPingRequest', { x: Number.NaN, y: 100 });
  check('sayısal olmayan koordinat yok sayılır', fired.length === 2, fired.length);

  local._lastPingAt = Date.now() - 2000;
  local.dead = true;
  local.emit('mapPingRequest', { x: 200, y: 200 });
  check('ölü oyuncu ping bırakamaz', fired.length === 2, fired.length);
}

// --- 3. Mini haritada ping çizimi -------------------------------------------
{
  const calls = [];
  const g = {
    clear() { calls.length = 0; },
    fillStyle(color, alpha) { calls.push({ op: 'fillStyle', color, alpha }); },
    lineStyle(width, color, alpha) { calls.push({ op: 'lineStyle', width, color, alpha }); },
    fillCircle(x, y, r) { calls.push({ op: 'fillCircle', x, y, r }); },
    strokeCircle(x, y, r) { calls.push({ op: 'strokeCircle', x, y, r }); },
    fillTriangle(...args) { calls.push({ op: 'fillTriangle', args }); }
  };
  const scene = {
    TILE_SIZE: 32,
    player: { x: 0, y: 0 },
    drops: { records: new Map() },
    placed: { records: new Map() },
    animals: { animals: new Map() },
    enemySystem: { enemies: new Map() },
    network: null,
    mapPings: [
      { x: 80, y: 0, expiresAt: Date.now() + 3000, color: 0x66e0ff },
      { x: -80, y: 0, expiresAt: Date.now() - 1, color: 0xff0000 }
    ]
  };
  const map = new Minimap(scene);
  map.x = 1000;
  map.y = 45;
  map.overlay = g;
  map.visible = true;
  map._drawOverlay();
  const filled = calls.filter((c) => c.op === 'fillTriangle');
  const colors = calls.filter((c) => c.op === 'fillStyle').map((c) => c.color);
  check('süresi dolmamış ping baklava şekliyle ve kendi rengiyle çizilir',
    filled.length === 3 && colors.includes(0x66e0ff), { filled: filled.length, colors });
  check('süresi dolmuş ping çizilmez', !colors.includes(0xff0000), colors);
}

console.log(failed === 0 ? '\nHarita işaretçisi testi geçti' : `\nHarita işaretçisi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
