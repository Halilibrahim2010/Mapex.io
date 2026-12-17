// Sunucu tarafi deterministik dunya carpismasi: istemcideki WorldGenerator,
// TerrainSystem ve ObjectLayer collider hesabinin ayni JSON verisinden
// birebir karsiligidir. Dusmanlar suyu ve tum nesne hitbox'larini oyuncuyla
// ayni sekilde engel olarak gorur.
const GameData = require('./GameData');

const FEET_OFFSET = 34;
const WATER_FEET_OFFSET = 30;
const PLAYER_RADIUS = 12;

function resolveVariant(def, texture) {
  if (!def || !Array.isArray(def.variants) || !texture) return null;
  for (const variant of def.variants) {
    if (variant && variant.texture === texture) return variant;
  }
  return null;
}

function resolveFootprint(def, texture) {
  const variant = resolveVariant(def, texture);
  if (variant && (variant.footprint || variant.shape)) return variant.footprint || variant.shape;
  return (def && (def.footprint || def.shape)) || { w: 1, h: 1 };
}

function resolveCollider(def, texture) {
  const variant = resolveVariant(def, texture);
  if (variant && variant.sprite && variant.sprite.box) return variant.sprite;
  return def && def.sprite ? def.sprite : null;
}

function resolveGroundOffset(def, texture) {
  const variant = resolveVariant(def, texture);
  if (variant && variant.sprite && variant.sprite.groundOffset !== undefined) {
    return variant.sprite.groundOffset;
  }
  return def && def.sprite && def.sprite.groundOffset !== undefined
    ? def.sprite.groundOffset
    : 0;
}

function pickTexture(def, rnd) {
  const textures = (def && def.sprite && def.sprite.textures) || [];
  if (!textures.length) return def && def.id ? def.id : null;
  return textures[Math.min(textures.length - 1, Math.floor(rnd() * textures.length))];
}

class WorldCollision {
  constructor() {
    const data = GameData.data || {};
    this.chunkSize = Number(data.chunkSize) || 16;
    this.tileSize = Number(data.tileSize) || 32;
    this.worldSize = this.chunkSize * this.tileSize;
    this.lake = (data.terrain && data.terrain.lake) || { chance: 0 };
    this.objects = data.objects || {};
    this.objectOrder = Object.keys(this.objects);
    this.objectCache = new Map();
    this.lakeCache = new Map();
    this.colliderCache = new Map();
  }

  chunkSeed(chunkX, chunkY, salt = 0) {
    let h = (chunkX * 374761393 + chunkY * 668265263 + salt * 2246822519) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = (h * 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  seededRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  randomAt(chunkX, chunkY, salt = 0) {
    return this.seededRandom(this.chunkSeed(chunkX, chunkY, salt));
  }

  // --- Su (TerrainSystem ile ayni göl uretimi) -----------------------------
  lakesAt(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    if (this.lakeCache.has(key)) return this.lakeCache.get(key);
    const rnd = this.randomAt(chunkX, chunkY, 3);
    const cfg = this.lake;
    const lakes = [];
    if (rnd() < (cfg.chance || 0)) {
      const cx = 5 + Math.floor(rnd() * 6);
      const cy = 5 + Math.floor(rnd() * 6);
      const clampCircle = (ccx, ccy, r) => ({
        cx: Math.max(r, Math.min(this.chunkSize - 1 - r, ccx)),
        cy: Math.max(r, Math.min(this.chunkSize - 1 - r, ccy)),
        r
      });
      const circles = [
        clampCircle(cx, cy, (cfg.minRadius || 2) + Math.floor(rnd() * (cfg.radiusSpread || 0)))
      ];
      const lobes = (cfg.minLobes || 1) + Math.floor(rnd() * (cfg.lobeSpread || 0));
      for (let i = 0; i < lobes; i++) {
        const ox = cx + Math.floor(rnd() * 5) - 2;
        const oy = cy + Math.floor(rnd() * 5) - 2;
        circles.push(
          clampCircle(
            ox,
            oy,
            (cfg.lobeMinRadius || 1) + Math.floor(rnd() * (cfg.lobeRadiusSpread || 0))
          )
        );
      }
      lakes.push({ circles });
    }
    this.lakeCache.set(key, lakes);
    return lakes;
  }

  waterDepthAt(chunkX, chunkY, col, row) {
    let best = -1;
    for (const lake of this.lakesAt(chunkX, chunkY)) {
      for (const circle of lake.circles) {
        const dx = col - circle.cx;
        const dy = row - circle.cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= circle.r) {
          const depth = 1 - dist / circle.r;
          if (depth > best) best = depth;
        }
      }
    }
    return best;
  }

  isWaterAt(worldX, worldY) {
    const tx = Math.floor(worldX / this.tileSize);
    const ty = Math.floor(worldY / this.tileSize);
    const chunkX = Math.floor(tx / this.chunkSize);
    const chunkY = Math.floor(ty / this.chunkSize);
    return (
      this.waterDepthAt(chunkX, chunkY, tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize) >= 0
    );
  }

  // --- Nesne uretimi (WorldGenerator ile ayni deterministik akis) ----------
  _generateSpawn(id, def, chunkX, chunkY, taken) {
    const spawn = def.spawn;
    if (!spawn || !spawn.chance) return [];
    const rnd = this.randomAt(chunkX, chunkY, spawn.salt || 0);
    const cells = spawn.cells || this.chunkSize;
    const cellW = this.worldSize / cells;
    const chunkMinX = chunkX * this.worldSize;
    const chunkMinY = chunkY * this.worldSize;
    const chunkMaxX = chunkMinX + this.worldSize;
    const chunkMaxY = chunkMinY + this.worldSize;
    const isBig = spawn.size === 'big';
    const clusterStep = Math.max(2, Math.floor(cells / (isBig ? 2.2 : 3.5)));
    const localRadius = Math.max(cellW * 0.9, cellW * (isBig ? 1.6 : 2.2));
    const list = [];

    for (let cy = 0; cy < cells; cy += clusterStep) {
      for (let cx = 0; cx < cells; cx += clusterStep) {
        const regionNoise = rnd();
        const effectiveChance = Math.min(0.95, spawn.chance * (0.7 + regionNoise * 0.9));
        if (regionNoise > effectiveChance) continue;

        const centerX = chunkMinX + (cx + 0.5 + (rnd() - 0.5) * 0.8) * cellW;
        const centerY = chunkMinY + (cy + 0.5 + (rnd() - 0.5) * 0.8) * cellW;
        const clusterCount = isBig ? 1 + Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 3);

        for (let i = 0; i < clusterCount; i++) {
          const x = centerX + (rnd() - 0.5) * localRadius * 2;
          const y = centerY + (rnd() - 0.5) * localRadius * 2;
          if (x < chunkMinX || y < chunkMinY || x > chunkMaxX || y > chunkMaxY) continue;

          const texture = pickTexture(def, rnd);
          if (this._overlapsWater(x, y, def, texture)) continue;
          if (!this._claimFootprint(x, y, def, texture, taken)) continue;

          list.push({
            itemId: id,
            size: spawn.size || 'small',
            isBig,
            texture,
            x,
            y,
            chunkX,
            chunkY,
            index: list.length
          });
        }
      }
    }
    return list;
  }

