import { createCharAnims } from "../animations/CharAnims.js";
import { getEnemiesGlobal, getCombatDefs } from "../core/ObjectDefs.js";
import { sortedDepth } from "../world/Depth.js";

// Sunucudan gelen sayısal (eski) veya metin (yeni) animasyon durumunu
// shared/creatures.json (animations)'daki anahtara eşler.
const LEGACY_ANIM = { 0: "idle", 1: "walk", 2: "punch", 3: "throw", 4: "death", 5: "respawn" };

function nowMs() {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

export class Enemy extends Phaser.Physics.Arcade.Sprite {
  constructor(scene, x, y, config) {
    const global = getEnemiesGlobal();
    const renderCfg = global.render || {};
    const charKey = config.charKey || "char1";
    super(scene, x, y, charKey);

    this.id = config.id;
    this.name = config.name || "";
    this.charKey = charKey;
    this.maxHealth = Number(config.maxHealth) || Number(config.health) || 100;
    this.health = Number(config.health);
    if (!Number.isFinite(this.health)) this.health = this.maxHealth;

    scene.add.existing(this);
    this.setScale(Number(renderCfg.scale) || 3);

    this.facingLeft = Boolean(config.facingLeft);
    this.setFlipX(this.facingLeft);

    // Sunucu senkronu: son snapshot konumu + hızı; hedef her frame
    // snapshot zamanından bu yana geçen süreyle ekstrapole edilir.
    this.serverX = Number(config.x) || x;
    this.serverY = Number(config.y) || y;
    this.vx = Number(config.vx) || 0;
    this.vy = Number(config.vy) || 0;
    this.snapshotAt = nowMs();

    this.animName = config.anim || "idle";
    this.attackSeq = Number(config.attackSeq) || 0;
    this.aiState = config.aiState || "IDLE";
    this.philosophy = config.philosophy || null;
    this.philosophyLabel = config.philosophyLabel || null;
    this.targetId = config.targetId || null;
    this.targetName = config.targetName || null;
    this.forceAnim = true;

    const effects = getCombatDefs().effects || {};
    this.hitFlashColor = Number(effects.hitFlashColor) || 0xff8800;
    this.hitFlashDurationMs = Number(effects.hitFlashDurationMs) || 120;
    this.hitFlashUntil = 0;
    this.flashing = false;
    this.slowed = Boolean(config.slowed);
    this._tintKey = null;

    const barCfg = renderCfg.healthBar || {};
    this.healthBarCfg = barCfg;
    this.healthBar = scene.add.graphics();
    this.healthBar.setVisible(false);

    createCharAnims(scene, this.charKey);
    this.play(`${this.charKey}_idle`, true);
  }

  setServerState(data) {
    if (!data) return;
    const now = nowMs();
    const nextX = Number(data.x);
    const nextY = Number(data.y);
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return;

    // Çok büyük sıçrama (ışınlanma / ilk senkron) dışında konumu sertçe
    // taşıma: yumuşak takip + hız ekstrapolasyonu akıcı kalır.
    const jump = Math.hypot(nextX - this.x, nextY - this.y);
    if (jump > 320) {
      this.setPosition(nextX, nextY);
    }
    this.serverX = nextX;
    this.serverY = nextY;
    this.vx = Number(data.vx) || 0;
    this.vy = Number(data.vy) || 0;
    this.snapshotAt = now;
    this.facingLeft = Boolean(data.facingLeft);
    this.setFlipX(this.facingLeft);

    if (Number.isFinite(Number(data.maxHealth)) && Number(data.maxHealth) > 0) {
      this.maxHealth = Number(data.maxHealth);
    }
    const nextHealth = Number(data.health);
    if (Number.isFinite(nextHealth)) {
      if (nextHealth < this.health) {
        this.hitFlashUntil = now + this.hitFlashDurationMs;
        const lost = this.health - nextHealth;
        if (this.scene && typeof this.scene.spawnDamageText === 'function') {
          this.scene.spawnDamageText(this.x, this.y - 52, lost, 'enemy');
        }
      }
      this.health = Math.max(0, Math.min(this.maxHealth, nextHealth));
    }

    const rawAnim = data.anim;
    if (typeof rawAnim === "string") {
      this.animName = rawAnim;
    } else if (Number.isInteger(rawAnim)) {
      this.animName = LEGACY_ANIM[rawAnim] || "idle";
    }
    const seq = Number(data.attackSeq);
    if (Number.isFinite(seq) && seq !== this.attackSeq) {
      this.attackSeq = seq;
      this.forceAnim = true;
    }
    if (typeof data.aiState === "string" && data.aiState) {
      this.aiState = data.aiState;
    }
    if (typeof data.philosophy === "string" && data.philosophy) {
      this.philosophy = data.philosophy;
    }
    if (typeof data.philosophyLabel === "string" && data.philosophyLabel) {
      this.philosophyLabel = data.philosophyLabel;
    }
    this.targetId = data.targetId || null;
    this.targetName = data.targetName || null;
    if (data.slowed !== undefined) {
      this.slowed = Boolean(data.slowed);
    } else if (data.slowUntil !== undefined) {
      this.slowed = Number(data.slowUntil) > Date.now();
    }
  }

  interpolate(deltaMs = 16.7) {
    const syncCfg = getEnemiesGlobal().sync || {};
    const speed = Number(syncCfg.interpolationSpeed) || 18;
    const maxExtrapolationMs = Number(syncCfg.maxExtrapolationMs) || 150;
    const now = nowMs();
    const dt = Math.max(0, Math.min(100, Number(deltaMs) || 16.7)) / 1000;
    const elapsedMs = Math.max(
      0,
      Math.min(maxExtrapolationMs, now - this.snapshotAt)
    );

    // Sunucunun son bildirdiği konum + hızından beklenen nokta.
    const targetX = this.serverX + this.vx * (elapsedMs / 1000);
    const targetY = this.serverY + this.vy * (elapsedMs / 1000);
    const alpha = 1 - Math.exp(-speed * dt);
    this.x += (targetX - this.x) * alpha;
    this.y += (targetY - this.y) * alpha;

    // Vuruş flaşı; yavaşlatılmış düşman buz mavisi tonla işaretlenir.
    let tintKey = null;
    if (now < this.hitFlashUntil) tintKey = this.hitFlashColor;
    else if (this.slowed) tintKey = 0x9fe4ff;
    if (tintKey !== this._tintKey) {
      if (tintKey === null) this.clearTint();
      else this.setTint(tintKey);
      this._tintKey = tintKey;
      this.flashing = tintKey !== null;
    }

    const targetAnim = `${this.charKey}_${this.animName || "idle"}`;
    const fallbackAnim = `${this.charKey}_idle`;
    const key = this.scene.anims.exists(targetAnim) ? targetAnim : fallbackAnim;
    const currentKey =
      this.anims.currentAnim && this.anims.currentAnim.key;
    if (this.forceAnim || currentKey !== key) {
      this.forceAnim = false;
      this.play(key, true);
    }

    // Kamera-göreli y-sort (uzak oyuncu/nesne derinlik mantığıyla aynı).
    const cam = this.scene.cameras.main;
    const feetY = sortedDepth(this.y + 34, cam.scrollY);
    this.setDepth(feetY);
    this._drawHealthBar(feetY);
  }

  _drawHealthBar(depth) {
    const bar = this.healthBar;
    if (!bar) return;
    const cfg = this.healthBarCfg || {};
    const width = Number(cfg.width) || 46;
    const height = Number(cfg.height) || 5;
    const offsetY = Number(cfg.offsetY) || 86;
    const ratio = this.health / Math.max(1, this.maxHealth);
    if (!(ratio > 0 && ratio < 1)) {
      if (bar.visible) bar.clear();
      bar.setVisible(false);
      this._barKey = null;
      return;
    }
    const pad = Number(cfg.borderPadding) || 1;
    const borderColor = Number.isFinite(Number(cfg.borderColor))
      ? Number(cfg.borderColor)
      : 0x000000;
    const borderAlpha =
      cfg.borderAlpha === undefined ? 0.55 : Number(cfg.borderAlpha);
    // Konum her karede kayar; çizim yalnızca oran/görünüm değişince yenilenir.
    if (typeof bar.setPosition === 'function') {
      bar.setPosition(this.x, this.y);
      const key = `${Math.round(ratio * 500)}|${width}|${height}|${offsetY}`;
      if (bar.visible && this._barKey === key) return;
      this._barKey = key;
      const lx = -width / 2;
      const ly = -offsetY;
      bar.clear();
      bar.setVisible(true);
      bar.setDepth(9400);
      bar.fillStyle(borderColor, borderAlpha);
      bar.fillRoundedRect(lx - pad, ly - pad, width + pad * 2, height + pad * 2, 2);
      bar.fillStyle(Number(cfg.trackColor) || 0x3a2a18, 1);
      bar.fillRoundedRect(lx, ly, width, height, 1);
      const fillWidth = Math.max(2, width * ratio);
      bar.fillStyle(Number(cfg.fillColor) || 0xe0e000, 1);
      bar.fillRoundedRect(lx, ly, fillWidth, height, 1);
      return;
    }
    // Başsız stub/test yolu: mutlak koordinatlarla doğrudan çiz.
    const x = this.x - width / 2;
    const y = this.y - offsetY;
    bar.clear();
    bar.setVisible(true);
    bar.setDepth(9400);
    bar.fillStyle(borderColor, borderAlpha);
    bar.fillRoundedRect(x - pad, y - pad, width + pad * 2, height + pad * 2, 2);
    bar.fillStyle(Number(cfg.trackColor) || 0x3a2a18, 1);
    bar.fillRoundedRect(x, y, width, height, 1);
    const fillWidth = Math.max(2, width * ratio);
    bar.fillStyle(Number(cfg.fillColor) || 0xe0e000, 1);
    bar.fillRoundedRect(x, y, fillWidth, height, 1);
  }

  destroy(fromScene) {
    if (this.healthBar) {
      this.healthBar.destroy();
      this.healthBar = null;
    }
    super.destroy(fromScene);
  }
}
