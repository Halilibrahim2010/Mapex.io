// Envanter sürükleme / sağ tık ve üretim paneli arama + 4 satır testi.
// Çalıştır: node test/inventory-controls.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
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
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
const gameplay = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
loadCraftingData(gameplay.crafting);
const { InventoryView } = await import(new URL('../../src/ui/InventoryView.js', import.meta.url).href);
const { CraftingView } = await import(new URL('../../src/ui/CraftingView.js', import.meta.url).href);

function makeDisplay(x, y, w, h) {
  const obj = {
    x, y, w, h, width: w, height: h, text: '', visible: true, active: true,
    depth: 0, scale: 1, alpha: 1, _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle() { return this; },
    setTint() { return this; },
    clearTint() { return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = t; return this; },
    setColor(c) { this.color = c; return this; },
    setScale(s) { this.scale = s; return this; },
    setOrigin(ox = 0, oy = 0) { this.originX = ox; this.originY = oy; return this; },
    setAlpha(a) { this.alpha = a; return this; },
    setWordWrapWidth() { return this; },
    setTexture(k) { this.texture = k; return this; },
    getBounds() {
      return { left: this.x - this.w / 2, right: this.x + this.w / 2,
        top: this.y - this.h / 2, bottom: this.y + this.h / 2 };
    },
    on(event, fn) {
      if (!this._handlers[event]) this._handlers[event] = [];
      this._handlers[event].push(fn);
      return this;
    },
    off(event, fn) {
      if (!fn) { this._handlers[event] = []; return this; }
      const list = this._handlers[event] || [];
      this._handlers[event] = list.filter((f) => f !== fn);
      return this;
    },
    emit(event, ...args) {
      for (const fn of (this._handlers[event] || []).slice()) fn(...args);
      return this;
    },
    destroy() { this.destroyed = true; this.active = false; }
  };
  return obj;
}

function makeScene(width, height) {
  const rectangles = [];
  const inputHandlers = {};
  const inputObj = {
    _handlers: inputHandlers,
    on(ev, fn) { if (!inputHandlers[ev]) inputHandlers[ev] = []; inputHandlers[ev].push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); },
    setDefaultCursor() {}
  };
  const scene = {
    rectangles,
    cameras: { main: { width, height } },
    textures: { exists: () => true },
    inventory: {
      slots: new Array(15).fill(null),
      maxSlots: 15,
      maxStack: 99,
      stackLimit: () => 99,
      count(itemId) {
        return this.slots.reduce((n, s) => n + (s && s.itemId === itemId ? s.count : 0), 0);
      }
    },
    inventoryUi: { refreshCount: 0, refresh() { this.refreshCount++; } },
    dropped: [],
    dropItem(itemId, count) { this.dropped.push({ itemId, count }); },
    input: inputObj,
    add: {
      group() {
        return {
          children: [],
          add(o) { this.children.push(o); return this; },
          destroy() { this.destroyed = true; for (const c of this.children) c.destroyed = true; }
        };
      },
      rectangle(x, y, w, h) {
        const obj = makeDisplay(x, y, w, h);
        rectangles.push(obj);
        return obj;
      },
      text(x, y, text) { return makeDisplay(x, y, Math.max(1, String(text || '').length * 9), 20); },
      image(x, y) { return makeDisplay(x, y, 16, 16); }
    }
  };
  return scene;
}

const left = (x, y) => ({ x, y, button: 0 });
const right = (x, y) => ({ x, y, button: 2 });
const evLeft = { button: 0 };
const evRight = { button: 2 };

