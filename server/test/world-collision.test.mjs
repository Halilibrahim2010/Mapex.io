// Sunucu dünya çarpışması (WorldCollision) ile istemci deterministik dünya
// üretimi/çarpışması (WorldGenerator + TerrainSystem + ObjectLayer +
// InteractionSystem + Player) arasındaki birebir eşdeğerliği doğrular.
// Çalıştır: node test/world-collision.test.mjs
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

global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const objectSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
const { loadGameData, resolveCollider, resolveGroundOffset, getMenuBackgroundSettings, getObjectDef } = await import(
  new URL('../../src/core/ObjectDefs.js', import.meta.url).href
);
loadGameData(objectSource);
const { WorldGenerator } = await import(new URL('../../src/core/WorldGenerator.js', import.meta.url).href);
const { TerrainSystem } = await import(new URL('../../src/systems/TerrainSystem.js', import.meta.url).href);
const { ObjectLayer } = await import(new URL('../../src/world/ObjectLayer.js', import.meta.url).href);
const { InteractionSystem } = await import(new URL('../../src/systems/InteractionSystem.js', import.meta.url).href);
const { Player } = await import(new URL('../../src/entities/Player.js', import.meta.url).href);
const { WorldCollision, FEET_OFFSET, WATER_FEET_OFFSET } = require('../game/WorldCollision.js');

const tileSize = objectSource.tileSize;
const chunkSize = objectSource.chunkSize;
const clientGen = new WorldGenerator(chunkSize, tileSize);
const terrain = new TerrainSystem(clientGen);
clientGen.isWaterAt = (x, y) => terrain.isWaterAt(x, y);
const server = new WorldCollision();
const worldRules = require('../../shared/worldRules.js');

// --- 1. Su üretimi / sorgusu ------------------------------------------------
let waterMismatch = null;
for (let tx = -chunkSize * 2; tx < chunkSize * 3; tx++) {
  for (let ty = -chunkSize * 2; ty < chunkSize * 3; ty++) {
    const x = (tx + 0.5) * tileSize;
    const y = (ty + 0.5) * tileSize;
    if (clientGen.isWaterAt(x, y) !== server.isWaterAt(x, y)) {
      waterMismatch = { tx, ty, client: clientGen.isWaterAt(x, y), server: server.isWaterAt(x, y) };
      break;
    }
  }
  if (waterMismatch) break;
}
check('su haritası istemci ve sunucuda aynı', !waterMismatch, waterMismatch);

// --- 2. Nesne üretimi -------------------------------------------------------
let objectMismatch = null;
for (let cy = -2; cy <= 2 && !objectMismatch; cy++) {
  for (let cx = -2; cx <= 2 && !objectMismatch; cx++) {
    const clientObjects = clientGen.generateObjects(cx, cy);
    const serverObjects = server.generateObjects(cx, cy);
    const keys = new Set([...Object.keys(clientObjects), ...Object.keys(serverObjects)]);
    for (const key of keys) {
      const a = clientObjects[key] || [];
      const b = serverObjects[key] || [];
      if (a.length !== b.length) { objectMismatch = { cx, cy, key, client: a.length, server: b.length }; break; }
      for (let i = 0; i < a.length; i++) {
        for (const field of ['itemId', 'size', 'isBig', 'texture', 'x', 'y', 'chunkX', 'chunkY', 'index']) {
          if (a[i][field] !== b[i][field]) {
            objectMismatch = { cx, cy, key, i, field, client: a[i][field], server: b[i][field] };
            break;
          }
        }
        if (objectMismatch) break;
      }
      if (objectMismatch) break;
    }
  }
}
check('nesne üretimi istemci ve sunucuda aynı', !objectMismatch, objectMismatch);

// --- 3. Collider listesi (ObjectLayer ile birebir) --------------------------
function makeSprite() {
  return {
    setOrigin() { return this; }, setScale() { return this; }, setDepth() { return this; },
    setDisplaySize() { return this; }, setAlpha() { return this; }, destroy() {}
  };
}
function makeScene() {
  return {
    RENDER_DISTANCE: 0,
    add: { image: () => makeSprite(), graphics: () => makeSprite(), text: () => makeSprite() },
    textures: { exists: () => true },
    cameras: { main: { scrollY: 0 } }
  };
}
let colliderMismatch = null;
let colliderCount = 0;
let rotatedColliderCount = 0;
for (let cy = -2; cy <= 2 && !colliderMismatch; cy++) {
  for (let cx = -2; cx <= 2 && !colliderMismatch; cx++) {
    const layer = new ObjectLayer(makeScene(), clientGen, terrain, {});
    layer.update(cx, cy);
    const serverList = server.collidersAtChunk(cx, cy);
    if (layer.colliders.size !== serverList.length) {
      colliderMismatch = { cx, cy, client: layer.colliders.size, server: serverList.length };
      break;
    }
    const byId = new Map(serverList.map((c) => [c.id, c]));
    for (const [id, clientCollider] of layer.colliders) {
      const serverCollider = byId.get(id);
      if (!serverCollider) { colliderMismatch = { cx, cy, id, missing: true }; break; }
      for (const field of ['x', 'y', 'w', 'h', 'cx', 'cy', 'angle']) {
        if (Math.abs(Number(clientCollider[field]) - Number(serverCollider[field])) > 1e-9) {
          colliderMismatch = { cx, cy, id, field, client: clientCollider[field], server: serverCollider[field] };
          break;
        }
      }
      if (colliderMismatch) break;
      colliderCount++;
      if (clientCollider.angle) rotatedColliderCount++;
    }
  }
}
check('nesne colliderları istemci ve sunucuda aynı', !colliderMismatch, colliderMismatch);
check('karşılaştırılacak collider üretildi', colliderCount > 0, colliderCount);

