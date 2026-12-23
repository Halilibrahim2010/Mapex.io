// Mini harita: oyuncunun etrafındaki araziyi (göl/çayır, ağaç, kaya, lamba),
// yerdeki eşyaları, düşmanları ve diğer oyuncuları küçük bir tuvalde gösterir.
// Arazi katmanı seyrek (600 ms) yeniden çizilir; işaretler her karede hafifçe
// güncellenir. M tuşu haritayı açıp kapatır.
import { UI_DEPTH } from './uiDepth.js';

const SIZE = 150;
const SAMPLE_STEP = 3;
const VIEW_TILES = 24; // yarıçap: 24 karo = 768 dünya pikseli
const REDRAW_MS = 800;
const HIDDEN_STORAGE_KEY = 'mapex.minimap.hidden';

const COLORS = {
  border: 0x21261c,
  water: '#2e6da4',
  land: '#4b7a3a',
  landAlt: '#55883f',
  tree: '#1f4a1e',
  rock: '#8a8a8a',
  lamp: '#ffb347',
  log: '#6b4a2a'
};

// Yere konmuş yapıların mini harita işaretleri: türüne göre renk/boyut.
// JSON'daki placed nesneleri burada tek tek sayılmaz; bilinmeyen tür varsayılan
// kahverengi noktayla gösterilir.
const PLACED_MARKERS = {
  campfire: { color: 0xff8a3c, radius: 3.2 },
  tent: { color: 0x66d9c2, radius: 3.4 },
  frost_totem: { color: 0x7fd8ff, radius: 3.2 },
  ember_totem: { color: 0xff7a2e, radius: 3.2 },
  torch: { color: 0xffc04a, radius: 2.5 },
  chest: { color: 0xffd45c, radius: 3 },
  wood_fence: { color: 0xb08a62, radius: 2 },
  stone_wall: { color: 0xa8aeb5, radius: 2.4 }
};
const DEFAULT_PLACED_MARKER = { color: 0xd0a070, radius: 3 };

export class Minimap {
  constructor(scene) {
    this.scene = scene;
    this.visible = true;
    this.graphics = null;
    this.overlay = null;
    this.image = null;
    this.canvasTex = null;
    this.timer = 0;
    this._lastPlayerX = null;
    this._lastPlayerY = null;
    this._overlayTimer = 0;
    this._chunkDots = new Map(); // chunk → statik harita noktaları önbelleği
    this._facingAngle = -Math.PI / 2; // son hareket yönü (başlangıçta kuzey)
    this._prevPlayerX = null;
    this._prevPlayerY = null;
  }

  // Yerleştirilmiş nesne türüne göre harita işareti (renk + yarıçap).
  placedMarker(record) {
    const itemId = record && (record.itemId || (record.def && record.def.id));
    return PLACED_MARKERS[itemId] || DEFAULT_PLACED_MARKER;
  }

