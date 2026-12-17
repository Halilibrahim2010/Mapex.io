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

const objectSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'objectDefs.json'), 'utf8'));
const { loadGameData, resolveCollider, resolveGroundOffset } = await import(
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

console.log(failed === 0 ? 'Dünya çarpışma eşdeğerlik testi geçti' : `Dünya çarpışma eşdeğerlik testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
