import { createCharAnims } from "../animations/CharAnims.js";
import { ANIM_STATE, animKeyOf } from "./AnimState.js";
import { getObjectDef, getCombatDefs, getHeldItemSettings, getEnemiesGlobal } from "../core/ObjectDefs.js";
import { isRangedWeapon, drawStageTexture } from "../core/SharedRules.js";
import { sortedDepth } from "../world/Depth.js";

// Uzak oyuncunun kesme barı: kendi barımız yeşil, başkasınınki sarı.
const HOLD_BAR_WIDTH = 52;
const HOLD_BAR_HEIGHT = 6;
const HOLD_BAR_COLOR = 0xf5c542;
const HOLD_BAR_TRACK = 0x3a2a18;

export class RemotePlayer {
  constructor(scene, id, x, y, name = "Oyuncu", char = 1) {
    this.scene = scene;
    this.id = id;
    this.name = name || "Oyuncu";
    this.charKey = `char${char || 1}`;

    createCharAnims(scene, this.charKey);

    this.sprite = scene.add.sprite(x, y, this.charKey);
    this.sprite.setDepth(9);
    this.sprite.setScale(3);
    this.sprite.play(`${this.charKey}_idle`);

    this.nameText = scene.add
      .text(x, y, this.name, {
        fontFamily: "Monocraft",
        fontSize: "20px",
        color: "#ffffff",
      })
      .setOrigin(0.5)
      .setShadow(1, 1, "rgba(0, 0, 0, 0.6)", 2)
      .setDepth(9);

    this.targetX = x;
    this.targetY = y;
    this.facingLeft = false;
    this.animState = ANIM_STATE.IDLE; // Sunucudan gelen animasyon durumu
    this._lastAnimKey = `${this.charKey}_idle`;
    this.health = 100;
    this.maxHealth = 100;
    this.invincible = false;

    // Kesme barı (yalnızca karşı oyuncu ağaç keserken görünür).
    this.holdBar = scene.add.graphics();
    this.holdBar.setVisible(false);
    this.hold = { id: null, progress: 0, x: 0, y: 0 };

    // Baş üstü can barı: düşmanlarla aynı JSON görünümü (render.healthBar).
    const renderCfg = (getEnemiesGlobal() || {}).render || {};
    this.healthBarCfg = renderCfg.healthBar || {};
    this.healthBar = scene.add.graphics();
    this.healthBar.setVisible(false);

    this.heldItemId = null;
    this.heldItemSprite = scene.add.sprite(x, y, this.charKey).setVisible(false);
    this.bow = null; // { drawing, charge, angle }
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

  setHealth(health, maxHealth) {
    const wasDead = this.health <= 0;
    if (Number.isFinite(maxHealth) && maxHealth > 0) this.maxHealth = maxHealth;
    if (Number.isFinite(health))
      this.health = Math.max(0, Math.min(this.maxHealth, health));
    if (this.health <= 0) {
      this.animState = ANIM_STATE.DEATH;
    } else if (wasDead) {
      this.animState = ANIM_STATE.RESPAWN;
    }
    this._drawHealthBar();
  }

  // Baş üstü can barı: yalnızca canı 0 ile max arasında olan (hasarlı ve
  // canlı) uzak oyuncularda görünür. Ölü oyuncuda gizlenir.
  _drawHealthBar(depth) {
    const bar = this.healthBar;
    if (!bar) return;
    const cfg = this.healthBarCfg || {};
    const width = Number(cfg.width) || 46;
    const height = Number(cfg.height) || 5;
    const offsetY = Number(cfg.offsetY) || 86;
    const ratio = this.health / Math.max(1, this.maxHealth);
    if (!(this.health > 0 && ratio > 0 && ratio < 1)) {
      if (bar.visible) bar.clear();
      bar.setVisible(false);
      this._barKey = null;
      return;
    }
    const pad = Number(cfg.borderPadding) || 1;
    const borderColor = Number.isFinite(Number(cfg.borderColor))
      ? Number(cfg.borderColor)
      : 0x000000;
    const borderAlpha = cfg.borderAlpha === undefined ? 0.55 : Number(cfg.borderAlpha);
    if (typeof bar.setPosition === 'function') {
      bar.setPosition(this.sprite.x, this.sprite.y);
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
    const bx = this.sprite.x - width / 2;
    const by = this.sprite.y - offsetY;
    bar.clear();
    bar.setVisible(true);
    bar.setDepth(9400);
    bar.fillStyle(borderColor, borderAlpha);
    bar.fillRoundedRect(bx - pad, by - pad, width + pad * 2, height + pad * 2, 2);
    bar.fillStyle(Number(cfg.trackColor) || 0x3a2a18, 1);
    bar.fillRoundedRect(bx, by, width, height, 1);
    const fillWidth = Math.max(2, width * ratio);
    bar.fillStyle(Number(cfg.fillColor) || 0xe0e000, 1);
    bar.fillRoundedRect(bx, by, fillWidth, height, 1);
  }

  setName(name) {
    this.name = name || "Oyuncu";
    this.nameText.setText(this.name);
  }

  // /tp komutu: isinlanan oyuncu kayarak degil aninda yeni konumda gorunur.
  teleport(x, y, respawn = false) {
    const nextX = Number.isFinite(Number(x)) ? Number(x) : this.sprite.x;
    const nextY = Number.isFinite(Number(y)) ? Number(y) : this.sprite.y;
    this.targetX = nextX;
    this.targetY = nextY;
    this.sprite.setPosition(nextX, nextY);
    this.nameText.setPosition(nextX, nextY - 44);
    if (respawn) this.animState = ANIM_STATE.RESPAWN;
    if (this.holdBar) this.holdBar.clear();
    this._drawHealthBar();
    if (this.heldItemSprite && this.heldItemSprite.visible) {
      const holdCfg = getHeldItemSettings();
      const offX = Number.isFinite(Number(holdCfg.offsetX)) ? Number(holdCfg.offsetX) : 24;
      const offY = Number.isFinite(Number(holdCfg.offsetY)) ? Number(holdCfg.offsetY) : 10;
      this.heldItemSprite.setPosition(
        Math.round(nextX + (this.facingLeft ? -offX : offX)),
        Math.round(nextY + offY)
      );
    }
  }

  // Sunucudan yeni pozisyon/durum geldiğinde çağrılır. Animasyon artık
  // tahmin edilmez; sunucudan gelen "anim" alanı doğrudan uygulanır.
  setServerPosition(x, y, facingLeft, anim, hold, heldItem, bow) {
    this.targetX = x;
    this.targetY = y;
    this.facingLeft = facingLeft;
    if (Number.isInteger(anim)) this.animState = anim;
    if (hold) this.hold = hold;
    if (heldItem !== undefined) this.setHeldItem(heldItem);
    if (bow !== undefined) this.bow = bow && bow.drawing ? bow : null;

    this.sprite.setFlipX(this.facingLeft);
  }

  // Kesme barini cizer: hedef nesnenin ustunde sari dolum (kendi barimiz yesil).
  _drawHoldBar() {
    const bar = this.holdBar;
    if (!bar) return;
    const active = Boolean(this.hold.id) && this.hold.progress > 0;
    if (!active) {
      if (bar.visible) bar.setVisible(false);
      return;
    }
    bar.setVisible(true);
    bar.clear();
    const x = this.hold.x - HOLD_BAR_WIDTH / 2;
    const y = this.hold.y - 74;
    const filled = Math.max(
      2,
      HOLD_BAR_WIDTH * Math.min(1, this.hold.progress),
    );
    bar
      .fillStyle(0x000000, 0.55)
      .fillRoundedRect(
        x - 1,
        y - 1,
        HOLD_BAR_WIDTH + 2,
        HOLD_BAR_HEIGHT + 2,
        3,
      );
    bar
      .fillStyle(HOLD_BAR_TRACK, 1)
      .fillRoundedRect(x, y, HOLD_BAR_WIDTH, HOLD_BAR_HEIGHT, 2);
    bar
      .fillStyle(HOLD_BAR_COLOR, 1)
      .fillRoundedRect(x, y, filled, HOLD_BAR_HEIGHT, 2);
  }

  // Karakter seçimi sunucudan güncellenirse dokuyu/animasyonları değiştir
  setCharacter(char) {
    const key = `char${char || 1}`;
    if (this.charKey === key) return;

    this.charKey = key;
    createCharAnims(this.scene, key);
    this.sprite.setTexture(key);
    this._lastAnimKey = `${key}_idle`;
    this.sprite.play(`${key}_idle`, true);
  }

  // Her frame çağrılır, pozisyonu yumuşak şekilde hedefe yaklaştırır
  interpolate() {
    const lerp = 0.25;

    // Doğrudan hedefteyse gereksiz hesaplama ve setX/setY yapma
    if (
      Math.abs(this.targetX - this.sprite.x) > 0.1 ||
      Math.abs(this.targetY - this.sprite.y) > 0.1
    ) {
      this.sprite.x += (this.targetX - this.sprite.x) * lerp;
      this.sprite.y += (this.targetY - this.sprite.y) * lerp;

      // Piksel artifaktlarını önlemek için konumu yuvarla
      const roundedX = Math.round(this.sprite.x);
      const roundedY = Math.round(this.sprite.y);

      this.sprite.setPosition(roundedX, roundedY);
      this.nameText.setPosition(roundedX, roundedY - 44);
    }

    // Animasyon: sunucudan gelen durum (idle/walk/chop/ölüm/doğuş) uygulanır.
    // Tek seferlik ölüm/doğuş animasyonları bittiğinde baştan oynatılmaz.
    const targetAnim = animKeyOf(this.charKey, this.animState);
    if (targetAnim !== this._lastAnimKey) {
      this.sprite.play(targetAnim, true);
      this._lastAnimKey = targetAnim;
    }

    // Kamera-göreli y-sort
    const feetY = sortedDepth(this.sprite.y + 34, this.scene.cameras.main.scrollY);
    this.sprite.setDepth(feetY);
    this.nameText.setDepth(feetY);

    // Karşı oyuncunun kesme barı (sarı) hedef nesnenin üstünde çizilir.
    this._drawHoldBar();
    if (this.holdBar.visible) this.holdBar.setDepth(feetY + 1);

    // Baş üstü can barı (yalnızca hasarlı ve canlıyken görünür).
    this._drawHealthBar(feetY);

    if (this.heldItemSprite && this.heldItemSprite.visible) {
      const holdCfg = getHeldItemSettings();
      const offX = Number.isFinite(Number(holdCfg.offsetX)) ? Number(holdCfg.offsetX) : 24;
      const offY = Number.isFinite(Number(holdCfg.offsetY)) ? Number(holdCfg.offsetY) : 10;
      const depthOffset = Number.isFinite(Number(holdCfg.depthOffset)) ? Number(holdCfg.depthOffset) : 1;
      const heldDef = this.heldItemId ? getObjectDef(this.heldItemId) : null;
      if (this.bow && this.bow.drawing && isRangedWeapon(heldDef)) {
        const angle = Number(this.bow.angle) || 0;
        const charge = Math.max(0, Math.min(1, Number(this.bow.charge) || 0));
        const stageTex = drawStageTexture(heldDef, charge, true);
        if (stageTex && this.heldItemSprite.texture && this.heldItemSprite.texture.key !== stageTex) {
          this.heldItemSprite.setTexture(stageTex);
        }
        const reach = 24 + charge * 4;
        this.heldItemSprite.setPosition(
          Math.round(this.sprite.x + Math.cos(angle) * reach),
          Math.round(this.sprite.y + 8 + Math.sin(angle) * (reach * 0.82))
        );
        this.heldItemSprite.setFlipX(false);
        this.heldItemSprite.setRotation(angle + Math.PI / 4);
        this.heldItemSprite.setDepth(feetY + depthOffset + 1);
      } else {
        if (isRangedWeapon(heldDef)) {
          const idleTex = drawStageTexture(heldDef, 0, false);
          if (idleTex && this.heldItemSprite.texture && this.heldItemSprite.texture.key !== idleTex) {
            this.heldItemSprite.setTexture(idleTex);
          }
          this.heldItemSprite.setRotation(0);
        }
        const offsetX = this.facingLeft ? -offX : offX;
        this.heldItemSprite.setPosition(
          Math.round(this.sprite.x + offsetX),
          Math.round(this.sprite.y + offY)
        );
        this.heldItemSprite.setFlipX(this.facingLeft);
        this.heldItemSprite.setDepth(feetY + depthOffset);
      }
    }
  }

  destroy() {
    this.sprite.destroy();
    this.nameText.destroy();
    if (this.holdBar) this.holdBar.destroy();
    if (this.healthBar) this.healthBar.destroy();
    if (this.heldItemSprite) this.heldItemSprite.destroy();
  }
}
