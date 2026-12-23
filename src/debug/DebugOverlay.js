// Debug cizim katmani: sunucudan gelen debugState (hitbox/grid/ray/ai)
// bayraklariyla acilir/kapanir. Tum cizimler istemcide, snapshot verisiyle
// yapilir; asil durum ve yetki sunucudadir.
import { UI_DEPTH } from "../ui/uiDepth.js";
import { getEnemyDefs } from "../core/ObjectDefs.js";

// Debug çizimleri (hitbox/karo ızgarası/ışın/AI) dünya katmanında kalır;
// GUI panellerinin (UI_DEPTH ve üstü) ARKASINDA çizilmelidir.
export const DEBUG_DEPTH = UI_DEPTH - 50;

const RAY_COUNT = 8;
const DEFAULT_RAY_RANGE = 260;

export class DebugOverlay {
  constructor(scene) {
    this.scene = scene;
    this.visible = false; // geriye donuk: hitbox gorunurlugu
    this.hitboxVisible = false;
    this.gridVisible = false;
    this.rayVisible = false;
    this.aiVisible = false;
    this.graphics = null;
    this.aiLabels = new Map();
  }

  get isVisible() {
    return this.hitboxVisible;
  }

  setDebugState(state) {
    if (!state) return;
    if (Object.prototype.hasOwnProperty.call(state, "hitbox")) {
      this.hitboxVisible = Boolean(state.hitbox);
    } else if (Object.prototype.hasOwnProperty.call(state, "collider")) {
      this.hitboxVisible = Boolean(state.collider);
    } else if (Object.prototype.hasOwnProperty.call(state, "visible")) {
      this.hitboxVisible = Boolean(state.visible);
    }
    if (Object.prototype.hasOwnProperty.call(state, "grid")) {
      this.gridVisible = Boolean(state.grid);
    } else if (Object.prototype.hasOwnProperty.call(state, "tile")) {
      this.gridVisible = Boolean(state.tile);
    }
    if (Object.prototype.hasOwnProperty.call(state, "ray")) {
      this.rayVisible = Boolean(state.ray);
    }
    if (Object.prototype.hasOwnProperty.call(state, "ai")) {
      this.aiVisible = Boolean(state.ai);
    }
    this.visible = this.hitboxVisible;
    this._syncGraphicsVisibility();
  }

  setHitboxVisible(visible) {
    this.hitboxVisible = Boolean(visible);
    this.visible = this.hitboxVisible;
    this._syncGraphicsVisibility();
  }

  setGridVisible(visible) {
    this.gridVisible = Boolean(visible);
    this._syncGraphicsVisibility();
  }

  setRayVisible(visible) {
    this.rayVisible = Boolean(visible);
    this._syncGraphicsVisibility();
  }

  setAiVisible(visible) {
    this.aiVisible = Boolean(visible);
    this._syncGraphicsVisibility();
  }

  // Eski cagri adlari (geriye donuk uyumluluk).
  setVisible(visible) {
    this.setHitboxVisible(visible);
  }

  setTileVisible(visible) {
    this.setGridVisible(visible);
  }

  _anyVisible() {
    return this.hitboxVisible || this.gridVisible || this.rayVisible || this.aiVisible;
  }

  _syncGraphicsVisibility() {
    if (!this._anyVisible()) {
      if (this.graphics) {
        this.graphics.clear();
        this.graphics.setVisible(false);
      }
      this._clearAiLabels();
      return;
    }
    if (this.graphics) this.graphics.setVisible(true);
  }

  // Her frame cagrilir: yalnizca acik bayraklarin cizimleri yapilir.
  update() {
    if (!this._anyVisible()) {
      if (this.graphics) {
        this.graphics.clear();
        this.graphics.setVisible(false);
      }
      this._clearAiLabels();
      return;
    }
    if (!this.graphics) {
      this.graphics = this.scene.add.graphics().setDepth(DEBUG_DEPTH).setScrollFactor(0);
    }
    const g = this.graphics;
    g.clear();
    g.setVisible(true);
    const cam = this.scene.cameras.main;

    if (this.hitboxVisible) this._drawHitbox(g, cam);
    if (this.gridVisible) this._drawChunkGrid(g, cam);
    if (this.rayVisible) this._drawRays(g, cam);
    if (this.aiVisible) this._drawAi(g, cam);
    else this._clearAiLabels();
  }

