// Başarımlar paneli: shared/economy.json (achievements)'daki tüm başarımları listeler,
// açılanları altın rozetiyle işaretler. Açma/kapama sahne tarafından yönetilir;
// panel yalnızca çizim yapar ve durum bilgisini okur.
import { getAchievementsDefs } from '../core/ObjectDefs.js';
import { UI_DEPTH } from './uiDepth.js';

const PANEL_W = 660;
const PANEL_H = 560;
const ROW_H = 62;
const ROW_GAP = 8;
const ROWS_PER_PAGE = 6;
const PADDING = 22;

export class AchievementsPanel {
  constructor(scene) {
    this.scene = scene;
    this.open = false;
    this.group = null;
    this.unlocked = new Set();
    this.progress = new Map();
    this._progressKey = '';
    this.page = 0;
    this.nav = null;
    this._onWheel = null;
  }

  get isOpen() { return this.open; }

  setUnlocked(ids) {
    this.unlocked = new Set(Array.isArray(ids) ? ids : []);
    if (this.open) this._rebuild();
  }

  // Sunucudan/çevrimdışı motordan gelen ilerleme sayaçları:
  // [{ id, current, target, done }]. Değişmediyse gereksiz yeniden çizim yok.
  setProgress(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const next = new Map();
    for (const entry of list) {
      if (!entry || !entry.id) continue;
      const target = Math.max(0, Number(entry.target) || 0);
      const current = Math.max(0, Math.min(target || Infinity, Number(entry.current) || 0));
      next.set(entry.id, { current, target, done: Boolean(entry.done) });
    }
    const key = Array.from(next.entries())
      .map(([id, p]) => `${id}:${p.current}/${p.target}:${p.done ? 1 : 0}`)
      .join('|');
    if (key === this._progressKey) return;
    this._progressKey = key;
    this.progress = next;
    if (this.open) this._rebuild();
  }

  toggle() {
    if (this.open) this.close();
    else this.show();
  }

  show() {
    if (this.open) return;
    this.open = true;
    this.page = 0;
    this._build();
    // Fare tekerleği başarımları sayfa sayfa kaydırır.
    this._onWheel = (pointer, gameObjects, deltaX, deltaY) => {
      if (!this.open || !(Number(deltaY) !== 0)) return;
      const cam = this.scene.cameras.main;
      const cx = cam.width / 2;
      const cy = cam.height / 2;
      if (pointer && pointer.x !== undefined) {
        if (pointer.x < cx - PANEL_W / 2 || pointer.x > cx + PANEL_W / 2
          || pointer.y < cy - PANEL_H / 2 || pointer.y > cy + PANEL_H / 2) return;
      }
      this.setPage(this.page + (deltaY > 0 ? 1 : -1));
    };
    if (this.scene.input && typeof this.scene.input.on === 'function') {
      this.scene.input.on('wheel', this._onWheel);
    }
  }

  close() {
    if (!this.open) return;
    this.open = false;
    if (this._onWheel && this.scene.input && typeof this.scene.input.off === 'function') {
      this.scene.input.off('wheel', this._onWheel);
    }
    this._onWheel = null;
    this.nav = null;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
  }

  _pageCount() {
    const defs = getAchievementsDefs();
    return Math.max(1, Math.ceil(defs.length / ROWS_PER_PAGE));
  }

  setPage(page) {
    if (!this.open) return;
    const pages = this._pageCount();
    const next = Math.max(0, Math.min(pages - 1, Math.floor(Number(page) || 0)));
    if (next === this.page) return;
    this.page = next;
    this._rebuild();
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
    group.add(scene.add.text(cw / 2, ch / 2 + PANEL_H / 2 - 18, 'K veya ESC ile kapat • Tekerlek: sayfa', {
      fontFamily: 'Monocraft', fontSize: '12px', color: '#b9a8c9'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));

    const left = cw / 2 - PANEL_W / 2 + PADDING;
    const rowW = PANEL_W - PADDING * 2;
    let y = ch / 2 - PANEL_H / 2 + 60;
    const maxY = ch / 2 + PANEL_H / 2 - 46;

    if (!defs.length) {
      group.add(scene.add.text(cw / 2, ch / 2, 'Başarım tanımı yok.', {
        fontFamily: 'Monocraft', fontSize: '16px', color: '#c1c19d'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
      this.nav = null;
      return;
    }

    const pages = Math.max(1, Math.ceil(defs.length / ROWS_PER_PAGE));
    this.page = Math.max(0, Math.min(pages - 1, this.page));
    const pageDefs = defs.slice(this.page * ROWS_PER_PAGE, (this.page + 1) * ROWS_PER_PAGE);

    for (const def of pageDefs) {
      if (y + ROW_H > maxY) break;
      const unlocked = this.unlocked.has(def.id);
      const fill = unlocked ? 0x2a1740 : 0x141019;
      const stroke = unlocked ? 0xd8a8ff : 0x3d334a;
      group.add(scene.add.rectangle(left + rowW / 2, y + ROW_H / 2, rowW, ROW_H, fill, 0.96)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0).setStrokeStyle(1, stroke, unlocked ? 0.95 : 0.6));
      // Kilitli başarımlarda ilerleme: üst kenarda ince çubuk + sağ üstte x/y.
      const prog = this.progress.get(def.id);
      if (!unlocked && prog && prog.target > 0 && !prog.done) {
        const ratio = Math.max(0, Math.min(1, prog.current / prog.target));
        const barW = rowW - 16;
        const barX = left + 8;
        const barY = y + 3;
        group.add(scene.add.rectangle(barX + barW / 2, barY, barW, 4, 0x2a2040, 0.95)
          .setDepth(UI_DEPTH + 4).setScrollFactor(0));
        if (ratio > 0) {
          const fillW = Math.max(3, Math.round(barW * ratio));
          group.add(scene.add.rectangle(barX + fillW / 2, barY, fillW, 4, 0xb88cff, 1)
            .setDepth(UI_DEPTH + 4).setScrollFactor(0));
        }
        group.add(scene.add.text(left + rowW - 14, y + 10, `${prog.current} / ${prog.target}`, {
          fontFamily: 'Monocraft', fontSize: '12px', fontStyle: 'bold', color: '#c9b0e8'
        }).setOrigin(1, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      }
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

    // Sayfalama okları: 6 satır/sayfa; tüm başarımlar gezilebilir.
    const navY = ch / 2 + PANEL_H / 2 - 54;
    const prev = scene.add.rectangle(cw / 2 - 78, navY, 34, 26, 0x2a1c3a)
      .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive();
    const prevTxt = scene.add.text(cw / 2 - 78, navY, '‹', {
      fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#f0dcff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const pageTxt = scene.add.text(cw / 2, navY, `${this.page + 1} / ${pages}`, {
      fontFamily: 'Monocraft', fontSize: '13px', color: '#c9b6dd'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const next = scene.add.rectangle(cw / 2 + 78, navY, 34, 26, 0x2a1c3a)
      .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive();
    const nextTxt = scene.add.text(cw / 2 + 78, navY, '›', {
      fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#f0dcff'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const canPrev = this.page > 0;
    const canNext = this.page < pages - 1;
    prevTxt.setColor(canPrev ? '#f0dcff' : '#5f5470');
    nextTxt.setColor(canNext ? '#f0dcff' : '#5f5470');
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
}
