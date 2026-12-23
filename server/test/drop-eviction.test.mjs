// Yerdeki eşya sınırı (MAX_DROPS) testi: sınır aşılınca en eski eşya
// dünyadan düşer, sunucu ve çevrimdışı motor bunu dropRemoved ile bildirir
// (istemcide hayalet eşya kalmaz). Sunucu gerektirmez.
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
const fetchStub = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => body };
};
globalThis.fetch = fetchStub;
global.fetch = fetchStub;

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const SharedRules = await import(new URL('../../src/core/SharedRules.js', import.meta.url).href);
const Rules = require('../../shared/worldRules.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameWorld } = require('../game/GameWorld.js');

// --- 1. Paylaşılan sınır ----------------------------------------------------
check('MAX_DROPS ortak kuralda 200 olarak tanımlı',
  Rules.MAX_DROPS === 200 && SharedRules.MAX_DROPS === 200,
  { server: Rules.MAX_DROPS, client: SharedRules.MAX_DROPS });

// --- 2. Sunucu envanter deposu: taşan kayıtlar takip edilir ------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  world.drops = Array.from({ length: Rules.MAX_DROPS }, (_, i) => ({
    id: `old${i}`, itemId: 'stone', x: i, y: 0, at: 1
  }));
  const added = store._pushDrop('wood', 5, 6);
  check('sınır aşılmadan önce düşen eşya dünyaya eklenir',
    Boolean(added && added.id) && world.drops.length === Rules.MAX_DROPS
      && world.drops[world.drops.length - 1].id === added.id,
    world.drops.length);
  check('sınır aşılınca en eski eşya dünyadan düşer',
    world.drops[0].id === 'old1',
    world.drops[0]);
  const evicted = store.takeEvictedDropIds();
  check('dünyadan düşen kimlik dropRemoved için döndürülür',
    evicted.length === 1 && evicted[0] === 'old0', evicted);
  check('kimlikler bir kez döndürülür (kuyruk temizlenir)',
    store.takeEvictedDropIds().length === 0);

  const drops = store.dropLoot(0, 0, [{ itemId: 'wood', count: 3 }]);
  const evicted2 = store.takeEvictedDropIds();
  check('toplu ganimet düşüşünde taşan tüm eski kayıtlar bildirilir',
    drops.length === 3 && evicted2.length === 3
      && evicted2.join(',') === 'old1,old2,old3'
      && world.drops.length === Rules.MAX_DROPS,
    { evicted2, length: world.drops.length });
}

// --- 3. Sunucu yayını: dropsSpawned + dropRemoved birlikte -------------------
{
  const src = fs.readFileSync(path.join(root, 'server/game/SocketHandlers.js'), 'utf8');
  check('sunucu tüm düşüşleri broadcastDrops üzerinden yayınlar',
    src.includes('function broadcastDrops(drops)')
      && src.includes('store.takeEvictedDropIds()')
      && src.includes("io.emit('dropRemoved', { id })")
      && src.includes("io.emit('dropsSpawned', { drops })")
      && (src.match(/io\.emit\('dropsSpawned'/g) || []).length === 1,
    (src.match(/io\.emit\('dropsSpawned'/g) || []).length);
}

// --- 4. Çevrimdışı LocalServer: sınır ve olaylar ----------------------------
{
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
      setHealth(v, m) { this.health = Math.min(m || 100, v); }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  const spawned = [];
  const removed = [];
  local.on('dropsSpawned', (p) => spawned.push(p));
  local.on('dropRemoved', (p) => removed.push(p));
  local.drops = Array.from({ length: SharedRules.MAX_DROPS }, (_, i) => ({
    id: `old${i}`, itemId: 'stone', x: i, y: 0, at: 1
  }));
  local._pushDrops([
    { id: 'new1', itemId: 'wood', x: 0, y: 0, at: 2 },
    { id: 'new2', itemId: 'wood', x: 0, y: 0, at: 2 }
  ]);
  check('çevrimdışı sınır aşılınca eski kayıtlar diziden düşer',
    local.drops.length === SharedRules.MAX_DROPS
      && local.drops[0].id === 'old2'
      && local.drops[local.drops.length - 1].id === 'new2',
    { first: local.drops[0], last: local.drops[local.drops.length - 1] });
  check('çevrimdışı yeni eşyalar ve düşen eskiler ayrı ayrı bildirilir',
    spawned.length === 1 && spawned[0].drops.length === 2
      && removed.map((e) => e.id).join(',') === 'old0,old1',
    { spawned, removed });
  const before = spawned.length;
  local._pushDrops([]);
  check('boş düşüş listesi olay yayınlamaz', spawned.length === before);
}

console.log(failed === 0 ? '\nEşya sınırı testi geçti' : `\nEşya sınırı testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
