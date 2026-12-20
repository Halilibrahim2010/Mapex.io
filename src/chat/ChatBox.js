// Sohbet penceresi: sol altta katlanabilir gunluk + yazi kutusu.
// Klavye/pointer olaylarini yalnizca kendisi baglar; MainScene yalnizca
// toggle() ve submit() cagirir. Yerlesim buyutme sirasinda yeniden kurulur.
import { UI_DEPTH } from '../ui/uiDepth.js';
import { MAX_MESSAGE_LENGTH } from './ChatTypes.js';
import { completeAtCursor, applyCompletion } from './ChatAutocomplete.js';
import { objectDefs, getEnemyDefs } from '../core/ObjectDefs.js';
import {
  handleTextEditKey,
  insertText,
  selectionRange,
  measureTextWidth,
  readClipboardFallback
} from '../ui/TextInputHelper.js';

const TITLE = 'SOHBET';
const PADDING = 10;
const TITLE_H = 24;
const INPUT_H = 34;
const MIN_W = 260;
const MIN_H = 150;
const MAX_ROWS = 60;           // ekranda tutulan en fazla satir (kaydirma icin)

const COLORS = {
  panel: 0x12180f,
  border: 0x4cd964,
  log: 0x000000,
  inputBg: 0x0d130d,
  title: '#c8f7bf',
  system: '#bfa7ff',
  name: '#9fe8a8',
  chat: '#e8f3e8',
  mention: '#ffe9b0',
  private: '#7fd4ff'
};

export class ChatBox {
  constructor(scene, model, onSend) {
    this.scene = scene;
    this.model = model;
    this.onSend = onSend || null;
    this.open = false;
    this.group = null;
    this.lines = [];
    this.width = 460;
    this.height = 300;
    this.margin = 16;
    this.dirty = false;
    this._text = '';
    this._cursor = 0;
    this._anchor = null;
    this._tabState = null;
    this._lastPasteAt = 0;
    this._onPaste = null;
    this._setupKeyboard();
  }

  get isOpen() { return this.open; }

  // Phaser'in klavye yakalamasi acik olmali: aksi halde Enter/ok tuslari
  // tarayicida varsayilan davranisa gider.
  _setupKeyboard() {
    const keyboard = this.scene && this.scene.input && this.scene.input.keyboard;
    if (!keyboard) return;
    keyboard.enabled = true;
    keyboard.addCapture([
      'SPACE', 'UP', 'DOWN', 'LEFT', 'RIGHT',
      'ENTER', 'TAB', 'HOME', 'END', 'DELETE', 'BACKSPACE'
    ]);
  }

  // MainScene'deki tek klavye dinleyicisi buraya yonlendirir: pencere acikken
  // tum tuslar (yazma, ok tuslari, Tab, Enter, Backspace) sohbete gider.
  // ESC kapatma tusudur: burada tuketilir, boylece pause menu acilmaz.
  handleKeydown(event) {
    if (!this.open) return false;
    if (event.key === 'Escape') {
      this.close();
      this._consumeEscape();
      return true;
    }
    if (event.altKey) return false;
    if (event.ctrlKey || event.metaKey) {
      const lower = typeof event.key === 'string' ? event.key.toLowerCase() : '';
      if (lower === 'a' || lower === 'c' || lower === 'x' || lower === 'v'
        || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Backspace') {
        return this.handleKey(event);
      }
      return false;
    }
    return this.handleKey(event);
  }

  // PauseMenu ESC'yi bir sonraki karede okur; ayni basinin menuyu acmamasi icin
  // bu tusu "tuketildi" olarak isaretleriz (SettingsPanel ile ayni desen).
  _consumeEscape() {
    this.scene.escConsumedAt = performance.now();
  }

