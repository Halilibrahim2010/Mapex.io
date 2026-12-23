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
  const MAX_DROPS = 200;          // dünyada aynı anda yerde durabilecek eşya sınırı
  const FEET_OFFSET = 34;         // oyuncu ayak noktası (sprite merkezinden)
  const WATER_FEET_OFFSET = 30;   // su kontrolünde kullanılan ayak ofseti
  const WATER_COLLISION_MARGIN = 14; // su collider'ının karaya doğru genişlemesi (px)
  const PLAYER_RADIUS = 12;       // oyuncu gövde yarıçapı
  const RESPAWN_TILE_SIZE = 32;
  const RESPAWN_MIN = -100;
  const RESPAWN_MAX = 100;
  const RESPAWN_ATTEMPTS = 80;
  const RESPAWN_GRID_STEP = 8;
  const CRAFT_STATION_RANGE = 180; // kamp ateşi gibi üretim istasyonlarına yakınlık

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
  // Su gövdeleri üç kademedir:
  //   lake  : mevcut küçük, tek chunk'a sığan göller (nadir balık şansı düşük)
  //   large : birden çok chunk'a yayılan büyük göller (bölge başına deterministik)
  //   sea   : çok büyük, pratikte ucu görünmeyen denizler (çok nadir)
  // Büyük göl ve denizler bölge (region) tohumundan üretilir; her chunk yalnızca
  // kendisine değen gövdeleri yerel koordinatlara çevirerek görür. Gövde
  // şekilleri harmonik salınımlarla düzensiz/zigzag yapılır; birbirine yakın
  // gövdeler öncelik sırasına göre (deniz > büyük göl > küçük göl) elenerek
  // birleşmeleri ve aradaki boşluğun kapanması engellenir.
  const WATER_KIND_RANK = { lake: 1, large: 2, sea: 3 };
  const DEFAULT_WATER_SHAPE = {
    wobble: 0.34,
    frequencies: [3, 5, 7, 11],
    weights: [0.4, 0.3, 0.2, 0.1]
  };
  const WATER_REGION_OFFSET_RATIO = 0.35; // bölge merkezinden maksimum eksen kayması

  function resolveWaterShape(cfg) {
    const raw = (cfg && cfg.shape) || {};
    const wobbleValue = Number(raw.wobble);
    const wobble = Number.isFinite(wobbleValue)
      ? Math.max(0, Math.min(0.5, wobbleValue))
      : DEFAULT_WATER_SHAPE.wobble;
    let frequencies = DEFAULT_WATER_SHAPE.frequencies.slice();
    let weights = DEFAULT_WATER_SHAPE.weights.slice();
    if (Array.isArray(raw.frequencies) && raw.frequencies.length === 4) {
      frequencies = raw.frequencies.map((value) => Math.max(1, Math.floor(Number(value) || 1)));
    }
    if (Array.isArray(raw.weights) && raw.weights.length === 4) {
      weights = raw.weights.map((value) => Math.max(0, Number(value) || 0));
      const total = weights.reduce((sum, value) => sum + value, 0);
      if (total > 0) weights = weights.map((value) => value / total);
      else weights = DEFAULT_WATER_SHAPE.weights.slice();
    }
    return { wobble, frequencies, weights };
  }

  function assignCircleShape(circle, rnd, shape) {
    if (!circle || !shape || !(shape.wobble > 0)) return circle;
    circle.wobble = shape.wobble;
    circle.frequencies = shape.frequencies.slice();
    circle.weights = shape.weights.slice();
    circle.phases = [
      rnd() * Math.PI * 2,
      rnd() * Math.PI * 2,
      rnd() * Math.PI * 2,
      rnd() * Math.PI * 2
    ];
    return circle;
  }

  function circleOuterRadius(circle) {
    const r = Number(circle && circle.r) || 0;
    if (!(r > 0)) return 0;
    const wobble = Math.max(0, Math.min(0.5, Number(circle.wobble) || 0));
    return r * (1 + wobble);
  }

  function circleRadiusAt(circle, col, row) {
    const r = Number(circle && circle.r) || 0;
    if (!(r > 0)) return 0;
    const wobble = Number(circle.wobble) || 0;
    if (!(wobble > 0)) return r;
    const freqs = Array.isArray(circle.frequencies) && circle.frequencies.length
      ? circle.frequencies : DEFAULT_WATER_SHAPE.frequencies;
    const weights = Array.isArray(circle.weights) && circle.weights.length
      ? circle.weights : DEFAULT_WATER_SHAPE.weights;
    const phases = circle.phases || [];
    const dx = col - circle.cx;
    const dy = row - circle.cy;
    const angle = Math.atan2(dy, dx);
    let wave = 0;
    for (let i = 0; i < freqs.length; i++) {
      wave += Math.sin(angle * freqs[i] + (phases[i] || 0)) * weights[i];
    }
    wave = Math.max(-1, Math.min(1, wave));
    return r * (1 + wobble * wave);
  }

  // Küçük göl: eski rastgelelik akışı korunarak küresel karo koordinatında
  // gövde üretir (şekil fazları geometri bittikten sonra atanır).
  function smallWaterBody(chunkSize, cfg, chunkX, chunkY, shape) {
    const rnd = randomAt(chunkX, chunkY, 3);
    if (!(rnd() < (cfg.chance || 0))) return null;
    const cx = 5 + Math.floor(rnd() * 6);
    const cy = 5 + Math.floor(rnd() * 6);
    const clampCircle = (ccx, ccy, r) => ({
      cx: Math.max(r, Math.min(chunkSize - 1 - r, ccx)),
      cy: Math.max(r, Math.min(chunkSize - 1 - r, ccy)),
      r
    });
    const rawCircles = [
      clampCircle(cx, cy, (cfg.minRadius || 2) + Math.floor(rnd() * (cfg.radiusSpread || 0)))
    ];
    const lobes = (cfg.minLobes || 1) + Math.floor(rnd() * (cfg.lobeSpread || 0));
    for (let i = 0; i < lobes; i++) {
      const ox = cx + Math.floor(rnd() * 5) - 2;
      const oy = cy + Math.floor(rnd() * 5) - 2;
      rawCircles.push(
        clampCircle(
          ox,
          oy,
          (cfg.lobeMinRadius || 1) + Math.floor(rnd() * (cfg.lobeRadiusSpread || 0))
        )
      );
    }
    const originX = chunkX * chunkSize;
    const originY = chunkY * chunkSize;
    const circles = rawCircles.map((circle) => assignCircleShape({
      cx: originX + circle.cx,
      cy: originY + circle.cy,
      r: circle.r
    }, rnd, shape));
    return { kind: 'lake', chunkX, chunkY, sortX: chunkX, sortY: chunkY, circles };
  }

  // Bölge (region) koordinatından deterministik su gövdesi üretir. Dönüş:
  // { kind, circles:[{cx,cy,r,...}] } (koordinatlar karo/global) veya null.
  function regionWaterBody(chunkSize, spec, kind, salt, regionX, regionY, shape) {
    if (!spec || !(Number(spec.chance) > 0)) return null;
    const regionChunks = Math.max(1, Math.floor(Number(spec.regionChunks) || 6));
    const rnd = seededRandom(chunkSeed(regionX, regionY, salt));
    if (rnd() >= Number(spec.chance)) return null;
    const regionTiles = regionChunks * chunkSize;
    const offsetX = (rnd() - 0.5) * regionTiles * 0.7;
    const offsetY = (rnd() - 0.5) * regionTiles * 0.7;
    const cx = (regionX + 0.5) * regionTiles + offsetX;
    const cy = (regionY + 0.5) * regionTiles + offsetY;
    const baseR = (Number(spec.minRadius) || 5)
      + rnd() * (Number(spec.radiusSpread) || 0);
    const circles = [{ cx, cy, r: baseR }];
    const lobeCount = Math.max(0, Math.floor(Number(spec.minLobes) || 0))
      + Math.floor(rnd() * (Number(spec.lobeSpread) || 0));
    for (let i = 0; i < lobeCount; i++) {
      const angle = rnd() * Math.PI * 2;
      const dist = baseR * (0.45 + rnd() * 0.5);
      circles.push({
        cx: cx + Math.cos(angle) * dist,
        cy: cy + Math.sin(angle) * dist,
        r: (Number(spec.lobeMinRadius) || 2) + rnd() * (Number(spec.lobeRadiusSpread) || 0)
      });
    }
    const shapeCfg = shape || resolveWaterShape(spec.shape);
    for (const circle of circles) assignCircleShape(circle, rnd, shapeCfg);
    return { kind, circles };
  }

  function specMaxExtent(spec, shape) {
    if (!spec) return 0;
    const baseMax = (Number(spec.minRadius) || 5) + (Number(spec.radiusSpread) || 0);
    const lobeMax = (Number(spec.lobeMinRadius) || 2) + (Number(spec.lobeRadiusSpread) || 0);
    const wobble = shape ? Number(shape.wobble) || 0 : 0;
    const outerFactor = 1 + wobble;
    return Math.max(baseMax * outerFactor, baseMax * 0.95 + lobeMax * outerFactor);
  }

  function smallMaxOuterRadius(cfg, shape) {
    const baseMax = (Number(cfg.minRadius) || 2) + (Number(cfg.radiusSpread) || 0);
    const lobeMax = (Number(cfg.lobeMinRadius) || 1) + (Number(cfg.lobeRadiusSpread) || 0);
    const wobble = shape ? Number(shape.wobble) || 0 : 0;
    return Math.max(baseMax, lobeMax) * (1 + wobble);
  }

  function waterBodiesConflict(a, b, spacing) {
    const gap = Math.max(0, Number(spacing) || 0);
    for (const circleA of a.circles || []) {
      const ra = circleOuterRadius(circleA);
      for (const circleB of b.circles || []) {
        const rb = circleOuterRadius(circleB);
        const reach = ra + rb + gap;
        const dx = circleA.cx - circleB.cx;
        const dy = circleA.cy - circleB.cy;
        if (dx * dx + dy * dy <= reach * reach) return true;
      }
    }
    return false;
  }

  function waterBodyIsHigher(a, b) {
    const rankA = WATER_KIND_RANK[a.kind] || 0;
    const rankB = WATER_KIND_RANK[b.kind] || 0;
    if (rankA !== rankB) return rankA > rankB;
    if (a.sortY !== b.sortY) return a.sortY < b.sortY;
    return a.sortX < b.sortX;
  }

  function waterBodyTouchesBox(body, gx0, gy0, gx1, gy1) {
    for (const circle of body.circles || []) {
      const outer = circleOuterRadius(circle);
      if (circle.cx + outer < gx0 || circle.cx - outer > gx1
        || circle.cy + outer < gy0 || circle.cy - outer > gy1) continue;
      return true;
    }
    return false;
  }

  function lakesAt(chunkSize, lakeCfg, chunkX, chunkY) {
    const cfg = lakeCfg || { chance: 0 };
    const cs = Math.max(1, Math.floor(Number(chunkSize) || 16));
    const gx0 = chunkX * cs;
    const gy0 = chunkY * cs;
    const gx1 = gx0 + cs - 1;
    const gy1 = gy0 + cs - 1;
    const spacing = Math.max(0, Number(cfg.spacing) || 0);
    const shape = resolveWaterShape(cfg);
    const smallOuter = smallMaxOuterRadius(cfg, shape);
    const smallExtent = Math.max(2, smallOuter + 2);

    // --- Bölge gövdeleri (büyük göl + deniz) ---
    const regionKinds = [];
    const pushRegionSpec = (spec, kind, salt) => {
      if (!spec || !(Number(spec.chance) > 0)) return;
      const regionChunks = Math.max(1, Math.floor(Number(spec.regionChunks) || 6));
      const regionTiles = regionChunks * cs;
      const extent = specMaxExtent(spec, shape);
      const offset = regionTiles * WATER_REGION_OFFSET_RATIO * Math.SQRT2;
      regionKinds.push({
        spec, kind, salt, regionTiles, extent, offset,
        scanMargin: 0
      });
    };
    pushRegionSpec(cfg.large, 'large', 71);
    pushRegionSpec(cfg.sea, 'sea', 83);
    const kindInfo = {};
    for (const info of regionKinds) kindInfo[info.kind] = info;
    // Tarama payı: herhangi bir türden gövde sorgu chunk'ına değebilir ve
    // başka bir türden gövdeyle (bölge merkezi kayması + yarıçap + boşluk)
    // çakışabilir. En büyük bölge türüne göre tek, güvenli bir pay kullanılır.
    let maxOffset = 0;
    let maxExtent = 0;
    for (const info of regionKinds) {
      maxOffset = Math.max(maxOffset, info.offset);
      maxExtent = Math.max(maxExtent, info.extent);
    }
    for (const info of regionKinds) {
      // Aynı tür + diğer bölge türü çakışması için gereken en geniş mesafe:
      // (2*offsetK + 2*extentK) + (offsetC + extentC) + boşluk.
      let margin = 3 * maxOffset + 3 * maxExtent + spacing;
      // Küçük göllerle çakışabilecek bölge gövdeleri.
      margin = Math.max(margin, smallExtent + spacing + info.extent + info.offset);
      info.scanMargin = margin;
    }
    const regionCandidates = { large: [], sea: [] };
    for (const info of regionKinds) {
      const { spec, kind, salt, regionTiles, scanMargin } = info;
      const minRx = Math.floor((gx0 - scanMargin) / regionTiles);
      const maxRx = Math.floor((gx1 + scanMargin) / regionTiles);
      const minRy = Math.floor((gy0 - scanMargin) / regionTiles);
      const maxRy = Math.floor((gy1 + scanMargin) / regionTiles);
      for (let ry = minRy; ry <= maxRy; ry++) {
        for (let rx = minRx; rx <= maxRx; rx++) {
          const body = regionWaterBody(cs, spec, kind, salt, rx, ry, shape);
          if (!body) continue;
          body.sortX = rx;
          body.sortY = ry;
          regionCandidates[kind].push(body);
        }
      }
    }

    const bodies = [];

    // --- Küçük göller: komşu chunk'lar da taranır ki birleşme engellensin ---
    const smallScanChunks = Math.max(
      1,
      Math.ceil((smallOuter * 2 + spacing + 2) / cs)
    );
    const smallCandidates = [];
    for (let sy = chunkY - smallScanChunks; sy <= chunkY + smallScanChunks; sy++) {
      for (let sx = chunkX - smallScanChunks; sx <= chunkX + smallScanChunks; sx++) {
        const body = smallWaterBody(cs, cfg, sx, sy, shape);
        if (body) smallCandidates.push(body);
      }
    }
    const regionAll = regionCandidates.large.concat(regionCandidates.sea);
    for (const candidate of smallCandidates) {
      if (!waterBodyTouchesBox(candidate, gx0, gy0, gx1, gy1)) continue;
      let blocked = false;
      for (const regionBody of regionAll) {
        if (waterBodiesConflict(candidate, regionBody, spacing)) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        for (const other of smallCandidates) {
          if (other === candidate || !waterBodyIsHigher(other, candidate)) continue;
          if (waterBodiesConflict(candidate, other, spacing)) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) continue;
      bodies.push({
        kind: candidate.kind,
        circles: candidate.circles.map((circle) => ({
          ...circle,
          cx: circle.cx - gx0,
          cy: circle.cy - gy0
        }))
      });
    }

    // --- Bölge gövdeleri: yalnızca chunk'a değenler döndürülür ---
    const regionTouchOrder = ['large', 'sea'];
    for (const kind of regionTouchOrder) {
      const list = regionCandidates[kind] || [];
      for (const candidate of list) {
        if (!waterBodyTouchesBox(candidate, gx0, gy0, gx1, gy1)) continue;
        let blocked = false;
        if (kind === 'sea') {
          for (const other of regionCandidates.sea) {
            if (other === candidate || !waterBodyIsHigher(other, candidate)) continue;
            if (waterBodiesConflict(candidate, other, spacing)) {
              blocked = true;
              break;
            }
          }
        } else {
          for (const sea of regionCandidates.sea) {
            if (waterBodiesConflict(candidate, sea, spacing)) {
              blocked = true;
              break;
            }
          }
          if (!blocked) {
            for (const other of regionCandidates.large) {
              if (other === candidate || !waterBodyIsHigher(other, candidate)) continue;
              if (waterBodiesConflict(candidate, other, spacing)) {
                blocked = true;
                break;
              }
            }
          }
        }
        if (blocked) continue;
        bodies.push({
          kind: candidate.kind,
          circles: candidate.circles.map((circle) => ({
            ...circle,
            cx: circle.cx - gx0,
            cy: circle.cy - gy0
          }))
        });
      }
    }
    return bodies;
  }

  // Su gövdesi bilgisi: { depth (0..1, su değilse -1), kind ('lake'|'large'|'sea'|null) }.
  function waterInfoAt(lakes, col, row) {
    let bestDepth = -1;
    let bestKind = null;
    for (const lake of lakes || []) {
      for (const circle of lake.circles || []) {
        const dx = col - circle.cx;
        const dy = row - circle.cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const outer = circleOuterRadius(circle);
        if (!(outer > 0) || dist > outer) continue;
        const radius = circleRadiusAt(circle, col, row);
        if (radius > 0 && dist <= radius) {
          const depth = 1 - dist / radius;
          if (depth > bestDepth) {
            bestDepth = depth;
            bestKind = (lake && lake.kind) || 'lake';
          }
        }
      }
    }
    return { depth: bestDepth, kind: bestKind };
  }

  function waterDepthAt(lakes, col, row) {
    return waterInfoAt(lakes, col, row).depth;
  }

  // Su collider'ı: kıyı karosunun merkezine yakın (margin px) noktalar da su
  // sayılır; böylece oyuncu/hayvanlar su kenarına sürtünüp içeri giremez.
  function isWaterAtPoint(worldX, worldY, tileSize, isTileWater, margin) {
    const x = Number(worldX);
    const y = Number(worldY);
    if (!Number.isFinite(x) || !Number.isFinite(y) || typeof isTileWater !== 'function') {
      return false;
    }
    const ts = Math.max(1, Number(tileSize) || RESPAWN_TILE_SIZE);
    const extra = margin === undefined ? WATER_COLLISION_MARGIN : Math.max(0, Number(margin) || 0);
    const tx = Math.floor(x / ts);
    const ty = Math.floor(y / ts);
    if (isTileWater(tx, ty)) return true;
    if (!(extra > 0)) return false;
    const fx = x - tx * ts;
    const fy = y - ty * ts;
    const nearLeft = fx <= extra;
    const nearRight = fx >= ts - extra;
    const nearTop = fy <= extra;
    const nearBottom = fy >= ts - extra;
    if (nearLeft && isTileWater(tx - 1, ty)) return true;
    if (nearRight && isTileWater(tx + 1, ty)) return true;
    if (nearTop && isTileWater(tx, ty - 1)) return true;
    if (nearBottom && isTileWater(tx, ty + 1)) return true;
    if (nearLeft && nearTop && isTileWater(tx - 1, ty - 1)) return true;
    if (nearRight && nearTop && isTileWater(tx + 1, ty - 1)) return true;
    if (nearLeft && nearBottom && isTileWater(tx - 1, ty + 1)) return true;
    if (nearRight && nearBottom && isTileWater(tx + 1, ty + 1)) return true;
    return false;
  }

  // Balık avı nadir ödül çarpanı: su gövdesi büyüdükçe ve yağmurda artar;
  // küçük gölde hafif düşüktür (uçurum değil, kademeli fark).
  function fishingRareMultiplier(fishingCfg, weatherDefs, waterKind, weatherType) {
    const tiers = (fishingCfg && fishingCfg.tierRareMultipliers) || {};
    let mult = Number.isFinite(Number(tiers[waterKind])) ? Number(tiers[waterKind]) : 1;
    if (!(mult > 0)) mult = 1;
    const effects = (weatherDefs && weatherDefs.effects) || {};
    const effect = effects[weatherType || 'clear'];
    const weatherMult = effect && Number(effect.rareFishWeightMultiplier);
    if (Number.isFinite(weatherMult) && weatherMult > 0) mult *= weatherMult;
    return mult;
  }

  // Biyom kısıtlı düşman doğumu: oyuncunun karo çevresindeki halkalarda
  // istenen biyoma sahip chunk'ları arar, görüş alanı dışında ve en az
  // minDistance uzakta rastgele bir nokta seçer. Yakında uygun biyom yoksa
  // null döner (ör. ormandaki Çöl Hayaleti doğmaz). Deterministik arama
  // sayesinde kanlı ay dalgası gibi toplu doğumlar rastgeleliğe takılmaz.
  function pickBiomeSpawnPoint(opts) {
    const cfg = opts || {};
    const player = cfg.player || {};
    const px = Number(player.x) || 0;
    const py = Number(player.y) || 0;
    const vp = cfg.viewport || {};
    const halfW = (Number(vp.width) > 0 ? Number(vp.width) : 960) / 2;
    const halfH = (Number(vp.height) > 0 ? Number(vp.height) : 540) / 2;
    const buffer = cfg.buffer || {};
    const margin = Number(buffer.margin) >= 0 ? Number(buffer.margin) : 80;
    const minDistance = Number(buffer.minDistance) || 240;
    const worldSize = Number(cfg.worldSize) > 0 ? Number(cfg.worldSize) : 512;
    const biomes = Array.isArray(cfg.biomes) ? cfg.biomes : [];
    const biomeAt = cfg.biomeAt;
    const random = typeof cfg.random === 'function' ? cfg.random : Math.random;
    if (!biomes.length || typeof biomeAt !== 'function') return null;
    const pcx = Math.floor(px / worldSize);
    const pcy = Math.floor(py / worldSize);
    const maxRing = Math.max(1, Math.min(8, Number(cfg.maxRing) || 6));
    for (let ring = 1; ring <= maxRing; ring++) {
      const chunks = [];
      for (let cx = pcx - ring; cx <= pcx + ring; cx++) {
        for (let cy = pcy - ring; cy <= pcy + ring; cy++) {
          if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) !== ring) continue;
          let biome = null;
          try { biome = biomeAt(cx, cy); } catch (error) { biome = null; }
          if (biome && biomes.includes(biome)) chunks.push([cx, cy]);
        }
      }
      if (!chunks.length) continue;
      for (let attempt = 0; attempt < 48; attempt++) {
        const chunk = chunks[Math.floor(random() * chunks.length) % chunks.length];
        const x = chunk[0] * worldSize + random() * worldSize;
        const y = chunk[1] * worldSize + random() * worldSize;
        if (Math.abs(x - px) <= halfW + margin
          && Math.abs(y - py) <= halfH + margin) continue;
        if (Math.hypot(x - px, y - py) < minDistance) continue;
        return { x, y };
      }
    }
    return null;
  }

  // Vuruş geri itmesi: hedefi kaynak noktadan uzağa doğru kademeli olarak
  // iter; su veya engel varsa durur. Sunucu ve çevrimdışı mod aynı kuralı
  // kullanır. isBlocked(x,y) sağlanmazsa serbest kabul edilir.
  function applyKnockback(target, fromX, fromY, distance, isBlocked) {
    if (!target) return { moved: 0, x: Number(target && target.x) || 0, y: Number(target && target.y) || 0 };
    const total = Math.max(0, Number(distance) || 0);
    const startX = Number(target.x) || 0;
    const startY = Number(target.y) || 0;
    if (!(total > 0)) return { moved: 0, x: startX, y: startY };
    let dx = startX - (Number(fromX) || 0);
    let dy = startY - (Number(fromY) || 0);
    let len = Math.hypot(dx, dy);
    if (len < 1e-4) {
      dx = 1;
      dy = 0;
      len = 1;
    }
    const ux = dx / len;
    const uy = dy / len;
    const steps = Math.max(1, Math.ceil(total / 8));
    const step = total / steps;
    let x = startX;
    let y = startY;
    for (let i = 0; i < steps; i++) {
      const nx = x + ux * step;
      const ny = y + uy * step;
      if (typeof isBlocked === 'function' && isBlocked(nx, ny)) break;
      x = nx;
      y = ny;
    }
    target.x = x;
    target.y = y;
    return { moved: Math.hypot(x - startX, y - startY), x, y };
  }

  // Elde tutulan silah + temel yumruk ayarından melee vuruş profilini üretir.
  // Menzil, bekleme, enerji ve hasar hem istemcide hem sunucuda aynı kuraldan
  // hesaplanır; böylece mızrak/balyoz gibi silah türleri JSON ile eklenebilir.
  function meleeAttackProfile(attackCfg, weaponDef, energyCfg) {
    const attack = attackCfg || {};
    const raw = weaponDef && weaponDef.weapon;
    const weapon = raw && raw.type !== 'ranged' ? raw : null;
    const baseDamage = Number(attack.damage) || 25;
    const baseRange = Number(attack.range) || 95;
    const baseCooldown = Number(attack.cooldownMs) > 0 ? Number(attack.cooldownMs) : 420;
    const rawCost = Number(
      attack.punchCost ?? attack.punchEnergyCost ?? attack.energyCost ??
      (energyCfg && energyCfg.punchCost)
    );
    const baseCost = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 5;
    const rangeBonus = weapon ? Number(weapon.rangeBonus) || 0 : 0;
    const range = Math.max(24, baseRange + rangeBonus);
    const weaponCooldown = weapon ? Number(weapon.cooldownMs) : NaN;
    const cooldownMs = Number.isFinite(weaponCooldown) && weaponCooldown > 0
      ? Math.max(80, weaponCooldown)
      : baseCooldown;
    const weaponCost = weapon ? Number(weapon.energyCost) : NaN;
    const energyCost = Number.isFinite(weaponCost) && weaponCost >= 0
      ? weaponCost
      : baseCost;
    const damageBonus = weapon ? Math.max(0, Number(weapon.damageBonus) || 0) : 0;
    return {
      range,
      rangeBonus,
      cooldownMs,
      energyCost,
      damageBonus,
      damage: baseDamage + damageBonus
    };
  }

  // Yere konmuş nesneler arasında belirli bir eşyanın menzilde olup olmadığını
  // kontrol eder (ör. kamp ateşi yanında yemek pişirme). Sunucu, çevrimdışı mod
  // ve istemci aynı kuralı kullanır.
  function nearbyPlaceable(placedList, x, y, itemId, radius = CRAFT_STATION_RANGE) {
    if (!Array.isArray(placedList) || !itemId) return false;
    const px = Number(x) || 0;
    const py = Number(y) || 0;
    const reach = Math.max(16, Number(radius) || CRAFT_STATION_RANGE);
    for (const placed of placedList) {
      if (!placed || placed.itemId !== itemId) continue;
      if (Math.hypot((Number(placed.x) || 0) - px, (Number(placed.y) || 0) - py) <= reach) {
        return true;
      }
    }
    return false;
  }

  // Tarifin istasyon şartı yoksa her zaman true; varsa oyuncunun yakınında
  // ilgili yerleştirilebilir nesne (ör. campfire) aranır.
  function craftingStationNearby(recipe, placedList, x, y) {
    if (!recipe || !recipe.station) return true;
    const radius = Number(recipe.stationRange) > 0
      ? Number(recipe.stationRange)
      : CRAFT_STATION_RANGE;
    return nearbyPlaceable(placedList, x, y, recipe.station, radius);
  }

  // Buz mermisi gibi yavaşlatıcı etkiler: hedefe (sunucu oyuncusu / istemci
  // Player) kalan süre ve çarpanı yazar. Zayıf yavaşlatma daha güçlüyü ezmez,
  // süre uzatılır. Geçersiz tanımda null döner.
  function applySlowEffect(slow, now, target) {
    const mult = Number(slow && slow.multiplier);
    const durationMs = Number(slow && slow.durationMs);
    if (!(mult > 0 && mult < 1) || !(durationMs > 0)) return null;
    const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const active = Boolean(target && Number(target.slowUntil) > t);
    const existingMult = active ? Number(target.slowMultiplier) : 1;
    const nextMult = active && existingMult > 0 && existingMult < 1
      ? Math.min(existingMult, mult)
      : mult;
    const nextUntil = Math.max(active ? Number(target.slowUntil) : t, t + durationMs);
    if (target) {
      target.slowUntil = nextUntil;
      target.slowMultiplier = nextMult;
    }
    return { multiplier: nextMult, durationMs: nextUntil - t };
  }

  // Alev Yağı gibi geçici hasar artırıcılar: hedefe (sunucu oyuncusu /
  // Player) kalan süre ve çarpanı yazar. Daha güçlü etki korunur, süre
  // uzatılır. Geçersiz tanımda null döner.
  function applyDamageBoostEffect(boost, now, target) {
    const mult = Number(boost && boost.multiplier);
    const durationMs = Number(boost && boost.durationMs);
    if (!(mult > 1) || !(durationMs > 0)) return null;
    const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const active = Boolean(target && Number(target.damageBoostUntil) > t);
    const existing = active ? Number(target.damageBoostMultiplier) : 1;
    const nextMult = active && existing > 1 ? Math.max(existing, mult) : mult;
    const nextUntil = Math.max(active ? Number(target.damageBoostUntil) : t, t + durationMs);
    if (target) {
      target.damageBoostUntil = nextUntil;
      target.damageBoostMultiplier = nextMult;
    }
    return { multiplier: nextMult, durationMs: nextUntil - t };
  }

  // Etkin hasar çarpanını temel hasara uygular (yakın dövüş PvE/PvP/av).
  function applyDamageBoost(baseDamage, target, now) {
    const base = Math.max(0, Number(baseDamage) || 0);
    const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const until = Number(target && target.damageBoostUntil) || 0;
    const mult = Number(target && target.damageBoostMultiplier);
    if (until > t && Number.isFinite(mult) && mult > 1) {
      return Math.max(1, Math.round(base * mult));
    }
    return base;
  }

  // Başarım ilerlemesi: sunucu AchievementSystem ve çevrimdışı LocalServer
  // aynı sayaçlardan { id, current, target, done } üretir. Sayaç tutulmayan
  // (şansa bağlı balık, PvP, kanlı ay hayatta kalma) başarımlarda null döner.
  function achievementProgress(def, state, context) {
    if (!def || !state) return null;
    const s = state;
    const ctx = context || {};
    const num = (value) => Math.max(0, Number(value) || 0);
    const unlocked = s.unlocked && typeof s.unlocked.has === 'function'
      && s.unlocked.has(def.id);
    const make = (current, target) => {
      const goal = Math.max(1, num(target) || 1);
      const value = unlocked ? goal : Math.max(0, Math.min(goal, num(current)));
      return { id: def.id, current: value, target: goal, done: Boolean(unlocked) };
    };
    const kills = s.killsByName || {};
    const animalKills = s.animalKillsByName || {};
    switch (def.trigger) {
      case 'chop':
        return make(s.trees !== undefined ? s.trees : s.treesChopped, def.count || 1);
      case 'kill_enemy':
        return make(Object.values(kills).reduce((sum, n) => sum + num(n), 0), def.count || 1);
      case 'kill_each_enemy': {
        const names = Array.isArray(ctx.enemyNames) ? ctx.enemyNames : [];
        if (!names.length) return null;
        const perType = Math.max(1, num(def.countPerType) || 3);
        let lowest = Infinity;
        for (const name of names) lowest = Math.min(lowest, num(kills[name]));
        return make(Number.isFinite(lowest) ? lowest : 0, perType);
      }
      case 'kill_pack': {
        const pack = s.pack;
        if (!pack || (def.enemy && pack.enemy !== def.enemy)) return null;
        return make(pack.count, pack.target || 1);
      }
      case 'kill_enemy_with_weapon': {
        const byWeapon = s.killsByWeapon || {};
        const key = `${def.weapon || ''}|${def.enemy || '*'}`;
        return make(byWeapon[key], def.count || 1);
      }
      case 'kill_animal':
        return make(Object.values(animalKills).reduce((sum, n) => sum + num(n), 0), def.count || 1);
      case 'kill_animal_type':
        return make(animalKills[def.animal], def.count || 1);
      case 'craft':
        return make(s.crafts !== undefined ? s.crafts : s.craftsMade, def.count || 1);
      case 'craft_item': {
        const crafted = s.craftedItems || {};
        return make(crafted[def.itemId], def.count || 1);
      }
      case 'survive_days':
        return make(s.days !== undefined ? s.days : s.surviveDays, def.days || 5);
      case 'kill_blood_moon':
        return make(s.bloodMoonKills, def.count || 1);
      case 'explore_distance':
        return make(s.maxDistance, def.distance || 2400);
      default:
        return null;
    }
  }

  // --- Harabeler / ilgi noktaları ------------------------------------------
  // Her chunk için deterministik, nadir bir harabe noktası üretir. Dönüş:
  // { id, kind, x, y, radius, factor? } veya null. Konum chunk ortasına
  // yakın seçilir; su üstüne denk gelirse çağıran isWaterAt ile atlar.
  function ruinAt(chunkSize, tileSize, ruinCfg, chunkX, chunkY) {
    const cfg = ruinCfg || {};
    if (!(Number(cfg.chance) > 0)) return null;
    const rnd = randomAt(chunkX, chunkY, 57);
    if (rnd() >= Number(cfg.chance)) return null;
    const types = Array.isArray(cfg.types) && cfg.types.length
      ? cfg.types
      : [{ id: 'camp', weight: 1, radiusTiles: 7 }];
    const total = types.reduce((sum, type) => sum + Math.max(0, Number(type.weight) || 0), 0);
    let roll = rnd() * (total > 0 ? total : 1);
    let chosen = types[types.length - 1];
    for (const type of types) {
      roll -= Math.max(0, Number(type.weight) || 0);
      if (roll < 0) { chosen = type; break; }
    }
    const cs = Math.max(1, Math.floor(Number(chunkSize) || 16));
    const ts = Math.max(1, Number(tileSize) || 32);
    const tileX = (0.25 + rnd() * 0.5) * cs;
    const tileY = (0.25 + rnd() * 0.5) * cs;
    return {
      id: `ruin:${chunkX},${chunkY}`,
      kind: chosen.id || 'camp',
      chunkX,
      chunkY,
      x: (chunkX * cs + tileX) * ts,
      y: (chunkY * cs + tileY) * ts,
      radiusTiles: Math.max(3, Number(chosen.radiusTiles) || 7)
    };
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
  // Nesnenin hem ayak izi hem de varsa çarpışma kutusunu kapsayan piksel
  // sınırları. Böylece kaya/ağaç harabe binası gibi büyük collider'lar da su ve
  // çakışma kontrolüne dahil edilir.
  function objectBounds(x, y, def, texture, tileSize) {
    const ts = Math.max(1, Number(tileSize) || 32);
    const footprint = resolveFootprint(def, texture);
    const fw = Math.max(1, Number(footprint && footprint.w) || 1);
    const fh = Math.max(1, Number(footprint && footprint.h) || 1);
    let left = x - (fw * ts) / 2;
    let right = x + (fw * ts) / 2;
    let top = y - (fh * ts) / 2;
    let bottom = y + (fh * ts) / 2;
    const collider = resolveCollider(def, texture);
    const box = collider && collider.box;
    if (box) {
      const w = Math.max(0, Number(box.w) || 0);
      const h = Math.max(0, Number(box.h) || 0);
      if (w > 0 && h > 0) {
        const boxLeft = Number.isFinite(box.left) ? box.left : 0;
        const boxTop = Number.isFinite(box.top) ? box.top : 0;
        const offsetY = Number.isFinite(box.offsetY) ? box.offsetY : 0;
        const groundY = y + resolveGroundOffset(def, texture);
        const cx = x + boxLeft;
        const cy = groundY + boxTop - h / 2 + offsetY;
        const angle = Number.isFinite(box.angle) ? (box.angle * Math.PI) / 180 : 0;
        const cos = Math.abs(Math.cos(angle));
        const sin = Math.abs(Math.sin(angle));
        const hw = (w / 2) * cos + (h / 2) * sin;
        const hh = (w / 2) * sin + (h / 2) * cos;
        left = Math.min(left, cx - hw);
        right = Math.max(right, cx + hw);
        top = Math.min(top, cy - hh);
        bottom = Math.max(bottom, cy + hh);
      }
    }
    return { left, right, top, bottom };
  }

  function objectInsideRect(x, y, def, texture, tileSize, minX, minY, maxX, maxY) {
    const bounds = objectBounds(x, y, def, texture, tileSize);
    return bounds.left >= minX && bounds.right <= maxX
      && bounds.top >= minY && bounds.bottom <= maxY;
  }

  function footprintCellKeys(x, y, def, texture, tileSize) {
    const ts = Math.max(1, Number(tileSize) || 32);
    const bounds = objectBounds(x, y, def, texture, ts);
    const left = Math.floor(bounds.left / ts);
    const right = Math.floor(bounds.right / ts);
    const top = Math.floor(bounds.top / ts);
    const bottom = Math.floor(bounds.bottom / ts);
    const keys = [];
    for (let ty = top; ty <= bottom; ty++) {
      for (let tx = left; tx <= right; tx++) keys.push(`${tx},${ty}`);
    }
    return keys;
  }

  function claimFootprint(x, y, def, texture, taken, tileSize) {
    const keys = footprintCellKeys(x, y, def, texture, tileSize);
    for (const key of keys) {
      if (taken.has(key)) return false;
    }
    for (const key of keys) taken.add(key);
    return true;
  }

  function overlapsWater(x, y, def, texture, tileSize, isWaterAt) {
    if (typeof isWaterAt !== 'function') return false;
    const ts = Math.max(1, Number(tileSize) || 32);
    const bounds = objectBounds(x, y, def, texture, ts);
    const left = Math.floor(bounds.left / ts);
    const right = Math.floor(bounds.right / ts);
    const top = Math.floor(bounds.top / ts);
    const bottom = Math.floor(bounds.bottom / ts);
    // Ayak izi + collider'ın değdiği tüm karoları (yalnız köşeleri değil)
    // kontrol et; içeride kalan küçük bir göl parçası gözden kaçmasın.
    for (let ty = top; ty <= bottom; ty++) {
      for (let tx = left; tx <= right; tx++) {
        if (isWaterAt((tx + 0.5) * ts, (ty + 0.5) * ts)) return true;
      }
    }
    const midX = (bounds.left + bounds.right) / 2;
    const midY = (bounds.top + bounds.bottom) / 2;
    return isWaterAt(midX, midY)
      || isWaterAt(bounds.left, bounds.top)
      || isWaterAt(bounds.right, bounds.top)
      || isWaterAt(bounds.left, bounds.bottom)
      || isWaterAt(bounds.right, bounds.bottom);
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
          // Nesne sınırları chunk içinde kalsın: komşu chunk'ta üretilen bir
          // nesneyle sınırda üst üste binmeyi böylece engelleriz.
          if (!objectInsideRect(
            x, y, def, texture, tileSize,
            chunkMinX, chunkMinY, chunkMaxX, chunkMaxY
          )) continue;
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

  // Harabe içeriğini deterministik üretir: tür seçimi, yapı yerleşimi ve
  // sandık konumu chunk tohumundan gelir. Dönüş: [{ type, x, y, texture }].
  function generateRuinObjects(options) {
    const { objects, ruinConfig, chunkSize, tileSize, chunkX, chunkY, isWaterAt, blockedCells } = options;
    const site = ruinAt(chunkSize, tileSize, ruinConfig, chunkX, chunkY);
    if (!site) return { site: null, list: [] };
    const rnd = randomAt(chunkX, chunkY, 61);
    const ts = Math.max(1, Number(tileSize) || 32);
    const list = [];
    // Harabe içi karo rezervasyonu: aynı karo hücresine iki kap düşmesin
    // (generateObjects sonradan bu ayak izlerini tekrar sahiplenir).
    const takenCells = new Set();
    const tryAdd = (type, x, y, texture) => {
      const def = objects && objects[type];
      if (!def) return null;
      if (overlapsWater(x, y, def, texture, ts, isWaterAt)) return null;
      const cells = footprintCellKeys(x, y, def, texture, ts);
      if (blockedCells && cells.some((key) => blockedCells.has(key))) return null;
      if (!claimFootprint(x, y, def, texture, takenCells, ts)) return null;
      const entry = {
        itemId: type,
        size: 'big',
        isBig: true,
        texture,
        x,
        y,
        chunkX,
        chunkY,
        index: 0
      };
      return entry;
    };
    const pick = (type) => {
      const def = objects && objects[type];
      const textures = (def && def.sprite && def.sprite.textures) || [];
      if (!textures.length) return null;
      return textures[Math.min(textures.length - 1, Math.floor(rnd() * textures.length))];
    };
    const houseTex = pick('ruin_house');
    const tentTex = pick('ruin_tent');
    // Aynı konuma iki kap konmasın: kullanılan (yuvarlanmış) noktaları tut.
    const usedSpots = new Set();
    const addAt = (type, candidates, texture) => {
      for (const [dx, dy] of candidates) {
        const key = `${Math.round(dx)},${Math.round(dy)}`;
        if (usedSpots.has(key)) continue;
        const entry = tryAdd(type, site.x + dx, site.y + dy, texture);
        if (!entry) continue;
        usedSpots.add(key);
        list.push(entry);
        return entry;
      }
      return null;
    };
    const addBarrel = (candidates) => addAt('ruin_barrel', candidates, pick('ruin_barrel'));
    const addChest = (candidates) => addAt('ruin_chest', candidates, pick('ruin_chest'));
    // Kaplar yapıların gövde collider'larının dışında, birbirleriyle
    // çakışmayacak biçimde önlerine/yanlarına yerleşir (istemci ve sunucu
    // aynı deterministik konumu üretir). Su üstüne denk gelen aday atlanır.
    if (site.kind === 'house') {
      const house = tryAdd('ruin_house', site.x, site.y, houseTex);
      if (house) list.push(house);
      // Evin önünde bir sıra kap + sağ yanında (gerekirse solunda) eski sandık.
      addAt('ruin_cache', [[-130, 130], [130, 150], [0, 120], [-60, 170]], pick('ruin_cache'));
      addBarrel([[-10, 138], [60, 165], [-70, 165], [200, 150]]);
      addBarrel([[130, 130], [220, 155], [-130, 150], [-220, 150]]);
      addChest([[224, 70], [-224, 70], [224, 115], [-224, 115]]);
    } else {
      // İki çadır yan yana (collider'ları çakışmaz), kaplar önlerinde yay
      // biçiminde dizilir.
      const tentA = tryAdd('ruin_tent', site.x - 130, site.y - 10, tentTex);
      if (tentA) list.push(tentA);
      const tentB = tryAdd('ruin_tent', site.x + 130, site.y - 20, pick('ruin_tent'));
      if (tentB) list.push(tentB);
      addAt('ruin_cache', [[-140, 108], [140, 108], [-140, 160], [0, 195]], pick('ruin_cache'));
      addBarrel([[-45, 126], [-45, 165], [0, 105], [-200, 70]]);
      addChest([[55, 146], [55, 195], [-55, 175], [0, 175], [200, 160], [100, 60], [100, 175]]);
      addBarrel([[150, 108], [150, 160], [200, 70], [-150, 108]]);
    }
    // Harabe yerleşimi su üstüne denk geldiyse hiç yapı üretme.
    if (!list.length) return { site: null, list: [] };
    list.forEach((entry, index) => { entry.index = index; });
    return { site, list };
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
    // Harabeler normal nesnelerden önce üretilir; ayak izleri rezerve edilir ki
    // ağaç/taş harabenin içine doğmasın. Komşu chunk'ların taşan harabe
    // nesneleri de taranır: sınır boyunca üst üste binme engellenir. İki
    // komşu harabe çakışırsa daha küçük (chunkY, chunkX) öncelikli olanda kalır.
    if (options.ruinConfig) {
      const ruinPriority = (rx, ry) => ry * 1000003 + rx;
      const ownPriority = ruinPriority(chunkX, chunkY);
      const higherBlocked = new Set();
      const neighborRuins = [];
      const claimNeighborCells = (list, target) => {
        for (const entry of list) {
          const def = objects[entry.itemId];
          if (!def) continue;
          for (const key of footprintCellKeys(entry.x, entry.y, def, entry.texture, safeTileSize)) {
            target.add(key);
          }
        }
      };
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = chunkX + dx;
          const ny = chunkY + dy;
          const neighbor = generateRuinObjects({
            objects, ruinConfig: options.ruinConfig, chunkSize, tileSize,
            chunkX: nx, chunkY: ny, isWaterAt
          });
          if (!neighbor.site) continue;
          neighborRuins.push(neighbor);
          if (ruinPriority(nx, ny) < ownPriority) {
            claimNeighborCells(neighbor.list, higherBlocked);
          }
        }
      }
      const ruin = generateRuinObjects({
        objects, ruinConfig: options.ruinConfig, chunkSize, tileSize,
        chunkX, chunkY, isWaterAt, blockedCells: higherBlocked
      });
      if (ruin.site) {
        const byType = {};
        for (const entry of ruin.list) {
          const def = objects[entry.itemId];
          if (!def) continue;
          if (!claimFootprint(entry.x, entry.y, def, entry.texture, taken, safeTileSize)) continue;
          if (!byType[entry.itemId]) byType[entry.itemId] = [];
          entry.index = byType[entry.itemId].length;
          byType[entry.itemId].push(entry);
        }
        for (const [type, entries] of Object.entries(byType)) result[type] = entries;
      }
      // Komşu harabelerin bu chunk'a taşan kısımlarını da normal nesneler
      // için rezerve et.
      for (const neighbor of neighborRuins) claimNeighborCells(neighbor.list, taken);
    }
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
    // Çadır gibi yeniden doğuş çapaları: önce ölüm noktasına en yakın
    // çadırın çevresinde, ızgara hizalı ve engelsiz bir nokta aranır.
    const rawAnchors = Array.isArray(options.anchors) ? options.anchors : [];
    const anchors = rawAnchors
      .map((anchor) => (anchor && typeof anchor === 'object' ? {
        x: Number(anchor.x), y: Number(anchor.y)
      } : null))
      .filter((anchor) => anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y));
    if (anchors.length) {
      const from = options.from || null;
      const fromX = from && Number.isFinite(Number(from.x)) ? Number(from.x) : null;
      const fromY = from && Number.isFinite(Number(from.y)) ? Number(from.y) : null;
      if (fromX !== null && fromY !== null) {
        anchors.sort((a, b) => Math.hypot(a.x - fromX, a.y - fromY) - Math.hypot(b.x - fromX, b.y - fromY));
      }
      // Merkezden başlayıp halka halka genişleyen, 32px ızgaraya hizalı
      // adaylar; mesafeye göre sıralı ve deterministik.
      const offsets = [];
      for (let dy = -8; dy <= 8; dy++) {
        for (let dx = -8; dx <= 8; dx++) {
          const dist = Math.hypot(dx, dy);
          if (dist < 2 || dist > 8) continue;
          offsets.push({ dx, dy, dist });
        }
      }
      offsets.sort((a, b) => (a.dist - b.dist) || (a.dy - b.dy) || (a.dx - b.dx));
      for (const anchor of anchors) {
        const baseX = Math.round(anchor.x / tileSize);
        const baseY = Math.round(anchor.y / tileSize);
        for (const offset of offsets) {
          const point = toPoint(baseX + offset.dx, baseY + offset.dy);
          if (!isBlocked(point.x, point.y)) return point;
        }
      }
    }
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
    MAX_DROPS,
    FEET_OFFSET,
    WATER_FEET_OFFSET,
    WATER_COLLISION_MARGIN,
    PLAYER_RADIUS,
    RESPAWN_TILE_SIZE,
    RESPAWN_MIN,
    RESPAWN_MAX,
    CRAFT_STATION_RANGE,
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
    waterInfoAt,
    isWaterAtPoint,
    fishingRareMultiplier,
    pickBiomeSpawnPoint,
    meleeAttackProfile,
    nearbyPlaceable,
    craftingStationNearby,
    applySlowEffect,
    applyKnockback,
    applyDamageBoostEffect,
    applyDamageBoost,
    achievementProgress,
    ruinAt,
    resolveVariant,
    resolveFootprint,
    resolveCollider,
    resolveGroundOffset,
    pickTexture,
    claimFootprint,
    objectBounds,
    overlapsWater,
    generateSpawn,
    generateRuinObjects,
    generateObjects,
    isPointBlocked,
    pickRespawnPoint
  };
});
