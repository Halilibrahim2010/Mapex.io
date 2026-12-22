// Dayanıklılık arayüzü testleri: hotbar ve envanter hücrelerinde alet/silah
// dayanıklılık çubuğu görünür, renk eşikleri (yeşil/turuncu/kırmızı) doğru
// çalışır, kırık alet boş çubukla gösterilir, dayanıklılığı olmayan eşyada gizli.
// Sunucu gerektirmez: node test/durability-ui.test.mjs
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

global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { InventoryView, durabilityBarColor } = await import(new URL('../../src/ui/InventoryView.js', import.meta.url).href);

function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, width: w, height: h, text, visible: true, active: true,
    depth: 0, scale: 1, scaleX: 1, scaleY: 1, alpha: 1, fill: null, _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setSize(nw, nh) { this.w = nw; this.width = nw; this.h = nh; this.height = nh; return this; },
    setDisplaySize(nw, nh) { this.displayWidth = nw; this.displayHeight = nh; return this; },
    setFillStyle(color) { this.fill = color; return this; },
    setTint() { return this; },
    clearTint() { return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = String(t); return this; },
    setColor() { return this; },
    setScale(sx, sy) {
      this.scale = sx;
      this.scaleX = sx;
      this.scaleY = sy === undefined ? sx : sy;
      return this;
    },
    setOrigin(ox = 0, oy = 0) { this.originX = ox; this.originY = oy; return this; },
    setAlpha(a) { this.alpha = a; return this; },
    setWordWrapWidth() { return this; },
    setTexture(k) { this.texture = k; return this; },
    getSourceImage() { return { width: 16, height: 16 }; },
    on(event, fn) {
      if (!this._handlers[event]) this._handlers[event] = [];
      this._handlers[event].push(fn);
      return this;
    },
    off(event, fn) {
      const list = this._handlers[event] || [];
      this._handlers[event] = fn ? list.filter((f) => f !== fn) : [];
      return this;
    },
    destroy() { this.destroyed = true; this.active = false; }
  };
}

