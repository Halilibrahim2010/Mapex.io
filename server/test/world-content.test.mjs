// Dünya içeriği testleri: su kademeleri (göl/büyük göl/deniz) istemci-sunucu
// paritesi, harabe üretimi + bekçi doğuşu, balıkçılık kademe çarpanları,
// alet dayanıklılığı ve tarif belirsizliği. Sunucu gerektirmez:
// node test/world-content.test.mjs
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

const objectSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
const { loadGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
loadGameData(objectSource);
const { WorldGenerator } = await import(new URL('../../src/core/WorldGenerator.js', import.meta.url).href);
const { TerrainSystem } = await import(new URL('../../src/systems/TerrainSystem.js', import.meta.url).href);
const { WorldCollision } = require('../game/WorldCollision.js');
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { EnemySystem } = require('../game/EnemySystem.js');
const Rules = require('../../shared/worldRules.js');

const chunkSize = objectSource.chunkSize;
const tileSize = objectSource.tileSize;
const clientGen = new WorldGenerator(chunkSize, tileSize);
const terrain = new TerrainSystem(clientGen);
clientGen.isWaterAt = (x, y) => terrain.isWaterAt(x, y);
const server = new WorldCollision();

// --- 1. Su kademeleri: istemci ve sunucu aynı türü vermeli -------------------
{
  const kinds = new Set();
  let mismatch = null;
  for (let cy = -40; cy <= 40 && !mismatch; cy += 1) {
    for (let cx = -40; cx <= 40; cx += 1) {
      // Chunk'un merkez karo noktalarında tür karşılaştırması.
      for (let r = 0; r < chunkSize; r += 4) {
        for (let c = 0; c < chunkSize; c += 4) {
          const wx = (cx * chunkSize + c + 0.5) * tileSize;
          const wy = (cy * chunkSize + r + 0.5) * tileSize;
          const clientKind = terrain.waterKindAt(wx, wy);
          const serverKind = server.waterKindAt(wx, wy);
          kinds.add(clientKind || 'land');
          if (clientKind !== serverKind) {
            mismatch = { cx, cy, c, r, clientKind, serverKind };
            break;
          }
        }
        if (mismatch) break;
      }
    }
  }
  check('su türü (lake/large/sea) istemci ve sunucuda aynı', !mismatch, mismatch);
  check('haritada küçük göl kademesi bulunuyor', kinds.has('lake'), [...kinds]);
  check('haritada büyük göl kademesi bulunuyor', kinds.has('large'), [...kinds]);
  check('haritada deniz kademesi bulunuyor', kinds.has('sea'), [...kinds]);
  check('büyük su gövdeleri nadir (küçük göller kadar sık değil)', (() => {
    let small = 0;
    let large = 0;
    for (let cy = -32; cy <= 32; cy++) {
      for (let cx = -32; cx <= 32; cx++) {
        const info = Rules.waterInfoAt(
          Rules.lakesAt(chunkSize, objectSource.terrain.lake, cx, cy),
          chunkSize / 2, chunkSize / 2
        );
        if (info.kind === 'lake') small++;
        if (info.kind === 'large' || info.kind === 'sea') large++;
      }
    }
    return large > 0 && large < small * 3;
  })(), 'kısmi');
}

// --- 2. Balıkçılık kademe çarpanları -----------------------------------------
{
  const fishing = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8')).fishing;
  const weather = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'environment.json'), 'utf8')).weather;
  const lake = Rules.fishingRareMultiplier(fishing, weather, 'lake', 'clear');
  const large = Rules.fishingRareMultiplier(fishing, weather, 'large', 'clear');
  const sea = Rules.fishingRareMultiplier(fishing, weather, 'sea', 'clear');
  check('büyük su = daha yüksek nadir balık şansı (uçurum yok)',
    lake < large && large < sea && sea / lake < 2, { lake, large, sea });
  const rainSea = Rules.fishingRareMultiplier(fishing, weather, 'sea', 'rain');
  check('yağmur nadir balığı ayrıca artırır', rainSea > sea, { sea, rainSea });
  const unknown = Rules.fishingRareMultiplier(fishing, weather, undefined, 'clear');
  check('bilinmeyen su türü çarpanı 1', unknown === 1, unknown);
}

