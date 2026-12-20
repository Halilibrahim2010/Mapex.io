// Takas paneli (TradePanel) başsız testi: sonsuz yeniden-çizim yok, gelen
// istek onay ekranı, sunucu durumu geldikçe onay etiketi ve teklif satırları
// güncellenir, envantere tıklama doğru paketi gönderir.
// Çalıştır: node test/trade-panel.test.mjs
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
// ObjectDefs tarayıcı modunda shared JSON'ı fetch ile okur: dosyadan sunar.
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
const { TradePanel } = await import(new URL('../../src/ui/TradePanel.js', import.meta.url).href);

function makeDisplay(x, y, w, h) {
  const handlers = {};
  const obj = {
    x, y, w, h, width: w, height: h, text: '', visible: true, destroyed: false,
    fill: null,
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle(color) { this.fill = color; return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = t; return this; },
    setColor() { return this; },
    setScale() { return this; },
    setOrigin() { return this; },
    setAlpha() { return this; },
    getSourceImage() { return { width: 32, height: 32 }; },
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); return this; },
    off() { return this; },
    emit(event, ...args) { for (const fn of handlers[event] || []) fn(...args); },
    _handlerCount(event) { return (handlers[event] || []).length; },
    destroy() { this.destroyed = true; }
  };
  return obj;
}

function makeScene() {
  const created = [];
  const sent = [];
  const scene = {
    created,
    sent,
    cameras: { main: { width: 1280, height: 720 } },
    textures: { exists: () => true },
    inventory: { slots: [
      { itemId: 'wood', count: 5 },
      { itemId: 'stone_axe', count: 1, durability: 10 },
      null
    ] },
    network: {
      socket: { id: 'me' },
      sendTradeRequest: (to) => sent.push(['request', to]),
      sendTradeRespond: (from, accept) => sent.push(['respond', from, accept]),
      sendTradeOffer: (itemId, count) => sent.push(['offer', itemId, count]),
      sendTradeOfferRemove: (index) => sent.push(['remove', index]),
      sendTradeAccept: (accept) => sent.push(['accept', accept]),
      sendTradeCancel: () => sent.push(['cancel'])
    },
    input: { keyboard: { on() {}, off() {} } },
    add: {
      group() {
        const items = [];
        return {
          add(obj) { items.push(obj); return this; },
          destroy() { for (const item of items) item.destroy(); }
        };
      },
      rectangle(x, y, w, h, fill) {
        const obj = makeDisplay(x, y, w, h);
        obj.fill = fill === undefined ? null : fill;
        created.push(obj);
        return obj;
      },
      text(x, y, text) {
        const obj = makeDisplay(x, y, Math.max(1, String(text || '').length * 9), 20);
        obj.text = String(text || '');
        created.push(obj);
        return obj;
      },
      image(x, y) {
        const obj = makeDisplay(x, y, 16, 16);
        created.push(obj);
        return obj;
      }
    }
  };
  return scene;
}

// Phaser'da tıklama etkileşimli dikdörtgene gider; etiket metni üsttedir.
// Sahte sahnede düğmeyi etiketinden bulmak için hemen öndeki nesne alınır.
function buttonByLabel(scene, label) {
  const index = scene.created.findIndex((obj) => obj.text === label
    && obj._handlerCount('pointerup') === 0);
  const bg = index > 0 ? scene.created[index - 1] : null;
  return bg && bg._handlerCount('pointerup') > 0 ? bg : null;
}

const A = { id: 'me', name: 'Ben', offers: [], accepted: false };
const B = { id: 'other', name: 'Ayşe', offers: [], accepted: false };
const snapshot = (a, b) => ({ id: 'trade-1', a, b });

// --- 1. Gelen istek ekranı ---------------------------------------------------
{
  const scene = makeScene();
  const panel = new TradePanel(scene);
  panel.showIncoming({ from: 'other', fromName: 'Ayşe' });
  check('gelen istek paneli açtı', panel.isOpen && panel.mode === 'incoming' && scene.tradeOpen === true);
  const labelTexts = scene.created.filter((obj) => String(obj.text).includes('takas yapmak istiyor'));
  check('istek metni karşı tarafın adını gösteriyor',
    labelTexts.length === 1 && labelTexts[0].text.includes('Ayşe'), labelTexts.map((o) => o.text));
  const acceptBtn = buttonByLabel(scene, 'Kabul Et');
  const reject = buttonByLabel(scene, 'Reddet');
  check('kabul ve reddet düğmeleri var', Boolean(acceptBtn && reject));
  reject.emit('pointerup');
  check('reddetme sunucuya bildirildi ve panel kapandı',
    JSON.stringify(scene.sent) === JSON.stringify([['respond', 'other', false]])
    && !panel.isOpen && scene.tradeOpen === false, scene.sent);
}