// --- 4. Dikdörtgen itme çözümü (düz + dönük + içeride) ---------------------
const rects = [
  { x: 100, y: 100, w: 60, h: 40, cx: 130, cy: 120, angle: 0 },
  { x: 80, y: 90, w: 50, h: 30, cx: 105, cy: 105, angle: Math.PI / 5 },
  { x: 200, y: 200, w: 40, h: 40, cx: 220, cy: 220, angle: 0 }
];
const starts = [
  { x: 100, y: 100 - FEET_OFFSET + 15 },
  { x: 96, y: 96 },
  { x: 220, y: 220 - FEET_OFFSET },
  { x: 250, y: 200 - FEET_OFFSET + 10 }
];
let rectMismatch = null;
for (const rect of rects) {
  for (const start of starts) {
    const clientPlayer = { x: start.x, y: start.y };
    InteractionSystem.prototype._pushOutOfRect.call({}, clientPlayer, rect);
    const serverEntity = { x: start.x, y: start.y };
    server.resolveRect(serverEntity, rect);
    if (clientPlayer.x !== serverEntity.x || clientPlayer.y !== serverEntity.y) {
      rectMismatch = { rect, start, client: clientPlayer, server: serverEntity };
      break;
    }
  }
  if (rectMismatch) break;
}
check('nesne itme çözümü istemci ve sunucuda aynı', !rectMismatch, rectMismatch);

// --- 5. Su kısıtı oyuncuyla aynı (ayak noktası 30px) -----------------------
function findWaterEdge() {
  for (let cy = -2; cy <= 2; cy++) {
    for (let cx = -2; cx <= 2; cx++) {
      for (let row = 0; row < chunkSize; row++) {
        for (let col = 0; col < chunkSize; col++) {
          const wx = (cx * chunkSize + col + 0.5) * tileSize;
          const wy = (cy * chunkSize + row + 0.5) * tileSize;
          if (!terrain.isWaterAt(wx, wy)) continue;
          for (const [dx, dy] of [[-tileSize, 0], [tileSize, 0], [0, -tileSize], [0, tileSize]]) {
            if (!terrain.isWaterAt(wx + dx, wy + dy)) {
              return { fromX: wx + dx, fromY: wy + dy - WATER_FEET_OFFSET, toX: wx, toY: wy - WATER_FEET_OFFSET };
            }
          }
        }
      }
    }
  }
  return null;
}
const edge = findWaterEdge();
check('su kenarı bulundu', Boolean(edge), edge);
if (edge) {
  let waterMismatch = null;
  const moves = [
    { x: edge.fromX, y: edge.fromY },
    { x: edge.toX, y: edge.toY },
    { x: edge.toX, y: edge.fromY },
    { x: edge.fromX, y: edge.toY }
  ];
  for (const move of moves) {
    const client = { x: edge.fromX, y: edge.fromY, scene: { terrain } };
    const [cx, cy] = Player.prototype._resolveWater.call(client, move.x, move.y);
    // WorldCollision'da collider olmayan bir nokta seçmek için sadece su kısmını çağır.
    const entity = { x: move.x, y: move.y };
    const water = server.isWaterAt(entity.x, entity.y + WATER_FEET_OFFSET)
      ? (!server.isWaterAt(entity.x, edge.fromY + WATER_FEET_OFFSET)
        ? { x: entity.x, y: edge.fromY }
        : (!server.isWaterAt(edge.fromX, entity.y + WATER_FEET_OFFSET)
          ? { x: edge.fromX, y: entity.y }
          : { x: edge.fromX, y: edge.fromY }))
      : { x: entity.x, y: entity.y };
    if (cx !== water.x || cy !== water.y) {
      waterMismatch = { move, client: [cx, cy], server: water };
      break;
    }
  }
  check('su kısıtı oyuncuyla aynı (30px ayak ofseti)', !waterMismatch, waterMismatch);
}