  // Govde alani (baslik ve yazi kutusu disinda kalan cizim alani).
  _logRect() {
    return {
      x: PADDING,
      y: PADDING + TITLE_H,
      w: Math.max(1, this.width - PADDING * 2),
      h: Math.max(1, this.height - PADDING * 3 - TITLE_H - INPUT_H)
    };
  }

  // --- Ac / kapat ---------------------------------------------------------

  toggle() {
    if (this.open) this.close();
    else this.openBox();
  }

  openBox() {
    if (this.open) return;
    this.open = true;
    this._build();
    this._attachPaste();
    if (this.onOpenStateChange) this.onOpenStateChange(true);
  }

  _attachPaste() {
    if (this._onPaste || typeof window === 'undefined' || !window.addEventListener) return;
    this._onPaste = (event) => {
      if (!this.open) return;
      const raw = event && event.clipboardData ? event.clipboardData.getData('text/plain') : '';
      if (!raw) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      this._lastPasteAt = Date.now();
      this._applyPaste(raw);
    };
    window.addEventListener('paste', this._onPaste);
  }

  _detachPaste() {
    if (!this._onPaste || typeof window === 'undefined' || !window.removeEventListener) return;
    window.removeEventListener('paste', this._onPaste);
    this._onPaste = null;
  }

  _applyPaste(rawText) {
    if (!this.open || !rawText) return;
    this._tabState = null;
    const next = insertText(
      { text: this._text, cursor: this._cursor, anchor: this._anchor },
      rawText,
      MAX_MESSAGE_LENGTH
    );
    this._text = next.text;
    this._cursor = next.cursor;
    this._anchor = next.anchor;
    this._renderInput();
  }

  close() {
    if (!this.open) return;
    this._detachPaste();
    if (this._detachResize) {
      this._detachResize();
      this._detachResize = null;
    }
    this._resizing = false;
    this.open = false;
    this._text = '';
    this._cursor = 0;
    this._anchor = null;
    this._tabState = null;
    this.model.lookbackIndex = this.model.lookback.length;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    this.lines = [];
    this.selectionBg = null;
    this.hintText = null;
    if (this.onOpenStateChange) this.onOpenStateChange(false);
  }

  // Buyutme veya ekran olcusu degisti: yazi kutusu korunarak yeniden kurulur.
  rebuild() {
    if (!this.open) return;
    const text = this._text;
    const cursor = this._cursor;
    const anchor = this._anchor;
    const resizing = this._resizing;
    this.close();
    this.open = true;
    this._text = text;
    this._cursor = Math.max(0, Math.min(text.length, cursor));
    this._anchor = anchor === null ? null : Math.max(0, Math.min(text.length, anchor));
    this._build();
    this._attachPaste();
    // Sürükleme sırasında yeniden kurulum olur; aktif boyutlandırma durumu
    // korunmazsa hareket bir sonraki karede kesilir.
    this._resizing = resizing;
  }

  _build() {
    const scene = this.scene;
    const depth = UI_DEPTH + 3;
    const group = scene.add.group();
    this.group = group;
    const origin = this.origin();
    const w = this.width;
    const h = this.height;

    // Tüm parçalar 'ox/oy' ile ötelenir: pencere ekranın sol alt köşesine
    // sabittir, büyüme yukarı ve sağa doğru olur. Group'un konumu yoktur
    // (Phaser Group taşınamaz), bu yüzden öteleme her çizimde uygulanır.
    const ox = origin.x;
    const oy = origin.y;

    group.add(scene.add.rectangle(ox, oy, w, h, COLORS.panel, 0.86)
      .setOrigin(0, 0).setDepth(depth).setScrollFactor(0).setInteractive());

    group.add(scene.add.text(ox + PADDING, oy + PADDING, TITLE, {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: COLORS.title
    }).setOrigin(0, 0).setDepth(depth).setScrollFactor(0));
    group.add(scene.add.text(ox + w - PADDING - 24, oy + PADDING + 2, 'Sağ üstten boyutlandır', {
      fontFamily: 'Monocraft', fontSize: '12px', color: COLORS.name
    }).setOrigin(1, 0).setDepth(depth).setScrollFactor(0));

    const log = this._logRect();
    const logBg = scene.add.graphics().setDepth(depth).setScrollFactor(0);
    logBg.fillStyle(COLORS.log, 0.55)
      .fillRoundedRect(ox + log.x, oy + log.y, log.w, log.h, 4);
    logBg.lineStyle(1, COLORS.border, 0.35)
      .strokeRoundedRect(ox + log.x, oy + log.y, log.w, log.h, 4);
    group.add(logBg);

    this._createLines(group, depth);
    this._renderLog();

    group.add(scene.add.rectangle(ox, oy, w, h).setOrigin(0, 0)
      .setStrokeStyle(2, COLORS.border, 0.7).setDepth(depth + 1).setScrollFactor(0));

    this._createInput(group, depth);
    this._createResizeHandle(group, depth);
  }

