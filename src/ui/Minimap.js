// Mini harita: oyuncunun etrafındaki araziyi (göl/çayır, ağaç, kaya, lamba),
// yerdeki eşyaları, düşmanları ve diğer oyuncuları küçük bir tuvalde gösterir.
// Arazi katmanı seyrek (600 ms) yeniden çizilir; işaretler her karede hafifçe
// güncellenir. M tuşu haritayı açıp kapatır.
import { UI_DEPTH } from './uiDepth.js';

const SIZE = 150;
const SAMPLE_STEP = 2;
const VIEW_TILES = 24; // yarıçap: 24 karo = 768 dünya pikseli
const REDRAW_MS = 600;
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
    for (let py = 0; py < SIZE; py += SAMPLE_STEP) {
      for (let px = 0; px < SIZE; px += SAMPLE_STEP) {
        const worldX = left + ((px + SAMPLE_STEP / 2) / SIZE) * radius * 2;
        const worldY = top + ((py + SAMPLE_STEP / 2) / SIZE) * radius * 2;
        ctx.fillStyle = this._terrainColorAt(worldX, worldY, terrain, px, py);
        ctx.fillRect(px, py, SAMPLE_STEP, SAMPLE_STEP);
      }
    }

    // Görünür alandaki statik nesneler (ağaç, kaya, lamba, kütük).
    const gen = scene.generator;
    if (gen && typeof gen.generateObjects === 'function') {
      const chunkPixels = (gen.chunkSize || 16) * tileSize;
      const minCX = Math.floor((left - chunkPixels * 0.5) / chunkPixels);
      const maxCX = Math.floor((left + radius * 2 + chunkPixels * 0.5) / chunkPixels);
      const minCY = Math.floor((top - chunkPixels * 0.5) / chunkPixels);
      const maxCY = Math.floor((top + radius * 2 + chunkPixels * 0.5) / chunkPixels);
      for (let cy = minCY; cy <= maxCY; cy++) {
        for (let cx = minCX; cx <= maxCX; cx++) {
          const perType = gen.generateObjects(cx, cy);
          for (const [type, list] of Object.entries(perType || {})) {
            const color = CONFIG_COLOR[type];
            if (!color) continue;
            const removedSet = scene.removedByKind && scene.removedByKind[type];
            for (const data of list) {
              const id = `${type}:${cx},${cy}:${data.index}`;
              if (removedSet && removedSet.has(id)) continue;
              const mx = Math.round(((data.x - left) / (radius * 2)) * SIZE);
              const my = Math.round(((data.y - top) / (radius * 2)) * SIZE);
              if (mx < 0 || my < 0 || mx >= SIZE || my >= SIZE) continue;
              ctx.fillStyle = color;
              const dot = type === 'tree' ? 3 : 2;
              ctx.fillRect(mx, my, dot, dot);
            }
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
    const dt = Number(deltaMs) || 0;
    this.timer += dt;
    const moved = this._lastPlayerX === null
      || Math.abs(player.x - this._lastPlayerX) > 8
      || Math.abs(player.y - this._lastPlayerY) > 8;
    if (this.timer >= REDRAW_MS || (moved && this.timer >= 180)) {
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
        const isLight = Boolean(record.def && record.def.light);
        this._dot(record.x, record.y, isLight ? 0xff9a3c : 0xd0a070, 3);
      }
    }
    if (scene.enemySystem && scene.enemySystem.enemies) {
      for (const enemy of scene.enemySystem.enemies.values()) {
        if (!enemy.sprite) continue;
        if (Number(enemy.health) <= 0) continue;
        this._dot(enemy.sprite.x, enemy.sprite.y, 0xff4b4b, 2.5);
      }
    }
    const remotes = scene.network && scene.network.remotePlayers;
    if (remotes) {
      for (const remote of remotes.values()) {
        if (remote.sprite) this._dot(remote.sprite.x, remote.sprite.y, 0x66b3ff, 2.5);
      }
    }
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