// --- 5b. Su collider'ı kıyıya doğru genişlemiş (oyuncu kenara sürtünemez) ---
{
  const margin = Number(worldRules.WATER_COLLISION_MARGIN);
  check('su collider payı tanımlı ve yarım karodan küçük', margin > 0 && margin <= tileSize / 2, margin);
  const isTileWater = (tx, ty) => tx === 0 && ty === 0;
  const point = (x, y) => worldRules.isWaterAtPoint(x, y, tileSize, isTileWater);
  check('su karosunun kenarına yakın kara noktası su sayılır',
    point(tileSize - margin + 1, tileSize / 2) === true, tileSize - margin + 1);
  check('kara karosunun merkezi hâlâ güvenli kara sayılır',
    point(tileSize * 1.5, tileSize / 2) === false, tileSize * 1.5);
  check('pay dışındaki kara noktası su sayılmaz',
    point(tileSize + margin + 1, tileSize / 2) === false, tileSize + margin + 1);
  // Gerçek dünyada istemci/sunucu su kenarı aynı genişletilmiş kuralı kullanır.
  let expandedMismatch = null;
  for (let i = 0; i < 600 && !expandedMismatch; i++) {
    const wx = Math.round((Math.sin(i * 1.7) * 1400) / 2) * 2;
    const wy = Math.round((Math.cos(i * 2.3) * 1400) / 2) * 2;
    if (terrain.isWaterAt(wx, wy) !== server.isWaterAt(wx, wy)) {
      expandedMismatch = { wx, wy, client: terrain.isWaterAt(wx, wy), server: server.isWaterAt(wx, wy) };
    }
  }
  check('genişletilmiş su colliderı istemci ve sunucuda aynı', !expandedMismatch, expandedMismatch);
}

// --- 6. Biyom eşdeğerliği (plains / forest / desert) -----------------------
let biomeMismatch = null;
const seenBiomes = new Set();
for (let cy = -4; cy <= 4 && !biomeMismatch; cy++) {
  for (let cx = -4; cx <= 4 && !biomeMismatch; cx++) {
    const clientBiome = clientGen.biomeAt(cx, cy);
    const serverBiome = server.biomeAt(cx, cy);
    seenBiomes.add(clientBiome);
    if (clientBiome !== serverBiome) {
      biomeMismatch = { cx, cy, client: clientBiome, server: serverBiome };
      break;
    }
    if (clientGen.groundTextureAt(cx, cy) !== server.groundTextureAt(cx, cy)) {
      biomeMismatch = { cx, cy, clientGround: clientGen.groundTextureAt(cx, cy), serverGround: server.groundTextureAt(cx, cy) };
      break;
    }
  }
}
check('biyom seçimi ve zemin dokusu istemci ve sunucuda aynı', !biomeMismatch, biomeMismatch);

