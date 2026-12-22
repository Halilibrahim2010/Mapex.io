// Dükkan paneli sayfalama testleri: 31 satın alma ürünü 14'lük sayfalara
// bölünür, ok düğmeleri ve fare tekerleği sayfa değiştirir; tüm ürünlere
// ulaşılabilir. Satış sekmesi de envanterdeki tüm satılabilir eşyaları gezer.
// Sunucu gerektirmez: node test/shop-paging.test.mjs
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

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { ShopPanel } = await import(new URL('../../src/ui/ShopPanel.js', import.meta.url).href);
const economy = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'economy.json'), 'utf8'));

function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, text, visible: true, destroyed: false, scale: 1, alpha: 1,
    _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle(color) { this.fill = color; return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = String(t); return this; },
    setColor(c) { this.color = c; return this; },
    setScale(s) { this.scale = s; return this; },
    setAlpha(a) { this.alpha = a; return this; },
    setOrigin(ox = 0, oy = 0) { this.originX = ox; this.originY = oy; return this; },
    getSourceImage() { return { width: 16, height: 16 }; },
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
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); },
    setDefaultCursor() {}
  };
  const scene = {
    cameras: { main: { width, height } },
    textures: { exists: () => true },
    inventory: {
      slots: new Array(15).fill(null),
      count(itemId) {
        return this.slots.reduce((n, s) => n + (s && s.itemId === itemId ? s.count : 0), 0);
      }
    },
    input,
    session: { economy: { gold: 500 } },
    network: { buy: [], sell: [], sendShopBuy(id) { this.buy.push(id); }, sendShopSell(id, c) { this.sell.push([id, c]); } },
    add: {
      group() {
        return {
          children: [],
          add(o) { this.children.push(o); return this; },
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
    },
    listeners: { added: 0, removed: 0 }
  };
  return scene;
}

function cardTitles(panel) {
  return panel.listObjects
    .filter((obj) => obj && typeof obj.text === 'string')
    .map((obj) => obj.text);
}

// --- 1. Satın alma sayfaları ------------------------------------------------
{
  const scene = makeScene();
  const panel = new ShopPanel(scene);
  panel.show();
  const totalBuy = economy.shop.items.length;
  const perPage = 14;
  const expectedPages = Math.ceil(totalBuy / perPage);
  check("dükkanda 14'ten fazla ürün var (sayfalama gerekli)",
    totalBuy > perPage && expectedPages >= 3, { totalBuy, expectedPages });
  check('ilk sayfa 14 ürün kartı gösterir', cardTitles(panel).length >= perPage * 2,
    cardTitles(panel).length);
  check('sayfa göstergesi 1 / N ve ilk sayfada geri düğmesi soluk',
    panel.nav.pageTxt.text === `1 / ${expectedPages}`
      && panel.nav.prev.alpha < 1 && panel.nav.next.alpha === 1,
    { text: panel.nav.pageTxt.text, prev: panel.nav.prev.alpha, next: panel.nav.next.alpha });

  const page0Text = cardTitles(panel).join('|');
  const firstBuy = scene.add ? null : null;
  const lastItemId = economy.shop.items[totalBuy - 1].itemId;
  check('son üründen biri ilk sayfada görünmüyor', !page0Text.includes(lastItemId), lastItemId);

  // Sonraki sayfaya ok düğmesiyle geç.
  panel.nav.next.emit('pointerup');
  check('ileri düğmesi 2. sayfaya geçirir',
    panel.page === 1 && panel.nav.pageTxt.text === `2 / ${expectedPages}`
      && panel.nav.prev.alpha === 1,
    { page: panel.page, text: panel.nav.pageTxt.text });
  const page1Text = cardTitles(panel).join('|');
  check('sayfa değişince farklı ürünler listelenir', page1Text !== page0Text);

  // Son sayfaya fare tekerleğiyle ulaş ve sonda kilitlen.
  for (let i = 0; i < expectedPages + 2; i++) {
    scene.input.emit('wheel', { x: 640, y: 360 }, [], 0, 100);
  }
  check('fare tekerleği son sayfada durur',
    panel.page === expectedPages - 1
      && panel.nav.pageTxt.text === `${expectedPages} / ${expectedPages}`
      && panel.nav.next.alpha < 1,
    { page: panel.page, next: panel.nav.next.alpha });

  // Son sayfada tüm ürünler (özellikle son ürün) erişilebilir.
  const lastTexts = cardTitles(panel);
  const lastDefs = economy.shop.items.slice((expectedPages - 1) * perPage)
    .map((entry) => entry.itemId);
  check('son sayfa kalan ürünleri listeler',
    lastDefs.length === totalBuy - (expectedPages - 1) * perPage
      && lastTexts.length >= lastDefs.length * 2,
    { listed: lastDefs.length, texts: lastTexts.length });

  // Panel dışındaki tekerlek sayfayı değiştirmez.
  panel.setPage(0);
  scene.input.emit('wheel', { x: 5, y: 5 }, [], 0, 100);
  check('panel dışındaki tekerlek sayfayı değiştirmez', panel.page === 0, panel.page);
  // Geri sayfa: 0'ın altına inmez.
  scene.input.emit('wheel', { x: 640, y: 360 }, [], 0, -100);
  check('ilk sayfadan geri gidilmez', panel.page === 0, panel.page);

  // Satın alma düğmesi doğru ürün kimliğini gönderir.
  const labels = panel.listObjects.filter((obj) => obj && obj.text === 'Al');
  check('sayfadaki her ürün için Al düğmesi var',
    labels.length === Math.min(perPage, totalBuy), labels.length);
  const buyButtons = panel.listObjects.filter((obj) => obj && obj.w === 66
    && obj._handlers && obj._handlers.pointerup && obj._handlers.pointerup.length > 0);
  check('Al düğmesi tıklanabilir bir bileşen', buyButtons.length === labels.length,
    { buttons: buyButtons.length, labels: labels.length });
  buyButtons[0].emit('pointerup');
  check('Al düğmesi dükkan satın alma isteği yollar',
    scene.network.buy.length === 1 && scene.network.buy[0] === economy.shop.items[0].id,
    scene.network.buy);

  panel.close();
  check('kapatınca tekerlek dinleyicisi kaldırılır',
    (scene.input._handlers.wheel || []).length === 0);
}

// --- 2. Satış sekmesi sayfalama --------------------------------------------
{
  const scene = makeScene();
  const panel = new ShopPanel(scene);
  // 15 slota 1'er adet farklı satılabilir eşya koy (44 satış türünden ilk 15).
  const sellIds = economy.shop.sell.map((entry) => entry.itemId);
  for (let i = 0; i < 15; i++) scene.inventory.slots[i] = { itemId: sellIds[i], count: 1 };
  panel.show();
  panel.setMode('sell');
  const perPage = 14;
  const expectedPages = Math.ceil(15 / perPage);
  check('satış sekmesi envanterdeki 15 eşyayı 2 sayfaya böler',
    panel.page === 0 && panel.nav.pageTxt.text === `1 / ${expectedPages}`
      && cardTitles(panel).filter((t) => t === 'Sat').length === perPage,
    { page: panel.page, text: panel.nav.pageTxt.text });
  panel.setPage(1);
  check('satış 2. sayfasında kalan eşya görünür',
    cardTitles(panel).filter((t) => t === 'Sat').length === 15 - perPage,
    cardTitles(panel).filter((t) => t === 'Sat').length);

  // Eşya satılınca liste kısalır, sayfa geçerli aralığa çekilir.
  scene.inventory.slots.fill(null);
  for (let i = 0; i < 15; i++) scene.inventory.slots[i] = { itemId: sellIds[i], count: 1 };
  scene.inventory.slots[14] = null;
  panel.onInventoryChange();
  check('satış sonrası liste kısalınca sayfa sınırı düzeltilir',
    panel.page <= 0 && panel.nav.pageTxt.text === '1 / 1',
    { page: panel.page, text: panel.nav.pageTxt.text });
  panel.close();
}

// --- 3. Yetersiz altın düğmesi ve "Tümü" satışı -----------------------------
{
  const scene = makeScene();
  scene.session.economy.gold = 0;
  scene.network.sell = [];
  const panel = new ShopPanel(scene);
  panel.show();
  const buyButtons = panel.listObjects.filter((obj) => obj && obj.w === 66
    && obj._handlers && obj._handlers.pointerup);
  const firstBtn = buyButtons[0];
  check('altın yetmezse Al düğmesi soluk ve tıklanamaz görünür',
    firstBtn && firstBtn.fill === 0x3a3d42, firstBtn && firstBtn.fill);
  firstBtn.emit('pointerup');
  check('yetersiz altında istek gönderilmez ve Türkçe uyarı çıkar',
    scene.network.buy.length === 0 && panel.messageText.text.includes('Yetersiz altın'),
    { buy: scene.network.buy, msg: panel.messageText.text });

  // Altın gelince (satın alma sonrası oturum güncellenir) düğmeler yeniden açılır.
  scene.session.economy.gold = 500;
  panel.setMode('sell');
  panel.setMode('buy');
  const enabledButtons = panel.listObjects.filter((obj) => obj && obj.w === 66
    && obj._handlers && obj._handlers.pointerup);
  check('altın yeterliyken Al düğmeleri yeniden aktifleşir',
    enabledButtons[0] && enabledButtons[0].fill !== 0x3a3d42
      && enabledButtons[0]._handlers.pointerover && enabledButtons[0]._handlers.pointerover.length > 0,
    enabledButtons[0] && enabledButtons[0].fill);

  // Satış: 3 adet odun için "Tümü" düğmesi 3 adet satış isteği gönderir.
  scene.inventory.slots.fill(null);
  scene.inventory.slots[0] = { itemId: 'wood', count: 3 };
  panel.setMode('sell');
  const sellButtons = panel.listObjects.filter((obj) => obj && obj.w === 66
    && obj._handlers && obj._handlers.pointerup);
  const extraButtons = panel.listObjects.filter((obj) => obj && obj.w === 58
    && obj._handlers && obj._handlers.pointerup);
  check('birden fazla eşyada Tümü satış düğmesi görünür',
    sellButtons.length === 1 && extraButtons.length === 1,
    { sell: sellButtons.length, extra: extraButtons.length });
  extraButtons[0].emit('pointerup');
  check('Tümü düğmesi tüm yığını satışa gönderir',
    scene.network.sell.some(([id, count]) => id === 'wood' && count === 3),
    scene.network.sell);
  const sellOne = panel.listObjects.filter((obj) => obj && obj.w === 66
    && obj._handlers && obj._handlers.pointerup)[0];
  sellOne.emit('pointerup');
  check('Sat düğmesi tek adet satış isteği gönderir',
    scene.network.sell.some(([id, count]) => id === 'wood' && count === 1),
    scene.network.sell);
  panel.close();
}

console.log(failed === 0 ? '\nDükkan sayfalama testi geçti' : `\nDükkan sayfalama testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
