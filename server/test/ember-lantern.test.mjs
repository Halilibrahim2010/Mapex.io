// Kor Feneri testleri: tanım/görsel/ışık, tarif + başarım + dükkan, envanter
// ipucu (ışık ve hasar aurası), sunucu ve çevrimdışı yerleştirme.
// Sunucu gerektirmez: node test/ember-lantern.test.mjs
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

const { ensureGameData, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { InventoryView } = await import(new URL('../../src/ui/InventoryView.js', import.meta.url).href);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameWorld } = require('../game/GameWorld.js');

// --- 1. Tanım, görsel, tarif, başarım, dükkan, yardım -----------------------
{
  const def = GameData.def('ember_lantern');
  check('Kor Feneri tanımlı ve görseli diskte',
    Boolean(def && def.name === 'Kor Feneri' && def.placeable
      && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))), def);
  check('Kor Feneri geniş ve güçlü ışık yayar (260px, %95)',
    Boolean(def && def.light && def.light.radius === 260 && def.light.strength >= 0.9),
    def && def.light);
  check('Kor Feneri diğer ışıklardan (meşale/kamp ateşi) daha geniştir',
    def.light.radius > GameData.def('torch').light.radius
      && def.light.radius > GameData.def('campfire').light.radius);

  const recipe = CraftingData.getRecipe('ember_lantern');
  check('Kor Feneri tarifi 1 Kor Parçası + 2 Taş + 1 Çubuk ister',
    Boolean(recipe && recipe.output.itemId === 'ember_lantern'
      && recipe.inputs.some((i) => i.itemId === 'ember_shard' && i.count === 1)
      && recipe.inputs.some((i) => i.itemId === 'stone' && i.count === 2)
      && recipe.inputs.some((i) => i.itemId === 'stick' && i.count === 1)), recipe);

  const achDef = (GameData.achievementsDefs().achievements || [])
    .find((ach) => ach.id === 'lamp_lighter');
  check('Fenerci başarımı Kor Feneri üretimine bağlı',
    Boolean(achDef && achDef.trigger === 'craft_item' && achDef.itemId === 'ember_lantern'
      && achDef.gold > 0 && achDef.name === 'Fenerci'), achDef);
  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, defn) => unlocked.push(defn.id);
  ach.register('p1', { now: () => Date.now() });
  ach.recordCraft('p1', 'ember_totem');
  check('Kor Totemi üretimi Fenerci başarımını açmaz', !unlocked.includes('lamp_lighter'));
  ach.recordCraft('p1', 'ember_lantern');
  check('Kor Feneri üretimi Fenerci başarımını açar', unlocked.includes('lamp_lighter'));

  check('Kor Feneri dükkanda alınır/satılır',
    (GameData.shopDefs() || []).some((e) => e.itemId === 'ember_lantern' && e.price > 0)
      && (GameData.shopSellDefs() || []).some((e) => e.itemId === 'ember_lantern' && e.price > 0));
  const help = sharedFiles['gameplay.json'].help.sections.flatMap((s) => s.lines).join('\n');
  check('yardım metni Kor Feneri ışığını ve tarifini anlatır',
    help.includes('Kor Feneri') && help.includes('260px') && help.includes('Kor Parçası'));
}

// --- 2. Envanter ipucu: ışık ve hasar aurası --------------------------------
{
  const view = Object.create(InventoryView.prototype);
  const lampTip = view.describeOf('ember_lantern');
  check('envanter ipucu Kor Feneri ışık yarıçapını gösterir',
    lampTip.includes('ışık yarıçapı 260px') && lampTip.includes('F ile yerleştir'), lampTip);
  const totemTip = view.describeOf('ember_totem');
  check('envanter ipucu Kor Totemi hasar aurasını gösterir',
    totemTip.includes('saniyede 10 hasar') && totemTip.includes('190px'), totemTip);
  const torchTip = view.describeOf('torch');
  check('envanter ipucu meşale ışığını gösterir', torchTip.includes('ışık yarıçapı 130px'), torchTip);
}

// --- 3. Sunucu ve çevrimdışı yerleştirme -------------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  inv.slots[0] = { itemId: 'ember_lantern', count: 2 };
  const result = store.placeItem('s1', 'ember_lantern', 12, 34);
  check('sunucuda Kor Feneri envanterden düşüp dünyaya eklenir',
    Boolean(result && result.placed && result.placed.itemId === 'ember_lantern'
      && result.placed.ownerId === 's1'
      && world.placed.length === 1 && inv.slots[0].count === 1),
    { result, slots: inv.slots, placed: world.placed });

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
  const placedEvents = [];
  local.on('objectPlaced', (p) => placedEvents.push(p));
  local.inventory[0] = { itemId: 'ember_lantern', count: 1 };
  local._place({ itemId: 'ember_lantern', x: 24, y: 10 });
  check('çevrimdışı Kor Feneri yerleştirilir ve sahibi yerel oyuncudur',
    local.placed.length === 1 && local.placed[0].itemId === 'ember_lantern'
      && local.placed[0].ownerId === 'local' && placedEvents.length === 1
      && !local.inventory.some((slot) => slot && slot.itemId === 'ember_lantern'),
    { placed: local.placed, events: placedEvents });
}

console.log(failed === 0 ? '\nKor Feneri testi geçti' : `\nKor Feneri testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
