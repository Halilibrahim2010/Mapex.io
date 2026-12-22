// Efsanevi Altın Sazan: nadir av havuzu, başarım, ses/etiket verisi, çevrimdışı
// yakalama akışı ve tüketim etkisi testleri.
// Sunucu gerektirmez: node test/golden-fish.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, 'shared', name), 'utf8'));
const objectSource = readJson('world.json');
const gameplaySource = readJson('gameplay.json');
const economySource = readJson('economy.json');
const sharedFiles = {
  'world.json': objectSource,
  'gameplay.json': gameplaySource,
  'economy.json': economySource,
  'wildlife.json': readJson('wildlife.json'),
  'creatures.json': readJson('creatures.json')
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
const GameData = require('../game/GameData.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

// --- 1. Tanım, ikon, dükkan, etkinlik ---------------------------------------
{
  const def = GameData.def('golden_fish');
  check('Altın Sazan tüketilebilir nadir balık olarak tanımlı',
    Boolean(def && def.name === 'Altın Sazan' && def.consume
      && def.consume.health === 50 && def.consume.energy === 40
      && def.consume.speedBoost && def.consume.speedBoost.multiplier > 1
      && def.consume.speedBoost.durationMs > 0),
    def && def.consume);
  check('Altın Sazan ikonu mevcut',
    Boolean(def && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))));
  const sell = (GameData.shopSellDefs() || []).find((entry) => entry.itemId === 'golden_fish');
  check('Altın Sazan dükkanda yüksek fiyata satılır', Boolean(sell && sell.price === 110), sell);
  check('Altın Sazan dükkanda satın alınamaz',
    !(GameData.shopDefs() || []).some((entry) => entry.itemId === 'golden_fish'));
  const event = (gameplaySource.events || {}).goldenFish;
  check('Altın Sazan için özel yakalama bildirimi var',
    Boolean(event && event.title && String(event.text || '').includes('{item}')));
}

// --- 2. Balık havuzu ve başarım ---------------------------------------------
{
  const fishing = gameplaySource.fishing;
  const entry = fishing.pool.find((item) => item.itemId === 'golden_fish');
  check('Altın Sazan havuzda nadir ve düşük ağırlıklı',
    Boolean(entry && entry.rare === true && entry.weight > 0 && entry.weight <= 5),
    entry);
  check('Altın Sazan nadir öğe listesinde', fishing.rareItems.includes('golden_fish'));

  const ach = (economySource.achievements || []).find((item) => item.id === 'golden_angler');
  check('Altın Balıkçı başarımı tanımlı',
    Boolean(ach && ach.trigger === 'fish_catch' && ach.itemId === 'golden_fish' && ach.gold === 140),
    ach);

  const system = new AchievementSystem();
  const unlocked = [];
  system.onUnlock = (socketId, def) => unlocked.push({ socketId, id: def.id });
  system.register('p1', { now: () => Date.now() });
  system.recordFish('p1', 'rare_fish', 'clear');
  check('Şanslı Balık Altın Balıkçı başarımını açmaz',
    !unlocked.some((entry) => entry.id === 'golden_angler'));
  system.recordFish('p1', 'golden_fish', 'clear');
  check('Altın Sazan yakalanınca Altın Balıkçı açılır',
    unlocked.some((entry) => entry.id === 'golden_angler'), unlocked);
}

// --- 3. Sunucu tarafı (InventoryStore) seçimi ------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  inv.slots[0] = { itemId: 'fishing_rod', count: 1 };
  const defs = GameData.fishingDefs();
  // Toplam ağırlık (rareMultiplier=1): 66+18+3+10+6 = 103.
  // 0.83 * 103 = 87.55 -> 66 sonrası 19.49, 18 sonrası 1.49, 3 sonrası -1.51.
  const originalRandom = Math.random;
  Math.random = () => 0.83;
  let caught = null;
  try {
    caught = store.fish('s1', defs, { rareMultiplier: 1 });
  } finally {
    Math.random = originalRandom;
  }
  check('uygun zar atışında Altın Sazan seçilir',
    Boolean(caught && caught.itemId === 'golden_fish' && caught.count === 1),
    caught);
  check('Altın Sazan envantere eklenir',
    inv.slots.some((slot) => slot && slot.itemId === 'golden_fish' && slot.count === 1));
}

// --- 4. Çevrimdışı (LocalServer) yakalama + etkinlik ------------------------
{
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100, xp: 0, energy: 100, maxEnergy: 100 },
    terrain: { isWaterAt: () => false },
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
  local._timeState = () => ({ weather: { type: 'clear' } });
  local.inventory[0] = { itemId: 'fishing_rod', count: 1 };
  const originalRandom = Math.random;
  Math.random = () => 0.83;
  try {
    local._fish();
  } finally {
    Math.random = originalRandom;
  }
  const caughtEvent = fired.find((entry) => entry.event === 'fishCaught');
  check('çevrimdışı modda Altın Sazan yakalanır ve adıyla bildirilir',
    Boolean(caughtEvent && caughtEvent.payload.itemId === 'golden_fish'
      && caughtEvent.payload.name === 'Altın Sazan'),
    caughtEvent && caughtEvent.payload);
  check('çevrimdışı Altın Balıkçı başarımı açılır', local.achievements.has('golden_angler'));
  check('çevrimdışı yakalama XP verir', scene.session.xp > 0, scene.session.xp);
  check('çevrimdışı Altın Sazan envanterde',
    local.inventory.some((slot) => slot && slot.itemId === 'golden_fish'));
}

// --- 5. İstemci tarafı: bildirim başlığı ve ipucu metni ---------------------
{
  const mainScene = fs.readFileSync(path.join(root, 'src', 'scenes', 'MainScene.js'), 'utf8');
  check('MainScene Altın Sazan için özel bildirim şablonunu seçer',
    mainScene.includes("data.itemId === 'golden_fish' && defs.goldenFish"));
  const sound = fs.readFileSync(path.join(root, 'src', 'core', 'SoundFX.js'), 'utf8');
  check('SoundFX efsanevi av için ayrı fanfar içerir',
    sound.includes('rareFishCatch()'));
  const net = fs.readFileSync(path.join(root, 'src', 'network', 'NetworkManager.js'), 'utf8');
  check('NetworkManager Altın Sazan için özel sesi çağırır',
    net.includes('rareFishCatch') && net.includes('golden_fish'));
}

console.log(failed === 0 ? '\nAltın Sazan testi geçti' : `\nAltın Sazan testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