// Karo bazlı zemin/geçiş dokusu da istemci ve sunucuda aynı.
const tilesetCfg = objectSource.biomes.tileset;
const tileNumberText = (n) => (String(n).length === 1 ? '0' + String(n) : String(n));
const naturalTexture = tilesetCfg.atlas.replace('{n}', tileNumberText(tilesetCfg.naturalTile));
const desertTexture = tilesetCfg.atlas.replace('{n}', tileNumberText(tilesetCfg.desertTile));
let cellMismatch = null;
let transitionCells = 0;
let naturalTilesInDesertChunk = 0;
let desertTilesInNaturalChunk = 0;
let scaleMismatch = null;
let tileMismatch = null;
let transitionMismatch = null;
let blockMismatch = null;
let mixedAdjacentTiles = 0;
const transitionTilesUsed = new Set();
const cornerTilesUsed = new Set();
const groundBlock = Math.max(1, Math.floor(Number(tilesetCfg.blockTiles) || 1));
const texForNumber = (n) => tilesetCfg.atlas.replace('{n}', tileNumberText(n));
for (let cy = -4; cy <= 4 && !cellMismatch; cy++) {
  for (let cx = -4; cx <= 4 && !cellMismatch; cx++) {
    const chunkBiome = clientGen.biomeAt(cx, cy);
    for (let row = 0; row < chunkSize && !cellMismatch; row++) {
      for (let col = 0; col < chunkSize; col++) {
        const a = clientGen.groundTextureAtCell(cx, cy, col, row);
        const b = server.groundTextureAtCell(cx, cy, col, row);
        const ta = clientGen.groundTileAtCell(cx, cy, col, row);
        const tb = server.groundTileAtCell(cx, cy, col, row);
        if (a !== b) { cellMismatch = { cx, cy, col, row, client: a, server: b }; break; }
        if (!scaleMismatch && (ta.scale !== 2 || ta.sourceSize !== 32
          || ta.blockTiles !== groundBlock)) {
          scaleMismatch = { cx, cy, col, row, scale: ta.scale, sourceSize: ta.sourceSize, blockTiles: ta.blockTiles };
        }
        const gx = cx * chunkSize + col;
        const gy = cy * chunkSize + row;
        const blockCol = Math.floor(gx / groundBlock) * groundBlock;
        const blockRow = Math.floor(gy / groundBlock) * groundBlock;
        const offCol = ((gx % groundBlock) + groundBlock) % groundBlock;
        const offRow = ((gy % groundBlock) + groundBlock) % groundBlock;
        const anchor = clientGen.groundTileAtCell(cx, cy, col - offCol, row - offRow);
        // Beklenen karo: doğal bloklar 38; çöl blokları komşu doğal
        // bloklara göre transitionTiles / cornerTiles seçer.
        const sample = { x: blockCol + Math.floor(groundBlock / 2), y: blockRow + Math.floor(groundBlock / 2) };
        const anchorInfo = { block: groundBlock, gx: blockCol, gy: blockRow };
        const cardinal = worldRules.groundBlockNeighborMask(
          objectSource.biomes, chunkSize, anchorInfo, sample, false);
        const diagonal = worldRules.groundBlockNeighborMask(
          objectSource.biomes, chunkSize, anchorInfo, sample, true);
        let expectedEntry;
        if (!anchor.desert) expectedEntry = tilesetCfg.naturalTile;
        else if (cardinal !== 0) expectedEntry = tilesetCfg.transitionTiles[cardinal];
        else if (diagonal !== 0) expectedEntry = tilesetCfg.cornerTiles[diagonal];
        else expectedEntry = tilesetCfg.desertTile;
        const expectedNumber = expectedEntry && typeof expectedEntry === 'object'
          ? expectedEntry.tile : expectedEntry;
        const expectedFlipX = Boolean(expectedEntry && expectedEntry.flipX);
        const expectedFlipY = Boolean(expectedEntry && expectedEntry.flipY);
        const expectedTexture = texForNumber(expectedNumber);
        if (!tileMismatch && (ta.texture !== expectedTexture || tb.texture !== expectedTexture
          || ta.desert !== tb.desert
          || Boolean(ta.flipX) !== expectedFlipX || Boolean(tb.flipX) !== expectedFlipX
          || Boolean(ta.flipY) !== expectedFlipY || Boolean(tb.flipY) !== expectedFlipY)) {
          tileMismatch = {
            cx, cy, col, row, client: ta, server: tb, expectedTexture,
            expectedNumber, expectedFlipX, expectedFlipY, cardinal, diagonal
          };
        }
        if (anchor.desert && cardinal !== 0) {
          transitionCells++;
          transitionTilesUsed.add(expectedNumber);
          if (!transitionMismatch && ta.texture !== tb.texture) {
            transitionMismatch = { cx, cy, col, row, ta, tb };
          }
        }
        if (anchor.desert && cardinal === 0 && diagonal !== 0) cornerTilesUsed.add(expectedNumber);
        if (!blockMismatch && (
          ta.blockCol !== blockCol || ta.blockRow !== blockRow
          || ta.cropSize !== 0
          || ta.desert !== anchor.desert || ta.texture !== anchor.texture
          || tb.desert !== anchor.desert || tb.texture !== anchor.texture
          || tb.blockCol !== blockCol || tb.blockRow !== blockRow
        )) {
          blockMismatch = {
            cx, cy, col, row,
            client: ta, server: tb, anchor,
            expectBlock: { blockCol, blockRow }
          };
        }
        if (col > 0) {
          const left = clientGen.groundTileAtCell(cx, cy, col - 1, row);
          if (left.desert !== ta.desert) mixedAdjacentTiles++;
        }
        if (chunkBiome === 'desert' && !ta.desert) naturalTilesInDesertChunk++;
        if (chunkBiome !== 'desert' && ta.desert) desertTilesInNaturalChunk++;
      }
    }
  }
}
check('karo bazlı zemin/geçiş dokusu istemci ve sunucuda aynı', !cellMismatch, cellMismatch);
check('eski FieldsTile dokuları 32px kaynaktan 2x ölçekle 2x2 blok kaplıyor (kırpma yok)',
  !scaleMismatch && !tileMismatch && !blockMismatch && Number(tilesetCfg.scale) === 2
    && Number(tilesetCfg.blockTiles) === 2 && Number(tilesetCfg.sourceSize) === 32,
  { scaleMismatch, tileMismatch, blockMismatch, tileset: tilesetCfg });
check('zemin seçimi komşu 2x2 bloklarda değişebiliyor',
  mixedAdjacentTiles > 0, { mixedAdjacentTiles });
check('çöl ve doğal zemin dokuları eski tilesetten üretiliyor',
  transitionCells > 0
    && tilesetCfg.atlas === 'assets/Tiles0/FieldsTile_{n}.png'
    && naturalTexture === 'assets/Tiles0/FieldsTile_38.png'
    && desertTexture === 'assets/Tiles0/FieldsTile_01.png',
  { transitionCells, naturalTexture, desertTexture });
