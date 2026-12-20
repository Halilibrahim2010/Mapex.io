// Zemin katmanı: karo + çim + göl + gölge çizimi. Dünyanın statik görsel
// katmanıdır; deterministik üretilen veriyi (WorldGenerator/TerrainSystem)
// ekrana çevirir. Etkileşimli nesneler ObjectLayer'da yaşar.
import { eachChunkInWindow } from '../world/WindowHelper.js';
import { getGameData } from '../core/ObjectDefs.js';

// Zemin katmanının sunucu senkronundaki "kind" adı (dünya nesnesi değildir).
export const GROUND_KIND = 'grass';

// Bir chunk'ın tüm statik zemini tek canvas dokusuna pişirilir: böylece
// binlerce Rectangle/Image yerine chunk başına tek bir görsel çizilir.
// Canvas API'si olmayan ortamlarda (başsız test stub'ları) eski nesne yolu
// birebir korunur.
const MAX_GLINTS_PER_CHUNK = 2;

export class GroundLayer {
  constructor(scene, generator, terrain, removed) {
    this.scene = scene;
    this.gen = generator;
    this.terrain = terrain;
    this.removed = removed; // grass id'lerini tutan Set (sunucu senkronu)
    this.active = new Map();
    this.waterDots = []; // { key, sprite, base, phase, speed } — animasyonlu parıltılar
    this._lastX = null;
    this._lastY = null;
    this.config = getGameData();
  }

  // Her frame çağrılır: su parıltıları hem parlar hem hafifçe süzülür.
  updateWater(timeMs) {
    const t = timeMs / 1000;
    for (const dot of this.waterDots) {
      const wave = Math.sin(t * dot.speed + dot.phase);
      dot.sprite.setAlpha(dot.base * (0.55 + 0.45 * wave));
      if (dot.baseX !== undefined && typeof dot.sprite.setPosition === 'function') {
        dot.sprite.x = dot.baseX + wave * (dot.driftX || 0);
        dot.sprite.y = dot.baseY + Math.cos(t * dot.speed * 0.7 + dot.phase) * (dot.driftY || 0);
      }
    }
  }

  update(cx, cy) {
    if (cx === this._lastX && cy === this._lastY) return;
    this._lastX = cx;
    this._lastY = cy;

    const visible = new Set();
    eachChunkInWindow(cx, cy, this.scene.RENDER_DISTANCE, (chunkX, chunkY) => {
      const key = `${chunkX},${chunkY}`;
      visible.add(key);
      if (!this.active.has(key)) this._render(chunkX, chunkY, key);
    });

    for (const [key, group] of this.active) {
      if (visible.has(key)) continue;
      this._destroyChunk(key, group);
      this.active.delete(key);
      // O chunk'a ait parıltı kayıtlarını da temizle (sprite'ları yok oldu).
      this.waterDots = this.waterDots.filter((d) => d.key !== key);
    }
  }

  _groundBlockSize() {
    const cfg = this.gen && this.gen.biomeConfig;
    const tileset = cfg && cfg.tileset;
    return Math.max(1, Math.floor(Number(tileset && tileset.blockTiles) || 1));
  }

  _textureKey(key) {
    return `mapex_ground_${String(key).replace(',', '_')}`;
  }

  _removeChunkTexture(key) {
    const textures = this.scene && this.scene.textures;
    const texKey = this._textureKey(key);
    if (
      textures
      && typeof textures.exists === 'function'
      && typeof textures.remove === 'function'
      && textures.exists(texKey)
    ) {
      textures.remove(texKey);
    }
  }

  _destroyChunk(key, group) {
    if (group && typeof group.destroy === 'function') group.destroy(true);
    this._removeChunkTexture(key);
  }

  _canBake() {
    const scene = this.scene;
    return typeof document !== 'undefined'
      && Boolean(scene)
      && Boolean(scene.textures)
      && typeof scene.textures.createCanvas === 'function'
      && typeof scene.textures.get === 'function'
      && typeof scene.textures.remove === 'function'
      && typeof scene.textures.exists === 'function'
      && Boolean(scene.add)
      && typeof scene.add.image === 'function'
      && typeof scene.add.group === 'function';
  }

  _render(chunkX, chunkY, key) {
    if (this._canBake() && this._renderBaked(chunkX, chunkY, key)) return;
    this._renderLegacy(chunkX, chunkY, key);
  }

  // --- Canvas tabanlı hızlı yol --------------------------------------------