  _drawHitbox(g, cam) {
    // Dunya nesnelerinin carpisma kutulari (yesil).
    const colliders =
      this.scene.layer && this.scene.layer.colliders
        ? this.scene.layer.colliders.values()
        : [];
    g.lineStyle(2, 0x4cd964, 1);
    for (const rect of colliders) {
      const sx = rect.x - cam.scrollX;
      const sy = rect.y - cam.scrollY;
      // Açılı collider (colliderAngle tanımlıysa) merkezde döndürülür; yoksa
      // klasik eksene hizalı kutu çizilir.
      if (rect.angle) {
        const hw = rect.w / 2;
        const hh = rect.h / 2;
        const cos = Math.cos(rect.angle);
        const sin = Math.sin(rect.angle);
        const ccx = rect.cx - cam.scrollX;
        const ccy = rect.cy - cam.scrollY;
        const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
        const pts = corners.map(([lx, ly]) => ({
          x: ccx + lx * cos - ly * sin,
          y: ccy + lx * sin + ly * cos
        }));
        g.beginPath();
        g.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
        g.closePath();
        g.strokePath();
      } else {
        g.strokeRect(sx, sy, rect.w, rect.h);
      }
    }
    // Kesilmis agac govdeleri (sari daire).
    const stumps = (this.scene.layer && this.scene.layer.stumps) || [];
    g.lineStyle(2, 0xf5c542, 1);
    for (const stump of stumps) {
      const sx = stump.x - cam.scrollX;
      const sy = stump.y - cam.scrollY;
      g.strokeCircle(sx, sy, stump.collider || 12);
    }
    // Yerel oyuncu ayak noktasi + yari cap (kirmizi).
    const player = this.scene.player;
    if (player) {
      const fx = player.x - cam.scrollX;
      const fy = player.y + 34 - cam.scrollY;
      g.lineStyle(2, 0xff4757, 1);
      g.strokeCircle(fx, fy, 12);
      g.fillStyle(0xff4757, 1);
      g.fillCircle(fx, fy, 2);
    }
    // Uzak oyuncularin ayak noktalari (mavi).
    const network = this.scene.network;
    const remotes =
      network && network.remotePlayers ? network.remotePlayers.values() : [];
    g.lineStyle(2, 0x7fd4ff, 1);
    for (const remote of remotes) {
      const pos = remote.sprite || remote;
      if (!pos || !Number.isFinite(pos.x)) continue;
      const fx = pos.x - cam.scrollX;
      const fy = (pos.y || 0) + 34 - cam.scrollY;
      g.strokeCircle(fx, fy, 12);
    }
  }

  // /grid: yalnizca dunya chunk sinirlari cizilir. Kutu/collider, karo
  // izgarasi ve ayak izi cizilmez.
  _drawChunkGrid(g, cam) {
    const gen = this.scene.generator;
    if (!gen || !(gen.tileSize > 0)) return;
    const chunkPx = (gen.chunkSize || 1) * gen.tileSize;
    if (!(chunkPx > 0)) return;
    const viewLeft = cam.scrollX;
    const viewTop = cam.scrollY;
    const viewRight = viewLeft + cam.width;
    const viewBottom = viewTop + cam.height;
    g.lineStyle(2, 0xf5923e, 0.65);
    for (let x = Math.floor(viewLeft / chunkPx) * chunkPx; x <= viewRight; x += chunkPx) {
      g.lineBetween(x - cam.scrollX, 0, x - cam.scrollX, cam.height);
    }
    for (let y = Math.floor(viewTop / chunkPx) * chunkPx; y <= viewBottom; y += chunkPx) {
      g.lineBetween(0, y - cam.scrollY, cam.width, y - cam.scrollY);
    }
  }

  _enemyList() {
    const system = this.scene.enemySystem;
    if (!system || !system.enemies) return [];
    return Array.from(system.enemies.values());
  }

  _drawRays(g, cam) {
    const enemies = this._enemyList();
    if (!enemies.length) return;
    const colliders =
      this.scene.layer && this.scene.layer.colliders
        ? Array.from(this.scene.layer.colliders.values())
        : [];
    const defs = getEnemyDefs() || {};
    for (const enemy of enemies) {
      if (!enemy || !Number.isFinite(enemy.x) || !Number.isFinite(enemy.y)) continue;
      const config = defs[enemy.name] || {};
      const ai = config.ai || {};
      const range =
        Number(ai.leash && ai.leash.engageRange) ||
        Number(ai.detectionRange) ||
        DEFAULT_RAY_RANGE;
      const maxRange = Math.max(40, range);
      for (let i = 0; i < RAY_COUNT; i++) {
        const angle = (i / RAY_COUNT) * Math.PI * 2;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        let distance = maxRange;
        let blocked = false;
        for (const rect of colliders) {
          const hit = rayAabbDistance(enemy.x, enemy.y, dx, dy, rect, maxRange);
          if (hit !== null && hit < distance) {
            distance = hit;
            blocked = true;
          }
        }
        const endX = enemy.x + dx * distance;
        const endY = enemy.y + dy * distance;
        g.lineStyle(1.5, blocked ? 0xffb347 : 0x55d6ff, blocked ? 0.9 : 0.55);
        g.lineBetween(
          enemy.x - cam.scrollX,
          enemy.y - cam.scrollY,
          endX - cam.scrollX,
          endY - cam.scrollY
        );
      }
    }
  }