function makeScene() {
  const inputHandlers = {};
  const input = {
    _handlers: inputHandlers,
    on(ev, fn) { (inputHandlers[ev] = inputHandlers[ev] || []).push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    setDefaultCursor() {}
  };
  const frameSet = { has: () => true, add() {} };
  return {
    cameras: { main: { width: 1280, height: 720 } },
    scale: { width: 1280, height: 720 },
    textures: { exists: () => true, get: () => frameSet },
    inventory: {
      slots: new Array(15).fill(null),
      maxSlots: 15,
      maxStack: 99,
      stackLimit: () => 99,
      count() { return 0; }
    },
    input,
    add: {
      group() {
        return {
          children: [], visible: true,
          add(o) { this.children.push(o); return this; },
          setVisible(v) { this.visible = v; return this; },
          destroy() { this.destroyed = true; for (const c of this.children) c.destroyed = true; }
        };
      },
      rectangle(x, y, w, h, color) {
        const obj = makeDisplay(x, y, w, h);
        obj.fill = color;
        return obj;
      },
      text(x, y, value) { return makeDisplay(x, y, 10, 20, value); },
      image(x, y) { return makeDisplay(x, y, 16, 16); }
    }
  };
}

check('dayanıklılık rengi eşikleri yeşil/turuncu/kırmızı/gri',
  durabilityBarColor(1) === 0x7ee081
    && durabilityBarColor(0.6) === 0x7ee081
    && durabilityBarColor(0.5) === 0xffb347
    && durabilityBarColor(0.3) === 0xffb347
    && durabilityBarColor(0.25) === 0xff5c5c
    && durabilityBarColor(0.05) === 0xff5c5c
    && durabilityBarColor(0) === 0x6b6b6b);

const items = [
  { index: 0, slot: { itemId: 'stone_axe', count: 1, durability: 130 } },
  { index: 1, slot: { itemId: 'wood_sword', count: 1, durability: 45 } },
  { index: 2, slot: { itemId: 'frost_dagger', count: 1, durability: 15 } },
  { index: 3, slot: { itemId: 'bow', count: 1, durability: 0 } },
  { index: 4, slot: { itemId: 'wood', count: 3 } }
];

// --- Hotbar ---------------------------------------------------------------
{
  const scene = makeScene();
  const view = new InventoryView(scene);
  view.createHotbar(5);
  view.refreshHotbar(items);
  const s = view.hotbar.slots;
  check('tam dayanıklı balta yeşil dolu çubuk gösterir',
    s[0].durabilityBg.visible && s[0].durabilityFill.visible
      && s[0].durabilityFill.fill === 0x7ee081 && s[0].durabilityFill.scaleX === 1,
    { bg: s[0].durabilityBg.visible, fill: s[0].durabilityFill.visible,
      color: s[0].durabilityFill.fill, scale: s[0].durabilityFill.scaleX });
  check('yarı dayanıklı kılıç turuncu ve yarım çubuk',
    s[1].durabilityFill.visible && s[1].durabilityFill.fill === 0xffb347
      && Math.abs(s[1].durabilityFill.scaleX - 0.5) < 1e-6,
    { color: s[1].durabilityFill.fill, scale: s[1].durabilityFill.scaleX });
  check('az dayanıklı hançer kırmızı ve kısa çubuk',
    s[2].durabilityFill.visible && s[2].durabilityFill.fill === 0xff5c5c
      && Math.abs(s[2].durabilityFill.scaleX - 0.125) < 1e-6,
    { color: s[2].durabilityFill.fill, scale: s[2].durabilityFill.scaleX });
  check('kırık yay boş çubuk gösterir (dolgu gizli)',
    s[3].durabilityBg.visible && !s[3].durabilityFill.visible);
  check('dayanıklılığı olmayan odun çubuğu gizli',
    !s[4].durabilityBg.visible && !s[4].durabilityFill.visible);

  // Alet tamir edilince (dayanıklılık artınca) çubuk yeniden yeşile döner.
  const repaired = [
    { index: 2, slot: { itemId: 'frost_dagger', count: 1, durability: 120 } }
  ];
  view.refreshHotbar(repaired);
  check('tamir sonrası çubuk yeşile döner ve diğer slotlar temizlenir',
    s[2].durabilityFill.fill === 0x7ee081 && s[2].durabilityFill.scaleX === 1
      && !s[0].durabilityBg.visible && !s[1].durabilityBg.visible);

  // Dayanıklılık alanı olmayan kayıt tam sayılır.
  view.refreshHotbar([{ index: 0, slot: { itemId: 'stone_sword', count: 1 } }]);
  check('dayanıklılık alanı yoksa tam dayanıklı kabul edilir',
    s[0].durabilityFill.visible && s[0].durabilityFill.scaleX === 1);

  // Yeniden konumlandırma çubukları da taşır.
  const beforeX = s[0].durabilityBg.x;
  view.layoutHotbar(1000, 600);
  check('hotbar yeniden yerleşince çubuklar ikonla birlikte taşınır',
    s[0].durabilityBg.x !== beforeX
      && s[0].durabilityBg.x === s[0].durabilityFill.x);
}

// --- Envanter penceresi ----------------------------------------------------
{
  const scene = makeScene();
  const view = new InventoryView(scene);
  view.open(items);
  const cells = view.window.cells;
  check('envanter hücresinde de dayanıklılık çubuğu güncellenir',
    cells[0].durabilityBg.visible && cells[0].durabilityFill.visible
      && cells[0].durabilityFill.fill === 0x7ee081
      && cells[2].durabilityFill.fill === 0xff5c5c
      && cells[3].durabilityBg.visible && !cells[3].durabilityFill.visible
      && !cells[4].durabilityBg.visible,
    { c0: cells[0].durabilityFill.fill, c2: cells[2].durabilityFill.fill,
      broken: cells[3].durabilityFill.visible, wood: cells[4].durabilityBg.visible });
  check('ipucu metni dayanıklılık yüzdesini yazar',
    view.describeOf('frost_dagger', { durability: 15 }).includes('Dayanıklılık: 15/120'),
    view.describeOf('frost_dagger', { durability: 15 }));
  check('kırık eşya ipucu onarım uyarır',
    view.describeOf('bow', { durability: 0 }).includes('Körelmiş'),
    view.describeOf('bow', { durability: 0 }));
  view.close();
}

console.log(failed === 0 ? '\nDayanıklılık arayüzü testi geçti' : `\nDayanıklılık arayüzü testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