check('çöl ↔ doğal sınırında geçiş karoları kullanılıyor',
  Boolean(tilesetCfg.transitionTiles && tilesetCfg.transitionTiles.length === 16)
    && Boolean(tilesetCfg.cornerTiles && tilesetCfg.cornerTiles.length === 16)
    && transitionCells > 0 && transitionTilesUsed.size >= 4 && !transitionMismatch,
  { transitionCells, used: Array.from(transitionTilesUsed), transitionMismatch });
check('çöl ve doğal biyomlar tile düzeyinde iç içe geçebiliyor',
  naturalTilesInDesertChunk > 0 && desertTilesInNaturalChunk > 0,
  { naturalTilesInDesertChunk, desertTilesInNaturalChunk });
check('üç biyom da (plains/forest/desert) üretiliyor',
  seenBiomes.has('plains') && seenBiomes.has('forest') && seenBiomes.has('desert'),
  Array.from(seenBiomes));
const biomeDefs = objectSource.biomes.list;
check('orman ağaç ve çalı yoğunluğu artırılmış',
  Number(biomeDefs.forest.spawnMultipliers.tree) > 1
    && Number(biomeDefs.forest.spawnMultipliers.berryBush) > 1
    && Number(biomeDefs.desert.grass.chanceMultiplier) === 0);
check('biyom bölgeleri genişletilmiş, tileset 32x32 kaynak ve 2x ölçekli',
  Number(objectSource.biomes.regionSizeChunks) >= 3
    && objectSource.biomes.tileset
    && Number(objectSource.biomes.tileset.sourceSize) === 32
    && Number(objectSource.biomes.tileset.scale) === 2);
check('çim ölçeği 3 ve çiçek spawn ayarı tanımlı',
  Number(objectSource.terrain.grass.scale) === 3
    && objectSource.objects.flower
    && objectSource.objects.flower.spawn
    && Number(objectSource.objects.flower.spawn.chance) > 0);

// --- 6a. GroundLayer: 32px kaynak 2x ölçekle 64x64 (2x2 karo) çizilir ------
{
  const { GroundLayer } = await import(new URL('../../src/world/GroundLayer.js', import.meta.url).href);
  const images = [];
  const makeImage = (x, y, texture) => {
    const img = {
      x, y, texture, originX: 0.5, originY: 0.5, scaleX: 1, scaleY: 1,
      depth: 0, cropped: false,
      setOrigin(ox, oy) { this.originX = ox; this.originY = oy; return this; },
      setDepth(d) { this.depth = d; return this; },
      setScale(sx, sy) { this.scaleX = sx; this.scaleY = sy === undefined ? sx : sy; return this; },
      setFlipX() { return this; }, setFlipY() { return this; },
      setCrop() { this.cropped = true; return this; },
      setAlpha() { return this; }, destroy() { this.destroyed = true; }
    };
    images.push(img);
    return img;
  };
  const renderScene = {
    RENDER_DISTANCE: 0,
    textures: { exists: () => true },
    cameras: { main: { scrollX: 0, scrollY: 0 } },
    add: {
      group() {
        const children = [];
        return {
          children,
          add(o) { children.push(o); return this; },
          destroy() { this.destroyed = true; }
        };
      },
      image: (x, y, texture) => makeImage(x, y, texture),
      rectangle: (x, y, w, h) => makeImage(x, y, '__rect__'),
      graphics: () => makeImage(0, 0, '__gfx__'),
      text: () => makeImage(0, 0, '__text__')
    }
  };
  const gf = new WorldGenerator(chunkSize, tileSize);
  gf.isWaterAt = () => false;
  // Su/göl çizimini devre dışı bırak: yalnızca zemin bloklarını incele.
  const noWaterTerrain = {
    generator: gf,
    groundTileAtCell: (cx, cy, col, row) => gf.groundTileAtCell(cx, cy, col, row),
    groundTextureAt: (cx, cy) => gf.groundTextureAt(cx, cy),
    waterDepthAt: () => -1,
    isWaterAt: () => false
  };
  const layer = new GroundLayer(renderScene, gf, noWaterTerrain, new Set());
  layer._render(0, 0, '0,0');
  const groundImages = images.filter((img) => img.texture && img.texture.startsWith('assets/Tiles0/FieldsTile_'));
  const expectedPerSide = chunkSize / groundBlock;
  const expectedCount = expectedPerSide * expectedPerSide;
  const sourceSize = Number(tilesetCfg.sourceSize);
  const rendered = groundImages.map((img) => ({
    x: img.x, y: img.y, w: sourceSize * img.scaleX, h: sourceSize * img.scaleY,
    originX: img.originX, originY: img.originY, scale: img.scaleX, cropped: img.cropped
  }));
  const xs = new Set(rendered.map((r) => r.x));
  const ys = new Set(rendered.map((r) => r.y));
  const pitch = tileSize * groundBlock;
  let coverageOk = true;
  for (const r of rendered) {
    if (r.x % pitch !== 0 || r.y % pitch !== 0 || r.originX !== 0 || r.originY !== 0
      || r.scale !== Number(tilesetCfg.scale) || r.cropped
      || r.w !== pitch || r.h !== pitch) {
      coverageOk = false;
      break;
    }
  }
  check('GroundLayer zemin görsellerini 2x2 karo (64x64) bloklar halinde boşluksuz çizer',
    groundImages.length === expectedCount && rendered.length === expectedCount
      && xs.size === expectedPerSide && ys.size === expectedPerSide && coverageOk
      && pitch === 64 && sourceSize * Number(tilesetCfg.scale) === 64,
    { count: groundImages.length, expectedCount, xs: xs.size, ys: ys.size, coverageOk, sample: rendered[0] });
}

