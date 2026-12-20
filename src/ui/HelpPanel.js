// "Nasıl Oynanır?" paneli: duraklatma menüsünden açılır, içerik
// shared/gameplay.json (help) dosyasından gelir. Oyunu durdurur, ESC kapatır.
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
  }

  show() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.scene.helpOpen = true;
    const scene = this.scene;
    const cw = scene.cameras.main.width;
    const ch = scene.cameras.main.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const w = Math.min(PANEL_W, cw - 40);
    const maxH = Math.max(240, ch - 40);
    const defs = getHelpDefs() || {};
    const group = scene.add.group();
    this.group = group;

    const content = [];
    const title = scene.add.text(0, 0, defs.title || 'NASIL OYNANIR', {
      fontFamily: 'Monocraft', fontSize: '28px', fontStyle: 'bold', color: '#c8f7bf'
    }).setOrigin(0.5, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0);
    group.add(title);
    content.push({ obj: title, type: 'title' });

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

    // İçerik yüksekliğini gerçek metin yüksekliklerinden hesapla.
    const titleH = title.height || 34;
    let contentH = titleH + 18;
    for (const item of content) {
      if (item.type === 'heading') contentH += (item.obj.height || 22) + 5;
      else if (item.type === 'line') contentH += (item.obj.height || 20) + 5;
      else if (item.type === 'gap') contentH += 8;
    }
    const buttonArea = 60;
    const h = Math.min(maxH, Math.max(280, contentH + buttonArea + 28));
    const top = cy - h / 2;

    group.add(scene.add.rectangle(cx, cy, cw, ch, 0x000000, 0.72)
      .setDepth(UI_DEPTH).setScrollFactor(0).setInteractive());
    group.add(scene.add.rectangle(cx, cy, w, h, 0x1c241c)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0x4cd964));

    title.setPosition(cx, top + 34);
    let y = top + 62;
    for (const item of content) {
      if (item.type === 'title') continue;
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

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scene.helpOpen = false;
    this.scene.escConsumedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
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
}
