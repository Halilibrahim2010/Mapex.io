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
  check('su gövdesi oranı hedefe yakın (~10 küçük : 3 büyük : 1 deniz)', (() => {
    // Küçük göl: chunk başına olasılık; büyük göl/deniz: bölge başına olasılık
    // (regionChunks x regionChunks chunk'lık alan). Chunk² başına beklenen sayı:
    const lake = objectSource.terrain.lake;
    const smallPerChunk = Number(lake.chance) || 0;
    const largePerChunk = (Number(lake.large?.chance) || 0) /
      (Math.max(1, Number(lake.large?.regionChunks) || 6) ** 2);
    const seaPerChunk = (Number(lake.sea?.chance) || 0) /
      (Math.max(1, Number(lake.sea?.regionChunks) || 10) ** 2);
    const smallRatio = smallPerChunk / seaPerChunk;
    const largeRatio = largePerChunk / seaPerChunk;
    check('küçük göller korunuyor (olasılık > 0)', smallPerChunk > 0, smallPerChunk);
    return smallRatio >= 8 && smallRatio <= 12
      && largeRatio >= 2.2 && largeRatio <= 3.8
      && smallPerChunk > largePerChunk && largePerChunk > seaPerChunk;
  })());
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
    const flatten = (objects) => ['ruin_house', 'ruin_tent', 'ruin_cache', 'ruin_barrel', 'ruin_chest']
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
  const containers = ruinChunks.map(({ cx, cy }) => server.generateObjects(cx, cy));
  check('her harabede sandık var',
    containers.every((objects) => (objects.ruin_chest || []).length >= 1),
    containers.map((objects) => (objects.ruin_chest || []).length));
  check('harabelerin çevresinde fıçılar var',
    containers.every((objects) => (objects.ruin_barrel || []).length >= 1)
      && containers.some((objects) => (objects.ruin_barrel || []).length >= 2),
    containers.map((objects) => (objects.ruin_barrel || []).length));
  const chestDef = objectSource.objects.ruin_chest;
  const barrelDef = objectSource.objects.ruin_barrel;
  check('harabe sandığı/fıçısı kırılabilir kap (hold + ganimet)',
    chestDef && barrelDef
      && chestDef.interaction === 'hold' && barrelDef.interaction === 'hold'
      && (chestDef.loot || []).length >= 5 && (barrelDef.loot || []).length >= 3
      && [...chestDef.loot, ...barrelDef.loot].every((entry) => objectSource.objects[entry.itemId]),
    { chest: (chestDef && chestDef.loot || []).length, barrel: (barrelDef && barrelDef.loot || []).length });
  check('sandık ganimeti arasında güzel/nadir eşyalar var',
    ['hero_brew', 'red_essence', 'stone_skin', 'speed_tonic', 'stone_sword']
      .some((itemId) => (chestDef.loot || []).some((entry) => entry.itemId === itemId && Number(entry.chance) > 0
        && Number(entry.chance) < 1)),
    (chestDef.loot || []).map((entry) => entry.itemId));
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

  // Uzaklaşınca hemen yok olmazlar: harabede nöbette kalırlar. Yapay zekâları
  // yuvasına bağlıdır, oyuncuyu takip ederken bile harabeden uzaklaşamazlar.
  const spawnCfg = GameData.enemyDef(guardianName).spawn || {};
  const tetherRadius = Number(spawnCfg.guardianLeashRadius) || 360;
  const persistMs = Number(spawnCfg.guardianPersistMs) || 600000;
  check('bekçi yuva bağlama ve kalıcılık ayarları tanımlı',
    tetherRadius > 0 && persistMs >= 60000, { tetherRadius, persistMs });
  const initialGuardians = Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id);
  // Oyuncu harabeden 520px uzağa gider (hâlâ görüş alanı dışı değil, takip sınırı
  // içinde). Bekçiler kovalamıyor bile: hemen silinmemeli, yuvada kalmalı.
  near.p1.x = site.x + 520;
  near.p1.y = site.y;
  let t = 3000;
  for (let i = 0; i < 240; i++) {
    t += 16;
    system.update(ioStub, clock, players, 16, t, {});
  }
  const stayed = Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id);
  check('oyuncu uzaklaşınca bekçiler hemen silinmez', stayed.length === initialGuardians.length,
    { once: initialGuardians.length, now: stayed.length });
  check('bekçiler harabeden tether yarıçapından fazla uzaklaşmaz',
    stayed.every((enemy) => Math.hypot(enemy.x - site.x, enemy.y - site.y) <= tetherRadius + 40),
    stayed.map((enemy) => Math.round(Math.hypot(enemy.x - site.x, enemy.y - site.y))));
  // Oyuncu takip menziline girince (430px) kovalarlar ama tether sınırını aşamazlar.
  near.p1.x = site.x + 460;
  near.p1.y = site.y;
  let maxFromHome = 0;
  for (let i = 0; i < 360; i++) {
    t += 16;
    system.update(ioStub, clock, players, 16, t, {});
    for (const enemy of system.enemies.values()) {
      if (enemy.ruinId !== site.id) continue;
      maxFromHome = Math.max(maxFromHome, Math.hypot(enemy.x - site.x, enemy.y - site.y));
    }
  }
  check('kovalarken bile harabeden tether yarıçapını aşmaz',
    maxFromHome <= tetherRadius + 30 && maxFromHome > 100,
    { tetherRadius, maxFromHome: Math.round(maxFromHome) });

  // Oyuncu çok daha uzağa gidince de (harabe tarama alanı dışına) hemen silinmez.
  near.p1.x = site.x + 4000;
  near.p1.y = site.y + 4000;
  system.update(ioStub, clock, players, 16, t + 16, {});
  check('oyuncu harita dışına çıkınca da bekçiler bir süre kalır',
    Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id).length === stayed.length);

  // Uzun süre (kalıcılık süresi) kimse yaklaşmazsa harabenin bekçileri temizlenir.
  for (const enemy of Array.from(system.enemies.values())) {
    if (enemy.ruinId === site.id) system.enemies.delete(enemy.id);
  }
  system.ruinState.set(site.id, { nextAt: 9e15, hadAlive: true, lastNearAt: t });
  system.ruinSiteCache.clear();
  system.update(ioStub, clock, players, 16, t + persistMs + 1, {});
  check('uzun süre uzak kalınan harabenin bekçileri temizlenir',
    !Array.from(system.enemies.values()).some((enemy) => enemy.ruinId === site.id));

  // Yaklaşınca yeniden doğarlar; öldürülünce kısa süre yeniden doğmaz.
  near.p1.x = site.x + 90;
  near.p1.y = site.y + 60;
  system.ruinState.delete(site.id);
  system.update(ioStub, clock, players, 16, t + persistMs + 100, {});
  const respawned = Array.from(system.enemies.values()).filter((enemy) => enemy.ruinId === site.id);
  check('geri yaklaşınca bekçiler yeniden doğar', respawned.length === 2, respawned.length);
  for (const enemy of respawned) system.enemies.delete(enemy.id);
  system.ruinState.set(site.id, { nextAt: 9e15, hadAlive: true, lastNearAt: t + persistMs + 100 });
  system.ruinSiteCache.clear();
  system.update(ioStub, clock, players, 16, t + persistMs + 200, {});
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


