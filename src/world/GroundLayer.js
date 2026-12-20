// Zemin katmanı: karo + çim + göl + gölge çizimi. Dünyanın statik görsel
// katmanıdır; deterministik üretilen veriyi (WorldGenerator/TerrainSystem)
// ekrana çevirir. Etkileşimli nesneler ObjectLayer'da yaşar.
import { eachChunkInWindow } from '../world/WindowHelper.js';
import { getGameData } from '../core/ObjectDefs.js';

// Zemin katmanının sunucu senkronundaki "kind" adı (dünya nesnesi değildir).
export const GROUND_KIND = 'grass';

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
      group.destroy(true);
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

  _render(chunkX, chunkY, key) {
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
    const neighbors = [
      { nc: col - 1, nr: row, x: posX, y: posY, w: foam, h: T },
      { nc: col + 1, nr: row, x: posX + T - foam, y: posY, w: foam, h: T },
      { nc: col, nr: row - 1, x: posX, y: posY, w: T, h: foam },
      { nc: col, nr: row + 1, x: posX, y: posY + T - foam, w: T, h: foam }
    ];
    const tx = chunkX * this.gen.chunkSize + col;
    const ty = chunkY * this.gen.chunkSize + row;
    const neighborLand = [
      { nc: col - 1, nr: row, water: this._waterDepthAtTile(tx - 1, ty), x: posX, y: posY, w: foam, h: T },
      { nc: col + 1, nr: row, water: this._waterDepthAtTile(tx + 1, ty), x: posX + T - foam, y: posY, w: foam, h: T },
      { nc: col, nr: row - 1, water: this._waterDepthAtTile(tx, ty - 1), x: posX, y: posY, w: T, h: foam },
      { nc: col, nr: row + 1, water: this._waterDepthAtTile(tx, ty + 1), x: posX, y: posY + T - foam, w: T, h: foam }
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
    group.destroy(true);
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
    for (const group of this.active.values()) group.destroy(true);
    this.active.clear();
    this.waterDots = [];
    this._lastX = null;
    this._lastY = null;
  }
}