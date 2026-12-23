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
import {
  isRangedWeapon,
  chargeFromDrawMs,
  drawStageTexture,
  bowRangeBounds,
  arrowFlightParams
} from "../core/SharedRules.js";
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
    // Alev Yağı gibi geçici hasar artırıcılar (duvar saati ile karşılaştırılır).
    this.damageBoostUntil = 0;
    this.damageBoostMultiplier = 1;
    // Buz mermisi gibi yavaşlatıcı etkiler (sunucudan playerHealthUpdate.slow ile gelir).
    this.slowUntil = 0;
    this.slowMultiplier = 1;
    this._slowTintApplied = false;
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
    this.attackAnimState = ANIM_STATE.CHOP;
    this.deathAnimPlaying = false;
    this.respawnUntil = 0;
    this.respawnRemainingMs = 0;

    this.heldItemId = null;
    this.heldItemSprite = scene.add.sprite(x, y, charKey).setVisible(false);
    this.bowDraw = {
      active: false,
      startedAt: 0,
      charge: 0,
      aimAngle: 0,
      targetX: x,
      targetY: y
    };
    this.bowRangeLimit = null;
    this._bowRangeNoticeUntil = 0;
    this.bowAimGraphics = scene.add.graphics().setDepth(9002).setVisible(false);
    this.bowRangeText = scene.add.text(x, y - 74, '', {
      fontFamily: 'Monocraft',
      fontSize: '11px',
      color: '#ffe9b0',
      stroke: '#000000',
      strokeThickness: 2
    }).setOrigin(0.5).setDepth(9003).setVisible(false);

    this.mover = new PixelMovement(this.walkSpeed);
    this.inputHandler = new PlayerInput(scene);
    this.movementParticles = new MovementParticles(scene, this);

    // Hold visual (e.g. a small bar above player)
    this.holdGraphics = scene.add.graphics().setDepth(9).setScrollFactor(0).setVisible(false);

    createCharAnims(scene, this.charKey);
  }

  setHeldItem(itemId) {
    if (this.heldItemId === itemId) return;
    this.cancelBowDraw();
    this.heldItemId = itemId;
    if (!itemId) {
      this.heldItemSprite.setVisible(false);
      this.heldItemSprite.setRotation(0);
      return;
    }
    const def = getObjectDef(itemId);
    const holdCfg = getHeldItemSettings();
    const scale = Number.isFinite(Number(holdCfg.scale)) ? Number(holdCfg.scale) : 1.5;
    if (def && def.textures.length > 0) {
      this.heldItemSprite.setTexture(def.textures[0]);
      this.heldItemSprite.setVisible(true);
      this.heldItemSprite.setScale(scale);
      this.heldItemSprite.setRotation(0);
      if (isRangedWeapon(def) && this.bowRangeLimit === null) {
        this.bowRangeLimit = bowRangeBounds(def).defaultRange;
      }
    } else {
      this.heldItemSprite.setVisible(false);
    }
  }

  // Scroll ile ayarlanan anlık ateş uzunluğu (ilk başta küçük varsayılandan başlar).
  getBowRangeLimit(def = null) {
    const weaponDef = def || (this.heldItemId ? getObjectDef(this.heldItemId) : null);
    const bounds = bowRangeBounds(weaponDef);
    if (!Number.isFinite(Number(this.bowRangeLimit))) {
      this.bowRangeLimit = bounds.defaultRange;
    }
    this.bowRangeLimit = Math.max(bounds.min, Math.min(bounds.max, Number(this.bowRangeLimit)));
    return this.bowRangeLimit;
  }

  adjustBowRange(steps, def = null) {
    const weaponDef = def || (this.heldItemId ? getObjectDef(this.heldItemId) : null);
    if (!isRangedWeapon(weaponDef)) return null;
    const bounds = bowRangeBounds(weaponDef);
    const before = this.getBowRangeLimit(weaponDef);
    const next = Math.max(bounds.min, Math.min(bounds.max, Math.round(before + steps * bounds.step)));
    this.bowRangeLimit = next;
    this._bowRangeNoticeUntil = this._now() + 1200;
    return { range: next, min: bounds.min, max: bounds.max, changed: next !== before };
  }

  startBowDraw(targetX, targetY) {
    const def = this.heldItemId ? getObjectDef(this.heldItemId) : null;
    if (!isRangedWeapon(def)) return false;
    this.chopAnim = false;
    this.bowDraw.active = true;
    this.bowDraw.startedAt = this._now();
    this.bowDraw.charge = 0;
    this.updateBowAim(targetX, targetY);
    return true;
  }

  updateBowAim(targetX, targetY) {
    const tx = Number.isFinite(Number(targetX)) ? Number(targetX) : this.x;
    const ty = Number.isFinite(Number(targetY)) ? Number(targetY) : this.y;
    this.bowDraw.targetX = tx;
    this.bowDraw.targetY = ty;
    this.bowDraw.aimAngle = Math.atan2(ty - this.y, tx - this.x);
    this.faceToward(tx);
  }

  cancelBowDraw() {
    if (!this.bowDraw) return;
    this.bowDraw.active = false;
    this.bowDraw.charge = 0;
    if (this.bowAimGraphics) {
      this.bowAimGraphics.clear();
      this.bowAimGraphics.setVisible(false);
    }
    if (this.heldItemSprite) {
      this.heldItemSprite.setRotation(0);
      const def = this.heldItemId ? getObjectDef(this.heldItemId) : null;
      const idleTex = def ? drawStageTexture(def, 0, false) : null;
      if (idleTex && this.heldItemSprite.texture && this.heldItemSprite.texture.key !== idleTex) {
        this.heldItemSprite.setTexture(idleTex);
      }
    }
  }

  isDrawingBow() {
    return Boolean(this.bowDraw && this.bowDraw.active);
  }

  getBowCharge() {
    if (!this.isDrawingBow()) return 0;
    const def = this.heldItemId ? getObjectDef(this.heldItemId) : null;
    return chargeFromDrawMs(Math.max(0, this._now() - this.bowDraw.startedAt), def);
  }

  // Yay bırakıldığında karakter fırlatma (throw) animasyonunu kısa süre oynatır.
  triggerBowRelease(durationMs = 360) {
    const duration = Math.max(120, Number(durationMs) || 360);
    const now = this.scene && this.scene.time ? this.scene.time.now : this._now();
    this.attackAnimState = ANIM_STATE.THROW;
    this.attackUntil = now + duration;
    const key = animKeyOf(this.charKey, ANIM_STATE.THROW);
    if (this.scene && this.scene.anims && this.scene.anims.exists(key)) {
      this.anims.stop();
      this.play(key, true);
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
    this.cancelBowDraw();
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
    this.cancelBowDraw();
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

  // Geçici hasar artışı (ör. Alev Yağı): daha güçlü etki korunur, süre uzatılır.
  applyDamageBoost(multiplier, durationMs) {
    const mult = Math.max(1, Number(multiplier) || 1);
    const ms = Math.max(0, Number(durationMs) || 0);
    if (mult <= 1 || ms <= 0) return;
    const now = Date.now();
    const active = now < this.damageBoostUntil;
    this.damageBoostMultiplier = active
      ? Math.max(Number(this.damageBoostMultiplier) || 1, mult)
      : mult;
    this.damageBoostUntil = Math.max(active ? Number(this.damageBoostUntil) : now, now) + ms;
  }

  // Buz mermisi yavaşlatması: daha güçlü etki korunur, süre uzatılır.
  applySlow(multiplier, durationMs) {
    const mult = Number(multiplier);
    const duration = Number(durationMs);
    if (!(mult > 0 && mult < 1) || !(duration > 0)) return;
    const now = this._now();
    const active = now < this.slowUntil;
    this.slowUntil = Math.max(active ? this.slowUntil : now, now + duration);
    this.slowMultiplier = active
      ? Math.min(this.slowMultiplier, mult)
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
    this.attackAnimState = ANIM_STATE.CHOP;
    this.attackUntil = now + duration;
    const animName = attackCfg.animation || "punch";
    const key = `${this.charKey}_${animName}`;
    if (this.scene.anims && this.scene.anims.exists(key)) {
      this.anims.stop();
      this.play(key, true);
    }
    if (this.scene.sfx && this.scene.sfx.swing) this.scene.sfx.swing();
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
    const heldDef = this.heldItemId ? getObjectDef(this.heldItemId) : null;
    const drawingBow = Boolean(this.bowDraw && this.bowDraw.active && isRangedWeapon(heldDef));
    if (this.bowDraw && this.bowDraw.active && !drawingBow) {
      this.cancelBowDraw();
    }
    const sprinting = this._updateEnergy(deltaMs, moving, Boolean(sprint) && !drawingBow);

    // Hareket hesaplama; göl varsa eksen bazında engelle (suya girilemez).
    const now = this._now();
    const boost = now < this.speedBoostUntil ? this.speedBoostMultiplier : 1;
    const slowed = now < this.slowUntil;
    const slowFactor = slowed ? this.slowMultiplier : 1;
    const drawFactor = drawingBow
      ? Math.max(0.25, Math.min(1, Number(heldDef.weapon.drawMoveSpeedFactor) || 0.65))
      : 1;
    if (slowed && !this._slowTintApplied) {
      this._slowTintApplied = true;
      if (this.setTint) this.setTint(0x9fe4ff);
    } else if (!slowed && this._slowTintApplied) {
      this._slowTintApplied = false;
      if (this.clearTint) this.clearTint();
    }
    this.mover.speed = (sprinting ? this.sprintSpeed : this.walkSpeed) * boost * slowFactor * drawFactor;
    const { newX, newY } = this.mover.update(this.x, this.y, moveX, moveY);
    const [finalX, finalY] = this._resolveWater(newX, newY);
    this.setPosition(finalX, finalY);

    // Yön flip ayarı: yay gerilirken karakter imlece dönük kalır.
    if (drawingBow) {
      this.bowDraw.charge = chargeFromDrawMs(Math.max(0, now - this.bowDraw.startedAt), heldDef);
      this.bowDraw.aimAngle = Math.atan2(
        this.bowDraw.targetY - this.y,
        this.bowDraw.targetX - this.x
      );
      this.faceToward(this.bowDraw.targetX);
    } else if (moveX !== 0) {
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
    if (this.chopAnim) {
      this.animState = ANIM_STATE.CHOP;
    } else if (this.isAttacking()) {
      this.animState = this.attackAnimState || ANIM_STATE.CHOP;
    } else {
      this.animState = animStateOf(moveX, moveY, false);
    }
    const key = animKeyOf(this.charKey, this.animState);
    if (!this.anims.isPlaying || this.anims.currentAnim.key !== key) {
      this.play(key, true);
    }

    this._updateHoldVisual();
    this._updateBowAimVisual(drawingBow ? heldDef : null);

    if (this.heldItemSprite && this.heldItemSprite.visible) {
      const holdCfg = getHeldItemSettings();
      const offsetX = Number.isFinite(Number(holdCfg.offsetX)) ? Number(holdCfg.offsetX) : 24;
      const offsetY = Number.isFinite(Number(holdCfg.offsetY)) ? Number(holdCfg.offsetY) : 10;
      const depthOffset = Number.isFinite(Number(holdCfg.depthOffset)) ? Number(holdCfg.depthOffset) : 1;
      if (drawingBow) {
        const angle = this.bowDraw.aimAngle;
        const charge = this.bowDraw.charge;
        const stageTex = drawStageTexture(heldDef, charge, true);
        if (stageTex && this.heldItemSprite.texture && this.heldItemSprite.texture.key !== stageTex) {
          this.heldItemSprite.setTexture(stageTex);
        }
        // Tam gerginlikte hafif titreşim hissi.
        const jitter = charge >= 0.98 ? Math.sin(now * 0.05) * 0.9 : 0;
        const reach = 24 + charge * 4;
        const bx = this.x + Math.cos(angle) * reach + jitter;
        const by = this.y + 8 + Math.sin(angle) * (reach * 0.82);
        this.heldItemSprite.setPosition(Math.round(bx), Math.round(by));
        this.heldItemSprite.setFlipX(false);
        this.heldItemSprite.setRotation(angle + Math.PI / 4);
        this.heldItemSprite.setDepth(this.depth + depthOffset + 1);
      } else {
        if (isRangedWeapon(heldDef)) {
          const idleTex = drawStageTexture(heldDef, 0, false);
          if (idleTex && this.heldItemSprite.texture && this.heldItemSprite.texture.key !== idleTex) {
            this.heldItemSprite.setTexture(idleTex);
          }
          this.heldItemSprite.setRotation(0);
        }
        const side = this.facingLeft ? -offsetX : offsetX;
        this.heldItemSprite.setPosition(
          Math.round(this.x + side),
          Math.round(this.y + offsetY)
        );
        this.heldItemSprite.setFlipX(this.facingLeft);
        this.heldItemSprite.setDepth(this.depth + depthOffset);
      }
    }
  }

  _updateBowAimVisual(heldDef) {
    const g = this.bowAimGraphics;
    if (!g) return;
    const now = this._now();
    const activeDef = this.heldItemId ? getObjectDef(this.heldItemId) : null;
    if (!heldDef || !this.bowDraw || !this.bowDraw.active) {
      if (g.visible) {
        g.clear();
        g.setVisible(false);
      }
      if (this.bowRangeText) {
        if (isRangedWeapon(activeDef) && now < (this._bowRangeNoticeUntil || 0)) {
          const bounds = bowRangeBounds(activeDef);
          const cur = Math.round(this.getBowRangeLimit(activeDef));
          const pct = Math.round((cur / Math.max(1, bounds.max)) * 100);
          this.bowRangeText.setPosition(Math.round(this.x), Math.round(this.y - 68));
          this.bowRangeText.setText(`Menzil %${pct}`);
          this.bowRangeText.setVisible(true);
        } else if (this.bowRangeText.visible) {
          this.bowRangeText.setVisible(false);
        }
      }
      return;
    }
    const charge = this.bowDraw.charge;
    const angle = this.bowDraw.aimAngle;
    const rangeLimit = this.getBowRangeLimit(heldDef);
    const bounds = bowRangeBounds(heldDef);
    const params = arrowFlightParams(heldDef, null, charge, rangeLimit);
    const barW = 46;
    const barH = 5;
    const bx = Math.round(this.x - barW / 2);
    const by = Math.round(this.y - 60);

    g.clear();
    g.setVisible(true);
    // Germe barı (düşük: sıcak turuncu -> orta: altın -> tam: parlak yeşil-altın).
    const fillColor = charge >= 0.95 ? 0x7ef27a : (charge >= 0.5 ? 0xffd166 : 0xff9f43);
    g.fillStyle(0x000000, 0.65);
    g.fillRoundedRect(bx - 1, by - 1, barW + 2, barH + 2, 2);
    g.fillStyle(0x2b2118, 1);
    g.fillRoundedRect(bx, by, barW, barH, 1);
    g.fillStyle(fillColor, 1);
    g.fillRoundedRect(bx, by, Math.max(2, Math.round(barW * charge)), barH, 1);

    if (this.bowRangeText) {
      const pct = Math.round((rangeLimit / Math.max(1, bounds.max)) * 100);
      this.bowRangeText.setPosition(Math.round(this.x), by - 10);
      this.bowRangeText.setText(`Menzil %${pct}`);
      this.bowRangeText.setVisible(true);
    }

    // Nişan noktaları: okun doğrultusunu ve anlık germe ile ulaşacağı en uzak
    // noktayı gösterir; en uç noktada tıklama efektindeki çarpı + halka çizilir.
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const startX = this.x + cos * params.originOffset;
    const startY = this.y + 6 + sin * params.originOffset;
    const endX = this.x + cos * params.maxRange;
    const endY = this.y + 6 + sin * params.maxRange;
    const spanX = endX - startX;
    const spanY = endY - startY;
    const dots = 5;
    for (let i = 1; i <= dots; i++) {
      const t = i / (dots + 1);
      const px = startX + spanX * t;
      const py = startY + spanY * t;
      const alpha = (0.26 + charge * 0.32) * (1 - t * 0.35);
      g.fillStyle(fillColor, alpha);
      g.fillCircle(px, py, 2);
    }

    // En uzak menzil noktasında tıklama efektindeki (spawnClickEffect) çarpı + halka.
    const diagonal = 0.7071;
    const pulse = (Math.sin(now * 0.009) + 1) * 0.5;
    const inner = 2 + pulse * 1.4;
    const outer = 6 + charge * 2.5 + pulse * 1.6;
    const crossAlpha = 0.65 + charge * 0.3;
    g.lineStyle(2.5, 0xffffff, crossAlpha);
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      g.lineBetween(
        endX + sx * inner * diagonal, endY + sy * inner * diagonal,
        endX + sx * outer * diagonal, endY + sy * outer * diagonal
      );
    }
    g.lineStyle(1.5, charge >= 0.95 ? fillColor : 0xffffff, 0.35 + pulse * 0.35);
    g.strokeCircle(endX, endY, 5 + charge * 5 + pulse * 3.5);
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