// --- 1. Üretim paneli: 4 satır + arama kutusu -------------------------------
{
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  const geom = view._computeGeometry(true);
  const stub = { iconOf: () => null, labelOf: (id) => id, _fitIcon() {} };
  const craft = new CraftingView(scene, stub);
  craft.openPanel({ ...geom.bounds, craftBounds: geom.craftBounds });
  check('üretim paneli tek sayfada 4 tarif satırı gösterir',
    craft.recipePageMaxRows === 4 && craft.recipeRows.length === 4,
    { max: craft.recipePageMaxRows, rows: craft.recipeRows.length });
  check('üretim panelinde arama kutusu var',
    Boolean(craft.searchBox && craft.searchTextObj && craft.searchBounds)
      && craft.searchBox._handlers.pointerdown && craft.searchBox._handlers.pointerdown.length > 0);
  check('arama kutusu "Tarifler" başlığının sağında aynı satırda',
    craft.searchBounds.left >= craft.panelBounds.x + 90
      && craft.searchBounds.bottom <= craft.panelBounds.y + 45
      && craft.searchBounds.y <= craft.panelBounds.y + 30,
    { search: craft.searchBounds, panel: craft.panelBounds });
  const before = craft.recipeRows.map((r) => r.recipeId);
  craft.setSearchText('stone_axe');
  // "stone_axe" hem üretim tarifini hem de tamir tarifini eşler.
  check('tarif araması listeyi filtreler',
    craft.recipeRows.length === 2
      && craft.recipeRows.some((r) => r.recipeId === 'stone_axe')
      && craft.recipeRows.some((r) => r.recipeId === 'repair_stone_axe'),
    { before, after: craft.recipeRows.map((r) => r.recipeId) });
  craft.setSearchText('axe');
  check('tarif araması birden çok sonucu eşler',
    craft.recipeRows.length === 4
      && craft.recipeRows.some((r) => r.recipeId === 'stone_axe')
      && craft.recipeRows.some((r) => r.recipeId === 'wood_axe')
      && craft.recipeRows.some((r) => r.recipeId === 'repair_stone_axe')
      && craft.recipeRows.some((r) => r.recipeId === 'repair_wood_axe'),
    craft.recipeRows.map((r) => r.recipeId));
  craft.setSearchText('olmayan-tarif-xyz');
  check('eşleşmeyen aramada boş sonuç', craft.recipeRows.length === 0);
  craft.setSearchText('');
  check('arama temizlenince liste geri gelir', craft.recipeRows.length === 4);

  // Arama kutusuna tıklayıp klavyeden yazma.
  craft.searchBox.emit('pointerdown', left(100, 100), 0, 0, evLeft);
  check('arama kutusuna tıklayınca odaklanır', craft.isSearchFocused === true);
  craft.handleKeydown({ key: 's' });
  craft.handleKeydown({ key: 't' });
  craft.handleKeydown({ key: 'o' });
  craft.handleKeydown({ key: 'n' });
  craft.handleKeydown({ key: 'e' });
  check('klavye girişi arama metnine yazılır', craft.searchText === 'stone',
    craft.searchText);
  check('yazarken filtrelenmiş satırlar güncellenir',
    craft.recipeRows.length > 0 && craft.recipeRows.length <= 4
      && !craft.recipeRows.some((r) => r.recipeId === 'wood_sword'));
  craft.handleKeydown({ key: 'Backspace' });
  check('Backspace arama metnini siler', craft.searchText === 'ston', craft.searchText);
  craft.handleKeydown({ key: 'Escape' });
  check('Escape arama odağını bırakır', craft.isSearchFocused === false);
  craft.focusSearch();
  craft.close();
  check('panel kapanınca arama odak/metni sıfırlanır',
    craft.isSearchFocused === false && craft.searchText === '');
}

// --- 1a. Fare tekerleği tarif listesini tek satır kaydırır ------------------
{
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  const geom = view._computeGeometry(true);
  const stub = { iconOf: () => null, labelOf: (id) => id, _fitIcon() {} };
  const craft = new CraftingView(scene, stub);
  craft.openPanel({ ...geom.bounds, craftBounds: geom.craftBounds });
  const total = craft.recipeList.length;
  const layout = craft._recipeLayout;
  const pointer = { x: layout.cx, y: layout.upperY };
  const firstBefore = craft.recipeRows.map((r) => r.recipeId);
  scene.input.emit('wheel', pointer, [], 0, 100);
  check('fare tekerleği bir adımda dört satır değil tek satır kaydırır',
    total > 4 && craft.recipeScroll === 1 && craft.recipeRows.length === 4
      && craft.recipeRows[0].recipeId === craft.recipeList[1].id
      && craft.recipeRows[0].recipeId !== firstBefore[0],
    { total, scroll: craft.recipeScroll, rows: craft.recipeRows.map((r) => r.recipeId) });
  scene.input.emit('wheel', pointer, [], 0, 100);
  check('ikinci tekerlek adımı bir satır daha ilerler',
    craft.recipeScroll === 2
      && craft.recipeRows[0].recipeId === craft.recipeList[2].id
      && craft.recipeRows.length === 4,
    { scroll: craft.recipeScroll, rows: craft.recipeRows.map((r) => r.recipeId) });
  scene.input.emit('wheel', pointer, [], 0, -100);
  check('geri tekerlek tek satır geri kaydırır',
    craft.recipeScroll === 1 && craft.recipeRows[0].recipeId === craft.recipeList[1].id);
  scene.input.emit('wheel', pointer, [], 0, 0);
  check('sıfır tekerlek hareketi listeyi değiştirmez', craft.recipeScroll === 1);
  scene.input.emit('wheel', pointer, [], 0, -100);
  scene.input.emit('wheel', pointer, [], 0, -100);
  check('liste başında geri kaydırma sıfırda kalır', craft.recipeScroll === 0);
  craft.setSearchText('stone_axe');
  scene.input.emit('wheel', pointer, [], 0, 100);
  check('arama sonucu kısa listeyi tekerlek kaydırmaz',
    craft.recipeScroll === 0 && craft.recipeRows.length === 2);
  craft.close();
}