// --- 6b. Çöl karolarında çim / çiçek / ağaç ve gölge olmaz ----------------
const desertBlockedTypes = Object.keys(objectSource.objects).filter((id) => {
  const def = objectSource.objects[id];
  return def && def.spawn && def.spawn.chance > 0
    && worldRules.biomeSpawnMultiplier(objectSource.biomes, 'desert', id) <= 0;
});
let blockedOnDesert = 0;
let blockedOnNatural = 0;
let blockedInDesertChunkNatural = 0;
let grassOnDesert = 0;
let grassOnNatural = 0;
let grassInDesertChunkNatural = 0;
let desertPoint = null;
let naturalPoint = null;
for (let cy = -4; cy <= 4; cy++) {
  for (let cx = -4; cx <= 4; cx++) {
    const chunkBiome = clientGen.biomeAt(cx, cy);
    const perType = clientGen.generateObjects(cx, cy);
    for (const type of desertBlockedTypes) {
      for (const item of perType[type] || []) {
        const isDesert = worldRules.tileIsDesertAtWorld(
          clientGen.biomeConfig, chunkSize, tileSize, item.x, item.y);
        if (isDesert) blockedOnDesert++;
        else {
          blockedOnNatural++;
          if (chunkBiome === 'desert') blockedInDesertChunkNatural++;
        }
      }
    }
    for (const grass of clientGen.generateGround(cx, cy)) {
      const isDesert = worldRules.tileIsDesertAtWorld(
        clientGen.biomeConfig, chunkSize, tileSize, grass.x, grass.y);
      if (isDesert) grassOnDesert++;
      else {
        grassOnNatural++;
        if (chunkBiome === 'desert') grassInDesertChunkNatural++;
      }
    }
    for (let row = 0; row < chunkSize && (!desertPoint || !naturalPoint); row++) {
      for (let col = 0; col < chunkSize; col++) {
        const tx = cx * chunkSize + col;
        const ty = cy * chunkSize + row;
        const x = (tx + 0.5) * tileSize;
        const y = (ty + 0.5) * tileSize;
        const d = worldRules.tileIsDesertAtWorld(clientGen.biomeConfig, chunkSize, tileSize, x, y);
        if (d && !desertPoint) desertPoint = { x, y };
        if (!d && !naturalPoint) naturalPoint = { x, y };
        if (desertPoint && naturalPoint) break;
      }
    }
  }
}
check('çöl karolarında yasaklı çiçek/ağaç/çalı/kasa/log üretilmez',
  desertBlockedTypes.length >= 2 && blockedOnDesert === 0 && blockedOnNatural > 0,
  { desertBlockedTypes, blockedOnDesert, blockedOnNatural });
check('çöl chunk içindeki doğal ceplerde bitkiler görülebilir',
  blockedInDesertChunkNatural > 0, { blockedInDesertChunkNatural });
check('çöl karolarında çim üretilmez, doğal karolarda üretilir',
  grassOnDesert === 0 && grassOnNatural > 0 && grassInDesertChunkNatural > 0,
  { grassOnDesert, grassOnNatural, grassInDesertChunkNatural });
check('çöl ve doğal test noktaları bulundu',
  Boolean(desertPoint && naturalPoint)
    && worldRules.tileIsDesertAtWorld(clientGen.biomeConfig, chunkSize, tileSize, desertPoint.x, desertPoint.y)
    && !worldRules.tileIsDesertAtWorld(clientGen.biomeConfig, chunkSize, tileSize, naturalPoint.x, naturalPoint.y),
  { desertPoint, naturalPoint });

const shadowLayer = new ObjectLayer(makeScene(), clientGen, terrain, {});
const stoneDef = getObjectDef('stone');
const treeDef = getObjectDef('tree');
check('çöl karosunda nesne gölgesi oluşmaz, doğal karoda oluşur',
  stoneDef && stoneDef.shadowTexture && treeDef && treeDef.shadowTexture
    && shadowLayer._createShadow(stoneDef, desertPoint.x, desertPoint.y) === null
    && shadowLayer._createShadow(treeDef, desertPoint.x, desertPoint.y) === null
    && Boolean(shadowLayer._createShadow(stoneDef, naturalPoint.x, naturalPoint.y))
    && shadowLayer._createShadowFrom(stoneDef.shadow, desertPoint.x, desertPoint.y) === null
    && Boolean(shadowLayer._createShadowFrom(stoneDef.shadow, naturalPoint.x, naturalPoint.y)),
  { desertPoint, naturalPoint });