  _cssColor(color) {
    if (typeof color === 'number') {
      return `rgb(${(color >> 16) & 255},${(color >> 8) & 255},${color & 255})`;
    }
    return String(color);
  }

  // Bir dokuyu (istenirse atlas karesinden) canvas'a ölçekleyerek çizer.
  // Eksik dokuda hata fırlatır: çağıran katman güvenle eski yola düşer.
  _drawTexture(ctx, textureKey, frame, dx, dy, scale, flipX, flipY) {
    const textures = this.scene.textures;
    const tex = textures.get(textureKey);
    const src = tex && typeof tex.getSourceImage === 'function' ? tex.getSourceImage() : null;
    if (!src) throw new Error(`GroundLayer: doku bulunamadı: ${textureKey}`);
    let sx = 0;
    let sy = 0;
    let sw = Number(src.naturalWidth || src.width) || 0;
    let sh = Number(src.naturalHeight || src.height) || 0;
    if (frame !== null && frame !== undefined && typeof tex.get === 'function') {
      const fr = tex.get(frame);
      if (fr) {
        sx = Number.isFinite(fr.cutX) ? fr.cutX : (Number(fr.x) || 0);
        sy = Number.isFinite(fr.cutY) ? fr.cutY : (Number(fr.y) || 0);
        sw = Number.isFinite(fr.cutWidth) ? fr.cutWidth : (Number(fr.width) || sw);
        sh = Number.isFinite(fr.cutHeight) ? fr.cutHeight : (Number(fr.height) || sh);
      }
    }
    if (!(sw > 0) || !(sh > 0)) throw new Error(`GroundLayer: boş doku: ${textureKey}`);
    const s = Number(scale) > 0 ? Number(scale) : 1;
    const dw = sw * s;
    const dh = sh * s;
    ctx.save();
    if (flipX || flipY) {
      ctx.translate(dx + (flipX ? dw : 0), dy + (flipY ? dh : 0));
      ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
    } else {
      ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    }
    ctx.restore();
  }

  _fill(ctx, x, y, w, h, color, alpha = 1) {
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.fillStyle = this._cssColor(color);
    ctx.fillRect(x, y, w, h);
    if (alpha < 1) ctx.globalAlpha = 1;
  }