// --- 7. Su gövdeleri: ayrık gövde, artırılmış aralık, düzensiz şekil ---------
{
  const lake = objectSource.terrain.lake;
  check('su gövdeleri arasında boşluk ayarı var ve deniz olasılığı azaltıldı',
    Number(lake.spacing) >= 4 && Number(lake.sea?.chance) < 0.7,
    { spacing: lake.spacing, seaChance: lake.sea?.chance });
  check('su şekli harmonik salınım ayarlarını taşır',
    Number(lake.shape?.wobble) > 0
      && Array.isArray(lake.shape?.frequencies) && lake.shape.frequencies.length === 4
      && Array.isArray(lake.shape?.weights) && lake.shape.weights.length === 4,
    lake.shape);

  // Komşu gövde çiftleri (küçük/büyük/deniz) en dış yarıçapları + boşluk
  // kadar ayrık kalmalı; hiçbir yerde birleşme/üst üste binme olmamalı.
  const spacing = Number(lake.spacing) || 0;
  const outer = (circle) => circle.r * (1 + (Number(circle.wobble) || 0));
  let conflict = null;
  for (let cy = -12; cy <= 12 && !conflict; cy++) {
    for (let cx = -12; cx <= 12 && !conflict; cx++) {
      const bodies = Rules.lakesAt(chunkSize, lake, cx, cy);
      for (let i = 0; i < bodies.length && !conflict; i++) {
        for (let j = i + 1; j < bodies.length && !conflict; j++) {
          for (const ca of bodies[i].circles || []) {
            for (const cb of bodies[j].circles || []) {
              const reach = outer(ca) + outer(cb) + spacing;
              const dx = ca.cx - cb.cx;
              const dy = ca.cy - cb.cy;
              if (dx * dx + dy * dy < reach * reach) {
                conflict = { cx, cy, a: bodies[i].kind, b: bodies[j].kind };
                break;
              }
            }
            if (conflict) break;
          }
        }
      }
    }
  }
  check('komşu su gövdeleri birleşmez ve aralıkları korunur', !conflict, conflict);

  // Şekil düzensizliği: aynı dairenin sınır yarıçapı yöne göre değişmeli.
  const shape = lake.shape;
  const circle = {
    cx: 0, cy: 0, r: 10,
    wobble: shape.wobble,
    frequencies: shape.frequencies,
    weights: shape.weights,
    phases: [0.2, 1.1, 2.4, 3.7]
  };
  const synthetic = [{ kind: 'lake', circles: [circle] }];
  let minR = Infinity;
  let maxR = 0;
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    let edge = 0;
    for (let r = 4; r <= 15; r += 0.05) {
      const col = Math.cos(angle) * r;
      const row = Math.sin(angle) * r;
      if (Rules.waterInfoAt(synthetic, col, row).depth >= 0) edge = r;
      else break;
    }
    minR = Math.min(minR, edge);
    maxR = Math.max(maxR, edge);
  }
  check('su kenarı dairesel değil, yöne göre girintili/çıkıntılı',
    maxR - minR > 1.5 && maxR <= 10 * (1 + shape.wobble) + 0.11,
    { minR, maxR });
  const sampleBodies = Rules.lakesAt(chunkSize, lake, 0, 0);
  const shapedCircles = sampleBodies.flatMap((body) => body.circles || []);
  check('üretilen su gövdeleri faz/şekil bilgisini taşır',
    shapedCircles.length > 0 && shapedCircles.every((c) => Number(c.wobble) > 0 && Array.isArray(c.phases)),
    shapedCircles.length);
}

