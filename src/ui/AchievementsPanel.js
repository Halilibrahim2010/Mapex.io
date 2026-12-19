// Başarımlar paneli: shared/economy.json (achievements)'daki tüm başarımları listeler,
// açılanları altın rozetiyle işaretler. Açma/kapama sahne tarafından yönetilir;
// panel yalnızca çizim yapar ve durum bilgisini okur.
import { getAchievementsDefs } from '../core/ObjectDefs.js';
import { UI_DEPTH } from './uiDepth.js';

const PANEL_W = 660;
const PANEL_H = 560;
const ROW_H = 62;
const ROW_GAP = 8;
const PADDING = 22;

export class AchievementsPanel {
  constructor(scene) {
    this.scene = scene;
    this.open = false;
    this.group = null;
    this.unlocked = new Set();
  }

  get isOpen() { return this.open; }

  setUnlocked(ids) {
    this.unlocked = new Set(Array.isArray(ids) ? ids : []);
    if (this.open) this._rebuild();
  }

  toggle() {
    if (this.open) this.close();
    else this.show();
  }

  show() {
    if (this.open) return;
    this.open = true;
    this._build();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
  }

  _rebuild() {
    if (!this.open) return;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    this._build();
  }

  _build() {
    const scene = this.scene;
    const cam = scene.cameras.main;
    const cw = cam.width;
    const ch = cam.height;
    const group = scene.add.group();
    this.group = group;
    const defs = getAchievementsDefs();
    const unlockedCount = defs.filter((def) => this.unlocked.has(def.id)).length;

    group.add(scene.add.rectangle(cw / 2, ch / 2, cw, ch, 0x000000, 0.62)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive());
    group.add(scene.add.rectangle(cw / 2, ch / 2, PANEL_W, PANEL_H, 0x1b1626, 0.98)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0xd8a8ff));
    group.add(scene.add.text(cw / 2, ch / 2 - PANEL_H / 2 + 28, `BAŞARIMLAR  ${unlockedCount}/${defs.length}`, {
      fontFamily: 'Monocraft', fontSize: '24px', fontStyle: 'bold', color: '#f0dcff',
      stroke: '#000000', strokeThickness: 3
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    group.add(scene.add.text(cw / 2, ch / 2 + PANEL_H / 2 - 20, 'K veya ESC ile kapat', {
      fontFamily: 'Monocraft', fontSize: '13px', color: '#b9a8c9'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));

    const left = cw / 2 - PANEL_W / 2 + PADDING;
    const rowW = PANEL_W - PADDING * 2;
    let y = ch / 2 - PANEL_H / 2 + 60;
    const maxY = ch / 2 + PANEL_H / 2 - 46;

    if (!defs.length) {
      group.add(scene.add.text(cw / 2, ch / 2, 'Başarım tanımı yok.', {
        fontFamily: 'Monocraft', fontSize: '16px', color: '#c1c19d'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
      return;
    }

    for (const def of defs) {
      if (y + ROW_H > maxY) break;
      const unlocked = this.unlocked.has(def.id);
      const fill = unlocked ? 0x2a1740 : 0x141019;
      const stroke = unlocked ? 0xd8a8ff : 0x3d334a;
      group.add(scene.add.rectangle(left + rowW / 2, y + ROW_H / 2, rowW, ROW_H, fill, 0.96)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0).setStrokeStyle(1, stroke, unlocked ? 0.95 : 0.6));
      group.add(scene.add.text(left + 14, y + 14, unlocked ? '✓' : '•', {
        fontFamily: 'Monocraft', fontSize: '20px', fontStyle: 'bold',
        color: unlocked ? '#8dff9f' : '#6f6280'
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      group.add(scene.add.text(left + 44, y + 8, def.name || def.id, {
        fontFamily: 'Monocraft', fontSize: '17px', fontStyle: 'bold',
        color: unlocked ? '#f0dcff' : '#a99cbb'
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      group.add(scene.add.text(left + 44, y + 30, def.desc || '', {
        fontFamily: 'Monocraft', fontSize: '12px',
        color: unlocked ? '#e8defa' : '#8a7f99',
        wordWrap: { width: rowW - 150 }
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      group.add(scene.add.text(left + rowW - 14, y + ROW_H / 2, `+${Number(def.gold) || 0} altın`, {
        fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold',
        color: unlocked ? '#ffe08a' : '#7c6b52'
      }).setOrigin(1, 0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      y += ROW_H + ROW_GAP;
    }
  }
}
