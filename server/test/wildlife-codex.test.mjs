// Av Rehberi (Avcılık Günlüğü) testleri: Canavar Günlüğü panelinin ikinci
// sekmesi vahşi hayvanları biyom/saat/ganimet ve av sayısıyla listeler;
// av ölüm bildirimi tür adını taşır ve sahne av sayacını besler.
// Sunucu gerektirmez: node test/wildlife-codex.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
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
global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const { ensureGameData, getWildlifeDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8')).crafting);
const { BestiaryPanel } = await import(new URL('../../src/ui/BestiaryPanel.js', import.meta.url).href);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const { AnimalSystem } = require('../game/AnimalSystem.js');

function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, text, visible: true, alpha: 1, destroyed: false, _handlers: {},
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

function makeScene({ minutes = 22 * 60, bloodMoon = false } = {}) {
  const inputHandlers = {};
  const input = {
    on(ev, fn) { (inputHandlers[ev] = inputHandlers[ev] || []).push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); }
  };
  return {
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
      text(x, y, value) { return makeDisplay(x, y, 10, 14, value); }
    }
  };
}

function texts(panel) {
  return panel.group.children
    .filter((obj) => obj && typeof obj.text === 'string' && obj.visible !== false)
    .map((obj) => obj.text);
}

// --- 1. Sekme, başlık ve içerik ---------------------------------------------
{
  const wildlife = getWildlifeDefs();
  const names = Object.keys(wildlife);
  const scene = makeScene({ minutes: 22 * 60 });
  const panel = new BestiaryPanel(scene);
  panel.show();
  check('günlük varsayılan olarak Canavar Günlüğü sekmesinde açılır',
    texts(panel).join('\n').includes('CANAVAR GÜNLÜĞÜ'));
  panel.toggleMode();
  check('Sekme ile Av Rehberi sekmesine geçilir',
    panel.mode === 'wildlife' && panel.page === 0
      && texts(panel).join('\n').includes(`AV REHBERİ  ${names.length} tür`),
    texts(panel).slice(0, 4));
  const page1 = texts(panel).join('\n');
  check('Av Rehberi sayfalara bölünür (5 satır/sayfa)',
    panel.nav && panel.nav.pageTxt.text === `1 / ${Math.ceil(names.length / 5)}`,
    panel.nav && panel.nav.pageTxt.text);
  check('ilk sayfada Geyik, Tavşan, Tilki, Kurt ve Yaban Domuzu görünür',
    ['Geyik', 'Tavşan', 'Tilki', 'Kurt', 'Yaban Domuzu'].every((n) => page1.includes(n)), page1.slice(0, 400));
  check('hayvan satırı tür, biyom, saat penceresi ve XP gösterir',
    page1.includes('Saldırgan') && page1.includes('orman') && page1.includes('19:30-04:30')
      && page1.includes('XP 16'), page1);
  check('gece 22:00’de Kurt AKTİF, Tavşan UYKUDA durumundadır',
    panel._statusOf(wildlife.Wolf, 22 * 60, false, 'wildlife').text === 'AKTİF'
      && panel._statusOf(wildlife.Hare, 22 * 60, false, 'wildlife').text === 'UYKUDA'
      && page1.includes('AKTİF') && page1.includes('UYKUDA'));
  check('gündüz 12:00’de Kurt UYKUDA durumundadır',
    panel._statusOf(wildlife.Wolf, 12 * 60, false, 'wildlife').text === 'UYKUDA');
  check('00:00-24:00 penceresi (Yaban Domuzu) her saat aktiftir',
    panel._statusOf(wildlife.Boar, 3 * 60, false, 'wildlife').text === 'AKTİF'
      && panel._statusOf(wildlife.Boar, 23 * 60, false, 'wildlife').text === 'AKTİF');

  panel.setWildlifeKills({ Wolf: 2 });
  const withKills = texts(panel).join('\n');
  check('Av Rehberi tür bazlı av sayısını gösterir',
    withKills.includes('Avlanan: 2') && withKills.includes('Avlanan: 0'), withKills);
  check('Canavar avı sayacı Av Rehberi sayılarına karışmaz',
    panel.kills.size === 0 && panel.wildlifeKills.get('Wolf') === 2);

  check('panelde tıklanabilir sekme etiketi bulunur',
    panel.group.children.some((o) => o && o.text === '‹ Canavar Günlüğü' && (o._handlers.pointerup || []).length > 0));
  const tab = panel.group.children.find((o) => o && o.text === '‹ Canavar Günlüğü');
  if (tab) tab.emit('pointerup');
  check('sekme etiketi tıklanınca Canavar Günlüğü’ne dönülür',
    panel.mode === 'enemies' && texts(panel).join('\n').includes('CANAVAR GÜNLÜĞÜ')
      && panel.nav.pageTxt.text === '1 / 2');
  panel.toggleMode();
  panel.setPage(2);
  check('son sayfaya geçilebilir', panel.nav.pageTxt.text === '3 / 3', panel.nav.pageTxt.text);
  panel.close();
}