const { PlacedSystem } = await import(new URL('../../src/systems/PlacedSystem.js', import.meta.url).href);
const placedScene = {
  generator: clientGen,
  textures: { exists: () => true },
  add: { image: () => makeSprite() }
};
// makeSprite zincirleme setDepth/setScale döndürmeli.
placedScene.add.image = () => {
  const sprite = makeSprite();
  sprite.setDepth = function () { return this; };
  sprite.setScale = function () { return this; };
  sprite.setOrigin = function () { return this; };
  sprite.setDisplaySize = function () { return this; };
  sprite.setAlpha = function () { return this; };
  return sprite;
};
const placed = new PlacedSystem(placedScene);
const placedDesert = placed.add({ id: 'pl-desert', itemId: 'campfire', x: desertPoint.x, y: desertPoint.y });
const placedNatural = placed.add({ id: 'pl-natural', itemId: 'campfire', x: naturalPoint.x, y: naturalPoint.y });
check('yerleştirilen nesnenin gölgesi çölde yok, doğal karoda var',
  Boolean(placedDesert && placedNatural)
    && placedDesert.shadow === null && Boolean(placedNatural.shadow),
  { desert: placedDesert && Boolean(placedDesert.shadow), natural: placedNatural && Boolean(placedNatural.shadow) });

// --- 7. Çevrimdışı LocalServer: toplu toplama + rastgele doğuş ------------
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
{
  const localScene = {
    player: { x: 0, y: 0, setPosition() {} },
    terrain: { isWaterAt: () => false },
    layer: { colliders: new Map() },
    playerName: 'Yerel'
  };
  const local = new LocalServer(localScene);
  local.inventory = new Array(objectSource.inventorySlots).fill(null);
  local.drops = [
    { id: 'lw1', itemId: 'wood', x: 0, y: 0 },
    { id: 'lw2', itemId: 'wood', x: 0, y: 0 },
    { id: 'ls1', itemId: 'stone', x: 0, y: 0 }
  ];
  const events = [];
  const unsub = [];
  for (const name of ['inventoryState', 'dropRemoved', 'playerTeleport']) {
    local.on(name, (data) => events.push({ name, data }));
  }
  local._takeDrop('lw1');
  const removed = events.filter((e) => e.name === 'dropRemoved').map((e) => e.data.id);
  const invEvents = events.filter((e) => e.name === 'inventoryState');
  check('yerel modda aynı türden düşenler tek durumla toplandı',
    invEvents.length === 1 && local.inventory[0] && local.inventory[0].count === 2
      && removed.length === 2 && removed.includes('lw1') && removed.includes('lw2')
      && local.drops.length === 1 && local.drops[0].id === 'ls1',
    { invEvents: invEvents.length, removed, drops: local.drops.map((d) => d.id) });

  // Dolu envanter: hiçbir drop kaldırılmaz, dropRemoved yayınlanmaz.
  local.inventory = new Array(objectSource.inventorySlots).fill(null)
    .map(() => ({ itemId: 'stone', count: 99 }));
  local.drops = [
    { id: 'lw3', itemId: 'wood', x: 0, y: 0 },
    { id: 'lw4', itemId: 'wood', x: 0, y: 0 }
  ];
  events.length = 0;
  local._takeDrop('lw3');
  check('yerel modda dolu envanterde toplama geri alındı',
    local.drops.length === 2 && events.every((e) => e.name !== 'dropRemoved')
      && local.inventory.every((slot) => slot && slot.itemId === 'stone' && slot.count === 99),
    events.map((e) => e.name));

  // Yerel modda sunucu yetkili envanter taşıma (cursor) ve su üstüne koyma engeli.
  local.inventory = new Array(objectSource.inventorySlots).fill(null);
  local.cursor = null;
  local.inventory[0] = { itemId: 'wood', count: 5 };
  events.length = 0;
  local.emit('inventoryLift', { index: 0, half: true });
  const localLift = local._snapshot();
  check('yerel modda lift yarım yığını imlece alır',
    localLift.cursor && localLift.cursor.itemId === 'wood' && localLift.cursor.count === 3
      && local.inventory[0] && local.inventory[0].count === 2,
    { cursor: localLift.cursor, slot0: local.inventory[0] });
  local.emit('inventoryPlace', { index: 1, one: true });
  check('yerel modda place tek adet bırakır',
    local.cursor && local.cursor.count === 2
      && local.inventory[1] && local.inventory[1].itemId === 'wood' && local.inventory[1].count === 1);
  local.emit('inventoryCancel');
  const localCancelled = local._snapshot();
  check('yerel modda iptal imleçtekini envantere iade eder',
    localCancelled.cursor === null
      && local.inventory.reduce((n, sl) => n + (sl && sl.itemId === 'wood' ? sl.count : 0), 0) === 5);
  local.emit('inventoryLift', { index: 1, half: false });
  local.drops = [];
  local.emit('inventoryDrop', { x: 10, y: 20 });
  check('yerel modda panel dışına bırakma yere düşürür',
    local.cursor === null && local.drops.length === 1 && local.drops[0].x === 10 && local.drops[0].y === 20);

  local.inventory = new Array(objectSource.inventorySlots).fill(null);
  local.inventory[0] = { itemId: 'campfire', count: 1 };
  local.placed = [];
  const wetLocalScene = local.scene;
  wetLocalScene.terrain = { isWaterAt: () => true };
  local.emit('place', { itemId: 'campfire', x: 10, y: 10 });
  check('yerel modda su üstüne nesne yerleştirilemez',
    local.placed.length === 0 && local.inventory[0] && local.inventory[0].count === 1);
  wetLocalScene.terrain = { isWaterAt: () => false };

  local.dead = true;
  events.length = 0;
  local._handleRespawn();
  const teleport = events.find((e) => e.name === 'playerTeleport');
  check('yerel modda doğuş [-100, 100] karo → [-3200, 3200] piksel noktasına ışınlar',
    Boolean(teleport) && teleport.data.respawn === true
      && teleport.data.x % 32 === 0 && teleport.data.y % 32 === 0
      && teleport.data.x >= -3200 && teleport.data.x <= 3200
      && teleport.data.y >= -3200 && teleport.data.y <= 3200,
    teleport && teleport.data);
}