  _targetPosition(enemy) {
    const targetId = enemy && enemy.targetId;
    if (!targetId) return null;
    const network = this.scene.network;
    const selfId = network && network.socket && network.socket.id;
    if (this.scene.player && (targetId === selfId || targetId === "local")) {
      return { x: this.scene.player.x, y: this.scene.player.y };
    }
    const remote =
      network && network.remotePlayers ? network.remotePlayers.get(targetId) : null;
    if (remote) {
      const sprite = remote.sprite || remote;
      if (sprite && Number.isFinite(sprite.x) && Number.isFinite(sprite.y)) {
        return { x: sprite.x, y: sprite.y };
      }
    }
    return null;
  }

  // /ai: dusmanlarin AI durum etiketleri ve hedef oyuncuya giden hedef cizgisi.
  _drawAi(g, cam) {
    const enemies = this._enemyList();
    const alive = new Set();
    for (const enemy of enemies) {
      if (!enemy || !enemy.id) continue;
      if (!Number.isFinite(enemy.x) || !Number.isFinite(enemy.y)) continue;
      alive.add(enemy.id);
      let label = this.aiLabels.get(enemy.id);
      if (!label) {
        label = this.scene.add
          .text(0, 0, "", {
            fontFamily: "Monocraft",
            fontSize: "12px",
            color: "#ffffff",
            stroke: "#000000",
            strokeThickness: 3
          })
          .setOrigin(0.5, 1)
          .setDepth(DEBUG_DEPTH + 1)
          .setScrollFactor(0);
        this.aiLabels.set(enemy.id, label);
      }
      const state = String(enemy.aiState || "IDLE");
      const phil = enemy.philosophyLabel || enemy.philosophy || "";
      const text = phil ? `${state} · ${phil}` : state;
      if (label.text !== text) label.setText(text);
      label.setPosition(enemy.x - cam.scrollX, enemy.y - 100 - cam.scrollY);
      label.setVisible(true);

      const target = this._targetPosition(enemy);
      if (target) {
        g.lineStyle(2, 0xff6b6b, 0.85);
        g.lineBetween(
          enemy.x - cam.scrollX,
          enemy.y - cam.scrollY,
          target.x - cam.scrollX,
          target.y - cam.scrollY
        );
        g.fillStyle(0xff6b6b, 1);
        g.fillCircle(target.x - cam.scrollX, target.y - cam.scrollY, 3);
      }
    }
    for (const [id, label] of this.aiLabels) {
      if (alive.has(id)) continue;
      label.destroy();
      this.aiLabels.delete(id);
    }
  }

  _clearAiLabels() {
    for (const label of this.aiLabels.values()) {
      if (label && !label.destroyed) label.destroy();
    }
    this.aiLabels.clear();
  }

  destroy() {
    this._clearAiLabels();
    if (this.graphics) {
      this.graphics.destroy();
      this.graphics = null;
    }
    this.visible = false;
    this.hitboxVisible = false;
    this.gridVisible = false;
    this.rayVisible = false;
    this.aiVisible = false;
  }
}

// Isin ile eksene hizali/merkezde dondurulmus kutu kesisim mesafesi.
// Kutu yerel uzayina cevrilerek slab testi uygulanir; menzil disindaysa null.
function rayAabbDistance(ox, oy, dx, dy, rect, maxRange) {
  if (!rect) return null;
  const w = Number(rect.w);
  const h = Number(rect.h);
  if (!(w > 0 && h > 0)) return null;
  const cx = Number.isFinite(rect.cx) ? rect.cx : rect.x + w / 2;
  const cy = Number.isFinite(rect.cy) ? rect.cy : rect.y + h / 2;
  const angle = Number(rect.angle) || 0;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const relX = ox - cx;
  const relY = oy - cy;
  // Dunya vektorlerini kutunun yerel eksenlerine dondur (-angle).
  const lx = relX * cos + relY * sin;
  const ly = -relX * sin + relY * cos;
  const ldx = dx * cos + dy * sin;
  const ldy = -dx * sin + dy * cos;
  const hw = w / 2;
  const hh = h / 2;
  let tmin = 0;
  let tmax = maxRange;

  if (Math.abs(ldx) < 1e-8) {
    if (lx < -hw || lx > hw) return null;
  } else {
    let t1 = (-hw - lx) / ldx;
    let t2 = (hw - lx) / ldx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(ldy) < 1e-8) {
    if (ly < -hh || ly > hh) return null;
  } else {
    let t1 = (-hh - ly) / ldy;
    let t2 = (hh - ly) / ldy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (tmax < 0 || tmin > maxRange) return null;
  return tmin >= 0 ? tmin : tmax;
}