  create() {
    const scene = this.scene;
    if (!scene.textures.exists('minimap_canvas')) {
      this.canvasTex = scene.textures.createCanvas('minimap_canvas', SIZE, SIZE);
    } else {
      this.canvasTex = scene.textures.get('minimap_canvas');
    }
    this.image = scene.add.image(0, 0, 'minimap_canvas')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 5);
    this.graphics = scene.add.graphics()
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 4);
    this.overlay = scene.add.graphics()
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 3);
    this.layout(scene.scale.width, scene.scale.height);
    this.setVisible(false);
  }

  // Oyun başlarken kayıtlı görünürlük tercihini uygular.
  restore() {
    let visible = true;
    try {
      visible = localStorage.getItem(HIDDEN_STORAGE_KEY) !== '1';
    } catch (error) {
      visible = true;
    }
    this.setVisible(visible);
  }

  layout(width, height) {
    const w = Number(width) || (this.scene.scale && this.scene.scale.width) || 1280;
    this.x = Math.round(w - 12 - SIZE);
    this.y = 45;
    if (this.image) this.image.setPosition(this.x, this.y);
    this._drawFrame();
  }

  _drawFrame() {
    const g = this.graphics;
    if (!g) return;
    g.clear();
    if (!this.visible) return;
    g.fillStyle(0x000000, 0.45);
    g.fillRect(this.x - 3, this.y - 3, SIZE + 6, SIZE + 6);
    g.lineStyle(2, COLORS.border, 0.95);
    g.strokeRect(this.x - 2, this.y - 2, SIZE + 4, SIZE + 4);
  }

  setVisible(visible) {
    this.visible = Boolean(visible);
    if (this.image) this.image.setVisible(this.visible);
    if (this.overlay) this.overlay.setVisible(this.visible);
    this._drawFrame();
    if (this.visible) this.redraw();
  }

  toggle() {
    this.setVisible(!this.visible);
    try {
      localStorage.setItem(HIDDEN_STORAGE_KEY, this.visible ? '0' : '1');
    } catch (error) { /* yoksay */ }
  }

  _terrainColorAt(worldX, worldY, terrain, sampleX, sampleY) {
    if (terrain && typeof terrain.isWaterAt === 'function' && terrain.isWaterAt(worldX, worldY)) {
      return COLORS.water;
    }
    // Hafif deterministic doku: aynı nokta her çizimde aynı tonu alır.
    const hash = (Math.floor(sampleX / 4) * 31 + Math.floor(sampleY / 4) * 17) & 3;
    return hash === 0 ? COLORS.landAlt : COLORS.land;
  }

  redraw() {
    const scene = this.scene;
    const player = scene.player;
    const tex = this.canvasTex;
    if (!tex || !tex.context || !player) return;
    const ctx = tex.context;
    const terrain = scene.terrain;
    const tileSize = scene.TILE_SIZE || 32;
    const radius = VIEW_TILES * tileSize;
    const left = player.x - radius;
    const top = player.y - radius;

    ctx.clearRect(0, 0, SIZE, SIZE);
    // Arazi taraması: aynı renk ardışık hücrelerde fillStyle'ı tekrar atamadan geç.
    const span = radius * 2;
    let lastColor = null;
    for (let py = 0; py < SIZE; py += SAMPLE_STEP) {
      const worldY = top + ((py + SAMPLE_STEP / 2) / SIZE) * span;
      for (let px = 0; px < SIZE; px += SAMPLE_STEP) {
        const worldX = left + ((px + SAMPLE_STEP / 2) / SIZE) * span;
        const color = this._terrainColorAt(worldX, worldY, terrain, px, py);
        if (color !== lastColor) {
          ctx.fillStyle = color;
          lastColor = color;
        }
        ctx.fillRect(px, py, SAMPLE_STEP, SAMPLE_STEP);
      }
    }

    // Görünür alandaki statik nesneler (ağaç, kaya, lamba, kütük).
    // Chunk başına üretim pahalıdır: nokta listesi bir kez hesaplanıp önbelleğe alınır.
    const gen = scene.generator;
    if (gen && typeof gen.generateObjects === 'function') {
      const chunkPixels = (gen.chunkSize || 16) * tileSize;
      const minCX = Math.floor((left - chunkPixels * 0.5) / chunkPixels);
      const maxCX = Math.floor((left + span + chunkPixels * 0.5) / chunkPixels);
      const minCY = Math.floor((top - chunkPixels * 0.5) / chunkPixels);
      const maxCY = Math.floor((top + span + chunkPixels * 0.5) / chunkPixels);
      if (this._chunkDots.size > 200) this._chunkDots.clear();
      for (let cy = minCY; cy <= maxCY; cy++) {
        for (let cx = minCX; cx <= maxCX; cx++) {
          const cacheKey = `${cx},${cy}`;
          let dots = this._chunkDots.get(cacheKey);
          if (!dots) {
            dots = [];
            const perType = gen.generateObjects(cx, cy);
            for (const [type, list] of Object.entries(perType || {})) {
              const color = CONFIG_COLOR[type];
              if (!color) continue;
              const size = type === 'tree' ? 3 : 2;
              for (const data of list) {
                dots.push({
                  type,
                  id: `${type}:${cx},${cy}:${data.index}`,
                  x: data.x,
                  y: data.y,
                  color,
                  size
                });
              }
            }
            this._chunkDots.set(cacheKey, dots);
          }
          for (const d of dots) {
            const removedSet = scene.removedByKind && scene.removedByKind[d.type];
            if (removedSet && removedSet.has(d.id)) continue;
            const mx = Math.round(((d.x - left) / span) * SIZE);
            const my = Math.round(((d.y - top) / span) * SIZE);
            if (mx < 0 || my < 0 || mx >= SIZE || my >= SIZE) continue;
            if (d.color !== lastColor) {
              ctx.fillStyle = d.color;
              lastColor = d.color;
            }
            ctx.fillRect(mx, my, d.size, d.size);
          }
        }
      }
    }

    // Oyuncu her zaman merkezde: beyaz nokta + yön çizgisi.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(SIZE / 2 - 2, SIZE / 2 - 2, 4, 4);
    if (tex.refresh) tex.refresh();
    this._lastPlayerX = player.x;
    this._lastPlayerY = player.y;
  }

  update(deltaMs) {
    if (!this.visible) return;
    const scene = this.scene;
    const player = scene.player;
    if (!player) return;
    // Oyuncunun son hareket yönünü izle: harita ortasındaki ok bu yöne bakar.
    if (this._prevPlayerX !== null && this._prevPlayerY !== null) {
      const dx = player.x - this._prevPlayerX;
      const dy = player.y - this._prevPlayerY;
      if (Math.hypot(dx, dy) > 1.5) {
        this._facingAngle = Math.atan2(dy, dx);
      }
    }
    this._prevPlayerX = player.x;
    this._prevPlayerY = player.y;
    const dt = Number(deltaMs) || 0;
    this.timer += dt;
    const moved = this._lastPlayerX === null
      || Math.abs(player.x - this._lastPlayerX) > 12
      || Math.abs(player.y - this._lastPlayerY) > 12;
    if (this.timer >= REDRAW_MS || (moved && this.timer >= 250)) {
      this.timer = 0;
      this.redraw();
    }
    this._overlayTimer += dt;
    if (this._overlayTimer >= 100) {
      this._overlayTimer = 0;
      this._drawOverlay();
    }
  }

  _toMap(worldX, worldY) {
    const player = this.scene.player;
    const tileSize = this.scene.TILE_SIZE || 32;
    const radius = VIEW_TILES * tileSize;
    const mx = this.x + ((worldX - (player.x - radius)) / (radius * 2)) * SIZE;
    const my = this.y + ((worldY - (player.y - radius)) / (radius * 2)) * SIZE;
    return { mx, my };
  }

  _dot(worldX, worldY, color, radiusPx = 2.5) {
    const { mx, my } = this._toMap(worldX, worldY);
    if (mx < this.x || my < this.y || mx > this.x + SIZE || my > this.y + SIZE) return;
    this.overlay.fillStyle(color, 1);
    this.overlay.fillCircle(mx, my, radiusPx);
  }

  _drawOverlay() {
    const g = this.overlay;
    if (!g) return;
    g.clear();
    if (!this.visible) return;
    const scene = this.scene;
    if (scene.drops && scene.drops.records) {
      for (const record of scene.drops.records.values()) {
        this._dot(record.x, record.y, 0xffe066, 2);
      }
    }
    if (scene.placed && scene.placed.records) {
      for (const record of scene.placed.records.values()) {
        const marker = this.placedMarker(record);
        this._dot(record.x, record.y, marker.color, marker.radius);
        // Yeniden doğuş çapası (çadır) ek halkayla vurgulanır.
        if (record.def && record.def.placeable && record.def.placeable.respawnAnchor) {
          const { mx, my } = this._toMap(record.x, record.y);
          if (mx >= this.x && my >= this.y && mx <= this.x + SIZE && my <= this.y + SIZE) {
            g.lineStyle(1.5, 0xbffff0, 0.85);
            g.strokeCircle(mx, my, marker.radius + 1.6);
          }
        }
      }
    }
    if (scene.enemySystem && scene.enemySystem.enemies) {
      for (const enemy of scene.enemySystem.enemies.values()) {
        if (!enemy.sprite) continue;
        if (Number(enemy.health) <= 0) continue;
        this._dot(enemy.sprite.x, enemy.sprite.y, 0xff4b4b, 2.5);
      }
    }
    // Vahşi hayat: otçullar yeşil, saldırgan türler turuncu nokta.
    if (scene.animals && scene.animals.animals) {
      for (const animal of scene.animals.animals.values()) {
        if (animal.dead || Number(animal.health) <= 0) continue;
        const aggressive = animal.def && animal.def.temperament === 'aggressive';
        this._dot(animal.x, animal.y, aggressive ? 0xe07a3c : 0x9ad06a, 2);
      }
    }
    // Harita işaretçileri (ping): süresi dolmamışları vurgulu baklava + halka.
    if (Array.isArray(scene.mapPings)) {
      const now = Date.now();
      for (const ping of scene.mapPings) {
        if (!ping || Number(ping.expiresAt) <= now) continue;
        const { mx, my } = this._toMap(ping.x, ping.y);
        if (mx < this.x || my < this.y || mx > this.x + SIZE || my > this.y + SIZE) continue;
        const pingColor = Number.isFinite(Number(ping.color)) ? Number(ping.color) : 0xffe066;
        g.fillStyle(pingColor, 1);
        g.fillTriangle(mx, my - 4, mx + 4, my, mx - 4, my);
        g.fillTriangle(mx, my + 4, mx + 4, my, mx - 4, my);
        g.lineStyle(1.5, pingColor, 0.8);
        g.strokeCircle(mx, my, 6);
      }
    }
    const remotes = scene.network && scene.network.remotePlayers;
    if (remotes) {
      for (const remote of remotes.values()) {
        if (remote.sprite) this._dot(remote.sprite.x, remote.sprite.y, 0x66b3ff, 2.5);
      }
    }
    // Oyuncu yön oku: harita ortasındaki beyaz üçgen.
    const cx = this.x + SIZE / 2;
    const cy = this.y + SIZE / 2;
    const ang = this._facingAngle;
    const tipX = cx + Math.cos(ang) * 7;
    const tipY = cy + Math.sin(ang) * 7;
    const backL = ang + 2.5;
    const backR = ang - 2.5;
    g.fillStyle(0xffffff, 0.92);
    g.fillTriangle(
      tipX,
      tipY,
      cx + Math.cos(backL) * 5,
      cy + Math.sin(backL) * 5,
      cx + Math.cos(backR) * 5,
      cy + Math.sin(backR) * 5
    );
  }

  destroy() {
    if (this.image) this.image.destroy();
    if (this.graphics) this.graphics.destroy();
    if (this.overlay) this.overlay.destroy();
    this.image = null;
    this.graphics = null;
    this.overlay = null;
  }

  get isVisible() { return this.visible; }
}

const CONFIG_COLOR = {
  tree: COLORS.tree,
  rock: COLORS.rock,
  lamp: COLORS.lamp,
  log: COLORS.log,
  berryBush: '#3f9a4a',
  crate: '#c98a45'
};