// --- 1b. Üretim açıkken karartma ekranın tamamını kaplar -------------------
{
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  view.open(viewItems(scene));
  view.setCraftingMode(true);
  const geom = view._computeGeometry(true);
  const stub = { iconOf: () => null, labelOf: (id) => id, _fitIcon() {} };
  const craft = new CraftingView(scene, stub);
  craft.openPanel({ ...view.panelBounds });
  const full = scene.rectangles.filter((r) => r.w === 1280 && r.h === 720);
  check('envanter/üretim karartması ekranın tamamını (sağ kenar dahil) kaplar',
    full.length >= 1 && full.some((r) => r.x === 640 && r.y === 360),
    full.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })));
  check('sola kaymış envanter paneli hâlâ ortalanmış karartmanın içinde',
    geom.bounds.x + geom.bounds.w / 2 < 640);
  view.close();
  craft.close();
}

// --- 2. Envanter: kalıcı sürükleme, sağ tık yarım, tek tek bırakma ---------
{
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  scene.inventory.slots[0] = { itemId: 'wood', count: 5 };
  view.open(viewItems(scene));
  const cell0 = view.window.cells[0];
  const cell1 = view.window.cells[1];
  const cell2 = view.window.cells[2];

  // Sol tık: fare basılı tutulmadan taşıma kipi açılır.
  cell0.bg.emit('pointerdown', left(cell0.bg.x, cell0.bg.y), 0, 0, evLeft);
  scene.input.emit('pointerup', left(cell0.bg.x, cell0.bg.y));
  check('sol tıkla tüm yığın taşıma kipine alınır',
    view.isDragging && view._dragItem.itemId === 'wood' && view._dragItem.count === 5
      && scene.inventory.slots[0] === null,
    { drag: view._dragItem, slot0: scene.inventory.slots[0] });
  check('fare bırakılınca taşıma kipi bitmez ve hayalet ikon kalır',
    view.isDragging && Boolean(view._ghostIcon));

  // Boş slota sol tık: yığının tamamı bırakılır ve kip kapanır.
  cell2.bg.emit('pointerdown', left(cell2.bg.x, cell2.bg.y), 0, 0, evLeft);
  check('boş slota sol tıkla tüm yığın taşınır',
    !view.isDragging && scene.inventory.slots[2].itemId === 'wood'
      && scene.inventory.slots[2].count === 5);
  view.close();
}

{
  // Sağ tık: yığının yarısını alır; taşıma kipindeyken sağ tık tek tek koyar.
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  scene.inventory.slots[0] = { itemId: 'stone', count: 5 };
  view.open(viewItems(scene));
  const cells = view.window.cells;
  cells[0].bg.emit('pointerdown', right(cells[0].bg.x, cells[0].bg.y), 0, 0, evRight);
  check('sağ tık yığının yarısını (5 -> 3 alınır, 2 kalır) taşıma kipine alır',
    view.isDragging && view._dragItem.count === 3 && scene.inventory.slots[0].count === 2,
    { drag: view._dragItem, slot0: scene.inventory.slots[0] });

  cells[1].bg.emit('pointerdown', right(cells[1].bg.x, cells[1].bg.y), 0, 0, evRight);
  check('taşıma kipinde sağ tık hedefe 1 adet koyar',
    scene.inventory.slots[1] && scene.inventory.slots[1].itemId === 'stone'
      && scene.inventory.slots[1].count === 1 && view._dragItem.count === 2,
    { slot1: scene.inventory.slots[1], drag: view._dragItem });
  cells[1].bg.emit('pointerdown', right(cells[1].bg.x, cells[1].bg.y), 0, 0, evRight);
  cells[1].bg.emit('pointerdown', right(cells[1].bg.x, cells[1].bg.y), 0, 0, evRight);
  check('sağ tık tek tek biriktirir ve yığın bitince kip kapanır',
    scene.inventory.slots[1].count === 3 && !view.isDragging
      && scene.inventory.slots[0].count === 2);
  view.close();
}