// --- 2. Aktif takas: çizim + onay etiketi ------------------------------------
{
  const scene = makeScene();
  const panel = new TradePanel(scene);
  const stateA = snapshot(
    { ...A, offers: [{ itemId: 'wood', count: 3 }] },
    { ...B, offers: [{ itemId: 'berry', count: 2, durability: 40 }] }
  );
  panel.showState(stateA);
  check('aktif takas paneli açıldı', panel.isOpen && panel.mode === 'active');
  const offerRows = scene.created.filter((obj) => String(obj.text).includes('x3'));
  check('kendi teklif satırı çizildi', offerRows.length >= 1, offerRows.map((o) => o.text));
  const otherRows = scene.created.filter((obj) => String(obj.text).includes('x2'));
  check('karşı teklif satırı çizildi', otherRows.length >= 1);
  const acceptBtn = scene.created.find((obj) => obj.text === 'Kabul Et');
  check('onay düğmesi "Kabul Et" yazar', Boolean(acceptBtn));

  // Sunucu onayı yayınlayınca etiket güncellenir (yeni çizimde).
  const acceptedState = snapshot(
    { ...stateA.a, accepted: true },
    { ...stateA.b, accepted: false }
  );
  const beforeCount = scene.created.length;
  panel.showState(acceptedState);
  const acceptedLabels = scene.created.slice(beforeCount).filter((obj) => obj.text === 'Kabul Edildi ✓');
  check('kabul sonrası etiket değişti', acceptedLabels.length === 1,
    scene.created.slice(beforeCount).map((o) => o.text).slice(0, 6));
  check('yeniden çizim sınırlı (sonsuz döngü yok)',
    scene.created.length - beforeCount < 260, scene.created.length - beforeCount);
}

// --- 3. Etkileşimler ----------------------------------------------------------
{
  const scene = makeScene();
  const panel = new TradePanel(scene);
  panel.showState(snapshot(
    { ...A, offers: [{ itemId: 'wood', count: 1 }] },
    { ...B, offers: [] }
  ));
  // Envanter hücreleri koyu hücre zeminli (0x2a2d33) tıklanabilir nesnelerdir;
  // butonlar da pointerdown basma animasyonu taşıdığı için renkle ayırırız.
  const cells = scene.created.filter((obj) => obj._handlerCount('pointerdown') > 0
    && obj.fill === 0x2a2d33);
  check('envanter hücreleri tıklanabilir', cells.length === 2, cells.length);
  cells[0].emit('pointerdown', {}, 0, 0, { shiftKey: false });
  check('tıklama tüm yığını teklif eder',
    JSON.stringify(scene.sent) === JSON.stringify([['offer', 'wood', 5]]), scene.sent);
  cells[1].emit('pointerdown', {}, 0, 0, { shiftKey: true });
  check('shift+tıklama tek adet teklif eder',
    scene.sent[1] && scene.sent[1][0] === 'offer' && scene.sent[1][2] === 1, scene.sent);

  const ownRow = scene.created.find((obj) => obj._handlerCount('pointerup') > 0
    && obj.fill === 0x33301f);
  check('kendi teklif satırı geri çekilebilir', Boolean(ownRow));
  scene.sent.length = 0;
  if (ownRow) ownRow.emit('pointerup');
  check('teklif satırına tıklama geri çekme gönderir',
    JSON.stringify(scene.sent) === JSON.stringify([['remove', 0]]), scene.sent);

  scene.sent.length = 0;
  const accept = buttonByLabel(scene, 'Kabul Et');
  check('onay düğmesi bulundu', Boolean(accept));
  if (accept) accept.emit('pointerup');
  check('onay düğmesi tradeAccept gönderir',
    scene.sent.some((entry) => entry[0] === 'accept' && entry[1] === true), scene.sent);

  const cancel = buttonByLabel(scene, 'Takası İptal Et');
  if (cancel) cancel.emit('pointerup');
  check('iptal düğmesi takası iptal edip paneli kapatır',
    scene.sent.some((entry) => entry[0] === 'cancel') && !panel.isOpen && scene.tradeOpen === false);
}

// --- 4. Bildirimler panelde kalır ---------------------------------------------
{
  const scene = makeScene();
  const panel = new TradePanel(scene);
  panel.showState(snapshot({ ...A }, { ...B }));
  panel.setNotice({ error: 'Envanter dolu.' });
  check('hata bildirimi kırmızı metne yazılır',
    scene.created.some((obj) => obj.text === 'Envanter dolu.'));
  panel.refresh();
  check('yeniden çizimde bildirim korunur',
    scene.created.filter((obj) => obj.text === 'Envanter dolu.').length >= 2);
  panel.close();
  check('kapanışta state temizlendi', panel.state === null && panel.incoming === null);
}

console.log(failed === 0 ? '\nTakas paneli testi geçti' : `\nTakas paneli testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