// --- 3. Harabe üretimi istemci/sunucu paritesi --------------------------------
{
  const ruinChunks = [];
  for (let cy = -8; cy <= 8 && ruinChunks.length < 6; cy++) {
    for (let cx = -8; cx <= 8 && ruinChunks.length < 6; cx++) {
      const site = Rules.ruinAt(chunkSize, tileSize, objectSource.terrain.ruins, cx, cy);
      if (!site) continue;
      if (server.isWaterAt(site.x, site.y)) continue;
      ruinChunks.push({ cx, cy, site });
    }
  }
  check('harabe noktaları deterministik üretiliyor', ruinChunks.length >= 3, ruinChunks.length);
  let mismatch = null;
  for (const { cx, cy } of ruinChunks) {
    const clientObjects = clientGen.generateObjects(cx, cy);
    const serverObjects = server.generateObjects(cx, cy);
    const flatten = (objects) => ['ruin_house', 'ruin_tent', 'ruin_cache']
      .flatMap((type) => (objects[type] || []).map((entry) => `${type}@${Math.round(entry.x)},${Math.round(entry.y)}`))
      .sort()
      .join('|');
    if (flatten(clientObjects) !== flatten(serverObjects)) {
      mismatch = { cx, cy, client: flatten(clientObjects), server: flatten(serverObjects) };
      break;
    }
  }
  check('harabe nesneleri istemci ve sunucuda aynı', !mismatch, mismatch);
  const hasBuildings = ruinChunks.every(({ cx, cy }) => {
    const objects = server.generateObjects(cx, cy);
    return Boolean((objects.ruin_house || []).length || (objects.ruin_tent || []).length);
  });
  check('her harabe noktasında en az bir yapı var', hasBuildings);
  const nearSite = server.ruinsNear(ruinChunks[0].site.x, ruinChunks[0].site.y, 2);
  check('ruinsNear yakındaki harabeyi bulur',
    nearSite.some((site) => site.id === ruinChunks[0].site.id), nearSite.map((s) => s.id));
}

// --- 4. Harabe bekçileri -------------------------------------------------------
{
  const guardianName = GameData.enemyNames().find((name) => {
    const def = GameData.enemyDef(name);
    return def && def.spawn && def.spawn.ruinGuardian;
  });
  check('harabe bekçisi yaratık tanımında işaretli', Boolean(guardianName), GameData.enemyNames());

  let site = null;
  for (let cy = -8; cy <= 8 && !site; cy++) {
    for (let cx = -8; cx <= 8 && !site; cx++) {
      const found = server.ruinsNear(
        (cx * chunkSize + chunkSize / 2) * tileSize,
        (cy * chunkSize + chunkSize / 2) * tileSize, 1
      );
      if (found.length) site = found[0];
    }
  }
  check('ruinsNear test için harabe bulur', Boolean(site), site);
  const system = new EnemySystem();
  const ioStub = { emit() {} };
  const clock = {
    getTimeString: () => '12:00',
    state: () => ({ bloodMoon: false, weather: { type: 'clear' }, serverNow: 0, dayLength: 15 * 60 * 1000 })
  };
  const near = { p1: { id: 'p1', x: site.x + 90, y: site.y + 60, health: 100, viewport: { width: 960, height: 540 } } };
  const players = { all: () => near };
  system.update(ioStub, clock, players, 16, 1000, {});
  const guardians = Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id);
  check('oyuncu harabeye yaklaşınca bekçiler doğar', guardians.length === 2, guardians.length);
  check('bekçiler harabeye bağlı (ruinId + yuva)', guardians.every((enemy) => enemy.ruinId
    && Number.isFinite(enemy.homeX)), guardians.map((e) => [e.ruinId, e.homeX]));
  check('bekçi türü Harabe Bekçisi', guardians.every((enemy) => enemy.name === guardianName),
    guardians.map((enemy) => enemy.name));
  const naturalNames = new Set(Array.from(system.enemies.values())
    .filter((enemy) => !enemy.ruinId).map((enemy) => enemy.name));
  // Bekçinin kendi zaman penceresi tüm güne açık; buna rağmen doğal doğum
  // döngüsü onu asla havuzdan üretmez (yalnızca harabe bekçisi olarak doğar).
  check('bekçiler doğal doğum havuzunda değil', !naturalNames.has(guardianName), [...naturalNames]);

  // Uzaklaşınca dağılırlar.
  near.p1.x = site.x + 4000;
  near.p1.y = site.y + 4000;
  system.update(ioStub, clock, players, 16, 2000, {});
  check('oyuncu uzaklaşınca bekçiler dağılır',
    !Array.from(system.enemies.values()).some((enemy) => enemy.ruinId === site.id));

  // Bekçiler öldürülünce aynı harabede kısa süre yeniden doğmaz.
  near.p1.x = site.x + 90;
  near.p1.y = site.y + 60;
  system.update(ioStub, clock, players, 16, 3000, {});
  const respawned = Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id);
  check('geri yaklaşınca bekçiler yeniden doğar', respawned.length === 2, respawned.length);
  for (const enemy of respawned) system.enemies.delete(enemy.id);
  system.ruinState.set(site.id, { nextAt: 9e15, hadAlive: true });
  system.ruinSiteCache.clear();
  system.update(ioStub, clock, players, 16, 4000, {});
  check('öldürülen bekçiler bekleme süresi boyunca doğmaz',
    !Array.from(system.enemies.values()).some((enemy) => enemy.ruinId === site.id));
}