{
  // Üretim slotuna bırakma: tüm yığın gider (1 değil).
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  const stub = {
    iconOf: () => null,
    labelOf: (id) => id,
    _fitIcon() {},
    refresh() {}
  };
  const craft = new CraftingView(scene, view);
  view.craftingView = craft;
  scene.inventory.slots[0] = { itemId: 'wood', count: 7 };
  view.open(viewItems(scene));
  const geom = view._computeGeometry(true);
  view.setCraftingMode(true);
  // setCraftingMode yeniden kurar; paneli güncel bounds ile aç.
  craft.openPanel({ ...view.panelBounds });
  const cell0 = view.window.cells[0];
  cell0.bg.emit('pointerdown', left(cell0.bg.x, cell0.bg.y), 0, 0, evLeft);
  check('üretim testi öncesi yığın taşımada', view.isDragging && view._dragItem.count === 7);
  const slotBg = craft.slotCells[0].bg;
  slotBg.emit('pointerdown', left(slotBg.x, slotBg.y), 0, 0, evLeft);
  check('üretim slotuna bırakınca yığının tamamı gider',
    !view.isDragging && craft.slots[0] && craft.slots[0].itemId === 'wood'
      && craft.slots[0].count === 7,
    { slot: craft.slots[0], dragging: view.isDragging });
  const invWood = scene.inventory.slots.reduce(
    (n, s) => n + (s && s.itemId === 'wood' ? s.count : 0), 0);
  check('üretim slotu sanal: eşya envanterde kalır (kaybolmaz)',
    invWood === 7, invWood);
  view.close();
  craft.close();
}

{
  // Panel dışına sol tık: yığın yere düşer. Sağ tık: iptal edip envantere iade eder.
  const scene = makeScene(1280, 720);
  const view = new InventoryView(scene);
  scene.inventory.slots[0] = { itemId: 'wood', count: 4 };
  view.open(viewItems(scene));
  const cell0 = view.window.cells[0];
  cell0.bg.emit('pointerdown', left(cell0.bg.x, cell0.bg.y), 0, 0, evLeft);
  scene.input.emit('pointerdown', left(5, 5));
  check('panel dışına sol tık yığını yere bırakır',
    !view.isDragging && scene.dropped.length === 1
      && scene.dropped[0].itemId === 'wood' && scene.dropped[0].count === 4,
    scene.dropped);
  view.close();

  const scene2 = makeScene(1280, 720);
  const view2 = new InventoryView(scene2);
  scene2.inventory.slots[0] = { itemId: 'wood', count: 6 };
  view2.open(viewItems(scene2));
  const c0 = view2.window.cells[0];
  c0.bg.emit('pointerdown', right(c0.bg.x, c0.bg.y), 0, 0, evRight);
  scene2.input.emit('pointerdown', right(5, 5));
  check('panel dışına sağ tık taşınanı envantere iade eder',
    !view2.isDragging && scene2.dropped.length === 0
      && scene2.inventory.slots[0].itemId === 'wood' && scene2.inventory.slots[0].count === 6,
    scene2.inventory.slots[0]);
  view2.close();

  // Envanter kapanırken taşınan yığın kaybolmaz.
  const scene3 = makeScene(1280, 720);
  const view3 = new InventoryView(scene3);
  scene3.inventory.slots[0] = { itemId: 'wood', count: 5 };
  view3.open(viewItems(scene3));
  const c3 = view3.window.cells[0];
  c3.bg.emit('pointerdown', left(c3.bg.x, c3.bg.y), 0, 0, evLeft);
  view3.close();
  check('envanter kapanınca taşınan yığın geri konur',
    !view3.isDragging && scene3.inventory.slots[0].itemId === 'wood'
      && scene3.inventory.slots[0].count === 5 && scene3.dropped.length === 0);
  check('kapanınca pointer dinleyicileri kaldırılır',
    (scene3.input._handlers.pointerdown || []).length === 0
      && (scene3.input._handlers.pointermove || []).length === 0);
}

function viewItems(scene) {
  return scene.inventory.slots
    .map((slot, index) => ({ slot, index }))
    .filter((entry) => entry.slot);
}

console.log(failed === 0 ? 'Envanter kontrolleri testi geçti' : `Envanter kontrolleri testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