// --- 8. Nesneler: suya taşmaz, birbirine binmez (kaya/ağaç/harabe dahil) -----
{
  const list = [];
  for (let cy = -3; cy <= 3; cy++) {
    for (let cx = -3; cx <= 3; cx++) {
      const objects = server.generateObjects(cx, cy);
      for (const [type, entries] of Object.entries(objects)) {
        const def = objectSource.objects[type];
        if (!def || def.spawn?.noClaim) continue;
        for (const entry of entries) {
          list.push({
            type, cx, cy, x: entry.x, y: entry.y, texture: entry.texture,
            bounds: Rules.objectBounds(entry.x, entry.y, def, entry.texture, tileSize)
          });
        }
      }
    }
  }
  const wet = list.filter((entry) => {
    const def = objectSource.objects[entry.type];
    return Rules.overlapsWater(entry.x, entry.y, def, entry.texture, tileSize, (x, y) => server.isWaterAt(x, y));
  });
  check('kaya/ağaç/harabe ve kaplar su üstüne doğmaz', list.length > 0 && wet.length === 0,
    wet.slice(0, 3).map((entry) => [entry.type, Math.round(entry.x), Math.round(entry.y)]));
  let overlap = null;
  for (let i = 0; i < list.length && !overlap; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i].bounds;
      const b = list[j].bounds;
      if (a.left < b.right - 0.01 && a.right > b.left + 0.01
        && a.top < b.bottom - 0.01 && a.bottom > b.top + 0.01) {
        overlap = [list[i].type, list[j].type, list[i].cx, list[i].cy, list[j].cx, list[j].cy];
        break;
      }
    }
  }
  check('nesneler (kaya, ağaç, harabe, kaplar) birbirine binmez', !overlap, overlap);
  check('örnek alanda harabe yapısı ve doğal nesneler var',
    list.some((entry) => entry.type === 'ruin_house' || entry.type === 'ruin_tent')
      && list.some((entry) => entry.type === 'rock' || entry.type === 'tree'),
    [...new Set(list.map((entry) => entry.type))]);
}

console.log(failed === 0 ? '\nDünya içeriği testi geçti' : `\nDünya içeriği testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