// --- 8. Arayüz: uzak oyuncu can barı, menü arka planı ayarları -------------
{
  const { RemotePlayer } = await import(new URL('../../src/entities/RemotePlayer.js', import.meta.url).href);
  const { isEnemySpawnActive, timeToMinutes } = await import(new URL('../../src/systems/MenuBackdrop.js', import.meta.url).href);
  const bar = {
    visible: false, depth: 0, fillCalls: 0, clearCalls: 0,
    clear() { this.clearCalls++; return this; },
    setVisible(v) { this.visible = v; return this; },
    setDepth(d) { this.depth = d; return this; },
    fillStyle() { return this; },
    fillRoundedRect() { this.fillCalls++; return this; }
  };
  const remote = {
    healthBar: bar,
    healthBarCfg: { width: 46, height: 5, offsetY: 86, trackColor: 3811864, fillColor: 14694703, borderColor: 0, borderAlpha: 0.55, borderPadding: 1 },
    sprite: { x: 100, y: 200 },
    health: 100, maxHealth: 100
  };
  RemotePlayer.prototype._drawHealthBar.call(remote, 3100);
  const hiddenFull = bar.visible === false;
  remote.health = 45;
  RemotePlayer.prototype._drawHealthBar.call(remote, 3100);
  const shownHalf = bar.visible === true && bar.depth === 9400 && bar.fillCalls >= 3;
  remote.health = 0;
  RemotePlayer.prototype._drawHealthBar.call(remote, 3100);
  const hiddenDead = bar.visible === false;
  check('uzak oyuncu can barı dolu/ölüyken gizli, hasarlıyken üstte görünür',
    hiddenFull && shownHalf && hiddenDead,
    { hiddenFull, shownHalf, hiddenDead, depth: bar.depth });
  check('yerel oyuncuda can barı çizimi yok',
    !Object.prototype.hasOwnProperty.call((await import(new URL('../../src/entities/Player.js', import.meta.url).href)).Player.prototype, '_drawHealthBar'));

  const menuCfg = getMenuBackgroundSettings();
  check('menü arka planı negatif rastgele başlangıç ve sağa kayma ayarına sahip',
    menuCfg.scrollSpeed > 0 && menuCfg.startMinX < 0 && menuCfg.startMaxX <= -1
      && menuCfg.startMinX <= menuCfg.startMaxX && menuCfg.creatureMax >= 0,
    menuCfg);
  const dayDef = { spawn: { startTime: '05:30', endTime: '09:00' } };
  const nightDef = { spawn: { startTime: '18:30', endTime: '04:00' } };
  check('menü yaratıkları yalnızca saat penceresi uygunsa doğar',
    isEnemySpawnActive(dayDef, timeToMinutes('06:30')) === true
      && isEnemySpawnActive(dayDef, timeToMinutes('10:00')) === false
      && isEnemySpawnActive(nightDef, timeToMinutes('23:00')) === true
      && isEnemySpawnActive(nightDef, timeToMinutes('02:00')) === true
      && isEnemySpawnActive(nightDef, timeToMinutes('12:00')) === false);
}

console.log(failed === 0 ? 'Dünya çarpışma eşdeğerlik testi geçti' : `Dünya çarpışma eşdeğerlik testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
