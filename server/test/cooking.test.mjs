// Kamp ateşi istasyonlu yemek tarifleri testleri: JSON tanımları, paylaşılan
// istasyon yakınlığı kuralı, çevrimdışı (LocalServer) üretim + hata geri
// bildirimi ve istemci CraftingView istasyon kontrolü.
// Sunucu gerektirmez: node test/cooking.test.mjs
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
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(gameplaySource.crafting);
const { CraftingView } = await import(new URL('../../src/ui/CraftingView.js', import.meta.url).href);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const Rules = require('../../shared/worldRules.js');

// --- 1. Tanımlar, tarifler, dükkan ------------------------------------------
{
  const ids = ['fish_soup', 'camp_feast'];
  for (const id of ids) {
    const def = GameData.def(id);
    check(`${id} tüketilebilir yemek olarak tanımlı`,
      Boolean(def && def.consume && def.consume.health > 45 && def.consume.energy > 30
        && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))),
      def && def.consume);
    const recipe = CraftingData.getRecipe(id);
    check(`${id} tarifi kamp ateşi istasyonu ister`,
      Boolean(recipe && recipe.station === 'campfire'
        && recipe.inputs.length >= 3 && recipe.output.itemId === id),
      recipe);
  }
  check('kamp yemekleri dükkanda alınır/satılır',
    GameData.shopDefs().some((e) => e.itemId === 'fish_soup')
      && GameData.shopDefs().some((e) => e.itemId === 'camp_feast')
      && GameData.shopSellDefs().some((e) => e.itemId === 'fish_soup')
      && GameData.shopSellDefs().some((e) => e.itemId === 'camp_feast'));
  check('mevcut tarifler istasyon şartı taşımaz (geriye uyumlu)',
    !CraftingData.getRecipe('hearty_stew').station
      && !CraftingData.getRecipe('cooked_meat').station);
}

// --- 2. Paylaşılan istasyon yakınlığı kuralı --------------------------------
{
  const recipe = CraftingData.getRecipe('fish_soup');
  const campfire = { itemId: 'campfire', x: 100, y: 0 };
  check('istasyon menzil dışında reddedilir',
    Rules.craftingStationNearby(recipe, [campfire], 100 + Rules.CRAFT_STATION_RANGE + 20, 0) === false);
  check('istasyon menzil içinde kabul edilir',
    Rules.craftingStationNearby(recipe, [campfire], 100, 0) === true
      && Rules.craftingStationNearby(recipe, [campfire], 100 + Rules.CRAFT_STATION_RANGE - 2, 0) === true);
  check('farklı yerleştirilmiş nesne istasyon sayılmaz',
    Rules.craftingStationNearby(recipe, [{ itemId: 'tent', x: 100, y: 0 }], 100, 0) === false);
  check('istasyon şartı olmayan tarif her yerde geçerli',
    Rules.craftingStationNearby({ id: 'x', inputs: [] }, [], 9999, 9999) === true);
}

// --- 3. Çevrimdışı (LocalServer) üretim ve hata geri bildirimi --------------
{
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100, xp: 0 },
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
  local.inventory[0] = { itemId: 'fish', count: 2 };
  local.inventory[1] = { itemId: 'berry', count: 1 };
  local.inventory[2] = { itemId: 'stick', count: 1 };
  const slots = [
    { itemId: 'fish', count: 2 },
    { itemId: 'berry', count: 1 },
    { itemId: 'stick', count: 1 },
    null
  ];
  local._craft({ recipeId: 'fish_soup', slots });
  const failedStation = fired.find((entry) => entry.event === 'craftFailed');
  check('kamp ateşi yokken çevrimdışı üretim reddedilir ve neden bildirilir',
    Boolean(failedStation && failedStation.payload.reason === 'station'
      && failedStation.payload.station === 'campfire')
      && local.inventory[0].count === 2,
    failedStation && failedStation.payload);
  check('reddedilen üretimde malzeme harcanmaz',
    local.inventory[0].count === 2 && local.inventory[1].count === 1 && local.inventory[2].count === 1);

  local.placed.push({ id: 'pl1', itemId: 'campfire', x: 120, y: 0 });
  fired.length = 0;
  local._craft({ recipeId: 'fish_soup', slots });
  const soup = local.inventory.find((slot) => slot && slot.itemId === 'fish_soup');
  const fishLeft = local.inventory.reduce((n, slot) => n + (slot && slot.itemId === 'fish' ? slot.count : 0), 0);
  check('kamp ateşi yanında Balık Çorbası üretilir',
    Boolean(soup) && soup.count === 1 && fishLeft === 0,
    { soup, fishLeft });
  check('başarılı üretimde craftFailed yayınlanmaz',
    !fired.some((entry) => entry.event === 'craftFailed'));

  // Uzaklaşınca tekrar reddedilir (sunucu/çevrimdışı aynı kural).
  scene.player.x = 1000;
  fired.length = 0;
  local.inventory[0] = { itemId: 'fish', count: 2 };
  local.inventory[1] = { itemId: 'berry', count: 1 };
  local.inventory[2] = { itemId: 'stick', count: 1 };
  local._craft({ recipeId: 'fish_soup', slots });
  check('kamp ateşinden uzaklaşınca üretim yine reddedilir',
    fired.some((entry) => entry.event === 'craftFailed' && entry.payload.reason === 'station')
      && local.inventory[0].count === 2);
}