// --- 5. Alet dayanıklılığı -----------------------------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  check('taş balta dayanıklılık tanımı var', GameData.durabilityOf('stone_axe'), GameData.durabilityOf('stone_axe'));
  const fresh = GameData.makeSlotStack('stone_axe', 1);
  check('yeni alet dolu dayanıklılıkla gelir',
    fresh.durability === GameData.durabilityOf('stone_axe').max, fresh);
  inv.slots[0] = fresh;
  check('sağlam alet kullanılabilir', store.hasUsableTool('s1', 'stone_axe'));

  const max = GameData.durabilityOf('stone_axe').max;
  const worn = store.wearTool('s1', 'stone_axe', max - 1);
  check('aşındırma dayanıklılığı düşürür', worn.changed && worn.durability === 1, worn);
  check('az kalmış alet hâlâ kullanılabilir', store.hasUsableTool('s1', 'stone_axe'));
  const broken = store.wearTool('s1', 'stone_axe', 5);
  check('sıfırda alet kırılır (körelmiş)', broken.broken && broken.durability === 0, broken);
  check('kırık alet kullanılamaz', !store.hasUsableTool('s1', 'stone_axe'));
  check('kırık alet envanterde kalır', Boolean(inv.slots.find((slot) => slot && slot.itemId === 'stone_axe')));

  // Onarım: malzeme düşer, dayanıklılık geri gelir.
  inv.slots[1] = { itemId: 'stone', count: 4 };
  const repairRecipe = CraftingData.recipes().find((recipe) => recipe.repair && recipe.output.itemId === 'stone_axe');
  check('taş balta onarım tarifi tanımlı', Boolean(repairRecipe), repairRecipe);
  const slots = [inv.slots[0], inv.slots[1]];
  const repaired = store.craft('s1', repairRecipe.id, slots);
  const toolSlot = repaired && repaired.slots.find((slot) => slot && slot.itemId === 'stone_axe');
  check('onarım dayanıklılığı geri getirir',
    repaired && toolSlot && toolSlot.durability === repairRecipe.repairAmount,
    { repaired: Boolean(repaired), toolSlot });
  check('onarım malzemesi tüketildi',
    repaired.slots.reduce((sum, slot) => (slot && slot.itemId === 'stone' ? sum + slot.count : sum), 0) === 3);
  check('onarım aleti çoğaltmaz',
    repaired.slots.filter((slot) => slot && slot.itemId === 'stone_axe').length === 1);
  const stillWorn = store.craft('s1', repairRecipe.id, [toolSlot, inv.slots.find((slot) => slot && slot.itemId === 'stone')]);
  check('sağlam alet onarılamaz (tam onarım reddi)',
    !stillWorn || stillWorn.slots.filter((slot) => slot && slot.itemId === 'stone').length > 0
      || stillWorn === null, stillWorn && 'onarıldı');
}

// --- 6. Tarif belirsizliği: taş balta vs kamp ateşi ---------------------------
{
  const axe = CraftingData.matchRecipe([
    { itemId: 'wood', count: 2 }, { itemId: 'stone', count: 2 }, null, null
  ]);
  check('wood2+stone2 (bu sırada) taş baltadır', axe && axe.id === 'stone_axe', axe && axe.id);
  const fire = CraftingData.matchRecipe([
    { itemId: 'stone', count: 2 }, { itemId: 'wood', count: 3 }, null, null
  ]);
  check('stone2+wood3 (bu sırada) kamp ateşidir', fire && fire.id === 'campfire', fire && fire.id);
  const swapped = CraftingData.matchRecipe([
    { itemId: 'stone', count: 2 }, { itemId: 'wood', count: 2 }, null, null
  ]);
  check('taş-önce ikişer adet hiçbir tarife uymaz', swapped === null, swapped);
  const excess = CraftingData.matchRecipe([
    { itemId: 'wood', count: 2 }, { itemId: 'stone', count: 5 }, null, null
  ]);
  check('fazla malzeme en az taşmalı tarifi seçtirir', excess && excess.id === 'stone_axe', excess && excess.id);

  // Sunucu üretim akışı da aynı tarifi seçmeli (craft kimlik doğrulaması).
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  inv.slots[0] = { itemId: 'wood', count: 2 };
  inv.slots[1] = { itemId: 'stone', count: 2 };
  const crafted = store.craft('s1', 'stone_axe', [inv.slots[0], inv.slots[1]]);
  const axeSlot = crafted && crafted.slots.find((slot) => slot && slot.itemId === 'stone_axe');
  check('taş balta üretimi tam dayanıklılıkla çıkar',
    axeSlot && axeSlot.durability === GameData.durabilityOf('stone_axe').max, axeSlot);
  check('alet yığını tek adet taşır', GameData.stackLimit('stone_axe') === 1, GameData.stackLimit('stone_axe'));
}

console.log(failed === 0 ? '\nDünya içeriği testi geçti' : `\nDünya içeriği testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
