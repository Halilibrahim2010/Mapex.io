// Dükkan paneli: altınla eşya satın alma ve envanterdeki eşyaları altına
// satma. Ürün listesi, fiyatlar ve satış değerleri shared/economy.json (shop)'dan
// gelir; tüm işlemler sunucuda doğrulanır.
import { UI_DEPTH } from './uiDepth.js';
import { attachPressFeedback } from './ButtonFeedback.js';
import { getShopDefs, getShopSellDefs, getObjectDef } from '../core/ObjectDefs.js';

const PANEL_W = 800;
const PANEL_H = 600;
const CARD_W = 360;
const CARD_H = 58;
const COL_GAP = 16;
const ROW_STEP = 66;
const ROWS = 7;
const ICON_MAX = 32;

export class ShopPanel {
  constructor(scene) {
    this.scene = scene;
    this.isOpen = false;
    this.mode = 'buy';
    this.group = null;
    this.listObjects = [];
    this.tabButtons = {};
    this.goldText = null;
    this.messageText = null;
    this.onClose = null;
    this._escHandler = null;
    this._layout = null;
    this.page = 0;
    this.nav = null;
    this._onWheel = null;
  }

  show() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.mode = 'buy';
    this.page = 0;
    this.scene.shopOpen = true;
    this._build();
    this.refresh();
    this._escHandler = (event) => {
      if (!this.isOpen) return;
      if (event && event.keyCode === 27) {
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        this.close();
      }
    };
    window.addEventListener('keydown', this._escHandler, true);
    // Fare tekerleği dükkan listesini sayfa sayfa kaydırır.
    this._onWheel = (pointer, gameObjects, deltaX, deltaY) => {
      if (!this.isOpen || !(Number(deltaY) !== 0)) return;
      const layout = this._layout;
      if (!layout) return;
      if (pointer && pointer.x !== undefined) {
        const left = layout.cx - layout.w / 2;
        const right = layout.cx + layout.w / 2;
        const top = layout.cy - layout.h / 2;
        const bottom = layout.cy + layout.h / 2;
        if (pointer.x < left || pointer.x > right || pointer.y < top || pointer.y > bottom) return;
      }
      this.setPage(this.page + (deltaY > 0 ? 1 : -1));
    };
    if (this.scene.input && typeof this.scene.input.on === 'function') {
      this.scene.input.on('wheel', this._onWheel);
    }
  }

  _build() {
    const scene = this.scene;
    const cw = scene.cameras.main.width;
    const ch = scene.cameras.main.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const w = Math.min(PANEL_W, cw - 40);
    const h = Math.min(PANEL_H, ch - 40);
    const top = cy - h / 2;
    const group = scene.add.group();
    this.group = group;
    this._layout = { cx, cy, w, h, top };

    group.add(scene.add.rectangle(cx, cy, cw, ch, 0x000000, 0.7)
      .setDepth(UI_DEPTH).setScrollFactor(0).setInteractive());
    group.add(scene.add.rectangle(cx, cy, w, h, 0x1c1f24)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0xffd166));
    group.add(scene.add.text(cx, top + 32, 'DÜKKAN', {
      fontFamily: 'Monocraft', fontSize: '26px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));

    this.goldText = scene.add.text(cx - w / 2 + 28, top + 62, '', {
      fontFamily: 'Monocraft', fontSize: '17px', fontStyle: 'bold', color: '#ffd166'
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0);
    group.add(this.goldText);

    // Sekmeler: Satın Al / Sat
    const makeTab = (key, label, offsetX) => {
      const bg = scene.add.rectangle(cx + offsetX, top + 64, 118, 30, 0x2a2d33)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
      const txt = scene.add.text(cx + offsetX, top + 64, label, {
        fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#e8e8e8'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      group.add(bg);
      group.add(txt);
      bg.on('pointerup', () => this.setMode(key));
      attachPressFeedback(scene, bg, { partners: [txt] });
      this.tabButtons[key] = { bg, txt };
    };
    makeTab('buy', 'Satın Al', -68);
    makeTab('sell', 'Sat', 68);

    const closeBtn = scene.add.rectangle(cx + w / 2 - 78, top + 32, 128, 32, 0x333333)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
    group.add(closeBtn);
    const closeTxt = scene.add.text(cx + w / 2 - 78, top + 32, 'Kapat (ESC)', {
      fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#ffffff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    group.add(closeTxt);
    closeBtn.on('pointerover', () => closeBtn.setFillStyle(0x4cd964));
    closeBtn.on('pointerout', () => closeBtn.setFillStyle(0x333333));
    closeBtn.on('pointerup', () => this.close());
    attachPressFeedback(scene, closeBtn, { partners: [closeTxt] });

    this.messageText = scene.add.text(cx, top + h - 22, '', {
      fontFamily: 'Monocraft', fontSize: '15px', fontStyle: 'bold', color: '#c8f7bf'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    group.add(this.messageText);

    // Sayfalama: 14 kart/sayfa; ok düğmeleri ve fare tekerleği ile gezilir.
    const navY = top + h - 52;
    const prev = scene.add.rectangle(cx - 78, navY, 34, 28, 0x2a2d33)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
    const prevTxt = scene.add.text(cx - 78, navY, '‹', {
      fontFamily: 'Monocraft', fontSize: '20px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    const pageTxt = scene.add.text(cx, navY, '1 / 1', {
      fontFamily: 'Monocraft', fontSize: '14px', color: '#c8c8c8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    const next = scene.add.rectangle(cx + 78, navY, 34, 28, 0x2a2d33)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
    const nextTxt = scene.add.text(cx + 78, navY, '›', {
      fontFamily: 'Monocraft', fontSize: '20px', fontStyle: 'bold', color: '#ffe9a8'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    group.add(prev);
    group.add(prevTxt);
    group.add(pageTxt);
    group.add(next);
    group.add(nextTxt);
    prev.on('pointerup', () => this.setPage(this.page - 1));
    next.on('pointerup', () => this.setPage(this.page + 1));
    prev.on('pointerover', () => prev.setFillStyle(0x4a4f58));
    prev.on('pointerout', () => prev.setFillStyle(0x2a2d33));
    next.on('pointerover', () => next.setFillStyle(0x4a4f58));
    next.on('pointerout', () => next.setFillStyle(0x2a2d33));
    this.nav = { prev, prevTxt, next, nextTxt, pageTxt };

    this._renderList();
  }

  setMode(mode) {
    if (!this.isOpen) return;
    const next = mode === 'sell' ? 'sell' : 'buy';
    if (next === this.mode) return;
    this.mode = next;
    this.page = 0;
    this.setMessage('', '#c8f7bf');
    this._renderList();
  }

  // Sayfayı değiştirir ve listeyi yeniden çizer.
  setPage(page) {
    const next = Math.max(0, Math.floor(Number(page) || 0));
    if (next === this.page) return;
    this.page = next;
    this._renderList();
  }

  _updateNav(totalPages) {
    const nav = this.nav;
    if (!nav) return;
    const pages = Math.max(1, totalPages);
    if (nav.pageTxt) nav.pageTxt.setText(`${this.page + 1} / ${pages}`);
    const canPrev = this.page > 0;
    const canNext = this.page < pages - 1;
    if (nav.prevTxt) nav.prevTxt.setColor(canPrev ? '#ffe9a8' : '#5c5c5c');
    if (nav.nextTxt) nav.nextTxt.setColor(canNext ? '#ffe9a8' : '#5c5c5c');
    if (nav.prev) nav.prev.setAlpha(canPrev ? 1 : 0.45);
    if (nav.next) nav.next.setAlpha(canNext ? 1 : 0.45);
  }

  _clearList() {
    for (const obj of this.listObjects) {
      if (obj && obj.destroy) obj.destroy();
    }
    this.listObjects = [];
  }

  _card(x, y, def, title, subtitle, buttonLabel, buttonColor, onPress, options = {}) {
    const scene = this.scene;
    const group = this.group;
    const add = (obj) => {
      group.add(obj);
      this.listObjects.push(obj);
      return obj;
    };
    const card = add(scene.add.rectangle(x, y, CARD_W, CARD_H, 0x2a2d33)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setStrokeStyle(1, 0x4a4f58));

    const iconKey = def && def.textures && def.textures[0];
    if (iconKey && scene.textures.exists(iconKey)) {
      const icon = add(scene.add.image(x - CARD_W / 2 + 28, y, iconKey)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0));
      const src = icon.getSourceImage ? icon.getSourceImage() : null;
      const iw = src ? src.width : icon.width;
      const ih = src ? src.height : icon.height;
      if (iw && ih) icon.setScale(Math.min(ICON_MAX / iw, ICON_MAX / ih));
    }

    add(scene.add.text(x - CARD_W / 2 + 54, y - 11, title, {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#f0f0f0'
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    add(scene.add.text(x - CARD_W / 2 + 54, y + 11, subtitle, {
      fontFamily: 'Monocraft', fontSize: '14px', color: options.disabled ? '#c58b6a' : '#ffd166'
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));

    // İkincil düğme (ör. "Tümü" satışı) varsa ana düğme biraz sola kayar.
    const mainX = x + CARD_W / 2 - (options.extraLabel ? 44 : 44);
    if (options.extraLabel) {
      const ex = x + CARD_W / 2 - 112;
      const extraBtn = add(scene.add.rectangle(ex, y, 58, 32, 0x6b5320)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive());
      const extraTxt = add(scene.add.text(ex, y, options.extraLabel, {
        fontFamily: 'Monocraft', fontSize: '12px', fontStyle: 'bold', color: '#ffe9a8'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      extraBtn.on('pointerover', () => extraBtn.setFillStyle(0x8a6a2b));
      extraBtn.on('pointerout', () => extraBtn.setFillStyle(0x6b5320));
      extraBtn.on('pointerup', () => { if (typeof options.onExtra === 'function') options.onExtra(); });
      attachPressFeedback(scene, extraBtn, { partners: [extraTxt] });
    }

    const buyBtn = add(scene.add.rectangle(mainX, y, 66, 34, buttonColor)
      .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive());
    const buyTxt = add(scene.add.text(mainX, y, buttonLabel, {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#ffffff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0));
    if (options.disabled) {
      buyTxt.setColor('#9a9a9a');
      buyBtn.on('pointerup', () => {
        if (typeof options.onDisabled === 'function') options.onDisabled();
      });
    } else {
      buyBtn.on('pointerover', () => buyBtn.setFillStyle(0x536f35));
      buyBtn.on('pointerout', () => buyBtn.setFillStyle(buttonColor));
      buyBtn.on('pointerup', onPress);
      attachPressFeedback(scene, buyBtn, { partners: [buyTxt] });
    }
    return card;
  }

  _gold() {
    const session = this.scene.session;
    const economy = session
      ? (session.economy || (typeof session.snapshot === 'function' ? session.snapshot() : {}) || {})
      : {};
    return Number(economy.gold || 0);
  }

  _renderList() {
    if (!this.isOpen || !this.group || !this._layout) return;
    this._clearList();
    const { cx, top } = this._layout;
    const startX = cx - (CARD_W * 2 + COL_GAP) / 2 + CARD_W / 2;
    const startY = top + 96 + CARD_H / 2;

    // Sekme görünümü
    for (const [key, tab] of Object.entries(this.tabButtons)) {
      const active = key === this.mode;
      if (tab && tab.bg) tab.bg.setFillStyle(active ? 0x6b5320 : 0x2a2d33);
      if (tab && tab.txt) tab.txt.setColor(active ? '#ffe9a8' : '#c8c8c8');
    }

    const perPage = ROWS * 2;
    if (this.mode === 'buy') {
      const entries = getShopDefs();
      const gold = this._gold();
      const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
      this.page = Math.max(0, Math.min(totalPages - 1, this.page));
      this._updateNav(totalPages);
      entries.slice(this.page * perPage, (this.page + 1) * perPage).forEach((entry, index) => {
        const col = index % 2;
        const row = Math.floor(index / 2);
        const x = startX + col * (CARD_W + COL_GAP);
        const y = startY + row * ROW_STEP;
        const def = getObjectDef(entry.itemId) || {};
        const count = Math.max(1, Math.floor(Number(entry.count) || 1));
        const price = Number(entry.price) || 0;
        const label = `${def.name || entry.itemId}${count > 1 ? ' x' + count : ''}`;
        const poor = price > gold;
        this._card(x, y, def, label, poor ? `${price} altın (yetersiz)` : `${price} altın`,
          'Al', poor ? 0x3a3d42 : 0x435d2d, () => {
            if (!this.isOpen || !this.scene.network || !this.scene.network.sendShopBuy) return;
            this.setMessage('Satın alınıyor...', '#9fbf9f');
            this.scene.network.sendShopBuy(entry.id);
          }, poor ? {
            disabled: true,
            onDisabled: () => this.setMessage('Yetersiz altın.', '#ff8a8a')
          } : {});
      });
      return;
    }

    // Satış sekmesi: envanterde bulunan satılabilir eşyalar listelenir.
    const sellDefs = getShopSellDefs();
    const inventory = this.scene.inventory;
    const owned = [];
    for (const entry of sellDefs) {
      const count = inventory && typeof inventory.count === 'function'
        ? inventory.count(entry.itemId)
        : 0;
      if (count > 0) owned.push({ ...entry, owned: count });
    }
    if (!owned.length) {
      this.page = 0;
      this._updateNav(1);
      const empty = this.scene.add.text(cx, startY + 100, 'Satılacak eşyan yok.', {
        fontFamily: 'Monocraft', fontSize: '17px', color: '#9fbf9f'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      this.group.add(empty);
      this.listObjects.push(empty);
      return;
    }
    const totalPages = Math.max(1, Math.ceil(owned.length / perPage));
    this.page = Math.max(0, Math.min(totalPages - 1, this.page));
    this._updateNav(totalPages);
    owned.slice(this.page * perPage, (this.page + 1) * perPage).forEach((entry, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const x = startX + col * (CARD_W + COL_GAP);
      const y = startY + row * ROW_STEP;
      const def = getObjectDef(entry.itemId) || {};
      const label = `${def.name || entry.itemId} x${entry.owned}`;
      const options = entry.owned > 1 ? {
        extraLabel: 'Tümü',
        onExtra: () => {
          if (!this.isOpen || !this.scene.network || !this.scene.network.sendShopSell) return;
          const total = Math.min(99, Number(entry.owned) || 1);
          this.setMessage(`Satılıyor (x${total})...`, '#9fbf9f');
          this.scene.network.sendShopSell(entry.itemId, total);
        }
      } : {};
      this._card(x, y, def, label, `+${entry.price} altın`, 'Sat', 0x5a3d2c, () => {
        if (!this.isOpen || !this.scene.network || !this.scene.network.sendShopSell) return;
        this.setMessage('Satılıyor...', '#9fbf9f');
        this.scene.network.sendShopSell(entry.itemId, 1);
      }, options);
    });
  }

  refresh() {
    if (!this.isOpen || !this.goldText) return;
    this.goldText.setText(`Altın: ${this._gold()}`);
  }

  // Envanter değişince (satış/alış sonrası) satış listesi tazelenir.
  onInventoryChange() {
    if (!this.isOpen) return;
    if (this.mode === 'sell') this._renderList();
    this.refresh();
  }

  setMessage(text, color) {
    if (!this.messageText) return;
    this.messageText.setText(text || '');
    if (color) this.messageText.setColor(color);
  }

  handleResult(data) {
    if (!this.isOpen || !data) return;
    if (data.ok) {
      const name = data.name || data.itemId || 'Eşya';
      const count = Number(data.count) > 1 ? ` x${data.count}` : '';
      if (data.action === 'sell') {
        const earned = Number(data.goldEarned) || 0;
        this.setMessage(`${name} x${Number(data.count) || 1} satıldı (+${earned} altın)`, '#ffd166');
      } else {
        this.setMessage(`${name}${count} satın alındı!`, '#9be36b');
      }
      if (this.scene.sfx && this.scene.sfx.pickup) this.scene.sfx.pickup();
      if (data.economy && this.scene.session && typeof this.scene.session.applyState === 'function') {
        this.scene.session.applyState({ economy: data.economy });
      }
      if (this.scene.applySessionState && this.scene.session) {
        const economy = this.scene.session.economy
          || (typeof this.scene.session.snapshot === 'function' ? this.scene.session.snapshot() : {});
        this.scene.applySessionState({ economy });
      }
      // Satış sonrası liste kısalır; alış sonrası altın azalır (yetersiz düğmeler).
      this._renderList();
    } else {
      this.setMessage(data.error || 'İşlem yapılamadı.', '#ff8a8a');
    }
    this.refresh();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scene.shopOpen = false;
    this.scene.escConsumedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.listObjects = [];
    if (this.group) this.group.destroy(true);
    this.group = null;
    this.goldText = null;
    this.messageText = null;
    this.tabButtons = {};
    this._layout = null;
    this.nav = null;
    if (this._onWheel && this.scene.input && typeof this.scene.input.off === 'function') {
      this.scene.input.off('wheel', this._onWheel);
    }
    this._onWheel = null;
    if (this._escHandler) {
      window.removeEventListener('keydown', this._escHandler, true);
      this._escHandler = null;
    }
    if (typeof this.onClose === 'function') {
      const cb = this.onClose;
      this.onClose = null;
      cb();
    }
  }
}
