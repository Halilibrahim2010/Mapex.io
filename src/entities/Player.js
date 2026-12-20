import { createCharAnims } from "../animations/CharAnims.js";
import { PixelMovement } from "../utils/Movement.js";
import { PlayerInput } from "../core/Input.js";
import { ANIM_STATE, animKeyOf, animStateOf } from "./AnimState.js";
import {
  getObjectDef,
  getCombatDefs,
  getHeldItemSettings,
  getMovementSettings,
  getEnergySettings,
  getAnimationsDefs
} from "../core/ObjectDefs.js";
import { MovementParticles } from "../systems/MovementParticles.js";

export class Player extends Phaser.Physics.Arcade.Sprite {
  constructor(scene, x, y, charKey = "char1") {
    super(scene, x, y, charKey);

    const movement = getMovementSettings();
    const energy = getEnergySettings();

    this.charKey = charKey;
    this.health = 100;
    this.maxHealth = 100;
    this.invincible = false;
    this.walkSpeed = movement.walkSpeed;
    this.sprintSpeed = movement.sprintSpeed;
    this.energyConfig = energy;
    this.maxEnergy = energy.max;
    this.energy = energy.max;
    this.energyRegenAt = 0;
    this.exhausted = false;
    this.sprinting = false;
    this.speedBoostUntil = 0;
    this.speedBoostMultiplier = 1;
    this._lastEnergyUpdate = null;
    this._lastSprintDeniedAt = 0;
    scene.add.existing(this);

    this.setDepth(8);
    this.setScale(3);

    this.facingLeft = false;
    this.chopAnim = false;
    this.animState = ANIM_STATE.IDLE;
    this.hold = null; // { id, progress, x, y }
    this.attackUntil = 0;
    this.deathAnimPlaying = false;
    this.respawnUntil = 0;
    this.respawnRemainingMs = 0;

    this.heldItemId = null;
    this.heldItemSprite = scene.add.sprite(x, y, charKey).setVisible(false);

    this.mover = new PixelMovement(this.walkSpeed);
    this.inputHandler = new PlayerInput(scene);
    this.movementParticles = new MovementParticles(scene, this);

    // Hold visual (e.g. a small bar above player)
    this.holdGraphics = scene.add.graphics().setDepth(9).setScrollFactor(0).setVisible(false);

    createCharAnims(scene, this.charKey);
  }

  setHeldItem(itemId) {
    if (this.heldItemId === itemId) return;
    this.heldItemId = itemId;
    if (!itemId) {
      this.heldItemSprite.setVisible(false);
      return;
    }
    const def = getObjectDef(itemId);
    const holdCfg = getHeldItemSettings();
    const scale = Number.isFinite(Number(holdCfg.scale)) ? Number(holdCfg.scale) : 1.5;
    if (def && def.textures.length > 0) {
      this.heldItemSprite.setTexture(def.textures[0]);
      this.heldItemSprite.setVisible(true);
      this.heldItemSprite.setScale(scale);
    } else {
      this.heldItemSprite.setVisible(false);
    }
  }

  setHealth(current, max = this.maxHealth, cause = null) {
    this.maxHealth = max > 0 ? max : 100;
    this.health = Math.max(0, Math.min(this.maxHealth, current));
    if (this.scene && this.scene.hud) {
      this.scene.hud.setHealth(this.health, this.maxHealth);
    }
    if (this.scene && this.scene.network && this.scene.network.sendHealth) {
      this.scene.network.sendHealth(this.health, this.maxHealth);
    }
    if (this.scene && this.scene.onLocalHealthChanged) {
      this.scene.onLocalHealthChanged(this.health, this.maxHealth, cause);
    }
  }

  takeDamage(amount) {
    let damage = Math.max(0, Number(amount) || 0);
    if (this.armorUntil && Number(this.armorUntil) > Date.now()) {
      const mult = Number(this.armorMultiplier);
      if (Number.isFinite(mult) && mult > 0 && mult < 1) damage *= mult;
    }
    this.setHealth(this.health - damage, this.maxHealth);
    return this.health;
  }

  heal(amount) {
    this.setHealth(this.health + amount, this.maxHealth);
    return this.health;
  }

