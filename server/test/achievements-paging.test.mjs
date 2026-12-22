// Başarımlar paneli sayfalama testleri: 6 satır/sayfa ile tüm başarımlar
// görülebilir; ok düğmeleri, fare tekerleği ve açılma bildirimi sayfayı korur.
// Sunucu gerektirmez: node test/achievements-paging.test.mjs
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

const { ensureGameData, getAchievementsDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { AchievementsPanel } = await import(new URL('../../src/ui/AchievementsPanel.js', import.meta.url).href);

function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, text, alpha: 1, destroyed: false,
    _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle() { return this; },
    setAlpha(a) { this.alpha = a; return this; },
    setColor(c) { this.color = c; return this; },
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
      text(x, y, value) { return makeDisplay(x, y, 10, 20, value); }
    }
  };
  return scene;
}

function rowTexts(panel) {
  return panel.group.children.filter((obj) => obj && typeof obj.text === 'string').map((o) => o.text);
}

{
  const scene = makeScene();
  const panel = new AchievementsPanel(scene);
  const defs = getAchievementsDefs();
  const perPage = 6;
  const pages = Math.ceil(defs.length / perPage);
  check('başarım sayısı tek sayfayı aşar', defs.length > perPage && pages >= 3,
    { defs: defs.length, pages });

  panel.show();
  const page1Text = rowTexts(panel).join('|');
  const firstDefs = defs.slice(0, perPage);
  const laterDefs = defs.slice(perPage);
  // Başarım adları tekrarlanmasın diye benzersiz id/isim aramak yerine
  // sayfa göstergesi + satır sayısı + sonraki sayfada farklı isim kontrolü.
  check('ilk sayfada 6 başarım satırı ve sayfa göstergesi var',
    panel.nav && panel.nav.pageTxt.text === `1 / ${pages}`
      && firstDefs.every((def) => page1Text.includes(def.name)),
    { text: panel.nav && panel.nav.pageTxt.text, rows: firstDefs.length });
  check('ilk sayfada sonraki sayfanın başarımları görünmez',
    laterDefs.every((def) => !page1Text.includes(def.name)),
    laterDefs.filter((def) => page1Text.includes(def.name)).map((d) => d.name));
  check('ilk sayfada geri düğmesi soluk, ileri aktif',
    panel.nav.prev.alpha < 1 && panel.nav.next.alpha === 1);

  // İleri düğmesi.
  panel.nav.next.emit('pointerup');
  const page2Text = rowTexts(panel).join('|');
  check('ileri düğmesi 2. sayfaya geçirir',
    panel.page === 1 && panel.nav.pageTxt.text === `2 / ${pages}`
      && panel.nav.prev.alpha === 1,
    { page: panel.page, text: panel.nav.pageTxt.text });
  check('2. sayfa farklı başarımları gösterir',
    defs.slice(perPage, perPage * 2).every((def) => page2Text.includes(def.name)));

  // Fare tekerleği ile son sayfaya ilerle.
  for (let i = 0; i < pages + 2; i++) {
    scene.input.emit('wheel', { x: 640, y: 360 }, [], 0, 100);
  }
  const lastPageText = rowTexts(panel).join('|');
  const lastDefs = defs.slice((pages - 1) * perPage);
  check('tekerlek son sayfada durur ve son başarımlar görünür',
    panel.page === pages - 1
      && panel.nav.pageTxt.text === `${pages} / ${pages}`
      && panel.nav.next.alpha < 1
      && lastDefs.every((def) => lastPageText.includes(def.name)),
    { page: panel.page, lastDefs: lastDefs.map((d) => d.name) });

  // Panel dışındaki tekerlek yok sayılır.
  const beforeOutside = panel.page;
  scene.input.emit('wheel', { x: 4, y: 4 }, [], 0, -100);
  check('panel dışındaki tekerlek sayfayı değiştirmez', panel.page === beforeOutside, panel.page);

  // Yeni başarım açılınca panel sayfasını koruyarak tazelenir.
  panel.setUnlocked([defs[0].id, defs[defs.length - 1].id]);
  check('başarım açılınca panel aynı sayfada tazelenir',
    panel.page === pages - 1 && panel.nav
      && rowTexts(panel).join('|').includes(defs[defs.length - 1].name));

  // Geri ok ile önceki sayfaya dönüş.
  panel.nav.prev.emit('pointerup');
  check('geri düğmesi önceki sayfaya döner',
    panel.page === pages - 2 && panel.nav.pageTxt.text === `${pages - 1} / ${pages}`,
    { page: panel.page, text: panel.nav.pageTxt.text });

  panel.close();
  check('kapatınca tekerlek dinleyicisi kaldırılır',
    (scene.input._handlers.wheel || []).length === 0);
}

console.log(failed === 0 ? '\nBaşarımlar sayfalama testi geçti' : `\nBaşarımlar sayfalama testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