  _claimFootprint(x, y, def, texture, taken) {
    const footprint = resolveFootprint(def, texture);
    const w = footprint ? footprint.w : 1;
    const h = footprint ? footprint.h : 1;
    const left = Math.floor((x - (w * this.tileSize) / 2) / this.tileSize);
    const right = Math.floor((x + (w * this.tileSize) / 2) / this.tileSize);
    const top = Math.floor((y - (h * this.tileSize) / 2) / this.tileSize);
    const bottom = Math.floor((y + (h * this.tileSize) / 2) / this.tileSize);
    for (let ty = top; ty <= bottom; ty++) {
      for (let tx = left; tx <= right; tx++) {
        if (taken.has(`${tx},${ty}`)) return false;
      }
    }
    for (let ty = top; ty <= bottom; ty++) {
      for (let tx = left; tx <= right; tx++) {
        taken.add(`${tx},${ty}`);
      }
    }
    return true;
  }

  _overlapsWater(x, y, def, texture) {
    const footprint = resolveFootprint(def, texture);
    const halfW = (footprint ? footprint.w : 1) * this.tileSize * 0.5;
    const halfH = (footprint ? footprint.h : 1) * this.tileSize * 0.5;
    return (
      this.isWaterAt(x - halfW, y - halfH) ||
      this.isWaterAt(x + halfW, y - halfH) ||
      this.isWaterAt(x - halfW, y + halfH) ||
      this.isWaterAt(x + halfW, y + halfH) ||
      this.isWaterAt(x, y)
    );
  }

  generateObjects(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    if (this.objectCache.has(key)) return this.objectCache.get(key);
    const result = {};
    const taken = new Set();
    for (const id of this.objectOrder) {
      const def = this.objects[id];
      if (def && def.spawn && def.spawn.chance > 0) {
        result[id] = this._generateSpawn(id, def, chunkX, chunkY, taken);
      }
    }
    this.objectCache.set(key, result);
    return result;
  }

  collidersAtChunk(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    if (this.colliderCache.has(key)) return this.colliderCache.get(key);
    const perType = this.generateObjects(chunkX, chunkY);
    const colliders = [];
    for (const [type, list] of Object.entries(perType)) {
      const def = this.objects[type];
      if (!def) continue;
      for (const data of list) {
        const colliderDef = resolveCollider(def, data.texture);
        const box = colliderDef && colliderDef.box;
        if (!box) continue;
        const w = Number(box.w) || 0;
        const h = Number(box.h) || 0;
        if (w <= 0 || h <= 0) continue;
        const left = Number.isFinite(box.left) ? box.left : 0;
        const top = Number.isFinite(box.top) ? box.top : 0;
        const offsetY = Number.isFinite(box.offsetY) ? box.offsetY : 0;
        const angle = Number.isFinite(box.angle) ? (box.angle * Math.PI) / 180 : 0;
        const groundY = data.y + resolveGroundOffset(def, data.texture);
        const cx = data.x + left;
        const cy = groundY + top - h / 2 + offsetY;
        colliders.push({
          id: `${type}:${chunkX},${chunkY}:${data.index}`,
          x: cx - w / 2,
          y: cy - h / 2,
          w,
          h,
          cx,
          cy,
          angle
        });
      }
    }
    this.colliderCache.set(key, colliders);
    return colliders;
  }