  _now() {
    if (this.scene && this.scene.time && Number.isFinite(this.scene.time.now)) {
      return this.scene.time.now;
    }
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  _animDurationMs(name, fallbackMs) {
    try {
      const defs = getAnimationsDefs() || {};
      const cfg = defs[name];
      if (cfg) {
        const frames = Math.max(1, Number(cfg.end) - Number(cfg.start) + 1);
        const rate = Number(cfg.frameRate) > 0 ? Number(cfg.frameRate) : 10;
        const repeat = Number(cfg.repeat);
        if (Number.isFinite(frames) && frames > 0) {
          // repeat -1 (döngü) ise tek tur süresi kadar oynat.
          return (frames / rate) * 1000;
        }
      }
    } catch (error) { /* animasyon verisi henüz yüklenmediyse varsayılan */ }
    return fallbackMs;
  }

  // Ölüm animasyonu (#9): tek seferlik, son karede kalır.
  playDeath() {
    this.chopAnim = false;
    this.attackUntil = 0;
    this.deathAnimPlaying = true;
    this.respawnRemainingMs = 0;
    this.respawnUntil = 0;
    this.animState = ANIM_STATE.DEATH;
    const key = animKeyOf(this.charKey, ANIM_STATE.DEATH);
    if (this.anims && typeof this.anims.stop === 'function') this.anims.stop();
    if (typeof this.play === 'function') this.play(key, true);
    if (this.movementParticles && typeof this.movementParticles.update === 'function') {
      this.movementParticles.update(0, false, false);
    }
  }

  // Doğuş animasyonu (#10): tek seferlik; süresince hareket animasyonu ezilmez.
  playRespawn() {
    const duration = this._animDurationMs('respawn', 1000);
    this.deathAnimPlaying = false;
    this.chopAnim = false;
    this.attackUntil = 0;
    this.animState = ANIM_STATE.RESPAWN;
    this.respawnRemainingMs = duration;
    this.respawnUntil = this._now() + duration;
    const key = animKeyOf(this.charKey, ANIM_STATE.RESPAWN);
    if (this.anims && typeof this.anims.stop === 'function') this.anims.stop();
    if (typeof this.play === 'function') this.play(key, true);
    return duration;
  }

  isRespawning() {
    return this.respawnRemainingMs > 0;
  }

  setEnergy(current, max = this.maxEnergy) {
    this.maxEnergy = max > 0 ? max : this.energyConfig.max;
    this.energy = Math.max(0, Math.min(this.maxEnergy, Number(current) || 0));
    if (this.energy > 0) this.exhausted = false;
    if (this.scene && this.scene.hud && this.scene.hud.setEnergy) {
      this.scene.hud.setEnergy(this.energy, this.maxEnergy);
    }
    return this.energy;
  }

  canSpendEnergy(cost) {
    const amount = Math.max(0, Number(cost) || 0);
    return this.energy >= amount;
  }

  // Enerji harcar (yumruk vb.) ve 4 saniyelik yenilenme gecikmesini başlatır.
  spendEnergy(cost) {
    const amount = Math.max(0, Number(cost) || 0);
    if (this.energy < amount) return false;
    this.energy = Math.max(0, this.energy - amount);
    this.energyRegenAt = this._now() + this.energyConfig.regenDelayMs;
    if (this.energy <= 0) this.exhausted = true;
    if (this.scene && this.scene.hud && this.scene.hud.setEnergy) {
      this.scene.hud.setEnergy(this.energy, this.maxEnergy);
    }
    return true;
  }

  // Enerji kuralları: koşarken saniyede 2 azalır; azaldıktan sonra 4 sn
  // yenilenmez. Yürürken +2/sn, dururken +4/sn yenilenir. 0'da koşma kapalı.
  _updateEnergy(deltaMs, moving, wantsSprint) {
    const now = this._now();
    const config = this.energyConfig;
    const dt = deltaMs != null
      ? Math.max(0, Math.min(1000, Number(deltaMs) || 0))
      : (this._lastEnergyUpdate != null
        ? Math.max(0, Math.min(1000, now - this._lastEnergyUpdate))
        : 16.7);
    this._lastEnergyUpdate = now;

    if (!wantsSprint) this.exhausted = false;

    let sprinting = Boolean(
      moving && wantsSprint && !this.exhausted && this.energy > 0
    );

    // Koşmaya çalışıp enerjisi yetmeyen oyuncuya kısa sesli geri bildirim.
    if (moving && wantsSprint && !sprinting && (this.exhausted || this.energy <= 0)) {
      if (now - this._lastSprintDeniedAt >= 800) {
        this._lastSprintDeniedAt = now;
        if (this.scene && this.scene.sfx && this.scene.sfx.sprintDenied) {
          this.scene.sfx.sprintDenied();
        }
      }
    }

    if (sprinting) {
      this.energy = Math.max(
        0,
        this.energy - config.sprintDrainPerSecond * (dt / 1000)
      );
      this.energyRegenAt = now + config.regenDelayMs;
      if (this.energy <= 0) {
        this.energy = 0;
        this.exhausted = true;
        sprinting = false;
      }
    } else if (this.energy < this.maxEnergy && now >= this.energyRegenAt) {
      const regen = moving
        ? config.walkRegenPerSecond
        : config.idleRegenPerSecond;
      this.energy = Math.min(
        this.maxEnergy,
        this.energy + regen * (dt / 1000)
      );
      if (this.energy >= this.maxEnergy) {
        this.energy = this.maxEnergy;
        this.exhausted = false;
      }
    }

    this.sprinting = sprinting;
    if (this.scene && this.scene.hud && this.scene.hud.setEnergy) {
      this.scene.hud.setEnergy(this.energy, this.maxEnergy);
    }
    return sprinting;
  }

  // Geçici hız artışı (ör. Rüzgar İksiri): süre boyunca yürüme/koşma hızlanır.
  applySpeedBoost(multiplier, durationMs) {
    const mult = Math.max(1, Number(multiplier) || 1);
    const ms = Math.max(0, Number(durationMs) || 0);
    if (mult <= 1 || ms <= 0) return;
    const now = this._now();
    const active = now < this.speedBoostUntil;
    this.speedBoostUntil = Math.max(this.speedBoostUntil, now) + ms;
    this.speedBoostMultiplier = active
      ? Math.max(this.speedBoostMultiplier, mult)
      : mult;
  }

  setCharacter(charKey) {
    if (this.charKey === charKey) return;
    this.charKey = charKey;
    this.setTexture(charKey);
    createCharAnims(this.scene, charKey);
    this.play(`${this.charKey}_idle`, true);
  }

  activateInput() {
    this.inputHandler.activate();
  }

  setChopping(active) {
    if (this.chopAnim === active) return;
    this.chopAnim = active;
    if (active) this.play(`${this.charKey}_punch`, true);
  }

  // Düşmana vurma (veya benzeri aksiyon) animasyonunu başlatır.
  triggerAttack(durationMs) {
    const attackCfg = (getCombatDefs().player || {}).attack || {};
    const duration =
      Number(durationMs) || Number(attackCfg.animationDurationMs) || 500;
    const now = this.scene && this.scene.time ? this.scene.time.now : 0;
    this.attackUntil = now + duration;
    const animName = attackCfg.animation || "punch";
    const key = `${this.charKey}_${animName}`;
    if (this.scene.anims && this.scene.anims.exists(key)) {
      this.anims.stop();
      this.play(key, true);
    }
  }

  isAttacking() {
    const now = this.scene && this.scene.time ? this.scene.time.now : 0;
    return now < this.attackUntil;
  }

  faceToward(worldX) {
    if (!Number.isFinite(worldX)) return;
    this.facingLeft = worldX < this.x;
    this.setFlipX(this.facingLeft);
  }

  update(deltaMs) {
    // Doğuş animasyonu bitene kadar karakter doğrulma karelerini oynatır.
    if (this.respawnRemainingMs > 0) {
      const step = Number.isFinite(Number(deltaMs)) && Number(deltaMs) > 0
        ? Number(deltaMs)
        : 16.7;
      this.respawnRemainingMs = Math.max(0, this.respawnRemainingMs - step);
      if (this.respawnRemainingMs > 0) {
        this.animState = ANIM_STATE.RESPAWN;
        const respawnKey = animKeyOf(this.charKey, ANIM_STATE.RESPAWN);
        if (!this.anims.isPlaying || !this.anims.currentAnim || this.anims.currentAnim.key !== respawnKey) {
          this.play(respawnKey, true);
        }
        return;
      }
      this.respawnUntil = 0;
    }
    const { moveX, moveY, sprint } = this.inputHandler.getVector();
    const moving = moveX !== 0 || moveY !== 0;
    const sprinting = this._updateEnergy(deltaMs, moving, Boolean(sprint));

    // Hareket hesaplama; göl varsa eksen bazında engelle (suya girilemez).
    const now = this._now();
    const boost = now < this.speedBoostUntil ? this.speedBoostMultiplier : 1;
    this.mover.speed = (sprinting ? this.sprintSpeed : this.walkSpeed) * boost;
    const { newX, newY } = this.mover.update(this.x, this.y, moveX, moveY);
    const [finalX, finalY] = this._resolveWater(newX, newY);
    this.setPosition(finalX, finalY);

    // Yön flip ayarı
    if (moveX !== 0) {
      this.facingLeft = moveX < 0;
      this.setFlipX(this.facingLeft);
    }

    // Toz parçacıkları: yürürken çok hafif, koşarken belirgin biçimde daha fazla.
    if (this.movementParticles) {
      this.movementParticles.update(
        deltaMs != null ? deltaMs : 16.7,
        moving,
        sprinting
      );
    }

    // Animasyon: saldırı/kesme > yürüme > durma. Durum ağ üzerinden de
    // gönderilir ki karşı taraf aynı animasyonu görsün.
    const activeAction = this.chopAnim || this.isAttacking();
    this.animState = activeAction
      ? ANIM_STATE.CHOP
      : animStateOf(moveX, moveY, false);
    const key = animKeyOf(this.charKey, this.animState);
    if (!this.anims.isPlaying || this.anims.currentAnim.key !== key) {
      this.play(key, true);
    }

    this._updateHoldVisual();

    if (this.heldItemSprite && this.heldItemSprite.visible) {
      const holdCfg = getHeldItemSettings();
      const offsetX = Number.isFinite(Number(holdCfg.offsetX)) ? Number(holdCfg.offsetX) : 24;
      const offsetY = Number.isFinite(Number(holdCfg.offsetY)) ? Number(holdCfg.offsetY) : 10;
      const depthOffset = Number.isFinite(Number(holdCfg.depthOffset)) ? Number(holdCfg.depthOffset) : 1;
      const side = this.facingLeft ? -offsetX : offsetX;
      this.heldItemSprite.setPosition(
        Math.round(this.x + side),
        Math.round(this.y + offsetY)
      );
      this.heldItemSprite.setFlipX(this.facingLeft);
      this.heldItemSprite.setDepth(this.depth + depthOffset);
    }
  }

  _updateHoldVisual() {
    if (this.hold && this.hold.progress > 0) {
      this.holdGraphics.clear();
      this.holdGraphics.fillStyle(0xffffff, 0.5);
      const barWidth = 40;
      const barHeight = 5;
      const barX = this.x - barWidth / 2;
      const barY = this.y - 50;
      this.holdGraphics.fillRect(barX, barY, barWidth * this.hold.progress, barHeight);
      this.holdGraphics.setVisible(true);
    } else {
      this.holdGraphics.setVisible(false);
    }
  }

  // Ayak noktası suya düşerse hareketi eksen bazında kısıtlar (kayma hissi korur).
  _resolveWater(newX, newY) {
    const terrain = this.scene.terrain;
    if (!terrain || !terrain.isWaterAt) return [newX, newY];
    const FEET_OFFSET = 30;
    if (!terrain.isWaterAt(newX, newY + FEET_OFFSET)) return [newX, newY];
    if (!terrain.isWaterAt(newX, this.y + FEET_OFFSET)) return [newX, this.y];
    if (!terrain.isWaterAt(this.x, newY + FEET_OFFSET)) return [this.x, newY];
    return [this.x, this.y];
  }
}
