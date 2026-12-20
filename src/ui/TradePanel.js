// Oyuncu takası paneli: iki modda çalışır.
//  - incoming: gelen takas isteğini Kabul Et / Reddet ile karşılanır.
//  - active  : iki taraflı teklif tahtası. Sol tarafta envanterin, sağ tarafta
//    rehin alınan teklifler listelenir. Tüm işlemler sunucuya bildirilir;
//    panel yalnızca sunucudan gelen tradeState durumunu çizer (sunucu yetkili).
import { UI_DEPTH } from './uiDepth.js';
import { attachPressFeedback } from './ButtonFeedback.js';
import { getObjectDef } from '../core/ObjectDefs.js';

const PANEL_W = 900;
const PANEL_H = 580;
const SLOT = 52;
const GRID_COLS = 5;
const GRID_ROWS = 6;
const OFFER_ROW_H = 44;
const OFFER_ROWS = 8;

function itemLabel(itemId) {
  const def = getObjectDef(itemId);
  return (def && def.name) || itemId;
}

function durabilityNote(offer) {
  const def = offer && getObjectDef(offer.itemId);
  const dur = def && def.durability;
  if (!dur || !(Number(dur.max) > 0)) return '';
  const value = Math.max(0, Math.min(Number(dur.max), Number(offer.durability) || 0));
  if (value >= Number(dur.max)) return '';
  return value > 0 ? ` (körelmiş ${value}/${dur.max})` : ' (kırık)';
}

export class TradePanel {
  constructor(scene) {
    this.scene = scene;
    this.isOpen = false;
    this.mode = 'active'; // 'incoming' | 'active'
    this.state = null;     // sunucudan gelen trade snapshot
    this.incoming = null;  // { from, fromName }
    this.group = null;
    this.listObjects = [];
    this.messageText = null;
    this.acceptLabel = null;
    this.acceptBg = null;
    this._escHandler = null;
    this._layout = null;
  }

  get me() {
    return this.scene.network && this.scene.network.socket
      ? this.scene.network.socket.id
      : null;
  }

  // --- Aç / kapa -----------------------------------------------------------
  showIncoming(data) {
    if (!data || !data.from) return;
    this.incoming = { from: data.from, fromName: data.fromName || 'Oyuncu' };
    this._openAs('incoming');
  }

  showState(snapshot) {
    this.state = snapshot || null;
    this.incoming = null;
    this._openAs('active');
  }

  _openAs(mode) {
    const wasOpen = this.isOpen;
    this.mode = mode;
    if (!wasOpen) {
      this.isOpen = true;
      this.scene.tradeOpen = true;
      this._escHandler = (event) => {
        if (!this.isOpen) return;
        if (event && event.keyCode === 27) {
          if (event.preventDefault) event.preventDefault();
          if (event.stopPropagation) event.stopPropagation();
          this._requestClose();
        }
      };
      window.addEventListener('keydown', this._escHandler, true);
    }
    this._build();
  }

  _requestClose() {
    // Aktif takası kapatmak = iptal (rehinler sunucuda iade edilir).
    if (this.mode === 'active' && this.state
      && this.scene.network && this.scene.network.sendTradeCancel) {
      this.scene.network.sendTradeCancel();
    }
    this.close();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scene.tradeOpen = false;
    if (this._escHandler) {
      window.removeEventListener('keydown', this._escHandler, true);
      this._escHandler = null;
    }
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    this.listObjects = [];
    this.state = null;
    this.incoming = null;
  }

  // --- Gövde ---------------------------------------------------------------
  _build() {
    const scene = this.scene;
    if (this.group) this.group.destroy(true);
    this.group = scene.add.group();
    this.listObjects = [];
    const cw = scene.cameras.main.width;
    const ch = scene.cameras.main.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const w = Math.min(PANEL_W, cw - 24);
    const h = Math.min(PANEL_H, ch - 24);
    const top = cy - h / 2;
    this._layout = { cx, cy, w, h, top };

    const add = (obj) => {
      this.group.add(obj);
      this.listObjects.push(obj);
      return obj;
    };

    add(scene.add.rectangle(cx, cy, cw, ch, 0x000000, 0.7)
      .setDepth(UI_DEPTH).setScrollFactor(0).setInteractive());
    add(scene.add.rectangle(cx, cy, w, h, 0x1c1f24)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0x8ab4f8));