  // Pencere ekranın solunda ve altında sabittir: büyüme sağa/yukarı gider.
  origin() {
    const scale = this.scene.scale;
    return { x: this.margin, y: scale.height - this.margin - this.height };
  }

  _createLines(group, depth) {
    const scene = this.scene;
    const wrapWidth = Math.max(60, this._logRect().w - 12);
    for (let i = 0; i < MAX_ROWS; i++) {
      const text = scene.add.text(0, 0, '', {
        fontFamily: 'Monocraft', fontSize: '15px', color: COLORS.chat,
        wordWrap: { width: wrapWidth, useAdvancedWrap: true }
      }).setOrigin(0, 0).setDepth(depth + 1).setScrollFactor(0).setVisible(false);
      group.add(text);
      this.lines.push(text);
    }
  }

  _createInput(group, depth) {
    const scene = this.scene;
    const origin = this.origin();
    const y = origin.y + this.height - PADDING - INPUT_H;
    const width = this.width - PADDING * 2;
    const x = origin.x + PADDING;

    const bg = scene.add.rectangle(x, y, width, INPUT_H, COLORS.inputBg, 0.95)
      .setOrigin(0, 0).setDepth(depth).setScrollFactor(0).setInteractive();
    group.add(bg);
    group.add(scene.add.rectangle(x, y, width, INPUT_H).setOrigin(0, 0)
      .setStrokeStyle(1, COLORS.border, 0.6).setDepth(depth + 1).setScrollFactor(0));

    // Ozel mesaj kipi (#) vurgulanir: yazinin bir kisiye gidecegi belli olsun.
    this.inputPrefix = scene.add.text(x + 8, y + 9, '>', {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold', color: COLORS.name
    }).setOrigin(0, 0).setDepth(depth + 1).setScrollFactor(0);
    group.add(this.inputPrefix);

    this._inputOriginX = x + 24;
    this._inputOriginY = y + 9;
    this._inputMaxW = Math.max(40, width - 36);

    // Secili metin vurgusu (Ctrl+A veya Shift+Ok ile secilince arkasinda gorunur).
    this.selectionBg = scene.add.rectangle(this._inputOriginX, y + 7, 0, 20, 0x3b82f6, 0.45)
      .setOrigin(0, 0).setDepth(depth + 1).setScrollFactor(0).setVisible(false);
    group.add(this.selectionBg);

    this.inputText = scene.add.text(this._inputOriginX, this._inputOriginY, '', {
      fontFamily: 'Monocraft', fontSize: '16px', color: '#ffffff',
      wordWrap: { width: width - 40 }
    }).setOrigin(0, 0).setDepth(depth + 2).setScrollFactor(0);
    group.add(this.inputText);

    // Tab tamamlama onizleme satiri: yazi kutusunun hemen ustunde soluk gosterilir.
    this.hintText = scene.add.text(x + 6, y - 16, '', {
      fontFamily: 'Monocraft', fontSize: '11px', color: '#9fe8a8',
      backgroundColor: 'rgba(13, 19, 13, 0.85)',
      padding: { x: 4, y: 1 }
    }).setOrigin(0, 0).setDepth(depth + 3).setScrollFactor(0).setVisible(false);
    group.add(this.hintText);

    bg.on('pointerdown', () => {
      this._cursor = this._text.length;
      this._anchor = null;
      this._tabState = null;
      this._renderInput();
    });
    this._renderInput();
  }

