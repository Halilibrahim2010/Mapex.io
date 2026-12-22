// "Nasıl Oynanır?" paneli: duraklatma menüsünden açılır, içerik
// shared/gameplay.json (help) dosyasından gelir. Oyunu durdurur, ESC kapatır.
// İçerik tek sayfaya sığmazsa otomatik sayfalara bölünür; fare tekerleği ve
// ok düğmeleriyle tüm ipuçları okunabilir.
import { UI_DEPTH } from './uiDepth.js';
import { attachPressFeedback } from './ButtonFeedback.js';
import { getHelpDefs } from '../core/ObjectDefs.js';

const PANEL_W = 840;
const PANEL_H = 520;

export class HelpPanel {
  constructor(scene) {
    this.scene = scene;
    this.isOpen = false;
    this.group = null;
    this._escHandler = null;
    this._onWheel = null;
    this.page = 0;
    this.pages = 1;
    this.nav = null;
  }

  show() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.scene.helpOpen = true;
    this.page = 0;
    this._render();
    this._onWheel = (pointer, gameObjects, deltaX, deltaY) => {
      if (!this.isOpen || !(Number(deltaY) !== 0)) return;
      const cam = this.scene.cameras.main;
      const cx = cam.width / 2;
      const cy = cam.height / 2;
      if (pointer && pointer.x !== undefined) {
        const halfW = Math.min(PANEL_W, cam.width - 40) / 2;
        const halfH = Math.min(Math.max(240, cam.height - 40), PANEL_H) / 2;
        if (pointer.x < cx - halfW || pointer.x > cx + halfW
          || pointer.y < cy - halfH || pointer.y > cy + halfH) return;
      }
      this.setPage(this.page + (deltaY > 0 ? 1 : -1));
    };
    if (this.scene.input && typeof this.scene.input.on === 'function') {
      this.scene.input.on('wheel', this._onWheel);
    }
    this._escHandler = (event) => {
      if (!this.isOpen) return;
      if (event && event.keyCode === 27) {
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        this.close();
      }
    };
    window.addEventListener('keydown', this._escHandler, true);
  }

  setPage(page) {
    if (!this.isOpen) return;
    const next = Math.max(0, Math.min(this.pages - 1, Math.floor(Number(page) || 0)));
    if (next === this.page) return;
    this.page = next;
    this._render();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scene.helpOpen = false;
    this.scene.escConsumedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._onWheel && this.scene.input && typeof this.scene.input.off === 'function') {
      this.scene.input.off('wheel', this._onWheel);
    }
    this._onWheel = null;
    this.nav = null;
    if (this.group) this.group.destroy(true);
    this.group = null;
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

  _itemHeight(item) {
    if (!item) return 0;
    if (item.type === 'heading') return (item.obj.height || 22) + 5;
    if (item.type === 'line') return (item.obj.height || 20) + 5;
    if (item.type === 'gap') return 8;
    return 0;
  }

  // İçeriği mevcut sayfaya göre çizer: sığmayan bölümler sonraki sayfaya geçer
  // ve başlıklar sayfa sonunda tek başına kalmaz.
  _render() {
    const scene = this.scene;
    const cw = scene.cameras.main.width;
    const ch = scene.cameras.main.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const w = Math.min(PANEL_W, cw - 40);
    const maxH = Math.max(240, ch - 40);
    const defs = getHelpDefs() || {};
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    const group = scene.add.group();
    this.group = group;
    this.nav = null;

    const title = scene.add.text(0, 0, defs.title || 'NASIL OYNANIR', {
      fontFamily: 'Monocraft', fontSize: '28px', fontStyle: 'bold', color: '#c8f7bf'
    }).setOrigin(0.5, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0);
    group.add(title);

    const content = [];
    for (const section of defs.sections || []) {
      if (!section) continue;
      const heading = scene.add.text(0, 0, section.heading || '', {
        fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: '#4cd964'
      }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0);
      group.add(heading);
      content.push({ obj: heading, type: 'heading' });
      for (const line of section.lines || []) {
        const row = scene.add.text(0, 0, `• ${line}`, {
          fontFamily: 'Monocraft', fontSize: '14px', color: '#e8e8e8',
          wordWrap: { width: w - 96, useAdvancedWrap: true }
        }).setOrigin(0, 0).setDepth(UI_DEPTH + 2).setScrollFactor(0);
        group.add(row);
        content.push({ obj: row, type: 'line' });
      }
      content.push({ type: 'gap' });
    }

    const titleH = title.height || 34;
    let contentH = titleH + 18;
    for (const item of content) contentH += this._itemHeight(item);
    const buttonArea = 60;
    const h = Math.min(maxH, Math.max(280, contentH + buttonArea + 28));
    const top = cy - h / 2;
    const contentTop = top + 62;
    const contentBottom = top + h - 88;
    const availableH = Math.max(40, contentBottom - contentTop);

    group.add(scene.add.rectangle(cx, cy, cw, ch, 0x000000, 0.72)
      .setDepth(UI_DEPTH).setScrollFactor(0).setInteractive());
    group.add(scene.add.rectangle(cx, cy, w, h, 0x1c241c)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0x4cd964));

    title.setPosition(cx, top + 34);

    // İçeriği sayfalara böl: başlık + ilk satırı sığmıyorsa başlık sonraki
    // sayfaya taşınır; sayfa sonundaki boşluklar kırpılır.
    const pagesItems = [];
    let idx = 0;
    while (idx < content.length) {
      const pageItems = [];
      let used = 0;
      while (idx < content.length) {
        const item = content[idx];
        if (item.type === 'gap' && !pageItems.length) {
          idx++;
          continue;
        }
        const height = this._itemHeight(item);
        if (pageItems.length && used + height > availableH) break;
        if (item.type === 'heading' && pageItems.length) {
          let next = null;
          for (let j = idx + 1; j < content.length; j++) {
            if (content[j].type === 'line' || content[j].type === 'heading') {
              next = content[j];
              break;
            }
          }
          const need = height + (next ? this._itemHeight(next) : 0);
          if (used + need > availableH) break;
        }
        pageItems.push(item);
        used += height;
        idx++;
      }
      while (pageItems.length && pageItems[pageItems.length - 1].type === 'gap') pageItems.pop();
      pagesItems.push(pageItems);
      if (idx < content.length && content[idx].type === 'gap') idx++;
    }
    if (!pagesItems.length) pagesItems.push([]);
    this.pages = Math.max(1, pagesItems.length);
    this.page = Math.max(0, Math.min(this.pages - 1, this.page));

    // Tüm içerik nesnelerini gizle; yalnız geçerli sayfayı yerleştir.
    for (const item of content) {
      if (item.obj && typeof item.obj.setVisible === 'function') item.obj.setVisible(false);
    }
    let y = contentTop;
    for (const item of pagesItems[this.page]) {
      if (item.obj) item.obj.setVisible(true);
      if (item.type === 'heading') {
        item.obj.setPosition(cx - w / 2 + 36, y + (item.obj.height || 22) / 2);
        y += (item.obj.height || 22) + 5;
      } else if (item.type === 'line') {
        item.obj.setPosition(cx - w / 2 + 48, y);
        y += (item.obj.height || 20) + 5;
      } else if (item.type === 'gap') {
        y += 8;
      }
    }

    // Sayfa birden fazlaysa alt kısımda ok düğmeleri ve sayfa göstergesi.
    if (this.pages > 1) {
      const navY = top + h - 72;
      const prev = scene.add.rectangle(cx - 90, navY, 34, 26, 0x2a3b2a)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
      const prevTxt = scene.add.text(cx - 90, navY, '‹', {
        fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#c8f7bf'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      const pageTxt = scene.add.text(cx, navY, `${this.page + 1} / ${this.pages}`, {
        fontFamily: 'Monocraft', fontSize: '13px', color: '#a8c9a8'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      const next = scene.add.rectangle(cx + 90, navY, 34, 26, 0x2a3b2a)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
      const nextTxt = scene.add.text(cx + 90, navY, '›', {
        fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#c8f7bf'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      const canPrev = this.page > 0;
      const canNext = this.page < this.pages - 1;
      prevTxt.setColor(canPrev ? '#c8f7bf' : '#4f604f');
      nextTxt.setColor(canNext ? '#c8f7bf' : '#4f604f');
      prev.setAlpha(canPrev ? 1 : 0.45);
      next.setAlpha(canNext ? 1 : 0.45);
      prev.on('pointerup', () => this.setPage(this.page - 1));
      next.on('pointerup', () => this.setPage(this.page + 1));
      group.add(prev);
      group.add(prevTxt);
      group.add(pageTxt);
      group.add(next);
      group.add(nextTxt);
      this.nav = { prev, prevTxt, next, nextTxt, pageTxt };
    }

    const btn = scene.add.rectangle(cx, top + h - 36, 170, 38, 0x333333)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
    group.add(btn);
    const btnTxt = scene.add.text(cx, top + h - 36, 'Kapat (ESC)', {
      fontFamily: 'Monocraft', fontSize: '18px', fontStyle: 'bold', color: '#ffffff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
    group.add(btnTxt);
    btn.on('pointerover', () => btn.setFillStyle(0x4cd964));
    btn.on('pointerout', () => btn.setFillStyle(0x333333));
    btn.on('pointerup', () => this.close());
    attachPressFeedback(scene, btn, { partners: [btnTxt] });
  }
}
