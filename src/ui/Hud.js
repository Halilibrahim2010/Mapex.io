// HUD: sol üstte portre, can/enerji çubukları, koordinatlar ve oturum
// istatistiklerini gösterir. Eşya listesi yalnızca hotbar ve envanterdedir.
//
// HESAP/OTURUM: HUD oturumun TÜRÜNÜ bilmez. "Misafir" veya "kayıtlı" etiketi
// yalnızca teşhis amaçlıdır; bakiye (gold/gems) soyut oturum arayüzünden gelir.
import { UI_DEPTH } from "./uiDepth.js";
import { rankForLevel, getProgressionDefs } from "../core/ObjectDefs.js";

// Panel ölçeği (Orijinal görsel boyutu: 84x30 px)
const PANEL_SCALE = 3; // 3.5x -> Genişlik: 294px, Yükseklik: 105px
const PANEL_X = 16;
const PANEL_Y = 12;

export class Hud {
  constructor(scene) {
    this.scene = scene;
    this.rows = new Map(); // itemId → Text
    this.panelBg = null;
    this.portraitBg = null;
    this.portraitSprite = null;
    this.healthBar = null;
    this.energyBar = null;
    this.currentHealth = 100;
    this.maxHealth = 100;
    this.currentEnergy = 100;
    this.maxEnergy = 100;
    this.charKey = "char1";
    this.xText = null;
    this.yText = null;
    this.sessionGold = null;
    this.sessionGems = null;
    this.sessionLevel = null;
    this.sessionXp = null;
    this.buffText = null;
    this._counts = new Map();
    this._visible = true;
    this._itemStartY = 144;
  }

  create() {
    // Daire merkez ve yarıçap hesabı (panel_empty görselinde ahşap halka merkezi: x=14.5, y=14.5)
    const circleCenterX = PANEL_X + 14.5 * PANEL_SCALE;
    const circleCenterY = PANEL_Y + 14.5 * PANEL_SCALE;
    // Ahşap halkanın arkasına taşacak şekilde yarıçap geniş tutulur (boşluk kalmaz)
    const circleRadius = 13.0 * PANEL_SCALE;

    // 1. Daire içi arka plan (Ten rengi)
    this.portraitBg = this.scene.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 3);
    this.portraitBg.fillStyle(0xe5b88f, 1);
    this.portraitBg.fillCircle(circleCenterX, circleCenterY, circleRadius);

