import { Enemy } from "../entities/Enemy.js";
import { getEnemiesGlobal } from "../core/ObjectDefs.js";

function nowMs() {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

const PROJECTILE_DEPTH = 8600;

export class EnemySystem {
  constructor(scene) {
    this.scene = scene;
    this.enemies = new Map(); // id -> Enemy
    this.projectiles = new Map(); // id -> { rect, serverX, serverY, vx, vy, snapshotAt }
  }

  // Sunucudan gelen snapshot: { t, enemies, projectiles } veya eski usul dizi.
  sync(payload) {
    if (!payload) return;
    const snapshot = Array.isArray(payload)
      ? { enemies: payload }
      : payload;
    const enemyList = snapshot.enemies || [];
    const incomingIds = new Set();
    for (const data of enemyList) {
      if (!data || !data.id) continue;
      incomingIds.add(data.id);
      let enemy = this.enemies.get(data.id);
      if (!enemy) {
        enemy = new Enemy(this.scene, data.x, data.y, data);
        this.enemies.set(data.id, enemy);
      }
      enemy.setServerState(data);
    }

    for (const [id, enemy] of this.enemies) {
      if (!incomingIds.has(id)) {
        enemy.destroy();
        this.enemies.delete(id);
      }
    }

    if (Array.isArray(snapshot.projectiles)) {
      this._syncProjectiles(snapshot.projectiles);
    }
  }

  _syncProjectiles(list) {
    const incoming = new Set();
    const now = nowMs();
    for (const data of list) {
      if (!data || !data.id) continue;
      incoming.add(data.id);
      const x = Number(data.x) || 0;
      const y = Number(data.y) || 0;
      let projectile = this.projectiles.get(data.id);
      if (!projectile) {
        const vx = Number(data.vx) || 0;
        const vy = Number(data.vy) || 0;
        const isArrow = data.kind === 'arrow';
        let visual;
        if (isArrow && data.texture && this.scene.textures && this.scene.textures.exists(data.texture)) {
          const scale = Number(data.scale) > 0 ? Number(data.scale) : 2.2;
          visual = this.scene.add
            .sprite(x, y, data.texture)
            .setDepth(PROJECTILE_DEPTH)
            .setScale(scale)
            .setRotation(Math.atan2(vy, vx) + Math.PI / 4);
        } else {
          const radius = Math.max(2, Number(data.radius) || 8);
          const size = radius * 2;
          const color = Number.isFinite(Number(data.color))
            ? Number(data.color)
            : (isArrow ? 0xded2b0 : 0xff5a1f);
          const outline = Number.isFinite(Number(data.outlineColor))
            ? Number(data.outlineColor)
            : (isArrow ? 0x6b4c2a : 0xffd166);
          visual = this.scene.add
            .rectangle(x, y, isArrow ? size * 1.4 : size, isArrow ? Math.max(4, size * 0.45) : size, color)
            .setDepth(PROJECTILE_DEPTH)
            .setStrokeStyle(2, outline, 1);
          if (isArrow) visual.setRotation(Math.atan2(vy, vx));
        }
        projectile = {
          rect: visual,
          kind: data.kind || 'enemy',
          hasTexture: Boolean(isArrow && data.texture && this.scene.textures && this.scene.textures.exists(data.texture)),
          serverX: x,
          serverY: y,
          vx,
          vy,
          snapshotAt: now
        };
        this.projectiles.set(data.id, projectile);
      } else {
        const jump = Math.hypot(x - projectile.rect.x, y - projectile.rect.y);
        if (jump > 220) projectile.rect.setPosition(x, y);
        projectile.serverX = x;
        projectile.serverY = y;
        projectile.vx = Number(data.vx) || 0;
        projectile.vy = Number(data.vy) || 0;
        projectile.snapshotAt = now;
      }
    }

    for (const [id, projectile] of this.projectiles) {
      if (incoming.has(id)) continue;
      projectile.rect.destroy();
      this.projectiles.delete(id);
    }
  }

  // Tıklanan dünya noktasında (elipsi içinde) olan en yakın düşman.
  pickAt(worldX, worldY) {
    const interaction = getEnemiesGlobal().interaction || {};
    const rx = Number(interaction.clickRadius) || 54;
    const ry =
      Number(interaction.clickRadiusY) || Math.max(rx, rx * 1.5);
    let best = null;
    let bestScore = Infinity;
    for (const enemy of this.enemies.values()) {
      if (enemy.health <= 0) continue;
      const nx = (worldX - enemy.x) / rx;
      const ny = (worldY - enemy.y) / ry;
      const score = nx * nx + ny * ny;
      if (score <= 1 && score < bestScore) {
        bestScore = score;
        best = enemy;
      }
    }
    return best;
  }

  update(deltaMs = 16.7) {
    const now = nowMs();
    for (const enemy of this.enemies.values()) {
      enemy.interpolate(deltaMs);
    }
    // Mermiler: sunucu konumu + hızından ekstrapole edilip yumuşatılır.
    const dt = Math.max(0, Math.min(100, Number(deltaMs) || 16.7)) / 1000;
    const alpha = 1 - Math.exp(-30 * dt);
    for (const projectile of this.projectiles.values()) {
      const elapsed = Math.max(0, Math.min(200, now - projectile.snapshotAt));
      const tx = projectile.serverX + projectile.vx * (elapsed / 1000);
      const ty = projectile.serverY + projectile.vy * (elapsed / 1000);
      const rect = projectile.rect;
      rect.x += (tx - rect.x) * alpha;
      rect.y += (ty - rect.y) * alpha;
      if (projectile.kind === 'arrow') {
        const angle = Math.atan2(projectile.vy, projectile.vx);
        rect.rotation = projectile.hasTexture ? (angle + Math.PI / 4) : angle;
      } else {
        rect.rotation += dt * 6;
      }
    }
  }

  clear() {
    for (const enemy of this.enemies.values()) {
      enemy.destroy();
    }
    this.enemies.clear();
    for (const projectile of this.projectiles.values()) {
      projectile.rect.destroy();
    }
    this.projectiles.clear();
  }
}
