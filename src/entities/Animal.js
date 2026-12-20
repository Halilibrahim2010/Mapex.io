import { getWildlifeDefs, getWildlifeGlobal, getCombatDefs } from "../core/ObjectDefs.js";
import { sortedDepth } from "../world/Depth.js";

// Vahşi hayvan sprite'ı: her türün animasyon sayfaları shared/wildlife.json'daki
// yollardan yüklenir (assets/animals/...). Sayfalar 4 yön satırı (aşağı, yukarı,
// sol, sağ) içerir; karakterler gibi yalnızca SOL ve SAĞ satırlar kullanılır,
// böylece aynada çevirme (flipX) gerekmez.
function nowMs() {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

function sheetDirections() {
  const cfg = getWildlifeGlobal().spriteSheet || {};
  return {
    leftRow: Number.isFinite(Number(cfg.leftRow)) ? Number(cfg.leftRow) : 2,
    rightRow: Number.isFinite(Number(cfg.rightRow)) ? Number(cfg.rightRow) : 3
  };
}

// Animasyon anahtarı: "Deer_run_left" / "Deer_run_right".
export function animalAnimKey(name, animName, facingLeft) {
  return `${name}_${animName}_${facingLeft ? "left" : "right"}`;
}

// Türün animasyonlarını (idle/walk/run/hurt/death/attack) yalnızca sol ve sağ
// yön satırlarından üretir. Eski türlerde her animasyon ayrı bir sayfadır
// (satırdaki kare sayısı = sprites[sheet].frames, satırlar global ayardan);
// tek sayfalı türlerde (6 sütun x 8 satır) animasyonun kendi frames/leftRow/
// rightRow alanları kullanılır: 0-3 yürüme, 4-7 duruş satırlarıdır.
export function createAnimalAnims(scene, name) {
  const def = (getWildlifeDefs() || {})[name];
  if (!def || !def.anims) return;
  const defaults = sheetDirections();
  for (const [animName, cfg] of Object.entries(def.anims)) {
    const sheetKey = cfg.sheet;
    if (!scene.textures.exists(sheetKey)) continue;
    const spriteCfg = (def.sprites || {})[sheetKey] || {};
    const columns = Math.max(
      1,
      Number(def.frameColumns) > 0 ? Number(def.frameColumns) : Number(spriteCfg.frames) || 1
    );
    const framesPerRow = Math.max(
      1,
      Number(cfg.frames) > 0 ? Number(cfg.frames) : Number(spriteCfg.frames) || 1
    );
    const leftRow = Number.isFinite(Number(cfg.leftRow)) ? Number(cfg.leftRow) : defaults.leftRow;
    const rightRow = Number.isFinite(Number(cfg.rightRow)) ? Number(cfg.rightRow) : defaults.rightRow;
    const directions = [
      { facingLeft: true, row: leftRow },
      { facingLeft: false, row: rightRow }
    ];
    for (const { facingLeft, row } of directions) {
      const key = animalAnimKey(name, animName, facingLeft);
      if (scene.anims.exists(key)) continue;
      const start = row * columns;
      const end = start + framesPerRow - 1;
      try {
        scene.anims.create({
          key,
          frames: scene.anims.generateFrameNumbers(sheetKey, { start, end }),
          frameRate: Number(cfg.frameRate) > 0 ? Number(cfg.frameRate) : 8,
          repeat: Number(cfg.repeat) === 0 ? 0 : -1
        });
      } catch (error) {
        // Aynı anahtar eşzamanlı başka bir hayvandan gelmiş olabilir: sorun değil.
      }
    }
  }
}

function firstSheet(def) {
  const names = Object.keys((def && def.anims) || {});
  const preferred = ["idle", "walk", "run"];
  const chosen = preferred.find((n) => names.includes(n)) || names[0];
  return chosen ? def.anims[chosen].sheet : null;
}

export class Animal extends Phaser.Physics.Arcade.Sprite {
  constructor(scene, x, y, data) {
    const def = (getWildlifeDefs() || {})[data.name] || {};
    const sheetKey = firstSheet(def);
    super(scene, x, y, sheetKey, 0);

    this.id = data.id;
    this.name = data.name;
    this.def = def;
    this.maxHealth = Number(data.maxHealth) || Number(data.health) || 40;
    this.health = Number(data.health);
    if (!Number.isFinite(this.health)) this.health = this.maxHealth;

    scene.add.existing(this);
    this.setScale(Number(def.render && def.render.scale) || 2);
    this.setDepth(3000);

    // Yönler spritesheet satırından gelir; ayna çevirme kullanılmaz.
    this.facingLeft = Boolean(data.facingLeft);
    this.setFlipX(false);

    this.serverX = Number(data.x) || x;
    this.serverY = Number(data.y) || y;
    this.vx = Number(data.vx) || 0;
    this.vy = Number(data.vy) || 0;
    this.snapshotAt = nowMs();

    this.animName = data.anim || "idle";
    this.dead = Boolean(data.dead);
    this.deathAt = this.dead ? nowMs() : 0;

    const effects = (getCombatDefs() || {}).effects || {};
    this.hitFlashColor = Number(effects.hitFlashColor) || 0xff8800;
    this.hitFlashDurationMs = Number(effects.hitFlashDurationMs) || 120;
    this.hitFlashUntil = 0;
    this.flashing = false;

    const render = getWildlifeGlobal().render || {};
    this.healthBarCfg = render.healthBar || {};
    this.healthBar = scene.add.graphics();
    this.healthBar.setVisible(false);

    createAnimalAnims(scene, this.name);
    this._play(this.animName);
  }

  _play(animName) {
    const wanted = animalAnimKey(this.name, animName || "idle", this.facingLeft);
    const fallback = animalAnimKey(this.name, "idle", this.facingLeft);
    const key = this.scene.anims.exists(wanted) ? wanted : fallback;
    if (!this.scene.anims.exists(key)) return;
    if (this.anims.currentAnim && this.anims.currentAnim.key === key) return;
    this.play(key, true);
  }

  setServerState(data) {
    if (!data) return;
    const now = nowMs();
    const nextX = Number(data.x);
    const nextY = Number(data.y);
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return;
    const jump = Math.hypot(nextX - this.x, nextY - this.y);
    if (jump > 220) this.setPosition(nextX, nextY);
    this.serverX = nextX;
    this.serverY = nextY;
    this.vx = Number(data.vx) || 0;
    this.vy = Number(data.vy) || 0;
    this.snapshotAt = now;
    this.facingLeft = Boolean(data.facingLeft);
    // Yön değişimi animasyon satırını değiştirir (flipX yok).
    this.setFlipX(false);

    if (Number.isFinite(Number(data.maxHealth)) && Number(data.maxHealth) > 0) {
      this.maxHealth = Number(data.maxHealth);
    }
    const nextHealth = Number(data.health);
    if (Number.isFinite(nextHealth)) {
      if (nextHealth < this.health) {
        this.hitFlashUntil = now + this.hitFlashDurationMs;
        const lost = this.health - nextHealth;
        if (this.scene && typeof this.scene.spawnDamageText === "function") {
          this.scene.spawnDamageText(this.x, this.y - 30, lost, "animal");
        }
      }
      this.health = Math.max(0, Math.min(this.maxHealth, nextHealth));
    }

    if (typeof data.anim === "string") this.animName = data.anim;
    if (data.dead && !this.dead) {
      this.dead = true;
      this.deathAt = now;
      this.animName = "death";
    }
  }

  // Ölüm animasyonu bittiğinde beden solarak kaybolur.
  _fadeIfDead(now) {
    if (!this.dead) return false;
    const elapsed = now - this.deathAt;
    const duration = 900;
    this.setAlpha(Math.max(0, 1 - elapsed / (duration + 900)));
    if (elapsed > duration + 900) {
      this.destroy();
      return true;
    }
    return false;
  }

  interpolate(deltaMs = 16.7) {
    const sync = getWildlifeGlobal().sync || {};
    const speed = Number(sync.interpolationSpeed) || 14;
    const maxExtrapolationMs = Number(sync.maxExtrapolationMs) || 220;
    const now = nowMs();
    const dt = Math.max(0, Math.min(100, Number(deltaMs) || 16.7)) / 1000;
    const elapsedMs = Math.max(0, Math.min(maxExtrapolationMs, now - this.snapshotAt));

    if (!this.dead) {
      const targetX = this.serverX + this.vx * (elapsedMs / 1000);
      const targetY = this.serverY + this.vy * (elapsedMs / 1000);
      const alpha = 1 - Math.exp(-speed * dt);
      this.x += (targetX - this.x) * alpha;
      this.y += (targetY - this.y) * alpha;
    }

    if (now < this.hitFlashUntil) {
      if (!this.flashing) {
        this.setTint(this.hitFlashColor);
        this.flashing = true;
      }
    } else if (this.flashing) {
      this.clearTint();
      this.flashing = false;
    }

    this._play(this.animName);

    const cam = this.scene.cameras.main;
    const feetOffset = Number(this.def.render && this.def.render.feetOffset) || 16;
    const depth = sortedDepth(this.y + feetOffset, cam.scrollY);
    this.setDepth(depth);
    this._drawHealthBar();
    return this._fadeIfDead(now);
  }

  _drawHealthBar() {
    const bar = this.healthBar;
    if (!bar) return;
    const cfg = this.healthBarCfg || {};
    const width = Number(cfg.width) || 34;
    const height = Number(cfg.height) || 4;
    const offsetY = Number(cfg.offsetY) || 26;
    const ratio = this.health / Math.max(1, this.maxHealth);
    if (this.dead || !(ratio > 0 && ratio < 1)) {
      if (bar.visible) bar.clear();
      bar.setVisible(false);
      this._barKey = null;
      return;
    }
    const pad = 1;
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
      bar.fillStyle(0x000000, 0.45);
      bar.fillRoundedRect(lx - pad, ly - pad, width + pad * 2, height + pad * 2, 2);
      bar.fillStyle(0x3a2a18, 1);
      bar.fillRoundedRect(lx, ly, width, height, 1);
      bar.fillStyle(0xd86a4a, 1);
      bar.fillRoundedRect(lx, ly, Math.max(2, width * ratio), height, 1);
      return;
    }
    const x = this.x - width / 2;
    const y = this.y - offsetY;
    bar.clear();
    bar.setVisible(true);
    bar.setDepth(9400);
    bar.fillStyle(0x000000, 0.45);
    bar.fillRoundedRect(x - pad, y - pad, width + pad * 2, height + pad * 2, 2);
    bar.fillStyle(0x3a2a18, 1);
    bar.fillRoundedRect(x, y, width, height, 1);
    bar.fillStyle(0xd86a4a, 1);
    bar.fillRoundedRect(x, y, Math.max(2, width * ratio), height, 1);
  }

  destroy(fromScene) {
    if (this.healthBar) {
      this.healthBar.destroy();
      this.healthBar = null;
    }
    super.destroy(fromScene);
  }
}