    // 2. Karakter portresi (kafa, ağız, çene ve boyun dahil tam portre)
    this.portraitSprite = this.scene.add
      .sprite(circleCenterX, circleCenterY, this.charKey, 0)
      .setOrigin(30.5 / 64, 25.5 / 64)
      .setScale(PANEL_SCALE * 0.72)
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 2);
    this.portraitSprite.setCrop(0, 0, 64, 40);

    // 3. Sol üst panel görseli (84x30 -> 294x105 px)
    this.panelBg = this.scene.add
      .image(PANEL_X, PANEL_Y, "panel_empty")
      .setOrigin(0, 0)
      .setScale(PANEL_SCALE)
      .setDepth(UI_DEPTH - 1)
      .setScrollFactor(0);

    // 4. Can Çubuğu (En üstteki kırmızı bar: panel içinde x=28, y=8, 52x2 px)
    const barX = PANEL_X + 28 * PANEL_SCALE;
    const barY = PANEL_Y + 8 * PANEL_SCALE;
    this.healthBar = this.scene.add
      .image(barX, barY, "bar_red")
      .setOrigin(0, 0)
      .setScale(PANEL_SCALE)
      .setDepth(UI_DEPTH)
      .setScrollFactor(0);
    this.setHealth(this.currentHealth, this.maxHealth);

    // 5. Enerji Çubuğu: can barının iki altındaki (alt) yuva; orta yuva boş
    // kalır. Yeşil bar 38x2 px; panel içinde x=29, y=18.
    const energyBarX = PANEL_X + 29 * PANEL_SCALE;
    const energyBarY = PANEL_Y + 18 * PANEL_SCALE;
    this.energyBar = this.scene.add
      .image(energyBarX, energyBarY, "bar_green")
      .setOrigin(0, 0)
      .setScale(PANEL_SCALE)
      .setDepth(UI_DEPTH)
      .setScrollFactor(0);
    this.setEnergy(this.currentEnergy, this.maxEnergy);

    // Panelin altından başlayan metinler (Panel yüksekliği: 105px + boşluk)
    const startY = Math.round(PANEL_Y + 30 * PANEL_SCALE + 10);
    this.xText = this._text(16, startY, "X: 0", "#ffffff");
    this.yText = this._text(16, startY + 24, "Y: 0", "#ffffff");
    // Oturum bilgileri: solda tek sütun, emojisiz ve okunaklı satırlar.
    const statsY = startY + 52;
    const rowH = 23;
    this.sessionGold = this._text(16, statsY, "", "#ffd166");
    this.sessionGems = this._text(16, statsY + rowH, "", "#9be7ff");
    this.sessionLevel = this._text(16, statsY + rowH * 2, "", "#f0dcff");
    this.sessionXp = this._text(16, statsY + rowH * 3, "", "#c8f7bf");
    for (const t of [this.sessionGold, this.sessionGems, this.sessionLevel, this.sessionXp]) {
      t.setFontSize(17);
      t.setVisible(false);
    }
    this.buffText = this._text(16, statsY + rowH * 4 + 6, "", "#9be7ff");
    this.buffText.setFontSize(17);
    this.buffText.setVisible(false);
    this._itemStartY = startY + 96;
    // Ana menüde arka planda sadece harita görünsün: oyun başlayana dek gizli.
    this.setVisible(false);
  }

  setCharacter(charKey) {
    this.charKey = typeof charKey === "number" ? `char${charKey}` : charKey;
    if (this.portraitSprite && this.scene.textures.exists(this.charKey)) {
      this.portraitSprite.setTexture(this.charKey, 0);
      this.portraitSprite.setCrop(0, 0, 64, 40);
    }
  }

  // Can değerini günceller ve kırmızı can barını piksel bazında kırparak ayarlar
  setHealth(current, max = 100) {
    this.maxHealth = max > 0 ? max : 100;
    this.currentHealth = Math.max(
      0,
      Math.min(this.maxHealth, Number(current) || 0),
    );
    if (!this.healthBar) return;
    const ratio = this.currentHealth / this.maxHealth;
    const visible = ratio > 0 && this._visible;
    const cropW = ratio > 0 ? Math.max(1, Math.round(52 * ratio)) : 0;
    const key = `${cropW}|${visible}`;
    if (this._healthBarKey === key) return;
    this._healthBarKey = key;
    if (ratio <= 0) {
      this.healthBar.setVisible(false);
    } else {
      this.healthBar.setVisible(visible);
      this.healthBar.setCrop(0, 0, cropW, 2);
    }
  }

  // Enerji değerini günceller ve alt yeşil barı piksel bazında kırpar.
  setEnergy(current, max = 100) {
    this.maxEnergy = max > 0 ? max : 100;
    this.currentEnergy = Math.max(
      0,
      Math.min(this.maxEnergy, Number(current) || 0),
    );
    if (!this.energyBar) return;
    const ratio = this.currentEnergy / this.maxEnergy;
    const visible = ratio > 0 && this._visible;
    const cropW = ratio > 0 ? Math.max(1, Math.round(38 * ratio)) : 0;
    const key = `${cropW}|${visible}`;
    if (this._energyBarKey === key) return;
    this._energyBarKey = key;
    if (ratio <= 0) {
      this.energyBar.setVisible(false);
    } else {
      this.energyBar.setVisible(visible);
      this.energyBar.setCrop(0, 0, cropW, 2);
    }
  }

  // Ana menü önizlemesinde tüm HUD yazılarını gizler/gösterir.
  setVisible(visible) {
    this._visible = Boolean(visible);
    if (this.panelBg) this.panelBg.setVisible(this._visible);
    if (this.portraitBg) this.portraitBg.setVisible(this._visible);
    if (this.portraitSprite) this.portraitSprite.setVisible(this._visible);
    if (this.healthBar)
      this.healthBar.setVisible(this._visible && this.currentHealth > 0);
    if (this.energyBar)
      this.energyBar.setVisible(this._visible && this.currentEnergy > 0);
    if (this.xText) this.xText.setVisible(this._visible);
    if (this.yText) this.yText.setVisible(this._visible);
    for (const t of [this.sessionGold, this.sessionGems, this.sessionLevel, this.sessionXp]) {
      if (t) t.setVisible(this._visible && t.text !== "");
    }
    if (this.buffText)
      this.buffText.setVisible(this._visible && this.buffText.text !== "");
    for (const row of this.rows.values()) row.setVisible(false);
  }

  // Oturumdan gelen ekonomi özeti: solda alt alta, emojisiz ve okunaklı
  // satırlar (Altın / Elmas / Seviye / XP). Değer yoksa gizlenir.
  setSession(session) {
    if (!this.sessionGold) return;
    const rows = [this.sessionGold, this.sessionGems, this.sessionLevel, this.sessionXp];
    if (!session) {
      for (const t of rows) { t.setText(""); t.setVisible(false); }
      return;
    }
    const economy = session.economy
      || (typeof session.snapshot === 'function' ? session.snapshot() : {}) || {};
    const level = Math.max(1, Number(economy.level || 1));
    const rank = rankForLevel(level);
    const perLevel = Math.max(1, Number(getProgressionDefs().xpPerLevel) || 100);
    const xp = Math.max(0, Number(economy.xp) || 0);
    const xpInLevel = xp % perLevel;
    this.sessionGold.setText(`Altın: ${Number(economy.gold || 0)}`);
    this.sessionGems.setText(`Elmas: ${Number(economy.gems || 0)}`);
    this.sessionLevel.setText(`Seviye: ${level}${rank ? ' · ' + rank : ''}`);
    this.sessionXp.setText(`XP: ${xpInLevel}/${perLevel}`);
    for (const t of rows) t.setVisible(this._visible && t.text !== "");
  }

  // Aktif geçici etkiler (hız, zırh) kalan saniyeleriyle gösterilir.
  setBuffs(effects) {
    if (!this.buffText) return;
    const list = Array.isArray(effects) ? effects.filter(Boolean) : [];
    const text = list.length ? `Etkiler: ${list.join('  •  ')}` : '';
    if (text === this._lastBuffText) return;
    this._lastBuffText = text;
    this.buffText.setText(text);
    this.buffText.setVisible(this._visible && text !== '');
  }

  _text(x, y, value, color) {
    return this.scene.add
      .text(x, y, value, {
        fontFamily: "Monocraft",
        fontSize: "20px",
        fontStyle: "bold",
        color,
        stroke: "#000000",
        strokeThickness: 3,
      })
      .setScrollFactor(0)
      .setDepth(UI_DEPTH);
  }

  // Sol tarafta envanterdeki eşya listesi artık gösterilmez; yalnızca hotbar
  // ve envanter penceresi eşyaları gösterir. Eski satırlar varsa gizlenir.
  update() {
    for (const row of this.rows.values()) row.setVisible(false);
  }

  setPosition(x, y) {
    if (!this._visible) return;
    // Koordinat çoğu karede değişmez: aynı metni yeniden üretme.
    if (this._lastTileX === x && this._lastTileY === y) return;
    this._lastTileX = x;
    this._lastTileY = y;
    if (this.xText) this.xText.setText("X: " + x);
    if (this.yText) this.yText.setText("Y: " + y);
  }
}