// --- 2. Av ölümü tür adını taşır, sahne sayacı besler ------------------------
{
  const system = new AnimalSystem();
  const wolf = system.createAnimal('Wolf', 0, 0, 1000);
  const result = system.applyDamage(wolf, 999, 'p1', 1100);
  check('sunucu av vuruşu sonucu tür adını taşır',
    result && result.name === 'Wolf' && result.killed === true, result);

  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
      setHealth(v, m) { this.health = Math.min(m || 100, v); }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'forest' },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  const hits = [];
  local.on('animalHit', (payload) => hits.push(payload));
  local._lastAnimalAttackAt = 0;
  local.localAnimals = [{ id: 'a1', name: 'Wolf', x: 0, y: 0, health: 10, maxHealth: 88 }];
  local._animalAttack({ targetId: 'a1' });
  check('çevrimdışı av vuruşu bildirimi tür adını taşır',
    hits.length === 1 && hits[0].name === 'Wolf' && hits[0].killed === true, hits);

  const sceneSrc = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('sahne av ölümünde Av Rehberi sayacını artırır',
    sceneSrc.includes('this.wildlifeKills = {}')
      && sceneSrc.includes('this.wildlifeKills[payload.name]')
      && sceneSrc.includes('setWildlifeKills(this.wildlifeKills)'));
  check('sahne Av Rehberi’nde Sekme ve yön tuşlarını panele iletir',
    sceneSrc.includes("event.key === 'Tab'") && sceneSrc.includes('toggleMode()')
      && sceneSrc.includes("event.key === 'ArrowLeft'") && sceneSrc.includes('setPage(this.bestiaryPanel.page + delta)'));
  const help = JSON.parse(fs.readFileSync(path.join(root, 'shared/gameplay.json'), 'utf8'))
    .help.sections.flatMap((s) => s.lines).join('\n');
  check('yardım metni Sekme ile Av Rehberi’ni anlatır',
    help.includes('Av Rehberi') && help.includes('Sekme'));
  const pauseSrc = fs.readFileSync(path.join(root, 'src/ui/PauseMenu.js'), 'utf8');
  check('duraklatma menüsü Canavar Günlüğü’nü açar (etiket taşmaz)',
    pauseSrc.includes("{ label: 'Canavar Günlüğü', action: () => { self.close(); if (self.callbacks.onOpenBestiary)"));
  const panelSrc = fs.readFileSync(path.join(root, 'src/ui/BestiaryPanel.js'), 'utf8');
  check('günlük paneli tıklanabilir sekme etiketi ve yön ipucu taşır',
    panelSrc.includes("toggleTab.on('pointerup', () => this.toggleMode())")
      && panelSrc.includes('←/→ veya tekerlek: sayfa'));
}

console.log(failed === 0 ? '\nAv Rehberi testi geçti' : `\nAv Rehberi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
