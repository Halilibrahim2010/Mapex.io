// Canavar Günlüğü paneli testleri: türler, felsefeler, saat pencereleri,
// ganimetler, sayfalama ve aktiflik durumunun ortak kuralla hesaplanması.
// Sunucu gerektirmez: node test/bestiary.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

global.window = { addEventListener() {}, removeEventListener() {} };
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

const { ensureGameData, getEnemyDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { BestiaryPanel } = await import(new URL('../../src/ui/BestiaryPanel.js', import.meta.url).href);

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

function makeScene({ minutes = 12 * 60, bloodMoon = false } = {}) {
  const inputHandlers = {};
  const input = {
    on(ev, fn) { (inputHandlers[ev] = inputHandlers[ev] || []).push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); }
  };
  const scene = {
    cameras: { main: { width: 1280, height: 720 } },
    input,
    dayNight: { currentMinutes: () => minutes, bloodMoon },
    add: {
      group() {
        return {
          children: [],
          add(o) { this.children.push(o); return this; },
          destroy() { this.destroyed = true; for (const c of this.children) c.destroyed = true; }
        };
      },
      rectangle(x, y, w, h) { return makeDisplay(x, y, w, h); },
      text(x, y, value, style = {}) { return makeDisplay(x, y, 10, 14, value); }
    }
  };
  return scene;
}

function texts(panel) {
  return panel.group.children
    .filter((obj) => obj && typeof obj.text === 'string' && obj.visible !== false)
    .map((obj) => obj.text);
}

// --- 1. İçerik ve sayfalama -------------------------------------------------
{
  const defs = getEnemyDefs();
  const names = Object.keys(defs);
  check('günlükte altı canavar türü var', names.length === 6, names);

  const scene = makeScene({ minutes: 20 * 60 });
  const panel = new BestiaryPanel(scene);
  panel.show();
  check('panel açıldı ve iki sayfaya bölündü (5 satır/sayfa)',
    panel.isOpen && panel.pages !== 0 && panel.nav && panel.nav.pageTxt.text === '1 / 2',
    panel.nav && panel.nav.pageTxt.text);

  const page1 = texts(panel).join('\n');
  check('başlık ve güncel saat/gece bilgisi görünür',
    page1.includes('CANAVAR GÜNLÜĞÜ') && page1.includes('Şu an 20:00') && page1.includes('Gece'), page1.slice(0, 120));
  check('felsefe etiketi, açıklama ve pencere metni görünür',
    page1.includes('Gece Avcısı') && page1.includes('18:30-04:00')
      && defs['Mor Canavar'].philosophy.description.split(';')[0].includes('Arkadan vurduğunda')
      && page1.includes('Arkadan vurduğunda'), page1);
  check('ganimet adları eşya adlarına çevrilir',
    page1.includes('Gölge Tozu') && page1.includes('Kor Parçası')
      && page1.includes('Kırağı Parçası') && page1.includes('Çöl Camı'), page1);
  check('gece 20:00’de Gece Avcısı AKTİF, Şafak Sürüsü UYKUDA',
    page1.includes('AKTİF') && page1.includes('UYKUDA'), page1);
  panel.setKills({ 'Mor Canavar': 3 });
  const withKills = texts(panel).join('\n');
  check('öldürülen canavar sayısı günlükte görünür',
    withKills.includes('Avlanan: 3') && withKills.includes('Avlanan: 0'), withKills);

  panel.setPage(1);
  const page2 = texts(panel).join('\n');
  check('ikinci sayfada Harabe Bekçisi YUVADA durumuyla görünür',
    page2.includes('Harabe Bekçisi') && page2.includes('Harabe Muhafızı')
      && page2.includes('YUVADA') && page2.includes('yuva') && panel.nav.pageTxt.text === '2 / 2', page2);
  panel.setPage(0);
  check('geri sayfaya dönülebilir', panel.nav.pageTxt.text === '1 / 2');

  panel.close();
  check('panel kapanınca grup temizlenir', !panel.isOpen && panel.group === null);
}

// --- 2. Saat dilimine göre aktiflik ----------------------------------------
{
  const scene = makeScene({ minutes: 6 * 60 });
  const panel = new BestiaryPanel(scene);
  panel.show();
  const text = texts(panel).join('\n');
  check('sabah 06:00’da Şafak Sürüsü aktiftir', text.includes('AKTİF'), text);
  const checkDef = (name, expected) => {
    const status = panel._statusOf(getEnemyDefs()[name], 6 * 60, false);
    check(`${name} 06:00 durumu ${expected}`, status.text === expected, status);
  };
  checkDef('Kırmızı Beyin', 'AKTİF');
  checkDef('Mor Canavar', 'UYKUDA');
  checkDef('Ateş Canavarı', 'UYKUDA');
  panel.close();
}

// --- 2b. Pencere duyuru şablonları JSON'da tanımlı -------------------------
{
  const gameplay = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
  const open = gameplay.events && gameplay.events.enemyWindowOpen;
  const close = gameplay.events && gameplay.events.enemyWindowClose;
  check('pencere açılış/kapanış duyuru şablonları JSON olaylarında var',
    Boolean(open && close && open.title.includes('{name}') && open.text.includes('{window}')
      && open.text.includes('{philosophy}') && open.text.includes('{description}')
      && close.title.includes('{name}') && close.text.includes('{window}')));
}

// --- 3. Kanlı ay ve yuva ----------------------------------------------------
{
  const scene = makeScene({ minutes: 12 * 60, bloodMoon: true });
  const panel = new BestiaryPanel(scene);
  panel.show();
  const text = texts(panel).join('\n');
  check('kanlı ayda doğal türler KANLI AY durumundadır',
    text.includes('Kanlı Ay') && text.includes('KANLI AY'), text);
  const guardian = panel._statusOf(getEnemyDefs()['Harabe Bekçisi'], 12 * 60, true);
  check('harabe bekçisi kanlı ayda da YUVADA kalır', guardian.text === 'YUVADA', guardian);
  panel.close();
}

console.log(failed ? `\n${failed} kontrol başarısız` : '\nCanavar günlüğü testleri geçti');
process.exit(failed ? 1 : 0);
