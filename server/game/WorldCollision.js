// Sunucu tarafi deterministik dunya carpismasi: istemcideki WorldGenerator,
// TerrainSystem ve ObjectLayer collider hesabinin ayni JSON verisinden
// birebir karsiligidir. Uretim/carpisma kurallari shared/worldRules.js'ten
// gelir; boylece istemci ve sunucu ayni matematiği paylasir.
const GameData = require('./GameData');
const Rules = require('../../shared/worldRules.js');

const FEET_OFFSET = Rules.FEET_OFFSET;
const WATER_FEET_OFFSET = Rules.WATER_FEET_OFFSET;
const PLAYER_RADIUS = Rules.PLAYER_RADIUS;

class WorldCollision {
  constructor() {
    const data = GameData.data || {};
    this.chunkSize = Number(data.chunkSize) || 16;
    this.tileSize = Number(data.tileSize) || 32;
    this.worldSize = this.chunkSize * this.tileSize;
    this.lake = (data.terrain && data.terrain.lake) || { chance: 0 };
    this.biomeConfig = data.biomes || null;
    this.terrainGround = (data.terrain && data.terrain.ground) || null;
    this.ruinConfig = (data.terrain && data.terrain.ruins) || null;
    this.renderConfig = data.render || null;
    this.objects = data.objects || {};
    this.objectOrder = Object.keys(this.objects);
    this.objectCache = new Map();
    this.lakeCache = new Map();
    this.colliderCache = new Map();
    this._groundTileCache = new Map();
  }

  chunkSeed(chunkX, chunkY, salt = 0) {
    return Rules.chunkSeed(chunkX, chunkY, salt);
  }

  seededRandom(seed) {
    return Rules.seededRandom(seed);
  }

  randomAt(chunkX, chunkY, salt = 0) {
    return Rules.randomAt(chunkX, chunkY, salt);
  }

  // --- Biyomlar (WorldGenerator.biomeAt ile birebir ayni) ------------------
  biomeAt(chunkX, chunkY) {
    return Rules.biomeAt(this.biomeConfig, chunkX, chunkY);
  }

  biomeDef(biomeId) {
    return Rules.biomeDef(this.biomeConfig, biomeId);
  }

  biomeSpawnMultiplier(biomeId, objectId) {
    return Rules.biomeSpawnMultiplier(this.biomeConfig, biomeId, objectId);
  }

  groundTextureAt(chunkX, chunkY) {
    const biome = this.biomeDef(this.biomeAt(chunkX, chunkY));
    const ground = (biome && biome.ground) || this.terrainGround;
    if (!ground || !ground.atlas) return '';
    return ground.atlas.replace('{n}', Rules.formatTileNumber(ground.n));
  }

  groundTileAtCell(chunkX, chunkY, col, row) {
    const key = `${chunkX},${chunkY}`;
    let tiles = this._groundTileCache.get(key);
    if (!tiles) {
      tiles = new Array(this.chunkSize * this.chunkSize);
      this._groundTileCache.set(key, tiles);
    }
    const index = row * this.chunkSize + col;
    if (tiles[index] !== undefined) return tiles[index];
    const tile = Rules.groundTileAtCell(
      this.biomeConfig,
      this.terrainGround,
      this.chunkSize,
      chunkX,
      chunkY,
      col,
      row
    );
    tiles[index] = tile;
    return tile;
  }

  groundTextureAtCell(chunkX, chunkY, col, row) {
    const tile = this.groundTileAtCell(chunkX, chunkY, col, row);
    if (tile.frame === null || tile.frame === undefined) return tile.texture;
    return tile.texture + '#' + tile.frame +
      (tile.flipX ? 'x' : '') + (tile.flipY ? 'y' : '');
  }

  // --- Su (TerrainSystem ile ayni göl uretimi) -----------------------------
  lakesAt(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    if (this.lakeCache.has(key)) return this.lakeCache.get(key);
    const lakes = Rules.lakesAt(this.chunkSize, this.lake, chunkX, chunkY);
    this.lakeCache.set(key, lakes);
    return lakes;
  }

  waterDepthAt(chunkX, chunkY, col, row) {
    return Rules.waterDepthAt(this.lakesAt(chunkX, chunkY), col, row);
  }

