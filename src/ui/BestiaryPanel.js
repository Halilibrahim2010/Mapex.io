// Canavar Günlüğü: shared/creatures.json'daki tüm yaratıkları saat
// pencereleri, felsefeleri ve ganimetleriyle listeler. Hangi türün şu an
// uyanık olduğu ortak shared/enemyRules.js kurallarıyla hesaplanır.
// Panel yalnızca çizer; açma/kapama sahne tarafından yönetilir.
import { getEnemyDefs, getWildlifeDefs, getObjectDef } from '../core/ObjectDefs.js';
import { isEnemyWindowActive, enemyWindowText, philosophyOf } from '../core/SharedRules.js';
import { UI_DEPTH } from './uiDepth.js';

const PANEL_W = 720;
const PANEL_H = 620;
const ROW_H = 88;
const ROW_GAP = 8;
const ROWS_PER_PAGE = 5;
const PADDING = 22;

function lootLabel(def) {
  const loot = Array.isArray(def && def.loot) ? def.loot : [];
  if (!loot.length) return 'Ganimet yok';
  return loot.map((entry) => {
    const item = getObjectDef(entry.itemId);
    return (item && item.name) || entry.itemId;
  }).join(', ');
}

function clockText(minutes) {
  const m = ((Math.floor(Number(minutes) || 0) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// "24:00" gibi gün sonu değerlerini de kabul eden dakika çevirici.
function clockMinutes(value) {
  if (typeof value !== 'string' || !value.includes(':')) return null;
  const [h, m] = value.split(':').map((part) => Number(part));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

// Vahşi hayvan penceresi (AnimalSystem/LocalServer ile aynı kural):
// başlangıç == bitiş veya eksik pencere her zaman etkin sayılır; 00:00-24:00
// tüm gün açıktır; başlangıç > bitiş gece yarısını aşan aralıktır.
function wildlifeWindowActive(spawn, minutes) {
  const start = clockMinutes(spawn && spawn.startTime);
  const end = clockMinutes(spawn && spawn.endTime);
  if (start === null || end === null || start === end) return true;
  const current = Number(minutes);
  if (!Number.isFinite(current)) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function wildlifeWindowText(spawn) {
  const start = clockMinutes(spawn && spawn.startTime);
  const end = clockMinutes(spawn && spawn.endTime);
  if (start === null || end === null || start === end) return 'her zaman';
  if (start === 0 && end >= 1440) return 'her zaman';
  return `${spawn.startTime}-${spawn.endTime}`;
}

const TEMPERAMENTS = {
  prey: 'Otçul',
  skittish: 'Ürkek',
  aggressive: 'Saldırgan'
};

const BIOMES = {
  plains: 'ova',
  forest: 'orman',
  desert: 'çöl',
  snow: 'kar',
  tundra: 'tundra'
};

function wildlifeBiomeText(def) {
  const biomes = (def && def.spawn && Array.isArray(def.spawn.biomes)) ? def.spawn.biomes : [];
  if (!biomes.length) return 'her biyom';
  return biomes.map((b) => BIOMES[b] || b).join('/');
}

export class BestiaryPanel {
  constructor(scene) {
    this.scene = scene;
    this.open = false;
    this.group = null;
    this.page = 0;
    this.nav = null;
    this._onWheel = null;
    this.kills = new Map();
    this.wildlifeKills = new Map();
    this.mode = 'enemies';
  }

  // Oturum içinde öldürülen canavar sayıları (sunucu/çevrimdışı enemyKilled
  // olaylarından sahne tarafından beslenir).
  setKills(kills) {
    const next = new Map();
    if (kills && typeof kills === 'object') {
      for (const [name, count] of Object.entries(kills)) {
        const n = Math.max(0, Math.floor(Number(count) || 0));
        if (n > 0) next.set(name, n);
      }
    }
    this.kills = next;
    if (this.open) this._rebuild();
  }

  // Av Rehberi sekmesi: oturum içinde avlanan vahşi hayvan sayıları
  // (tür anahtarı → adet; ör. Wolf).
  setWildlifeKills(kills) {
    const next = new Map();
    if (kills && typeof kills === 'object') {
      for (const [name, count] of Object.entries(kills)) {
        const n = Math.max(0, Math.floor(Number(count) || 0));
        if (n > 0) next.set(name, n);
      }
    }
    this.wildlifeKills = next;
    if (this.open) this._rebuild();
  }

  setMode(mode) {
    const next = mode === 'wildlife' ? 'wildlife' : 'enemies';
    if (next === this.mode) return;
    this.mode = next;
    this.page = 0;
    if (this.open) this._rebuild();
  }

  toggleMode() {
    this.setMode(this.mode === 'wildlife' ? 'enemies' : 'wildlife');
  }

  get isOpen() { return this.open; }

  show() {
    if (this.open) return;
    this.open = true;
    this.mode = 'enemies';
    this.page = 0;
    this._build();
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

  toggle() {
    if (this.open) this.close();
    else this.show();
  }

  _entries() {
    if (this.mode === 'wildlife') {
      const defs = getWildlifeDefs() || {};
      return Object.keys(defs).map((name) => ({
        name,
        title: defs[name].displayName || name,
        def: defs[name] || {}
      }));
    }
    const defs = getEnemyDefs() || {};
    return Object.keys(defs).map((name) => ({
      name,
      title: name,
      def: defs[name] || {}
    }));
  }

  _killsOfMode() {
    return this.mode === 'wildlife' ? this.wildlifeKills : this.kills;
  }

  _pageCount() {
    return Math.max(1, Math.ceil(this._entries().length / ROWS_PER_PAGE));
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

  _currentTimeInfo() {
    const dayNight = this.scene && this.scene.dayNight;
    const minutes = dayNight && typeof dayNight.currentMinutes === 'function'
      ? dayNight.currentMinutes()
      : 0;
    const bloodMoon = Boolean(dayNight && dayNight.bloodMoon);
    return { minutes, bloodMoon };
  }

  _statusOf(def, minutes, bloodMoon, mode) {
    const spawn = (def && def.spawn) || {};
    if (mode === 'wildlife') {
      if (wildlifeWindowActive(spawn, minutes)) {
        return { text: 'AKTİF', color: '#8dff9f', fill: 0x18261d, stroke: 0x5fa86b };
      }
      return { text: 'UYKUDA', color: '#8a7f99', fill: 0x141019, stroke: 0x3d334a };
    }
    if (spawn.ruinGuardian) {
      return { text: 'YUVADA', color: '#ffb347', fill: 0x2a2216, stroke: 0xb98a4a };
    }
    const active = isEnemyWindowActive(spawn, minutes, { bloodMoon });
    if (bloodMoon) {
      return { text: active ? 'KANLI AY' : 'UYKUDA', color: active ? '#ff8b8b' : '#8a7f99',
        fill: active ? 0x2a1619 : 0x141019, stroke: active ? 0xc75a5a : 0x3d334a };
    }
    if (active) {
      return { text: 'AKTİF', color: '#8dff9f', fill: 0x18261d, stroke: 0x5fa86b };
    }
    return { text: 'UYKUDA', color: '#8a7f99', fill: 0x141019, stroke: 0x3d334a };
  }

  _build() {
    const scene = this.scene;
    const cam = scene.cameras.main;
    const cw = cam.width;
    const ch = cam.height;
    const group = scene.add.group();
    this.group = group;
    const entries = this._entries();
    const isWildlife = this.mode === 'wildlife';
    const { minutes, bloodMoon } = this._currentTimeInfo();

    group.add(scene.add.rectangle(cw / 2, ch / 2, cw, ch, 0x000000, 0.62)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive());
    group.add(scene.add.rectangle(cw / 2, ch / 2, PANEL_W, PANEL_H, 0x161b22, 0.98)
      .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0x8fc7a8));
    group.add(scene.add.text(cw / 2, ch / 2 - PANEL_H / 2 + 28,
      `${isWildlife ? 'AV REHBERİ' : 'CANAVAR GÜNLÜĞÜ'}  ${entries.length} tür`, {
        fontFamily: 'Monocraft', fontSize: '24px', fontStyle: 'bold', color: '#e6fff0',
        stroke: '#000000', strokeThickness: 3
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    const period = bloodMoon ? 'Kanlı Ay' : (minutes >= 6 * 60 && minutes < 18 * 60 ? 'Gündüz' : 'Gece');
    group.add(scene.add.text(cw / 2, ch / 2 - PANEL_H / 2 + 52,
      `Şu an ${clockText(minutes)} • ${period}`, {
        fontFamily: 'Monocraft', fontSize: '13px', color: bloodMoon ? '#ff9d9d' : '#a8c7b5'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    group.add(scene.add.text(cw / 2, ch / 2 + PANEL_H / 2 - 18, 'N/ESC kapat • Sekme: tür • ←/→ veya tekerlek: sayfa', {
      fontFamily: 'Monocraft', fontSize: '12px', color: '#a8b8ad'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
    const toggleTab = scene.add.text(cw / 2 - PANEL_W / 2 + 26, ch / 2 - PANEL_H / 2 + 28,
      isWildlife ? '‹ Canavar Günlüğü' : 'Av Rehberi ›', {
        fontFamily: 'Monocraft', fontSize: '12px', color: '#9be7ff'
      }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0).setInteractive();
    toggleTab.on('pointerup', () => this.toggleMode());
    group.add(toggleTab);

    const left = cw / 2 - PANEL_W / 2 + PADDING;
    const rowW = PANEL_W - PADDING * 2;
    let y = ch / 2 - PANEL_H / 2 + 70;
    const maxY = ch / 2 + PANEL_H / 2 - 52;

    if (!entries.length) {
      group.add(scene.add.text(cw / 2, ch / 2, isWildlife ? 'Hayvan tanımı yok.' : 'Canavar tanımı yok.', {
        fontFamily: 'Monocraft', fontSize: '16px', color: '#c1c19d'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0));
      this.nav = null;
      return;
    }

    const pages = Math.max(1, Math.ceil(entries.length / ROWS_PER_PAGE));
    this.page = Math.max(0, Math.min(pages - 1, this.page));
    const pageEntries = entries.slice(this.page * ROWS_PER_PAGE, (this.page + 1) * ROWS_PER_PAGE);

    const kills = this._killsOfMode();
    for (const { name, title, def } of pageEntries) {
      if (y + ROW_H > maxY) break;
      const status = this._statusOf(def, minutes, bloodMoon, this.mode);
      group.add(scene.add.rectangle(left + rowW / 2, y + ROW_H / 2, rowW, ROW_H, status.fill, 0.96)
        .setDepth(UI_DEPTH + 3).setScrollFactor(0).setStrokeStyle(1, status.stroke, 0.9));
      group.add(scene.add.text(left + 14, y + 8, title, {
        fontFamily: 'Monocraft', fontSize: '17px', fontStyle: 'bold', color: '#f0fff7'
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      group.add(scene.add.text(left + rowW - 14, y + 11, status.text, {
        fontFamily: 'Monocraft', fontSize: '12px', fontStyle: 'bold', color: status.color
      }).setOrigin(1, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      let line;
      if (isWildlife) {
        const temperament = TEMPERAMENTS[def.temperament] || 'Vahşi';
        line = `${temperament} • ${wildlifeBiomeText(def)} • ${wildlifeWindowText(def.spawn)} • XP ${Number(def.xp) || 0}`;
      } else {
        const phil = philosophyOf(def);
        const windowLabel = enemyWindowText(def.spawn);
        line = `${phil.label || phil.id} • ${windowLabel} — ${phil.description || ''}`;
      }
      group.add(scene.add.text(left + 14, y + 31, line, {
        fontFamily: 'Monocraft', fontSize: '12px', color: '#d5e8dc',
        wordWrap: { width: rowW - 28 }
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      group.add(scene.add.text(left + 14, y + 66, `Ganimet: ${lootLabel(def)}`, {
        fontFamily: 'Monocraft', fontSize: '11px', color: '#c8b48a'
      }).setOrigin(0, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      const killed = Number(kills.get(name) || 0);
      group.add(scene.add.text(left + rowW - 14, y + 66, `Avlanan: ${killed}`, {
        fontFamily: 'Monocraft', fontSize: '11px', fontStyle: killed > 0 ? 'bold' : 'normal',
        color: killed > 0 ? '#9be7ff' : '#6f7d74'
      }).setOrigin(1, 0).setDepth(UI_DEPTH + 4).setScrollFactor(0));
      y += ROW_H + ROW_GAP;
    }

    const navY = ch / 2 + PANEL_H / 2 - 56;
    const prev = scene.add.rectangle(cw / 2 - 78, navY, 34, 26, 0x24322a)
      .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive();
    const prevTxt = scene.add.text(cw / 2 - 78, navY, '‹', {
      fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#e6fff0'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const pageTxt = scene.add.text(cw / 2, navY, `${this.page + 1} / ${pages}`, {
      fontFamily: 'Monocraft', fontSize: '13px', color: '#b8cfc0'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const next = scene.add.rectangle(cw / 2 + 78, navY, 34, 26, 0x24322a)
      .setDepth(UI_DEPTH + 3).setScrollFactor(0).setInteractive();
    const nextTxt = scene.add.text(cw / 2 + 78, navY, '›', {
      fontFamily: 'Monocraft', fontSize: '19px', fontStyle: 'bold', color: '#e6fff0'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 4).setScrollFactor(0);
    const canPrev = this.page > 0;
    const canNext = this.page < pages - 1;
    prevTxt.setColor(canPrev ? '#e6fff0' : '#50645a');
    nextTxt.setColor(canNext ? '#e6fff0' : '#50645a');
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