// --- 4. İstemci CraftingView istasyon kontrolü + hata mesajı ----------------
{
  const stub = { iconOf: () => null, labelOf: (id) => (id === 'campfire' ? 'Kamp Ateşi' : id), _fitIcon() {} };
  const recipe = CraftingData.getRecipe('fish_soup');
  const fishSoup = GameData.def('fish_soup');
  const records = new Map();
  const scene = {
    player: { x: 0, y: 0 },
    placed: { records },
    inventory: {
      count(itemId) { return itemId === 'fish' ? 2 : itemId === 'berry' ? 1 : itemId === 'stick' ? 1 : 0; }
    }
  };
  const view = new CraftingView(scene, stub);
  check('istemci kamp ateşi yokken tarifi istasyon eksik sayar',
    view._stationAvailable(recipe) === false && view._canCraft(recipe) === false);
  check('istemci tarif listesinde istasyon şartı görünür etiketlenir',
    view._itemLabel('campfire') === 'Kamp Ateşi');
  records.set('pl1', { itemId: 'campfire', x: 90, y: 0, def: { id: 'campfire' } });
  check('istemci yakındaki kamp ateşini görünce tarifi hazır sayar',
    view._stationAvailable(recipe) === true && view._canCraft(recipe) === true);
  records.set('pl1', { itemId: 'campfire', x: 900, y: 0, def: { id: 'campfire' } });
  check('istemci uzaktaki kamp ateşini saymaz', view._stationAvailable(recipe) === false);

  let info = '';
  view.infoText = { setText(text) { info = String(text || ''); } };
  view.open = true;
  view.slots = [
    { itemId: 'fish', count: 2 },
    { itemId: 'berry', count: 1 },
    { itemId: 'stick', count: 1 },
    null
  ];
  let crafted = 0;
  view.onCraft = () => { crafted += 1; };
  view.tryCraft();
  check('kamp ateşinden uzakta Üret tıklanınca istek gönderilmez ve uyarı çıkar',
    crafted === 0 && info.includes('Kamp Ateşi') && info.includes('yakınında'),
    { crafted, info });
  view.onCraftFailed({ reason: 'station', station: 'campfire' });
  check('sunucudan gelen istasyon reddi panelde Türkçe gösterilir',
    info.includes('Kamp Ateşi') && info.includes('yakınında'), info);
  records.set('pl1', { itemId: 'campfire', x: 90, y: 0, def: { id: 'campfire' } });
  view.tryCraft();
  check('kamp ateşi yakınında Üret tıklanınca istek gönderilir', crafted === 1, crafted);
  check('kamp yemeği tüketim değerleri güçlü', fishSoup.consume.health === 58 && fishSoup.consume.energy === 42);

  // İstasyon adıyla arama: "kamp" yazınca kamp yemekleri listelenir.
  view.recipeList = gameplaySource.crafting.recipes;
  view.searchText = 'kamp ateşi';
  const matches = view._filteredRecipes();
  check('tarif araması istasyon adıyla kamp yemeklerini bulur',
    matches.some((entry) => entry.id === 'fish_soup')
      && matches.some((entry) => entry.id === 'camp_feast')
      && !matches.some((entry) => entry.id === 'wood_spear'),
    matches.map((entry) => entry.id));
}

// --- 5. Envanter ipucu istasyon şartını gösterir ---------------------------
{
  const { InventoryView } = await import(new URL('../../src/ui/InventoryView.js', import.meta.url).href);
  const proto = InventoryView.prototype;
  const fake = { _craftStationOf: proto._craftStationOf };
  const soupDesc = proto.describeOf.call(fake, 'fish_soup');
  const feastDesc = proto.describeOf.call(fake, 'camp_feast');
  const rodDesc = proto.describeOf.call(fake, 'fishing_rod');
  check('kamp yemeği ipucu Kamp Ateşi yakınında üretildiğini söyler',
    soupDesc.includes('Kamp Ateşi yakınında üretilir') && feastDesc.includes('Kamp Ateşi yakınında üretilir'),
    { soupDesc, feastDesc });
  check('istasyonsuz eşya ipucunda istasyon şartı görünmez',
    !rodDesc.includes('yakınında üretilir'), rodDesc);
}

console.log(failed === 0 ? '\nKamp yemekleri testi geçti' : `\nKamp yemekleri testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