  waterInfoAt(chunkX, chunkY, col, row) {
    return Rules.waterInfoAt(this.lakesAt(chunkX, chunkY), col, row);
  }

  isWaterAt(worldX, worldY) {
    const x = Number(worldX);
    const y = Number(worldY);
    if (typeof Rules.isWaterAtPoint === 'function') {
      const isTileWater = (tx, ty) => {
        const chunkX = Math.floor(tx / this.chunkSize);
        const chunkY = Math.floor(ty / this.chunkSize);
        return (
          this.waterDepthAt(chunkX, chunkY, tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize) >= 0
        );
      };
      return Rules.isWaterAtPoint(x, y, this.tileSize, isTileWater);
    }
    const tx = Math.floor(x / this.tileSize);
    const ty = Math.floor(y / this.tileSize);
    const chunkX = Math.floor(tx / this.chunkSize);
    const chunkY = Math.floor(ty / this.chunkSize);
    return (
      this.waterDepthAt(chunkX, chunkY, tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize) >= 0
    );
  }

  // Dünya noktasındaki su türü ('lake' | 'large' | 'sea' | null).
  waterKindAt(worldX, worldY) {
    const tx = Math.floor((Number(worldX) || 0) / this.tileSize);
    const ty = Math.floor((Number(worldY) || 0) / this.tileSize);
    const chunkX = Math.floor(tx / this.chunkSize);
    const chunkY = Math.floor(ty / this.chunkSize);
    return this.waterInfoAt(chunkX, chunkY, tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize).kind;
  }

  // Verilen ayak noktasindaki konum su veya bir nesne collider'i ile engelli mi?
  // Rastgele dogus noktasi seciminde kullanilir.
  isBlockedAt(worldX, worldY) {
    return Rules.isPointBlocked(worldX, worldY, {
      isWaterAt: (x, y) => this.isWaterAt(x, y),
      colliders: this.collidersNear(Number(worldX) || 0, Number(worldY) || 0)
    });
  }

  // Verilen dünya noktası çevresindeki (chunk yarıçapı) harabe noktaları.
  ruinsNear(worldX, worldY, chunkRadius = 2) {
    if (!this.ruinConfig) return [];
    const cx = Math.floor((Number(worldX) || 0) / this.worldSize);
    const cy = Math.floor((Number(worldY) || 0) / this.worldSize);
    const radius = Math.max(0, Math.floor(Number(chunkRadius) || 0));
    const sites = [];
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const chunkX = cx + dx;
        const chunkY = cy + dy;
        const site = Rules.ruinAt(this.chunkSize, this.tileSize, this.ruinConfig, chunkX, chunkY);
        if (!site) continue;
        if (this.isWaterAt(site.x, site.y)) continue;
        const objects = this.generateObjects(chunkX, chunkY);
        const hasRuin = Boolean((objects.ruin_house && objects.ruin_house.length)
          || (objects.ruin_tent && objects.ruin_tent.length));
        if (!hasRuin) continue;
        sites.push({ ...site, objects });
      }
    }
    return sites;
  }

  // --- Nesne uretimi (WorldGenerator ile ayni deterministik akis) ----------
  generateObjects(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    if (this.objectCache.has(key)) return this.objectCache.get(key);
    const result = Rules.generateObjects({
      objects: this.objects,
      biomeConfig: this.biomeConfig,
      chunkSize: this.chunkSize,
      tileSize: this.tileSize,
      worldSize: this.worldSize,
      chunkX,
      chunkY,
      isWaterAt: (x, y) => this.isWaterAt(x, y),
      ruinConfig: this.ruinConfig
    });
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
        const colliderDef = Rules.resolveCollider(def, data.texture);
        const box = colliderDef && colliderDef.box;
        if (!box) continue;
        const w = Number(box.w) || 0;
        const h = Number(box.h) || 0;
        if (w <= 0 || h <= 0) continue;
        const left = Number.isFinite(box.left) ? box.left : 0;
        const top = Number.isFinite(box.top) ? box.top : 0;
        const offsetY = Number.isFinite(box.offsetY) ? box.offsetY : 0;
        const angle = Number.isFinite(box.angle) ? (box.angle * Math.PI) / 180 : 0;
        const groundY = data.y + Rules.resolveGroundOffset(def, data.texture);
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
