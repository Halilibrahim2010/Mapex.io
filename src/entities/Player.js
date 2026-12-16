import { createCharAnims } from "../animations/CharAnims.js";
import { PixelMovement } from "../utils/Movement.js";
import { PlayerInput } from "../core/Input.js";
import { ANIM_STATE, animKeyOf, animStateOf } from "./AnimState.js";
import { getObjectDef, getCombatDefs } from "../core/ObjectDefs.js";

export class Player extends Phaser.Physics.Arcade.Sprite {
  constructor(scene, x, y, charKey = "char1") {
    super(scene, x, y, charKey);

    this.charKey = charKey;
    this.health = 100;
    this.maxHealth = 100;
    this.invincible = false;
    scene.add.existing(this);

    this.setDepth(8);
    this.setScale(3);

    this.facingLeft = false;
    this.chopAnim = false;
    this.animState = ANIM_STATE.IDLE;
    this.hold = null; // { id, progress, x, y }
    this.attackUntil = 0;

    this.heldItemId = null;
    this.heldItemSprite = scene.add.sprite(x, y, charKey).setVisible(false);

    this.mover = new PixelMovement(120);
    this.inputHandler = new PlayerInput(scene);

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
    const holdCfg = (getCombatDefs().player || {}).holdItem || {};
    const scale = Number.isFinite(Number(holdCfg.scale)) ? Number(holdCfg.scale) : 1.5;
    if (def && def.textures.length > 0) {
      this.heldItemSprite.setTexture(def.textures[0]);
      this.heldItemSprite.setVisible(true);
      this.heldItemSprite.setScale(scale);
    } else {
      this.heldItemSprite.setVisible(false);
    }
  }

  setHealth(current, max = this.maxHealth) {
    this.maxHealth = max > 0 ? max : 100;
    this.health = Math.max(0, Math.min(this.maxHealth, current));
    if (this.scene && this.scene.hud) {
      this.scene.hud.setHealth(this.health, this.maxHealth);
    }
    if (this.scene && this.scene.network && this.scene.network.sendHealth) {
      this.scene.network.sendHealth(this.health, this.maxHealth);
    }
    if (this.scene && this.scene.onLocalHealthChanged) {
      this.scene.onLocalHealthChanged(this.health, this.maxHealth);
    }
  }

  takeDamage(amount) {
    this.setHealth(this.health - amount, this.maxHealth);
    return this.health;
  }

  heal(amount) {
    this.setHealth(this.health + amount, this.maxHealth);
    return this.health;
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

  update() {
    const { moveX, moveY } = this.inputHandler.getVector();

    // Hareket hesaplama; göl varsa eksen bazında engelle (suya girilemez).
    const { newX, newY } = this.mover.update(this.x, this.y, moveX, moveY);
    const [finalX, finalY] = this._resolveWater(newX, newY);
    this.setPosition(finalX, finalY);

    // Yön flip ayarı
    if (moveX !== 0) {
      this.facingLeft = moveX < 0;
      this.setFlipX(this.facingLeft);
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
      const holdCfg = (getCombatDefs().player || {}).holdItem || {};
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