  _renderBaked(chunkX, chunkY, key) {
    const scene = this.scene;
    const size = Math.max(1, Math.round(this.gen.worldSize || (this.gen.chunkSize * this.gen.tileSize)));
    const texKey = this._textureKey(key);
    if (scene.textures.exists(texKey)) scene.textures.remove(texKey);
    let canvasTex = null;
    try {
      canvasTex = scene.textures.createCanvas(texKey, size, size);
    } catch (error) {
      if (scene.textures.exists(texKey)) scene.textures.remove(texKey);
      return false;
    }
    const ctx = canvasTex && (canvasTex.context || (typeof canvasTex.getContext === 'function' ? canvasTex.getContext() : null));
    if (!ctx) {
      if (scene.textures.exists(texKey)) scene.textures.remove(texKey);
      return false;
    }
    const glintCells = [];
    try {
      const T = this.gen.tileSize;
      const startX = chunkX * this.gen.worldSize;
      const startY = chunkY * this.gen.worldSize;
      const terrainDef = this.config.terrain;
      const grassScale = Number(terrainDef.grass.scale) || 3;
      const groundBlock = this._groundBlockSize();

      ctx.imageSmoothingEnabled = false;

      // 1) Zemin blokları (en alt katman).
      for (let row = 0; row < this.gen.chunkSize; row++) {
        for (let col = 0; col < this.gen.chunkSize; col++) {
          if (col % groundBlock !== 0 || row % groundBlock !== 0) continue;
          const posX = col * T;
          const posY = row * T;
          let tile = null;
          if (typeof this.terrain.groundTileAtCell === 'function') {
            tile = this.terrain.groundTileAtCell(chunkX, chunkY, col, row);
          } else if (typeof this.gen.groundTileAtCell === 'function') {
            tile = this.gen.groundTileAtCell(chunkX, chunkY, col, row);
          }
          const block = Math.max(1, Number(tile && tile.blockTiles) || 1);
          if (col % block !== 0 || row % block !== 0) continue;
          if (tile && tile.frame !== null && tile.frame !== undefined) {
            this._drawTexture(
              ctx, tile.texture, tile.frame, posX, posY,
              Number(tile.scale) > 0 ? Number(tile.scale) : 1,
              Boolean(tile.flipX), Boolean(tile.flipY)
            );
          } else {
            const groundTex = tile && tile.texture ? tile.texture : (
              typeof this.terrain.groundTextureAt === 'function'
                ? this.terrain.groundTextureAt(chunkX, chunkY)
                : terrainDef.ground.atlas.replace('{n}', terrainDef.ground.n)
            );
            this._drawTexture(
              ctx, groundTex, null, posX, posY,
              tile && Number(tile.scale) > 0 ? Number(tile.scale) : 1,
              false, false
            );
          }
        }
      }

      // 2) Su / kıyı karoları. Önce komşu derinlikler önbelleğe alınır;
      // tek tarama komşu chunk'lara taşan sorguları da tekrar etmez.
      const cells = this.gen.chunkSize;
      const side = cells + 2;
      const depthGrid = new Int16Array(side * side);
      // depth -1..1 aralığında; 0 "henüz yok" işareti olarak kullanılamaz,
      // bu yüzden değer depth*1000+3 olarak kodlanır.
      const depthCached = (lc, lr) => {
        const idx = (lr + 1) * side + (lc + 1);
        if (depthGrid[idx] !== 0) return (depthGrid[idx] - 3) / 1000;
        const tx = chunkX * cells + lc;
        const ty = chunkY * cells + lr;
        const depth = this._waterDepthAtTile(tx, ty);
        depthGrid[idx] = Math.round(depth * 1000) + 3;
        return depth;
      };
      const waterCells = [];
      const shoreCells = [];
      for (let row = 0; row < cells; row++) {
        for (let col = 0; col < cells; col++) {
          const lx = col * T;
          const ly = row * T;
          const depth = depthCached(col, row);
          const n = depthCached(col, row - 1) >= 0;
          const s = depthCached(col, row + 1) >= 0;
          const w = depthCached(col - 1, row) >= 0;
          const e = depthCached(col + 1, row) >= 0;
          if (depth >= 0) {
            waterCells.push({ col, row, lx, ly, depth, water: { N: n, E: e, S: s, W: w } });
          } else if (n || s || w || e) {
            shoreCells.push({ col, row, lx, ly, water: { N: n, E: e, S: s, W: w } });
          }
        }
      }

      // Animasyonlu parıltılar chunk'a deterministik olarak dağıtılır.
      if (waterCells.length <= MAX_GLINTS_PER_CHUNK) {
        for (const cell of waterCells) glintCells.push(cell);
      } else {
        const pickSeed = ((chunkX * 73856093) ^ (chunkY * 19349663)) >>> 0;
        const i1 = Math.floor(this._hash(pickSeed) * waterCells.length) % waterCells.length;
        const span = waterCells.length - 1;
        const offset = 1 + (Math.floor(this._hash(pickSeed + 1) * span) % span);
        glintCells.push(waterCells[i1], waterCells[(i1 + offset) % waterCells.length]);
      }

      // Kıyı detayları eski derinlik sırasıyla ayrı geçişlerde çizilir:
      // kum (0.6) → ıslak şerit (0.7) → çakıl (0.75) → sazlık (0.85).
      for (const cell of shoreCells) {
        this._drawShoreLandBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.water, 0);
      }
      for (const cell of shoreCells) {
        this._drawShoreLandBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.water, 1);
      }
      for (const cell of shoreCells) {
        this._drawShoreLandBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.water, 2);
      }
      for (const cell of shoreCells) {
        this._drawShoreLandBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.water, 3);
      }

      // Su tabanı + statik dalga + kıyı bandı (derinlik 1).
      for (const cell of waterCells) {
        this._drawWaterBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.depth);
      }

      // 3) Çim (derinlik 1; eski sırada sudan sonra eklendiği için üstte).
      for (const grass of this.gen.generateGround(chunkX, chunkY)) {
        const id = `grass:${chunkX},${chunkY}:${grass.row}:${grass.col}`;
        if (this.removed.has(id)) continue;
        if (this.terrain.waterDepthAt(chunkX, chunkY, grass.col, grass.row) >= 0) continue;
        const atlas = terrainDef.grass.atlas.replace('{n}', grass.variant);
        this._drawTexture(
          ctx, atlas, null,
          grass.x - startX, grass.y - startY,
          grassScale, false, false
        );
      }

      // Köpük (1.05) ve nilüfer (1.2/1.25) çimin de üstünde kalır.
      for (const cell of waterCells) {
        this._drawWaterFoamBaked(ctx, cell.lx, cell.ly, cell.water);
      }
      for (const cell of waterCells) {
        this._drawWaterLilyBaked(ctx, chunkX, chunkY, cell.col, cell.row, cell.lx, cell.ly, cell.depth);
      }

      if (typeof canvasTex.refresh === 'function') canvasTex.refresh();
    } catch (error) {
      if (scene.textures.exists(texKey)) scene.textures.remove(texKey);
      return false;
    }

    const group = scene.add.group();
    group.add(scene.add.image(chunkX * this.gen.worldSize, chunkY * this.gen.worldSize, texKey)
      .setOrigin(0, 0).setDepth(0));

    // Az sayıda animasyonlu parıltı: chunk başına en fazla iki tane.
    const startX = chunkX * this.gen.worldSize;
    const startY = chunkY * this.gen.worldSize;
    const colors = this.config.terrain.water || {};
    for (const cell of glintCells) {
      const depth = cell.depth;
      const accent = depth <= 0.3 ? colors.foam : (depth <= 0.6 ? '#8fc6e8' : '#5f9fcf');
      const baseAlpha = depth <= 0.3 ? 0.5 : (depth <= 0.6 ? 0.3 : 0.16);
      const px = Math.max(3, Math.round(this.gen.tileSize / 10));
      const seed = (chunkX * 3121 + chunkY * 7919 + cell.col * 131 + cell.row * 7717) >>> 0;
      const h1 = this._hash(seed);
      const h2 = this._hash(seed + 1);
      const waveRow = Math.floor(h1 * (this.gen.tileSize / (px * 2))) * px * 2 + px;
      const dx = Math.floor(h2 * (this.gen.tileSize / px)) * px;
      const x = startX + cell.col * this.gen.tileSize + dx;
      const y = startY + cell.row * this.gen.tileSize + waveRow;
      const dot = scene.add.rectangle(x, y, px * 2, px, accent)
        .setOrigin(0, 0).setDepth(1.02).setAlpha(baseAlpha);
      group.add(dot);
      this.waterDots.push({
        key, sprite: dot, base: baseAlpha,
        phase: (h1 + h2) * Math.PI * 2, speed: 1 + h2 * 1.5,
        baseX: x, baseY: y,
        driftX: depth <= 0.3 ? 1.5 : 2.5, driftY: 0.7
      });
    }

    this.active.set(key, group);
    return true;
  }

  // Kıyı karası katmanı: layer 0 kum, 1 ıslak şerit, 2 çakıl, 3 sazlık.
  // Eski nesne yolundaki depth sırasını (0.6/0.7/0.75/0.85) birebir korur.
  _drawShoreLandBaked(ctx, chunkX, chunkY, col, row, posX, posY, water, layer) {
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water || {};
    const sand = colors.sand || '#c8ae74';
    const sandDark = colors.sandDark || '#a58a54';
    const reed = colors.reed || '#4f7a35';
    if (layer === 0) {
      this._fill(ctx, posX, posY, T, T, sand, 0.5);
      return;
    }
    if (layer === 1) {
      const wet = 6;
      if (water.N) this._fill(ctx, posX, posY, T, wet, sandDark, 0.75);
      if (water.S) this._fill(ctx, posX, posY + T - wet, T, wet, sandDark, 0.75);
      if (water.W) this._fill(ctx, posX, posY, wet, T, sandDark, 0.75);
      if (water.E) this._fill(ctx, posX + T - wet, posY, wet, T, sandDark, 0.75);
      return;
    }

    const tx = chunkX * this.gen.chunkSize + col;
    const ty = chunkY * this.gen.chunkSize + row;
    const seed = (tx * 2654435761 + ty * 40503) >>> 0;
    if (layer === 2) {
      const pebbles = 2 + Math.floor(this._hash(seed) * 3);
      for (let i = 0; i < pebbles; i++) {
        const px = posX + 3 + Math.floor(this._hash(seed + i * 7) * (T - 9));
        const py = posY + 3 + Math.floor(this._hash(seed + i * 7 + 1) * (T - 9));
        const size = 2 + Math.floor(this._hash(seed + i * 7 + 2) * 2);
        this._fill(ctx, px, py, size, size, sandDark, 0.8);
      }
      return;
    }
    if (this._hash(seed + 991) < 0.24) {
      const rx = posX + 5 + Math.floor(this._hash(seed + 17) * (T - 12));
      const ry = posY + 8 + Math.floor(this._hash(seed + 23) * (T - 16));
      for (let i = 0; i < 3; i++) {
        const h = 5 + Math.floor(this._hash(seed + 31 + i * 3) * 5);
        this._fill(ctx, rx + i * 2, ry - i, 2, h, reed, 0.9);
      }
    }
  }

  // Su tabanı, statik dalga izleri ve sığ su kıyı bandı (eski depth 1).
  _drawWaterBaked(ctx, chunkX, chunkY, col, row, posX, posY, depth) {
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water;
    const isShore = depth <= 0.3;
    const isMid = depth <= 0.6;

    const baseColor = this._waterColor(colors, depth);
    this._fill(ctx, posX, posY, T, T, baseColor, 1);

    const accent = isShore ? colors.foam : (isMid ? '#8fc6e8' : '#5f9fcf');
    const accentAlpha = isShore ? 0.5 : (isMid ? 0.3 : 0.16);
    const seed = (chunkX * 3121 + chunkY * 7919 + col * 131 + row * 7717) >>> 0;
    const px = Math.max(3, Math.round(T / 10));
    for (let i = 0; i < 5; i++) {
      const h1 = this._hash(seed + i * 2);
      const h2 = this._hash(seed + i * 2 + 1);
      const waveRow = Math.floor(h1 * (T / (px * 2))) * px * 2 + px;
      const dx = Math.floor(h2 * (T / px)) * px;
      // Statik parıltı izleri: hafif soluk, animasyon yalnızca iki parıltıda.
      this._fill(ctx, posX + dx, posY + waveRow, px * 2, px, accent, accentAlpha * 0.75);
    }

    if (isShore) {
      this._fill(ctx, posX, posY, T, T, '#9ecfdd', 0.3);
    }
  }

  // Karaya bakan su kenarında köpük şeridi (eski depth 1.05).
  _drawWaterFoamBaked(ctx, posX, posY, water) {
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water;
    const foam = 4;
    if (!water.N) this._fill(ctx, posX, posY, T, foam, colors.foam, 0.85);
    if (!water.S) this._fill(ctx, posX, posY + T - foam, T, foam, colors.foam, 0.85);
    if (!water.W) this._fill(ctx, posX, posY, foam, T, colors.foam, 0.85);
    if (!water.E) this._fill(ctx, posX + T - foam, posY, foam, T, colors.foam, 0.85);
  }

  // Sığ sularda seyrek nilüfer yaprakları (eski depth 1.2/1.25).
  _drawWaterLilyBaked(ctx, chunkX, chunkY, col, row, posX, posY, depth) {
    if (depth > 0.3) return;
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water;
    const seed = (chunkX * 3121 + chunkY * 7919 + col * 131 + row * 7717) >>> 0;
    if (this._hash(seed + 733) < 0.16) {
      const padX = posX + 6 + Math.floor(this._hash(seed + 751) * (T - 18));
      const padY = posY + 6 + Math.floor(this._hash(seed + 757) * (T - 18));
      this._fill(ctx, padX, padY, 8, 6, colors.lily || '#5b9a45', 0.92);
      this._fill(ctx, padX + 2, padY - 1, 4, 2, colors.foam || '#d9f0f7', 0.55);
    }
  }

  // --- Eski nesne tabanlı yol (canvas yoksa birebir korunur) ---------------

  _renderLegacy(chunkX, chunkY, key) {
    const scene = this.scene;
    const group = scene.add.group();
    const T = this.gen.tileSize;
    const startX = chunkX * this.gen.worldSize;
    const startY = chunkY * this.gen.worldSize;
    const terrainDef = this.config.terrain;
    const grassScale = Number(terrainDef.grass.scale) || 3;
    const groundBlock = this._groundBlockSize();
    for (let row = 0; row < this.gen.chunkSize; row++) {
      for (let col = 0; col < this.gen.chunkSize; col++) {
        const posX = startX + col * T;
        const posY = startY + row * T;
        // 32px FieldsTile kaynağı 2x ölçekle 64x64 çizilir ve 2x2 mantıksal
        // karoyu kaplar. Görsel yalnızca blok köşesinde bir kez eklenir;
        // böylece karolar arasında boşluk kalmaz ve çöl/doğal seçimi blok
        // hizasında yapılır.
        let tile = null;
        const needTile = col % groundBlock === 0 && row % groundBlock === 0;
        if (needTile) {
          if (typeof this.terrain.groundTileAtCell === 'function') {
            tile = this.terrain.groundTileAtCell(chunkX, chunkY, col, row);
          } else if (typeof this.gen.groundTileAtCell === 'function') {
            tile = this.gen.groundTileAtCell(chunkX, chunkY, col, row);
          }
          const block = Math.max(1, Number(tile && tile.blockTiles) || 1);
          // Blok hizasını tile'dan da doğrula (ör. farklı blok boyutu).
          if (col % block === 0 && row % block === 0) {
            let groundImage;
            if (tile && tile.frame !== null && tile.frame !== undefined) {
              groundImage = scene.add.image(posX, posY, tile.texture, tile.frame)
                .setOrigin(0, 0).setDepth(0)
                .setScale(Number(tile.scale) > 0 ? Number(tile.scale) : 1);
              if (tile.flipX) groundImage.setFlipX(true);
              if (tile.flipY) groundImage.setFlipY(true);
            } else {
              const groundTex = tile && tile.texture ? tile.texture : (
                typeof this.terrain.groundTextureAt === 'function'
                  ? this.terrain.groundTextureAt(chunkX, chunkY)
                  : terrainDef.ground.atlas.replace('{n}', terrainDef.ground.n)
              );
              groundImage = scene.add.image(posX, posY, groundTex)
                .setOrigin(0, 0).setDepth(0)
                .setScale(tile && Number(tile.scale) > 0 ? Number(tile.scale) : 1);
            }
            group.add(groundImage);
          }
        }
        const cellDepth = this._waterDepthAtTile(
          chunkX * this.gen.chunkSize + col,
          chunkY * this.gen.chunkSize + row
        );
        if (cellDepth >= 0) {
          this._drawWater(group, key, chunkX, chunkY, col, row, posX, posY);
        } else if (this._isShoreLandAtTile(
          chunkX * this.gen.chunkSize + col,
          chunkY * this.gen.chunkSize + row
        )) {
          // Suya komşu kara karosu: ıslak kum/çakıl kıyı şeridi + sazlık.
          this._drawShoreLand(group, key, chunkX, chunkY, col, row, posX, posY);
        }
      }
    }

    for (const grass of this.gen.generateGround(chunkX, chunkY)) {
      const id = `grass:${chunkX},${chunkY}:${grass.row}:${grass.col}`;
      if (this.removed.has(id)) continue;
      // Çim suya binmez: göl karonun tamamına yakınsa çim çizme.
      if (this.terrain.waterDepthAt(chunkX, chunkY, grass.col, grass.row) >= 0) continue;
      const atlas = terrainDef.grass.atlas.replace('{n}', grass.variant);
      group.add(scene.add.image(grass.x, grass.y, atlas)
        .setOrigin(0, 0)
        .setScale(grassScale)
        .setDepth(terrainDef.grass.depth));
    }

    this.active.set(key, group);
  }

  // Verilen dünya karosunun su derinliği (komşu chunk'lara da taşar).
  _waterDepthAtTile(tx, ty) {
    const cs = this.gen.chunkSize;
    const cx = Math.floor(tx / cs);
    const cy = Math.floor(ty / cs);
    return this.terrain.waterDepthAt(cx, cy, tx - cx * cs, ty - cy * cs);
  }

  // Kara karosu suya 4 yönden komşu mu? (kıyı şeridi çizimi için)
  _isShoreLandAtTile(tx, ty) {
    if (this._waterDepthAtTile(tx, ty) >= 0) return false;
    return this._waterDepthAtTile(tx - 1, ty) >= 0
      || this._waterDepthAtTile(tx + 1, ty) >= 0
      || this._waterDepthAtTile(tx, ty - 1) >= 0
      || this._waterDepthAtTile(tx, ty + 1) >= 0;
  }

  // Kıyı karası: kum tonu, suya bakan kenarda ıslak şerit, çakıl taşları ve
  // deterministik sazlıklar. Göl kenarını yumuşak ve yaşayan gösterir.
  _drawShoreLand(group, key, chunkX, chunkY, col, row, posX, posY) {
    const scene = this.scene;
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water || {};
    const sand = colors.sand || '#c8ae74';
    const sandDark = colors.sandDark || '#a58a54';
    const reed = colors.reed || '#4f7a35';
    group.add(scene.add.rectangle(posX, posY, T, T, sand)
      .setOrigin(0, 0).setDepth(0.6).setAlpha(0.5));

    const tx = chunkX * this.gen.chunkSize + col;
    const ty = chunkY * this.gen.chunkSize + row;
    const wet = 6;
    const water = {
      N: this._waterDepthAtTile(tx, ty - 1) >= 0,
      E: this._waterDepthAtTile(tx + 1, ty) >= 0,
      S: this._waterDepthAtTile(tx, ty + 1) >= 0,
      W: this._waterDepthAtTile(tx - 1, ty) >= 0
    };
    if (water.N) group.add(scene.add.rectangle(posX, posY, T, wet, sandDark).setOrigin(0, 0).setDepth(0.7).setAlpha(0.75));
    if (water.S) group.add(scene.add.rectangle(posX, posY + T - wet, T, wet, sandDark).setOrigin(0, 0).setDepth(0.7).setAlpha(0.75));
    if (water.W) group.add(scene.add.rectangle(posX, posY, wet, T, sandDark).setOrigin(0, 0).setDepth(0.7).setAlpha(0.75));
    if (water.E) group.add(scene.add.rectangle(posX + T - wet, posY, wet, T, sandDark).setOrigin(0, 0).setDepth(0.7).setAlpha(0.75));

    const seed = (tx * 2654435761 + ty * 40503) >>> 0;
    const pebbles = 2 + Math.floor(this._hash(seed) * 3);
    for (let i = 0; i < pebbles; i++) {
      const px = posX + 3 + Math.floor(this._hash(seed + i * 7) * (T - 9));
      const py = posY + 3 + Math.floor(this._hash(seed + i * 7 + 1) * (T - 9));
      const size = 2 + Math.floor(this._hash(seed + i * 7 + 2) * 2);
      group.add(scene.add.rectangle(px, py, size, size, sandDark)
        .setOrigin(0, 0).setDepth(0.75).setAlpha(0.8));
    }
    // Sazlık: kıyı karolarının yaklaşık dörtte birinde birkaç ince yaprak.
    if (this._hash(seed + 991) < 0.24) {
      const rx = posX + 5 + Math.floor(this._hash(seed + 17) * (T - 12));
      const ry = posY + 8 + Math.floor(this._hash(seed + 23) * (T - 16));
      for (let i = 0; i < 3; i++) {
        const h = 5 + Math.floor(this._hash(seed + 31 + i * 3) * 5);
        group.add(scene.add.rectangle(rx + i * 2, ry - i, 2, h, reed)
          .setOrigin(0, 0).setDepth(0.85).setAlpha(0.9));
      }
    }
  }

  // Göl karosu: pikselli su dokusu. Derinliğe göre bantlı tonlar, dithering ile
  // yumuşayan geçişler, dalga çizgileri ve karaya bakan kenarda köpük şeridi.
  // Tüm desen deterministiktir (tile koordinatına bağlı) → her açılışta aynı.
  _drawWater(group, key, chunkX, chunkY, col, row, posX, posY) {
    const scene = this.scene;
    const T = this.gen.tileSize;
    const colors = this.config.terrain.water;
    const depth = this.terrain.waterDepthAt(chunkX, chunkY, col, row);
    const isShore = depth <= 0.3;
    const isMid = depth <= 0.6;

    // Yumuşak derinlik geçişi: sabit 3 bant yerine derinliğe göre renk lerp'i.
    const baseColor = this._waterColor(colors, depth);
    group.add(scene.add.rectangle(posX, posY, T, T, baseColor).setOrigin(0, 0).setDepth(1));

    // Pikselli dalga dokusu: animasyonlu parıltı noktaları. Her nokta kendi
    // fazında süzülür; updateWater(time) her frame parlaklıklarını günceller.
    const accent = isShore ? colors.foam : (isMid ? '#8fc6e8' : '#5f9fcf');
    const accentAlpha = isShore ? 0.5 : (isMid ? 0.3 : 0.16);
    const seed = (chunkX * 3121 + chunkY * 7919 + col * 131 + row * 7717) >>> 0;
    const dots = 5;
    const px = Math.max(3, Math.round(T / 10)); // piksel boyutu (piksel art hissi)
    for (let i = 0; i < dots; i++) {
      const h1 = this._hash(seed + i * 2);
      const h2 = this._hash(seed + i * 2 + 1);
      // Yatay dalga bantları: noktalar satır satır dizilir, faz kaymalı.
      const waveRow = Math.floor(h1 * (T / (px * 2))) * px * 2 + px;
      const dx = Math.floor(h2 * (T / px)) * px;
      const x = posX + dx;
      const y = posY + waveRow;
      const dot = scene.add.rectangle(x, y, px * 2, px, accent)
        .setOrigin(0, 0).setDepth(1).setAlpha(accentAlpha);
      this.waterDots.push({
        key, sprite: dot, base: accentAlpha,
        phase: (h1 + h2) * Math.PI * 2, speed: 1 + h2 * 1.5,
        baseX: x, baseY: y,
        driftX: isShore ? 1.5 : 2.5, driftY: 0.7
      });
    }

    // Nilüfer yaprakları: sığ sularda seyrek, deterministik yeşil adacıklar.
    const padHash = this._hash(seed + 733);
    if (isShore && padHash < 0.16) {
      const padX = posX + 6 + Math.floor(this._hash(seed + 751) * (T - 18));
      const padY = posY + 6 + Math.floor(this._hash(seed + 757) * (T - 18));
      const padColor = colors.lily || '#5b9a45';
      group.add(scene.add.rectangle(padX, padY, 8, 6, padColor)
        .setOrigin(0, 0).setDepth(1.2).setAlpha(0.92));
      group.add(scene.add.rectangle(padX + 2, padY - 1, 4, 2, colors.foam || '#d9f0f7')
        .setOrigin(0, 0).setDepth(1.25).setAlpha(0.55));
    }

    // Kıyı bandı: suya girişte açık, çakıl-ıslak kum tonu (shallow'un altında).
    if (isShore) {
      group.add(scene.add.rectangle(posX, posY, T, T, '#9ecfdd')
        .setOrigin(0, 0).setDepth(1).setAlpha(0.3));
    }

    // Karaya bakan kenarda köpük şeridi (iki tonlu, daha pikselli görünüm).
    const foam = 4;
    const tx = chunkX * this.gen.chunkSize + col;
    const ty = chunkY * this.gen.chunkSize + row;
    const neighborLand = [
      { water: this._waterDepthAtTile(tx - 1, ty), x: posX, y: posY, w: foam, h: T },
      { water: this._waterDepthAtTile(tx + 1, ty), x: posX + T - foam, y: posY, w: foam, h: T },
      { water: this._waterDepthAtTile(tx, ty - 1), x: posX, y: posY, w: T, h: foam },
      { water: this._waterDepthAtTile(tx, ty + 1), x: posX, y: posY + T - foam, w: T, h: foam }
    ];
    for (const n of neighborLand) {
      // Komşu chunk'lardaki kara da köpük alır; böylece chunk sınırında kopukluk olmaz.
      if (n.water >= 0) continue;
      group.add(scene.add.rectangle(n.x, n.y, n.w, n.h, colors.foam)
        .setOrigin(0, 0).setDepth(1.05).setAlpha(0.85));
    }
  }

  // Küçük deterministik hash: aynı tile her zaman aynı deseni alır.
  _hash(n) {
    n = (n ^ 61) ^ (n >>> 16);
    n = (n + (n << 3)) >>> 0;
    n = (n ^ (n >>> 4)) >>> 0;
    n = Math.imul(n, 0x27d4eb2d) >>> 0;
    n = (n ^ (n >>> 15)) >>> 0;
    return n / 4294967296;
  }

  // Derinliğe göre kıyı → orta → derin renk geçişi (bant yerine yumuşak lerp).
  _waterColor(colors, depth) {
    const shallow = this._hexToRgb(colors.shallow);
    const mid = this._hexToRgb(colors.mid);
    const deep = this._hexToRgb(colors.deep);
    let a, b, k;
    if (depth <= 0.5) {
      a = shallow; b = mid; k = Math.max(0, depth) / 0.5;
    } else {
      a = mid; b = deep; k = (depth - 0.5) / 0.5;
    }
    const r = Math.round(a.r + (b.r - a.r) * k);
    const g = Math.round(a.g + (b.g - a.g) * k);
    const bl = Math.round(a.b + (b.b - a.b) * k);
    return (r << 16) | (g << 8) | bl;
  }

  _hexToRgb(hex) {
    const n = parseInt(hex.replace('#', ''), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  // Uzaklaşan chunk'ı yeniden çizer (sunucudan silme bilgisi gelince).
  invalidate(chunkX, chunkY) {
    const key = `${chunkX},${chunkY}`;
    const group = this.active.get(key);
    if (!group) return;
    this._destroyChunk(key, group);
    this.active.delete(key);
    this.waterDots = this.waterDots.filter((d) => d.key !== key);
    this._render(chunkX, chunkY, key);
  }

  applyRemoved() {
    for (const key of Array.from(this.active.keys())) {
      const [cx, cy] = key.split(',').map(Number);
      this.invalidate(cx, cy);
    }
  }

  // /reset-server sonrası: tüm zemini sıfırla, chunk'lar yeniden çizilsin.
  reset() {
    for (const [key, group] of this.active) this._destroyChunk(key, group);
    this.active.clear();
    this.waterDots = [];
    this._lastX = null;
    this._lastY = null;
  }
}