  // --- Boyutlandirma ------------------------------------------------------

  _createResizeHandle(group, depth) {
    const scene = this.scene;
    const origin = this.origin();
    const size = 22;
    // Tutamac sag ust kosede durur; pencere sol alt koseye yapisik kalir.
    const mark = scene.add.text(origin.x + this.width - size + 4, origin.y + 2, '\u2b1a', {
      fontFamily: 'Monocraft', fontSize: '14px', color: COLORS.name, alpha: 0.8
    }).setOrigin(0, 0).setDepth(depth + 1).setScrollFactor(0);
    group.add(mark);
    const handle = scene.add.rectangle(
      origin.x + this.width - size / 2, origin.y + size / 2, size, size, 0x000000, 0.001
    ).setDepth(depth + 2).setScrollFactor(0).setInteractive({ useHandCursor: true });
    group.add(handle);

    // Sol alt kose sabittir: sag ustten surukleme genisligi ve yuksekligi
    // degistirir; alt kenar yerinde kalir.
    const onMove = (pointer) => {
      if (!this._resizing || !this.open) return;
      const base = this.origin();
      const bottom = scene.scale.height - this.margin;
      this.setSize(pointer.x - base.x, bottom - pointer.y);
    };
    const onUp = () => { this._resizing = false; };
    handle.on('pointerdown', () => { this._resizing = true; });
    scene.input.on('pointermove', onMove);
    scene.input.on('pointerup', onUp);
    this._detachResize = () => {
      scene.input.off('pointermove', onMove);
      scene.input.off('pointerup', onUp);
    };
  }

  setSize(w, h) {
    const scene = this.scene.scale;
    const clampedW = clamp(w, MIN_W, scene.width - 40);
    const clampedH = clamp(h, MIN_H, scene.height - 40);
    // Sürükleme titremesin diye boyutlar 8px adımlara yuvarlanır.
    const nextW = Math.round(clampedW / 8) * 8;
    const nextH = Math.round(clampedH / 8) * 8;
    if (nextW === this.width && nextH === this.height) return;
    this.width = nextW;
    this.height = nextH;
    this.rebuild();
  }

  // --- Yazma / imlec / Tab tamamlama / gonderme ----------------------------

  _autocompleteSources() {
    const players = [];
    if (this.scene && this.scene.playerName) players.push(this.scene.playerName);
    if (this.scene && this.scene.chat && typeof this.scene.chat.remoteNames === 'function') {
      players.push(...this.scene.chat.remoteNames());
    }
    let items = [];
    let itemNames = [];
    try {
      const defs = objectDefs() || {};
      items = Object.keys(defs).filter((id) => defs[id] && defs[id].kind === 'resource');
      itemNames = Object.values(defs).map((d) => d && d.name).filter(Boolean);
    } catch (error) { /* test ortaminda veri yuklenmemis olabilir */ }
    let enemies = [];
    try {
      enemies = Object.keys(getEnemyDefs() || {});
    } catch (error) { /* yoksay */ }
    const history = (this.model && Array.isArray(this.model.lookback)) ? this.model.lookback : [];
    return { players, items, itemNames, enemies, history };
  }