    if (this.mode === 'incoming') {
      this._buildIncoming(add, cx, top, w, h);
      return;
    }
    this._buildActive(add, cx, top, w, h);
  }

  _buildIncoming(add, cx, top, w, h) {
    const scene = this.scene;
    const name = this.incoming ? this.incoming.fromName : 'Oyuncu';
    add(scene.add.text(cx, top + 60, 'TAKAS İSTEĞİ', {
      fontFamily: 'Monocraft', fontSize: '26px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    add(scene.add.text(cx, top + 120, `${name} seninle takas yapmak istiyor.`, {
      fontFamily: 'Monocraft', fontSize: '17px', color: '#e8e8e8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    add(scene.add.text(cx, top + 152, 'Kabul edersen takas tahtası açılır; eşyalar\niki taraf onaylayana kadar dokunulmaz kalır.', {
      fontFamily: 'Monocraft', fontSize: '13px', color: '#9fb0c0', align: 'center', lineSpacing: 4
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));

    this._button(add, cx - 110, top + 230, 180, 44, 'Kabul Et', 0x2f6b34, () => {
      const from = this.incoming ? this.incoming.from : null;
      this.close();
      if (from && this.scene.network) this.scene.network.sendTradeRespond(from, true);
    });
    this._button(add, cx + 110, top + 230, 180, 44, 'Reddet', 0x7a2e2e, () => {
      const from = this.incoming ? this.incoming.from : null;
      this.close();
      if (from && this.scene.network) this.scene.network.sendTradeRespond(from, false);
    });
  }

  _buildActive(add, cx, top, w, h) {
    const scene = this.scene;
    const other = this._otherSide();
    const meSide = this._mySide();
    add(scene.add.text(cx, top + 30, other ? `TAKAS — ${other.name}` : 'TAKAS', {
      fontFamily: 'Monocraft', fontSize: '24px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));

    const closeBtn = this._button(add, cx + w / 2 - 90, top + 30, 148, 30, 'İptal (ESC)', 0x7a2e2e,
      () => this._requestClose());
    void closeBtn;

    // Sol: envanter ızgarası
    const gridX = cx - w / 2 + 40;
    const gridTop = top + 96;
    add(scene.add.text(gridX + (GRID_COLS * (SLOT + 6) - 6) / 2, top + 68, 'Envanterin', {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#c8f7bf'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    const items = (scene.inventory ? scene.inventory.slots : [])
      .map((slot, index) => ({ slot, index }))
      .filter((entry) => entry.slot);
    items.slice(0, GRID_COLS * GRID_ROWS).forEach((entry, index) => {
      const col = index % GRID_COLS;
      const row = Math.floor(index / GRID_COLS);
      const x = gridX + col * (SLOT + 6) + SLOT / 2;
      const y = gridTop + row * (SLOT + 6) + SLOT / 2;
      this._inventoryCell(add, x, y, entry.slot);
    });
    if (!items.length) {
      add(scene.add.text(gridX + (GRID_COLS * (SLOT + 6) - 6) / 2, gridTop + 120, 'Envanterin boş.', {
        fontFamily: 'Monocraft', fontSize: '15px', color: '#9fbf9f'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    }

    // Sağ: teklif listeleri
    const listX = cx + 40;
    const listW = w / 2 - 80;
    add(scene.add.text(listX + listW / 2, top + 68, 'Teklifin', {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#ffd166'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    this._offerColumn(add, listX, top + 88, listW, meSide ? meSide.offers : [], true);
    const otherTop = top + 88 + OFFER_ROWS * (OFFER_ROW_H + 4) + 40;
    add(scene.add.text(listX + listW / 2, otherTop - 20, other ? `${other.name} teklifi` : 'Karşı taraf teklifi', {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#8ab4f8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    this._offerColumn(add, listX, otherTop, listW, other ? other.offers : [], false);

    // Alt: onay butonları (durum gelmese bile tıklanabilir)
    const bottomY = top + h - 44;
    this.acceptBg = scene.add.rectangle(cx - 120, bottomY, 200, 40, 0x2f6b34)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
    add(this.acceptBg);
    this.acceptLabel = scene.add.text(cx - 120, bottomY, '', {
      fontFamily: 'Monocraft', fontSize: '15px', fontStyle: 'bold', color: '#ffffff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    add(this.acceptLabel);
    this.acceptBg.on('pointerup', () => {
      const side = this._mySide();
      const accepted = Boolean(side && side.accepted);
      if (this.scene.network) this.scene.network.sendTradeAccept(!accepted);
    });
    attachPressFeedback(scene, this.acceptBg, { partners: [this.acceptLabel] });

    this._button(add, cx + 120, bottomY, 200, 40, 'Takası İptal Et', 0x7a2e2e,
      () => this._requestClose());

    this.messageText = scene.add.text(cx, top + h - 12, this._pendingMessage || '', {
      fontFamily: 'Monocraft', fontSize: '13px', color: this._pendingColor || '#c8f7bf'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    add(this.messageText);

    this._refreshBottom();
  }

  _offerColumn(add, x, y, width, offers, mine) {
    const scene = this.scene;
    const list = offers || [];
    if (!list.length) {
      add(scene.add.text(x + width / 2, y + 40, mine ? 'Eşyaya tıkla, buraya eklenir.' : 'Henüz eşya koymadı.', {
        fontFamily: 'Monocraft', fontSize: '14px', color: '#8a93a0'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    }
    list.slice(0, OFFER_ROWS).forEach((offer, index) => {
      const rowY = y + index * (OFFER_ROW_H + 4) + OFFER_ROW_H / 2;
      const row = add(scene.add.rectangle(x + width / 2, rowY, width, OFFER_ROW_H, mine ? 0x33301f : 0x1f2733)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setStrokeStyle(1, 0x4a4f58));
      const def = getObjectDef(offer.itemId) || {};
      const iconKey = def.textures && def.textures[0];
      if (iconKey && scene.textures.exists(iconKey)) {
        const icon = add(scene.add.image(x + 24, rowY, iconKey)
          .setDepth(UI_DEPTH + 3).setScrollFactor(0));
        const src = icon.getSourceImage ? icon.getSourceImage() : null;
        const iw = src ? src.width : icon.width;
        const ih = src ? src.height : icon.height;
        if (iw && ih) icon.setScale(Math.min(30 / iw, 30 / ih));
      }
      const label = `${itemLabel(offer.itemId)} x${offer.count}${durabilityNote(offer)}`;
      add(scene.add.text(x + 46, rowY, label, {
        fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#f0f0f0'
      }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
      if (mine) {
        row.setInteractive();
        row.on('pointerup', () => {
          if (this.scene.network) this.scene.network.sendTradeOfferRemove(index);
        });
        row.on('pointerover', () => row.setFillStyle(0x4d4726));
        row.on('pointerout', () => row.setFillStyle(0x33301f));
      }
    });
  }

  _inventoryCell(add, x, y, slot) {
    const scene = this.scene;
    const cell = add(scene.add.rectangle(x, y, SLOT, SLOT, 0x2a2d33)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setStrokeStyle(1, 0x4a4f58).setInteractive());
    const def = getObjectDef(slot.itemId) || {};
    const iconKey = def.textures && def.textures[0];
    if (iconKey && scene.textures.exists(iconKey)) {
      const icon = add(scene.add.image(x, y - 2, iconKey)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0));
      const src = icon.getSourceImage ? icon.getSourceImage() : null;
      const iw = src ? src.width : icon.width;
      const ih = src ? src.height : icon.height;
      if (iw && ih) icon.setScale(Math.min(34 / iw, 34 / ih));
    }
    add(scene.add.text(x + SLOT / 2 - 4, y + SLOT / 2 - 4, String(slot.count), {
      fontFamily: 'Monocraft', fontSize: '12px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(1, 1).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    cell.on('pointerdown', (pointer, localX, localY, event) => {
      const whole = !(event && event.shiftKey);
      const count = whole ? slot.count : 1;
      if (this.scene.network) this.scene.network.sendTradeOffer(slot.itemId, count);
    });
    cell.on('pointerover', () => cell.setStrokeStyle(2, 0xffd166));
    cell.on('pointerout', () => cell.setStrokeStyle(1, 0x4a4f58));
  }

  _button(add, x, y, width, height, label, color, onPress) {
    const scene = this.scene;
    const bg = add(scene.add.rectangle(x, y, width, height, color)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive());
    const text = add(scene.add.text(x, y, label, {
      fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#ffffff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    bg.on('pointerover', () => bg.setAlpha(0.85));
    bg.on('pointerout', () => bg.setAlpha(1));
    bg.on('pointerup', onPress);
    attachPressFeedback(scene, bg, { partners: [text] });
    return bg;
  }

  // --- Durum ---------------------------------------------------------------
  _mySide() {
    if (!this.state) return null;
    return this.state.a.id === this.me ? this.state.a : this.state.b;
  }

  _otherSide() {
    if (!this.state) return null;
    return this.state.a.id === this.me ? this.state.b : this.state.a;
  }

  setMessage(text, color = '#c8f7bf') {
    this._pendingMessage = text || '';
    this._pendingColor = color;
    if (this.messageText) this.messageText.setText(this._pendingMessage).setColor(color);
  }

  // Sunucu durumu her değiştiğinde panel yeniden çizilir (tek doğruluk
  // kaynağı sunucudur); bu yüzden burada state tutulmaz, sadece render yenilenir.
  refresh() {
    if (!this.isOpen) return;
    this._build();
  }

  // Onay satırı/düğmesi tek yerden tazelenir; _buildActive bunu çağırır.
  _refreshBottom() {
    const meSide = this._mySide();
    const other = this._otherSide();
    if (this.acceptLabel) {
      const text = meSide && meSide.accepted
        ? 'Kabul Edildi ✓'
        : (other && other.accepted ? 'Kabul Et (bekleniyor)' : 'Kabul Et');
      this.acceptLabel.setText(text);
    }
    if (this.acceptBg && meSide) {
      this.acceptBg.setFillStyle(meSide.accepted ? 0x1f4d24 : 0x2f6b34);
    }
  }

  setNotice(data) {
    if (!data) return;
    if (data.error) this.setMessage(data.error, '#ff8f8f');
    else if (data.info) this.setMessage(data.info, '#c8f7bf');
  }
}