  collidersNear(worldX, worldY) {
    const cx = Math.floor(worldX / this.worldSize);
    const cy = Math.floor(worldY / this.worldSize);
    const result = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.collidersAtChunk(cx + dx, cy + dy);
        for (const collider of list) result.push(collider);
      }
    }
    return result;
  }

  // --- Oyuncuyla ayni carpisma cozumu --------------------------------------
  resolveRect(entity, rect) {
    const feetX = entity.x;
    const feetY = entity.y + FEET_OFFSET;
    if (rect.angle) {
      const cos = Math.cos(rect.angle);
      const sin = Math.sin(rect.angle);
      const hw = rect.w / 2;
      const hh = rect.h / 2;
      const dx = feetX - rect.cx;
      const dy = feetY - rect.cy;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      const closestX = Math.max(-hw, Math.min(lx, hw));
      const closestY = Math.max(-hh, Math.min(ly, hh));
      const ddx = lx - closestX;
      const ddy = ly - closestY;
      const distance = Math.hypot(ddx, ddy);
      if (distance >= PLAYER_RADIUS) return;
      let newLx;
      let newLy;
      if (distance > 0.001) {
        const push = (PLAYER_RADIUS - distance) / distance;
        newLx = lx + ddx * push;
        newLy = ly + ddy * push;
      } else {
        const outLeft = lx + hw;
        const outRight = hw - lx;
        const outTop = ly + hh;
        const outBottom = hh - ly;
        const min = Math.min(outLeft, outRight, outTop, outBottom);
        if (min === outTop) { newLx = lx; newLy = ly - outTop - PLAYER_RADIUS; }
        else if (min === outBottom) { newLx = lx; newLy = ly + outBottom + PLAYER_RADIUS; }
        else if (min === outLeft) { newLx = lx - outLeft - PLAYER_RADIUS; newLy = ly; }
        else { newLx = lx + outRight + PLAYER_RADIUS; newLy = ly; }
      }
      const ndx = newLx * cos - newLy * sin;
      const ndy = newLx * sin + newLy * cos;
      entity.x = Math.round(rect.cx + ndx);
      entity.y = Math.round(rect.cy + ndy - FEET_OFFSET);
      return;
    }

    const closestX = Math.max(rect.x, Math.min(feetX, rect.x + rect.w));
    const closestY = Math.max(rect.y, Math.min(feetY, rect.y + rect.h));
    const dx = feetX - closestX;
    const dy = feetY - closestY;
    const distance = Math.hypot(dx, dy);
    if (distance >= PLAYER_RADIUS) return;
    if (distance > 0.001) {
      const push = (PLAYER_RADIUS - distance) / distance;
      entity.x = Math.round(feetX + dx * push);
      entity.y = Math.round(feetY + dy * push - FEET_OFFSET);
      return;
    }
    const outLeft = feetX - rect.x;
    const outRight = rect.x + rect.w - feetX;
    const outTop = feetY - rect.y;
    const outBottom = rect.y + rect.h - feetY;
    const min = Math.min(outLeft, outRight, outTop, outBottom);
    if (min === outTop) {
      entity.y = Math.round(rect.y - PLAYER_RADIUS - FEET_OFFSET);
    } else if (min === outBottom) {
      entity.y = Math.round(rect.y + rect.h + PLAYER_RADIUS - FEET_OFFSET);
    } else if (min === outLeft) {
      entity.x = Math.round(rect.x - PLAYER_RADIUS);
    } else {
      entity.x = Math.round(rect.x + rect.w + PLAYER_RADIUS);
    }
  }

  // Oyuncuyla ayni su kısıtlamasi + tum nesne hitbox'lari.
  resolveEntity(entity, fromX, fromY) {
    let nextX = entity.x;
    let nextY = entity.y;
    // Oyuncu su kontrolunu ayak noktasinin 30px altinda yapar (Player._resolveWater).
    if (this.isWaterAt(nextX, nextY + WATER_FEET_OFFSET)) {
      if (!this.isWaterAt(nextX, fromY + WATER_FEET_OFFSET)) {
        nextY = fromY;
      } else if (!this.isWaterAt(fromX, nextY + WATER_FEET_OFFSET)) {
        nextX = fromX;
      } else {
        nextX = fromX;
        nextY = fromY;
      }
    }
    entity.x = nextX;
    entity.y = nextY;
    for (const rect of this.collidersNear(entity.x, entity.y)) {
      this.resolveRect(entity, rect);
    }
    return entity;
  }
}

module.exports = { WorldCollision, FEET_OFFSET, WATER_FEET_OFFSET, PLAYER_RADIUS };