  _handleTab(shiftKey = false) {
    const dir = shiftKey ? -1 : 1;
    if (this._tabState && this._tabState.candidates.length > 0) {
      const total = this._tabState.candidates.length;
      this._tabState.index = (this._tabState.index + dir + total) % total;
      const chosen = this._tabState.candidates[this._tabState.index];
      const applied = applyCompletion(
        this._tabState.baseText,
        this._tabState.replaceStart,
        this._tabState.replaceEnd,
        chosen
      );
      this._text = applied.text;
      this._cursor = applied.cursor;
      this._anchor = null;
      this._renderInput();
      return true;
    }

    const result = completeAtCursor(this._text, this._cursor, this._autocompleteSources());
    if (!result || !result.candidates.length) return true;
    const index = dir < 0 ? result.candidates.length - 1 : 0;
    this._tabState = {
      baseText: this._text,
      baseCursor: this._cursor,
      replaceStart: result.replaceStart,
      replaceEnd: result.replaceEnd,
      candidates: result.candidates,
      index
    };
    const chosen = result.candidates[index];
    const applied = applyCompletion(
      this._tabState.baseText,
      result.replaceStart,
      result.replaceEnd,
      chosen
    );
    this._text = applied.text;
    this._cursor = applied.cursor;
    this._anchor = null;
    this._renderInput();
    return true;
  }

  handleKey(event) {
    if (!this.open || !event) return false;
    const key = event.key;
    if (key === 'Tab') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      this._anchor = null;
      return this._handleTab(Boolean(event.shiftKey));
    }
    this._tabState = null;

    if (key === 'Enter') {
      this.submit();
      return true;
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      this._text = this.model.navigate(key === 'ArrowUp' ? -1 : 1, this._text);
      this._cursor = this._text.length;
      this._anchor = null;
      this._renderInput();
      return true;
    }

