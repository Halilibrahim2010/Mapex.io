// Yardım paneli sayfalama testleri: uzun ipucu listesi tek sayfaya sığmadığında
// sayfalara bölünür; tüm satırlar ok düğmeleri ve fare tekerleğiyle görülebilir.
// Sunucu gerektirmez: node test/help-paging.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

global.window = {
  addEventListener() {},
  removeEventListener() {}
};
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

const { ensureGameData, getHelpDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { HelpPanel } = await import(new URL('../../src/ui/HelpPanel.js', import.meta.url).href);

function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, text, visible: true, alpha: 1, destroyed: false,
    _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle() { return this; },
    setAlpha(a) { this.alpha = a; return this; },
    setColor(c) { this.color = c; return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = String(t); return this; },
    setOrigin() { return this; },
    on(event, fn) {
      if (!this._handlers[event]) this._handlers[event] = [];
      this._handlers[event].push(fn);
      return this;
    },
    off(event, fn) {
      this._handlers[event] = (this._handlers[event] || []).filter((f) => f !== fn);
      return this;
    },
    emit(event, ...args) {
      for (const fn of (this._handlers[event] || []).slice()) fn(...args);
      return this;
    },
    destroy() { this.destroyed = true; }
  };
}

function makeScene(width = 1280, height = 720) {
  const inputHandlers = {};
  const input = {
    _handlers: inputHandlers,
    on(ev, fn) { (inputHandlers[ev] = inputHandlers[ev] || []).push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); }
  };
  const scene = {
    cameras: { main: { width, height } },
    input,
    add: {
      group() {
        return {
          children: [],
          add(o) { this.children.push(o); return this; },
          destroy() { this.destroyed = true; for (const c of this.children) c.destroyed = true; }
        };
      },
      rectangle(x, y, w, h) { return makeDisplay(x, y, w, h); },
      text(x, y, value, style = {}) {
        const text = String(value);
        const size = parseInt(style.fontSize, 10) || 16;
        const lines = text.length > 100 ? 2 : 1;
        return makeDisplay(x, y, 10, size + (lines - 1) * (size + 2), text);
      }
    }
  };
  return scene;
}

function visibleTexts(panel) {
  return panel.group.children
    .filter((obj) => obj && typeof obj.text === 'string' && obj.visible !== false)
    .map((obj) => obj.text);
}

const help = getHelpDefs();
const totalLines = (help.sections || []).reduce((sum, section) => sum + (section.lines || []).length, 0);

{
  const scene = makeScene();
  const panel = new HelpPanel(scene);
  panel.show();
  check('yardım içeriği tek sayfaya sığmayacak kadar uzun', totalLines >= 20 && panel.pages >= 2,
    { totalLines, pages: panel.pages });
  check('ilk sayfada gezinme düğmeleri ve sayfa göstergesi var',
    Boolean(panel.nav && panel.nav.pageTxt.text === `1 / ${panel.pages}`
      && panel.nav.prev.alpha < 1 && panel.nav.next.alpha === 1),
    panel.nav && { text: panel.nav.pageTxt.text, prev: panel.nav.prev.alpha, next: panel.nav.next.alpha });

  // Tüm sayfaları gezerek her ipucu satırının görünür olduğunu doğrula.
  const seen = new Set();
  for (let p = 0; p < panel.pages; p++) {
    panel.setPage(p);
    for (const text of visibleTexts(panel)) seen.add(text);
  }
  const missing = [];
  for (const section of help.sections || []) {
    for (const line of section.lines || []) {
      if (!seen.has(`• ${line}`)) missing.push(line);
    }
  }
  check('tüm ipucu satırları sayfalarda okunabilir', missing.length === 0, missing);

  // Başlıklar sayfa sonunda yalnız kalmaz: her sayfada görünür bir başlık var
  // ve onu en az bir ipucu satırı izler.
  panel.setPage(0);
  const firstPage = visibleTexts(panel);
  const firstHeadingIdx = firstPage.findIndex((t) => (help.sections || [])
    .some((section) => section.heading === t));
  check('sayfa başlıkla başlar ve ardından satır gelir',
    firstHeadingIdx >= 0 && firstPage.slice(firstHeadingIdx + 1).some((t) => t.startsWith('• ')),
    firstPage.slice(0, 4));

  // Fare tekerleği panel içinde sayfa değiştirir, dışında değiştirmez.
  scene.input.emit('wheel', { x: 640, y: 360 }, [], 0, 100);
  check('fare tekerleği sonraki sayfaya geçirir', panel.page === 1, panel.page);
  const outsidePage = panel.page;
  scene.input.emit('wheel', { x: 2, y: 2 }, [], 0, 100);
  check('panel dışındaki tekerlek sayfayı değiştirmez', panel.page === outsidePage);

  // Son sayfaya ilerle ve sınırda kal.
  for (let i = 0; i < panel.pages + 2; i++) {
    scene.input.emit('wheel', { x: 640, y: 360 }, [], 0, 100);
  }
  check('son sayfada tekerlek durur ve ileri düğmesi soluk',
    panel.page === panel.pages - 1 && panel.nav.next.alpha < 1,
    { page: panel.page, pages: panel.pages });
  panel.nav.prev.emit('pointerup');
  check('geri düğmesi önceki sayfaya döner',
    panel.page === panel.pages - 2
      && panel.nav.pageTxt.text === `${panel.pages - 1} / ${panel.pages}`,
    panel.nav.pageTxt.text);

  panel.close();
  check('kapatınca tekerlek dinleyicisi kaldırılır',
    (scene.input._handlers.wheel || []).length === 0 && !panel.isOpen);
}

console.log(failed === 0 ? '\nYardım sayfalama testi geçti' : `\nYardım sayfalama testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
