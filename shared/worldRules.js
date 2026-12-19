// İstemci ve sunucunun ortak deterministik dünya kuralları: chunk tohumu,
// göl üretimi, biyom seçimi, nesne spawn matematiği, zemin geçiş karoları,
// çarpışma/ayak izi çözümleme ve rastgele doğuş noktası.
//
// Tek dosya hem tarayıcı ESM (side-effect import + globalThis.MapexWorldRules)
// hem de CommonJS sunucu (require) tarafından kullanılabilir; böylece kural
// iki tarafta kopyalanmaz. Veri (biyom/göl/nesne ayarları) world.json'dan gelir.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MapexWorldRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // --- Paylaşılan sabitler --------------------------------------------------
  const PICKUP_RANGE = 60;        // oyuncu → yerdeki eşya / yerleştirilmiş nesne
  const PICKUP_TARGET_RANGE = 72; // hedeften hedefe toplu toplama payı
  const FEET_OFFSET = 34;         // oyuncu ayak noktası (sprite merkezinden)
  const WATER_FEET_OFFSET = 30;   // su kontrolünde kullanılan ayak ofseti
  const PLAYER_RADIUS = 12;       // oyuncu gövde yarıçapı
  const RESPAWN_TILE_SIZE = 32;
  const RESPAWN_MIN = -100;
  const RESPAWN_MAX = 100;
  const RESPAWN_ATTEMPTS = 80;
  const RESPAWN_GRID_STEP = 8;

  // --- Deterministik rastgelelik -------------------------------------------
  function chunkSeed(chunkX, chunkY, salt = 0) {
    let h = (chunkX * 374761393 + chunkY * 668265263 + salt * 2246822519) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = (h * 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  // mulberry32: küçük, hızlı tohumlu rastgele sayı üreteci.
  function seededRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomAt(chunkX, chunkY, salt = 0) {
    return seededRandom(chunkSeed(chunkX, chunkY, salt));
  }

  // --- Biyomlar ------------------------------------------------------------
  function biomeAt(cfg, chunkX, chunkY) {
    cfg = cfg || {};
    const list = cfg.list || {};
    const ids = Object.keys(list);
    if (!ids.length) return 'plains';
    const defaultBiome = list[cfg.default] ? cfg.default : ids[0];
    const radius = Math.max(0, Math.floor(Number(cfg.spawnPlainsRadiusChunks) || 0));
    if (radius > 0 && Math.abs(chunkX) <= radius && Math.abs(chunkY) <= radius) {
      return defaultBiome;
    }
    const size = Math.max(1, Math.floor(Number(cfg.regionSizeChunks) || 1));
    const rx = Math.floor(chunkX / size);
    const ry = Math.floor(chunkY / size);
    const seed = Number(cfg.seed) || 0;
    let h = (Math.imul(rx, 374761393) + Math.imul(ry, 668265263) + Math.imul(seed, 2246822519)) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    const roll = h / 4294967296;
    const order = Array.isArray(cfg.order) && cfg.order.length ? cfg.order : ids;
    const weights = cfg.weights || {};
    let total = 0;
    for (const id of order) {
      if (!list[id]) continue;
      const weight = weights[id] === undefined ? 1 : Math.max(0, Number(weights[id]) || 0);
      total += weight;
    }
    if (total <= 0) return defaultBiome;
    let acc = 0;
    for (const id of order) {
      if (!list[id]) continue;
      const weight = weights[id] === undefined ? 1 : Math.max(0, Number(weights[id]) || 0);
      acc += weight / total;
      if (roll < acc) return id;
    }
    return defaultBiome;
  }

  function biomeDef(cfg, biomeId) {
    cfg = cfg || {};
    const list = cfg.list || {};
    return list[biomeId] || list[cfg.default] || null;
  }

  function biomeSpawnMultiplier(cfg, biomeId, objectId) {
    const def = biomeDef(cfg, biomeId);
    const multipliers = (def && def.spawnMultipliers) || {};
    const value = multipliers[objectId];
    return value === undefined ? 1 : Math.max(0, Number(value) || 0);
  }

  // Tek haneli karo numaralarını dosya adına uygun biçime çevirir (4 → "04").
  function formatTileNumber(value) {
    const text = String(value);
    return text.length === 1 ? '0' + text : text;
  }

  // --- Biyom karoları (eski FieldsTile tileseti, 2x ölçek) -----------------
  // Kaynak karolar 32x32'dir ve 2x ölçekle 64x64 çizilir; mantıksal karo
  // boyutu 32 kalır. Böylece tek bir görsel karo, 2x2 mantıksal karoyu kaplar
  // (yani dört ayrı karo gibi görünür). Çöl ↔ doğal sınırı gürültüyle
  // zikzaklı ve iç içe geçer; bir chunk'ta yalnızca tek tür olma zorunluluğu
  // yoktur.
  function tileHash(gx, gy, seed) {
    let h = (Math.imul(gx, 374761393) + Math.imul(gy, 668265263) + Math.imul(seed, 2246822519)) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  function tileHash01(gx, gy, seed) {
    return tileHash(gx, gy, seed) / 4294967296;
  }

  // Yumuşak (bilineer, smoothstep) değer gürültüsü: 0..1.
  function smoothNoise(x, y, seed) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = tileHash01(x0, y0, seed);
    const b = tileHash01(x0 + 1, y0, seed);
    const c = tileHash01(x0, y0 + 1, seed);
    const d = tileHash01(x0 + 1, y0 + 1, seed);
    const top = a + (b - a) * sx;
    const bottom = c + (d - c) * sx;
    return top + (bottom - top) * sy;
  }

  function isDesertChunk(cfg, chunkX, chunkY) {
    return biomeAt(cfg, chunkX, chunkY) === 'desert';
  }

  // Çöl etkisi: chunk biyom alanının bilineer değeri + çok katmanlı gürültü.
  // 0..1 aralığında; 0.5 üstü kum karosudur. Bölge içlerinde 0/1'e yeterince
  // yaklaşır, sınırda gürültüyle dalgalanır.
  function desertValueAtTile(cfg, chunkSize, gx, gy) {
    cfg = cfg || {};
    const size = Math.max(1, Math.floor(Number(chunkSize) || 16));
    const seed = Number(cfg.seed) || 0;
    const px = (gx + 0.5) / size - 0.5;
    const py = (gy + 0.5) / size - 0.5;
    // Koordinat bükme: sınırın düz çizgi yerine kıvrımlı olmasını sağlar.
    const warpX = (smoothNoise(px * 0.28 + 3.1, py * 0.28 + 7.4, seed + 11) - 0.5) * 1.8;
    const warpY = (smoothNoise(px * 0.28 + 11.7, py * 0.28 + 2.3, seed + 23) - 0.5) * 1.8;
    const wx = px + warpX;
    const wy = py + warpY;
    const x0 = Math.floor(wx);
    const y0 = Math.floor(wy);
    const fx = wx - x0;
    const fy = wy - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const c00 = isDesertChunk(cfg, x0, y0) ? 1 : 0;
    const c10 = isDesertChunk(cfg, x0 + 1, y0) ? 1 : 0;
    const c01 = isDesertChunk(cfg, x0, y0 + 1) ? 1 : 0;
    const c11 = isDesertChunk(cfg, x0 + 1, y0 + 1) ? 1 : 0;
    const top = c00 + (c10 - c00) * sx;
    const bottom = c01 + (c11 - c01) * sx;
    const base = top + (bottom - top) * sy;
    const blend = cfg.tileset && cfg.tileset.blend ? cfg.tileset.blend : {};
    const cell = Math.max(2, Number(blend.cellTiles) || 13);
    const amp = Number.isFinite(Number(blend.noiseAmplitude))
      ? Math.max(0, Math.min(0.5, Number(blend.noiseAmplitude)))
      : 0.48;
    const n1 = smoothNoise(gx / cell, gy / cell, seed + 31) - 0.5;
    const n2 = smoothNoise(gx / (cell * 0.45), gy / (cell * 0.45), seed + 47) - 0.5;
    const n3 = smoothNoise(gx / (cell * 2.1), gy / (cell * 2.1), seed + 59) - 0.5;
    const noise = (n1 * 1.0 + n2 * 0.45 + n3 * 0.8) / 1.25;
    return base + noise * amp * 2;
  }

  function tileIsDesert(cfg, chunkSize, gx, gy) {
    return desertValueAtTile(cfg, chunkSize, gx, gy) > 0.5;
  }

  // Görsel karo bloğu: 32px kaynak 2x ölçekle 64px çizildiğinde 2x2
  // mantıksal karoyu kaplar. Çöl/doğal seçimi bu blok hizasında yapılır ki
  // komşu bloklar arasında boşluk kalmasın, aynı bloğun dört karosu aynı
  // dokuyu paylaşsın.
  function groundBlockSize(cfg) {
    const tileset = cfg && cfg.tileset;
    return Math.max(1, Math.floor(Number(tileset && tileset.blockTiles) || 1));
  }

  function groundBlockAnchor(cfg, gx, gy) {
    const block = groundBlockSize(cfg);
    return {
      block,
      gx: Math.floor((Number(gx) || 0) / block) * block,
      gy: Math.floor((Number(gy) || 0) / block) * block
    };
  }

  // Blok sınıflandırması bloğun merkezindeki mantıksal karodan yapılır;
  // komşu bloklar da aynı merkez örneklemesini kullanır.
  function groundBlockSample(anchor) {
    const offset = Math.floor(anchor.block / 2);
    return { x: anchor.gx + offset, y: anchor.gy + offset };
  }

  function groundBlockIsDesert(cfg, chunkSize, gx, gy) {
    const anchor = groundBlockAnchor(cfg, gx, gy);
    const sample = groundBlockSample(anchor);
    return tileIsDesert(cfg, chunkSize, sample.x, sample.y);
  }

  function groundBlockNeighborMask(cfg, chunkSize, anchor, sample, diagonals) {
    const block = anchor.block;
    const isNatural = (dx, dy) => !tileIsDesert(
      cfg,
      chunkSize,
      sample.x + dx * block,
      sample.y + dy * block
    );
    // Bit sırası: N=1, E=2, S=4, W=8 (köşelerde NW=1, NE=2, SW=4, SE=8).
    if (!diagonals) {
      return (isNatural(0, -1) ? 1 : 0)
        | (isNatural(1, 0) ? 2 : 0)
        | (isNatural(0, 1) ? 4 : 0)
        | (isNatural(-1, 0) ? 8 : 0);
    }
    return (isNatural(-1, -1) ? 1 : 0)
      | (isNatural(1, -1) ? 2 : 0)
      | (isNatural(-1, 1) ? 4 : 0)
      | (isNatural(1, 1) ? 8 : 0);
  }

  // Geçiş görseli: çöl bloğunun doğal komşularına bakan kenar/köşeleri
  // tileset'teki geçiş karolarıyla yumuşatılır. JSON'daki transitionTiles
  // (16 kenar maskesi) ve cornerTiles (16 köşe maskesi) kullanılır. Köşe
  // girdisi { tile, flipX, flipY } biçiminde aynalanmış karo da tanımlayabilir.
  function groundTransitionTile(cfg, chunkSize, anchor, sample, tileset) {
    const cardinal = groundBlockNeighborMask(cfg, chunkSize, anchor, sample, false);
    if (cardinal !== 0) {
      const list = tileset && tileset.transitionTiles;
      if (Array.isArray(list) && list[cardinal] !== undefined && list[cardinal] !== null) {
        const entry = list[cardinal];
        if (entry && typeof entry === 'object') {
          return {
            tile: entry.tile,
            flipX: Boolean(entry.flipX),
            flipY: Boolean(entry.flipY)
          };
        }
        return { tile: entry, flipX: false, flipY: false };
      }
    }
    const diagonal = groundBlockNeighborMask(cfg, chunkSize, anchor, sample, true);
    if (diagonal !== 0) {
      const corners = tileset && tileset.cornerTiles;
      if (Array.isArray(corners) && corners[diagonal] !== undefined && corners[diagonal] !== null) {
        const entry = corners[diagonal];
        if (entry && typeof entry === 'object') {
          return {
            tile: entry.tile,
            flipX: Boolean(entry.flipX),
            flipY: Boolean(entry.flipY)
          };
        }
        return { tile: entry, flipX: false, flipY: false };
      }
    }
    return {
      tile: tileset && tileset.desertTile !== undefined ? tileset.desertTile : 1,
      flipX: false,
      flipY: false
    };
  }

  // Dunya piksel koordinatindaki karoyu cöl olarak siniflandirir (görsel
  // 2x2 blok hizasına yuvarlanır).
  function tileIsDesertAtWorld(cfg, chunkSize, tileSize, x, y) {
    const size = Math.max(1, Number(tileSize) || 32);
    const gx = Math.floor((Number(x) || 0) / size);
    const gy = Math.floor((Number(y) || 0) / size);
    return groundBlockIsDesert(cfg, chunkSize, gx, gy);
  }

  // Karo için eski FieldsTile görselini seçer. Kaynak 32x32 görsel 2x
  // ölçekle 64x64 çizilir ve 2x2 mantıksal karoyu kaplar (kırpma yoktur).
  // Aynı 2x2 bloğun tüm karoları aynı seçimi döndürür.
  function groundTileAtCell(biomeConfig, terrainGround, chunkSize, chunkX, chunkY, col, row) {
    const cfg = biomeConfig || {};
    const tileset = cfg.tileset || null;
    const chunkTiles = Math.max(1, Math.floor(Number(chunkSize) || 16));
    const gx = chunkX * chunkTiles + col;
    const gy = chunkY * chunkTiles + row;
    if (!tileset || !tileset.atlas) {
      const biome = biomeDef(cfg, biomeAt(cfg, chunkX, chunkY));
      const ground = (biome && biome.ground) || terrainGround || null;
      const n = ground ? ground.n : null;
      return {
        texture: ground && ground.atlas ? ground.atlas.replace('{n}', formatTileNumber(n)) : '',
        frame: null,
        flipX: false,
        flipY: false,
        desert: false,
        scale: 1,
        blockTiles: 1,
        cropSize: 0
      };
    }
    const block = groundBlockSize(cfg);
    const anchor = groundBlockAnchor(cfg, gx, gy);
    const sample = groundBlockSample(anchor);
    const desert = tileIsDesert(cfg, chunkTiles, sample.x, sample.y);
    const selected = desert
      ? groundTransitionTile(cfg, chunkTiles, anchor, sample, tileset)
      : {
          tile: tileset.naturalTile !== undefined ? tileset.naturalTile : 38,
          flipX: false,
          flipY: false
        };
    const n = selected.tile;
    const sourceSize = Number(tileset.sourceSize) > 0 ? Number(tileset.sourceSize) : 32;
    const scale = Number(tileset.scale) > 0 ? Number(tileset.scale) : 1;
    return {
      texture: tileset.atlas.replace('{n}', formatTileNumber(n)),
      frame: null,
      flipX: Boolean(selected.flipX),
      flipY: Boolean(selected.flipY),
      desert,
      transition: desert,
      tileNumber: n,
      scale,
      sourceSize,
      blockTiles: block,
      blockCol: anchor.gx,
      blockRow: anchor.gy,
      cropSize: 0
    };
  }

  // Determinizm testleri için metin anahtarı.
  function groundTextureAtCell(biomeConfig, terrainGround, chunkSize, chunkX, chunkY, col, row) {
    return groundTileAtCell(biomeConfig, terrainGround, chunkSize, chunkX, chunkY, col, row).texture;
  }

  // --- Göller / su ---------------------------------------------------------
  function lakesAt(chunkSize, lakeCfg, chunkX, chunkY) {
    const cfg = lakeCfg || { chance: 0 };
    const rnd = randomAt(chunkX, chunkY, 3);
    const lakes = [];
    if (rnd() < (cfg.chance || 0)) {
      const cx = 5 + Math.floor(rnd() * 6);
      const cy = 5 + Math.floor(rnd() * 6);
      const clampCircle = (ccx, ccy, r) => ({
        cx: Math.max(r, Math.min(chunkSize - 1 - r, ccx)),
        cy: Math.max(r, Math.min(chunkSize - 1 - r, ccy)),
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
    return lakes;
  }

  function waterDepthAt(lakes, col, row) {
    let best = -1;
    for (const lake of lakes || []) {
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

  // --- Nesne çözümleme -----------------------------------------------------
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

  // --- Spawn / ayak izi ----------------------------------------------------
  function claimFootprint(x, y, def, texture, taken, tileSize) {
    const footprint = resolveFootprint(def, texture);
    const w = footprint ? footprint.w : 1;
    const h = footprint ? footprint.h : 1;
    const left = Math.floor((x - (w * tileSize) / 2) / tileSize);
    const right = Math.floor((x + (w * tileSize) / 2) / tileSize);
    const top = Math.floor((y - (h * tileSize) / 2) / tileSize);
    const bottom = Math.floor((y + (h * tileSize) / 2) / tileSize);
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

  function overlapsWater(x, y, def, texture, tileSize, isWaterAt) {
    if (typeof isWaterAt !== 'function') return false;
    const footprint = resolveFootprint(def, texture);
    const halfW = (footprint ? footprint.w : 1) * tileSize * 0.5;
    const halfH = (footprint ? footprint.h : 1) * tileSize * 0.5;
    return isWaterAt(x - halfW, y - halfH) || isWaterAt(x + halfW, y - halfH) ||
      isWaterAt(x - halfW, y + halfH) || isWaterAt(x + halfW, y + halfH) ||
      isWaterAt(x, y);
  }

  // Bir nesne türünün chunk'taki örneklerini üretir (istemci/sunucu aynı).
  function generateSpawn(options) {
    const {
      id, def, chunkX, chunkY, chunkSize, tileSize, worldSize,
      taken, chanceOverride, isWaterAt, disallowDesert, isDesertAt
    } = options;
    const spawn = def && def.spawn;
    if (!spawn) return [];
    const baseChance = chanceOverride === undefined ? spawn.chance : chanceOverride;
    if (!(baseChance > 0)) return [];
    const rnd = randomAt(chunkX, chunkY, spawn.salt || 0);
    const cells = spawn.cells || chunkSize;
    const cellW = worldSize / cells;
    const chunkMinX = chunkX * worldSize;
    const chunkMinY = chunkY * worldSize;
    const chunkMaxX = chunkMinX + worldSize;
    const chunkMaxY = chunkMinY + worldSize;
    const isBig = spawn.size === 'big';
    const clusterStep = Math.max(2, Math.floor(cells / (isBig ? 2.2 : 3.5)));
    const localRadius = Math.max(cellW * 0.9, cellW * (isBig ? 1.6 : 2.2));
    const list = [];

    for (let cy = 0; cy < cells; cy += clusterStep) {
      for (let cx = 0; cx < cells; cx += clusterStep) {
        const regionNoise = rnd();
        const effectiveChance = Math.min(0.95, baseChance * (0.7 + regionNoise * 0.9));
        if (regionNoise > effectiveChance) continue;

        const centerX = chunkMinX + (cx + 0.5 + (rnd() - 0.5) * 0.8) * cellW;
        const centerY = chunkMinY + (cy + 0.5 + (rnd() - 0.5) * 0.8) * cellW;
        const clusterCount = isBig ? 1 + Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 3);

        for (let i = 0; i < clusterCount; i++) {
          const x = centerX + (rnd() - 0.5) * localRadius * 2;
          const y = centerY + (rnd() - 0.5) * localRadius * 2;
          if (x < chunkMinX || y < chunkMinY || x > chunkMaxX || y > chunkMaxY) continue;

          const texture = pickTexture(def, rnd);
          // Cölde yasak türler yalnızca cöl karosunda engellenir; dogal
          // karolarda (cöl chunk'i icinde bile) görünebilir.
          if (disallowDesert && typeof isDesertAt === 'function' && isDesertAt(x, y)) continue;
          if (overlapsWater(x, y, def, texture, tileSize, isWaterAt)) continue;
          if (!spawn.noClaim && !claimFootprint(x, y, def, texture, taken, tileSize)) continue;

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

  // Tüm veri odaklı nesne türlerini tek geçişte üretir (JSON anahtar sırası).
  function generateObjects(options) {
    const {
      objects, biomeConfig, chunkSize, tileSize, worldSize, chunkX, chunkY, isWaterAt
    } = options;
    const result = {};
    const taken = new Set();
    const biomeId = biomeAt(biomeConfig, chunkX, chunkY);
    const safeTileSize = Math.max(1, Number(tileSize) || 32);
    const isDesertAt = typeof options.isDesertAt === 'function'
      ? options.isDesertAt
      : (biomeConfig
        ? (x, y) => tileIsDesertAtWorld(biomeConfig, chunkSize, safeTileSize, x, y)
        : null);
    for (const [id, def] of Object.entries(objects || {})) {
      if (!def || !def.spawn || !(def.spawn.chance > 0)) continue;
      const desertBlocked = biomeSpawnMultiplier(biomeConfig, 'desert', id) <= 0;
      let multiplier = biomeSpawnMultiplier(biomeConfig, biomeId, id);
      // Çölün sıfır çarpanı chunk genelinde bitkiyi silmek yerine karo
      // düzeyinde dışlar; böylece çöl içindeki doğal cepler yeşil kalır.
      if (desertBlocked && biomeId === 'desert' && isDesertAt) multiplier = 1;
      const chance = def.spawn.chance * multiplier;
      if (!(chance > 0)) continue;
      result[id] = generateSpawn({
        id, def, chunkX, chunkY, chunkSize, tileSize, worldSize,
        taken, chanceOverride: chance, isWaterAt,
        disallowDesert: desertBlocked, isDesertAt
      });
    }
    return result;
  }

  // --- Çarpışma / doğuş noktası -------------------------------------------
  function isPointBlocked(x, y, options = {}) {
    const wx = Number(x);
    const wy = Number(y);
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return true;
    const feetOffset = Number.isFinite(Number(options.feetOffset)) ? Number(options.feetOffset) : FEET_OFFSET;
    const waterFeetOffset = Number.isFinite(Number(options.waterFeetOffset))
      ? Number(options.waterFeetOffset) : WATER_FEET_OFFSET;
    const radius = Number.isFinite(Number(options.radius)) ? Number(options.radius) : PLAYER_RADIUS;
    if (typeof options.isWaterAt === 'function' && options.isWaterAt(wx, wy + waterFeetOffset)) {
      return true;
    }
    const rawColliders = options.colliders;
    const colliders = rawColliders && typeof rawColliders.values === 'function'
      ? Array.from(rawColliders.values())
      : (rawColliders || []);
    const feetY = wy + feetOffset;
    for (const rect of colliders) {
      if (!rect) continue;
      if (rect.angle) {
        const cos = Math.cos(rect.angle);
        const sin = Math.sin(rect.angle);
        const dx = wx - rect.cx;
        const dy = feetY - rect.cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        if (Math.abs(lx) <= rect.w / 2 + radius && Math.abs(ly) <= rect.h / 2 + radius) {
          return true;
        }
      } else if (
        wx >= rect.x - radius && wx <= rect.x + rect.w + radius &&
        feetY >= rect.y - radius && feetY <= rect.y + rect.h + radius
      ) {
        return true;
      }
    }
    return false;
  }

  // Ölüm sonrası rastgele doğuş noktası: karo koordinatları [-100, 100]
  // aralığında tam sayıdır ve tileSize (32px) ile dünya pikseline çevrilir.
  // Engel/su kontrolü çağıran taraftan piksel koordinatıyla gelir.
  function pickRespawnPoint(options = {}) {
    const min = Number.isFinite(Number(options.min)) ? Number(options.min) : RESPAWN_MIN;
    const maxRaw = Number.isFinite(Number(options.max)) ? Number(options.max) : RESPAWN_MAX;
    const max = Math.max(min, maxRaw);
    const tileSize = Number(options.tileSize) > 0 ? Number(options.tileSize) : RESPAWN_TILE_SIZE;
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const isBlocked = typeof options.isBlocked === 'function' ? options.isBlocked : () => false;
    const attempts = Math.max(1, Math.floor(Number(options.attempts) || RESPAWN_ATTEMPTS));
    const roll = () => {
      const value = Math.floor(min + random() * (max - min + 1));
      return Math.max(min, Math.min(max, value));
    };
    const toPoint = (tileX, tileY) => ({
      x: tileX * tileSize,
      y: tileY * tileSize,
      tileX,
      tileY
    });
    for (let i = 0; i < attempts; i++) {
      const tileX = roll();
      const tileY = roll();
      const point = toPoint(tileX, tileY);
      if (!isBlocked(point.x, point.y)) return point;
    }
    const step = Math.max(1, Math.floor(Number(options.gridStep) || RESPAWN_GRID_STEP));
    for (let tileY = min; tileY <= max; tileY += step) {
      for (let tileX = min; tileX <= max; tileX += step) {
        const point = toPoint(tileX, tileY);
        if (!isBlocked(point.x, point.y)) return point;
      }
    }
    return { x: 0, y: 0, tileX: 0, tileY: 0 };
  }

  return {
    PICKUP_RANGE,
    PICKUP_TARGET_RANGE,
    FEET_OFFSET,
    WATER_FEET_OFFSET,
    PLAYER_RADIUS,
    RESPAWN_TILE_SIZE,
    RESPAWN_MIN,
    RESPAWN_MAX,
    chunkSeed,
    seededRandom,
    randomAt,
    biomeAt,
    biomeDef,
    biomeSpawnMultiplier,
    formatTileNumber,
    smoothNoise,
    tileHash,
    desertValueAtTile,
    tileIsDesert,
    groundBlockSize,
    groundBlockAnchor,
    groundBlockSample,
    groundBlockIsDesert,
    groundBlockNeighborMask,
    groundTransitionTile,
    tileIsDesertAtWorld,
    groundTileAtCell,
    groundTextureAtCell,
    lakesAt,
    waterDepthAt,
    resolveVariant,
    resolveFootprint,
    resolveCollider,
    resolveGroundOffset,
    pickTexture,
    claimFootprint,
    overlapsWater,
    generateSpawn,
    generateObjects,
    isPointBlocked,
    pickRespawnPoint
  };
});