    const edited = handleTextEditKey(
      { text: this._text, cursor: this._cursor, anchor: this._anchor },
      event,
      { maxLength: MAX_MESSAGE_LENGTH }
    );
    if (!edited.handled) return false;
    this._text = edited.text;
    this._cursor = edited.cursor;
    this._anchor = edited.anchor;
    if (edited.needsPasteFallback) {
      const triggeredAt = Date.now();
      setTimeout(() => {
        if (!this.open || this._lastPasteAt >= triggeredAt) return;
        readClipboardFallback((pasted) => this._applyPaste(pasted));
      }, 20);
    }
    this._renderInput();
    return true;
  }

  submit() {
    const text = this._text.trim();
    if (!text) return;
    this._tabState = null;
    const result = this.onSend ? this.onSend(text) : null;
    if (result && result.error) {
      this.addSystem(result.error);
      return;
    }
    this._text = '';
    this._cursor = 0;
    this._anchor = null;
    this._renderInput();
    this._renderLog();
  }

  // Sistem satiri: hata veya bilgi mesajlari (or. gonderim reddedildi).
  addSystem(text) {
    this.model.add({ kind: 'system', from: 'Sistem', text });
    this._renderLog();
  }

  _renderInput() {
    if (!this.inputText) return;
    const pos = Math.max(0, Math.min(this._text.length, this._cursor));
    this._cursor = pos;
    const sel = selectionRange({ text: this._text, cursor: pos, anchor: this._anchor });
    if (sel) {
      this.inputText.setText(this._text);
      if (this.selectionBg) {
        const startX = measureTextWidth(this._text.slice(0, sel.start), '16px Monocraft');
        const selW = Math.max(4, measureTextWidth(this._text.slice(sel.start, sel.end), '16px Monocraft'));
        const maxW = Math.max(4, (this._inputMaxW || 360) - startX);
        this.selectionBg.setPosition((this._inputOriginX || 0) + startX, (this._inputOriginY || 0) - 2);
        this.selectionBg.setSize(Math.min(selW, maxW), 20);
        this.selectionBg.setVisible(true);
      }
    } else {
      if (this.selectionBg) this.selectionBg.setVisible(false);
      // Imlec sondayken klasik "_" gosterilir; metnin icindeyken "|" ile tam konum bellidir.
      const display = pos === this._text.length
        ? this._text + '_'
        : this._text.slice(0, pos) + '|' + this._text.slice(pos);
      this.inputText.setText(display);
    }
    if (this.inputPrefix) {
      this.inputPrefix.setColor(this._text.startsWith('#') ? COLORS.private : COLORS.name);
    }
    this._renderAutocompleteHint();
  }

  _renderAutocompleteHint() {
    if (!this.hintText) return;
    if (!this._text.trim()) {
      this.hintText.setVisible(false);
      return;
    }
    if (this._tabState && this._tabState.candidates.length > 0) {
      const total = this._tabState.candidates.length;
      const idx = this._tabState.index;
      const preview = this._tabState.candidates
        .slice(idx, idx + 4)
        .map((c) => c.label)
        .join('  •  ');
      this.hintText.setText(`Tab (${idx + 1}/${total}): ${preview}`);
      this.hintText.setVisible(true);
      return;
    }
    const suggestion = completeAtCursor(this._text, this._cursor, this._autocompleteSources());
    if (!suggestion || !suggestion.candidates.length) {
      this.hintText.setVisible(false);
      return;
    }
    const preview = suggestion.candidates
      .slice(0, 3)
      .map((c) => c.label)
      .join('  •  ');
    const more = suggestion.candidates.length > 3 ? ` (+${suggestion.candidates.length - 3})` : '';
    this.hintText.setText(`Tab → ${preview}${more}`);
    this.hintText.setVisible(true);
  }

  // --- Gunluk cizimi ------------------------------------------------------

  // En son mesajlar ekranin altindadir; satirlarin gercek (sarilmis) yuksekligi
  // olculur ve yukari dogru yigilir. Boylece uzun/sarilmis mesajlar diger
  // satirlarin ustune binmez. Sigmayan eski mesajlar gizlenir.
  _renderLog() {
    if (!this.lines.length) return;
    const log = this._logRect();
    const origin = this.origin();
    const left = origin.x + log.x + 6;
    const top = origin.y + log.y + 4;
    const bottom = origin.y + log.y + log.h - 4;
    const rowGap = 2;
    const entries = this.model.journal.slice(-Math.min(this.lines.length, MAX_ROWS));
    let cursorBottom = bottom;
    let shown = 0;
    for (let i = entries.length - 1; i >= 0 && shown < this.lines.length; i--) {
      const entry = entries[i];
      const line = this.lines[shown];
      line.setText(this._lineText(entry));
      line.setColor(this._lineColor(entry));
      const textHeight = Math.max(1, line.height);
      const y = cursorBottom - textHeight;
      if (y < top) break;
      line.setPosition(left, y);
      line.setVisible(true);
      cursorBottom = y - rowGap;
      shown++;
    }
    for (let i = shown; i < this.lines.length; i++) this.lines[i].setVisible(false);
  }

  // Satir: [saat] Isim: metin. Ozel mesaj ve bahsetme satirlari renklenir.
  _lineText(entry) {
    const time = formatClock(entry.at);
    if (entry.kind === 'system') return `[${time}] ${entry.text}`;
    const prefix = entry.kind === 'private' ? `${entry.from} \u2192 sen` : entry.from;
    return `[${time}] ${prefix}: ${entry.text}`;
  }

  _lineColor(entry) {
    if (entry.kind === 'system') return COLORS.system;
    if (entry.kind === 'private') return COLORS.private;
    if (entry.kind === 'mention') return COLORS.mention;
    return COLORS.chat;
  }

  update() {
    if (!this.open || !this.dirty) return;
    this.dirty = false;
    this._renderLog();
  }

  // Yeni mesaj geldi: cizim bir sonraki karede tazelenir (frame basina bir kez).
  markDirty() {
    this.dirty = true;
  }

  destroy() {
    if (this._detachResize) this._detachResize();
    this.close();
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function formatClock(at) {
  const date = new Date(at || Date.now());
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
}