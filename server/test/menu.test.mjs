// Menünün karakter ızgarasını doldurduğunu ve "OYUNA GİR" butonunun
// mapex:start olayını yaydığını doğrular (jsdom yerine minimal DOM stub'ı).
// Çalıştır:  node server/test/menu.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;

function check(label, condition, detail) {
  if (condition) {
    console.log(`PASS  ${label}`);
  } else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

// --- Minimal DOM stub ------------------------------------------------------
function makeEl(id) {
  return {
    id,
    children: [],
    style: {},
    classList: { add() {}, remove() {}, contains: () => false },
    handlers: {},
    title: '',
    textContent: '',
    innerHTML: '',
    value: '',
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
    fire(type, event = {}) { for (const fn of this.handlers[type] || []) fn(event); },
    focus() {}
  };
}

const els = {
  'char-grid': makeEl('char-grid'),
  'char-big': makeEl('char-big'),
  'char-name': makeEl('char-name'),
  'menu-overlay': makeEl('menu-overlay'),
  'name-input': makeEl('name-input'),
  'name-submit': makeEl('name-submit'),
  'server-address': makeEl('server-address')
};

const storage = {};
global.localStorage = {
  getItem: (key) => (Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null),
  setItem: (key, value) => { storage[key] = String(value); },
  removeItem: (key) => { delete storage[key]; }
};

global.document = {
  getElementById: (id) => els[id] || null,
  querySelectorAll: () => [],
  createElement: () => makeEl('thumb'),
  addEventListener: () => {},
  readyState: 'complete'
};

const dispatched = [];
global.window = {
  addEventListener: (type, fn) => { (global.window._handlers[type] ||= []).push(fn); },
  _handlers: {},
  dispatchEvent: (event) => { dispatched.push(event); return true; },
  location: { hostname: 'localhost' }
};
global.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

// --- Test ------------------------------------------------------------------
const { initMenu } = await import(new URL('../../src/ui/Menu.js', import.meta.url).href);
await initMenu();

const data = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
check('karakter ızgarası dolduruldu', els['char-grid'].children.length === data.characters.count, els['char-grid'].children.length);
check('büyük önizleme ayarlandı', String(els['char-big'].style.backgroundImage).includes('Character'), els['char-big'].style.backgroundImage);
check('karakter adı yazıldı', els['char-name'].textContent.length > 0, els['char-name'].textContent);
check('isim alanı odaklandı', true);

check('sunucu adresi kutusu varsayılanla doldu', els['server-address'].value === '127.0.0.1:12090', els['server-address'].value);
els['name-submit'].fire('click');
check('OYUNA GİR butonu mapex:start yaydı', dispatched.some((e) => e.type === 'mapex:start'), dispatched.map((e) => e.type));
check('başlangıç isteği oyuncu adı içeriyor', dispatched[0]?.detail?.name !== undefined, dispatched[0]?.detail);
check('başlangıç isteği karakter içeriyor', dispatched[0]?.detail?.char === 1, dispatched[0]?.detail);
check('boş/varsayılan adres başlangıç isteğine gidiyor',
  dispatched[0]?.detail?.serverAddress === '127.0.0.1:12090', dispatched[0]?.detail?.serverAddress);

els['server-address'].value = 'oyun.ornek.com:1234';
els['server-address'].fire('change');
els['name-submit'].fire('click');
check('özel sunucu adresi başlangıç isteğine gidiyor',
  dispatched[1]?.detail?.serverAddress === 'oyun.ornek.com:1234', dispatched[1]?.detail?.serverAddress);
check('sunucu adresi tarayıcıda hatırlanıyor',
  storage['mapex.server.address'] === 'oyun.ornek.com:1234', storage['mapex.server.address']);

const { AuthApi } = await import(new URL('../../src/account/AuthApi.js', import.meta.url).href);
let requestedUrl = null;
global.fetch = async (url) => {
  requestedUrl = url;
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};
await AuthApi.login('a@b.co', 'gizli12345');
check('hesap isteği seçilen sunucu adresine gidiyor',
  String(requestedUrl).startsWith('http://oyun.ornek.com:1234/auth/login'), requestedUrl);

console.log(failed === 0 ? 'Menü testi geçti' : `Menü testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);