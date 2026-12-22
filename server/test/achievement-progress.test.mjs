// Başarım ilerleme sayaçları: paylaşılan kural, sunucu AchievementSystem,
// çevrimdışı LocalServer paritesi ve panelde ilerleme çubuğu/metni.
// Sunucu gerektirmez: node test/achievement-progress.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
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
global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, 'shared', name), 'utf8'));
const sharedFiles = {
  'world.json': readJson('world.json'),
  'gameplay.json': readJson('gameplay.json'),
  'economy.json': readJson('economy.json'),
  'wildlife.json': readJson('wildlife.json'),
  'creatures.json': readJson('creatures.json'),
  'environment.json': readJson('environment.json')
};
const fetchStub = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => body };
};
globalThis.fetch = fetchStub;
global.fetch = fetchStub;

const { ensureGameData, getAchievementsDefs, getEnemyDefs } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const { AchievementsPanel } = await import(new URL('../../src/ui/AchievementsPanel.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const Rules = require('../../shared/worldRules.js');

const defs = getAchievementsDefs();
const defById = new Map(defs.map((def) => [def.id, def]));

// --- 1. Paylaşılan kural ---------------------------------------------------
{
  const state = {
    unlocked: new Set(['first_tree']),
    trees: 1,
    killsByName: { 'Mor Canavar': 2, 'Ateş Canavarı': 1, 'Kırmızı Beyin': 1 },
    killsByWeapon: { 'bow|Ateş Canavarı': 1 },
    animalKillsByName: { Boar: 2, Rabbit: 1 },
    crafts: 3,
    craftedItems: { tent: 1 },
    days: 2,
    bloodMoonKills: 5,
    maxDistance: 4200,
    pack: { enemy: 'Kırmızı Beyin', count: 2, target: 4 }
  };
  const ctx = { enemyNames: ['Mor Canavar', 'Ateş Canavarı', 'Kırmızı Beyin'] };
  const p = (id) => Rules.achievementProgress(defById.get(id), state, ctx);

  check('açılmış başarım tamamlanmış görünür',
    p('first_tree') && p('first_tree').done === true
      && p('first_tree').current === 1 && p('first_tree').target === 1,
    p('first_tree'));
  check('toplam canavar avı ilerlemesi (4/25)',
    p('veteran').current === 4 && p('veteran').target === 25 && !p('veteran').done,
    p('veteran'));
  check('her türden av ilerlemesi en düşük türü alır (1/3)',
    p('monster_collector').current === 1 && p('monster_collector').target === 3,
    p('monster_collector'));
  check('hayvan avı toplamı ve tür bazlı ilerleme',
    p('hunter').current === 3 && p('hunter').target === 15
      && p('boar_slayer').current === 2 && p('boar_slayer').target === 4,
    { hunter: p('hunter'), boar: p('boar_slayer') });
  check('üretim, tarif, gün, kanlı ay, keşif ilerlemeleri',
    p('first_craft').current === 1 && p('first_craft').target === 1
      && p('home_sweet_home').done === false && p('home_sweet_home').current === 1
      && p('survive_5_days').current === 2 && p('survive_5_days').target === 5
      && p('blood_moon_hunter').current === 5 && p('blood_moon_hunter').target === 8
      && p('deep_wanderer').current === 4200 && p('deep_wanderer').target === 16000,
    { craft: p('first_craft'), days: p('survive_5_days'), deep: p('deep_wanderer') });
  check('silahla av ilerlemesi ve sürü hedefi',
    p('real_marksman').current === 1 && p('real_marksman').target === 1
      && p('brain_pack').current === 2 && p('brain_pack').target === 4,
    { marksman: p('real_marksman'), pack: p('brain_pack') });
  check('sayaç tutulmayan başarımlar null döner',
    p('storm_angler') === null && p('first_pvp') === null
      && p('blood_moon_survivor') === null);
  check('ilerleme hedefi aşmaz (kırpılır)',
    p('first_craft').current === 1);
}

// --- 2. Sunucu AchievementSystem.progressOf --------------------------------
{
  const system = new AchievementSystem();
  const clock = { now: () => 1000, state: () => ({ bloodMoon: false }) };
  system.register('s1', clock, []);
  system.register('s2', clock, []);
  check('kayıtsız oyuncuda boş ilerleme listesi', system.progressOf('yok').length === 0);

  const enemyNames = GameData.enemyNames();
  for (const name of enemyNames) {
    system.recordKillEnemy('s1', { name }, clock);
    system.recordKillEnemy('s1', { name }, clock);
  }
  system.recordKillEnemy('s1', { name: 'Mor Canavar' }, clock); // Mor Canavar 3
  system.recordKillEnemy('s1', { name: 'Ateş Canavarı', weaponId: 'bow' }, clock);
  system.recordKillAnimal('s1', { name: 'Boar' }, clock);
  system.recordKillAnimal('s1', { name: 'Boar' }, clock);
  system.recordCraft('s1', 'stone_sword');
  system.recordPosition('s1', 1000, 0);

  const entries = system.progressOf('s1');
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  check('progressOf tüm izlenebilir başarımlar için kayıt döner',
    entries.length >= 15 && byId.has('veteran') && byId.has('deep_wanderer')
      && byId.has('home_sweet_home'),
    { count: entries.length });
  check('sunucu sayaçları doğru: veteran, avcı, domuz, keşif',
    byId.get('veteran').current === enemyNames.length * 2 + 2
      && byId.get('veteran').target === 25
      && byId.get('hunter').current === 2 && byId.get('hunter').target === 15
      && byId.get('boar_slayer').current === 2 && byId.get('boar_slayer').target === 4
      && byId.get('deep_wanderer').current === 1000
      && byId.get('deep_wanderer').target === 16000,
    { veteran: byId.get('veteran'), hunter: byId.get('hunter'),
      deep: byId.get('deep_wanderer') });
  check('sunucu açılan başarımları done=true işaretler',
    byId.get('first_monster').done === true
      && byId.get('first_hunt').done === true
      && byId.get('first_craft').done === true
      && byId.get('real_marksman').done === true
      && byId.get('monster_collector').done === false,
    { monster: byId.get('first_monster'), collector: byId.get('monster_collector') });
  check('her tür av ilerlemesi en az avlanan türü gösterir (2/3)',
    byId.get('monster_collector').current === 2
      && byId.get('monster_collector').target === 3,
    byId.get('monster_collector'));
}

// --- 3. Çevrimdışı LocalServer paritesi ------------------------------------
function makeLocalScene() {
  return {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false },
    session: {
      xp: 0, gold: 0,
      addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
      addGold(amount) { this.gold += amount; return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
}
{
  const local = new LocalServer(makeLocalScene());
  const fired = [];
  local.on('achievementProgress', (data) => fired.push(data));

  const enemyNames = Object.keys(getEnemyDefs() || {});
  for (const name of enemyNames) {
    for (let i = 0; i < 2; i++) local._recordEnemyKill({ name, x: 0, y: 0 });
  }
  local._recordEnemyKill({ name: 'Ateş Canavarı', x: 0, y: 0 }, 'bow');
  local.achievements.delete('real_marksman');
  local._recordAnimalKill({ name: 'Boar', x: 0, y: 0 });
  local._recordAnimalKill({ name: 'Boar', x: 0, y: 0 });
  local.treesChopped = 1;
  local.craftsMade = 2;
  local.craftedItems.tent = 1;
  local.maxDistance = 2000;
  local.surviveDays = 3;
  local.bloodMoonKills = 4;
  local._unlockByTrigger('chop');
  local._unlockByTrigger('craft_item', (achievement) => achievement.itemId === 'tent');

  local.emit('achievementsProgress', {});
  check('LocalServer istek üzerine achievementProgress olayı yayınlar',
    fired.length === 1 && Array.isArray(fired[0].entries), fired.length);
  const entries = fired[0].entries;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  check('çevrimdışı ilerleme sunucuyla aynı alanları döndürür',
    byId.get('veteran') && byId.get('veteran').target === 25
      && byId.get('hunter') && byId.get('hunter').current === 2
      && byId.get('boar_slayer') && byId.get('boar_slayer').current === 2
      && byId.get('first_tree') && byId.get('first_tree').done === true
      && byId.get('home_sweet_home') && byId.get('home_sweet_home').current === 1
      && byId.get('deep_wanderer') && byId.get('deep_wanderer').current === 2000
      && byId.get('survive_5_days') && byId.get('survive_5_days').current === 3
      && byId.get('blood_moon_hunter') && byId.get('blood_moon_hunter').current === 4,
    { keys: Array.from(byId.keys()) });
  const serverNames = GameData.enemyNames();
  const expectedMonster = 2; // tüm türlerde 2
  check('çevrimdışı her tür av ilerlemesi tür sayısını hesaba katar',
    byId.get('monster_collector').current === expectedMonster
      && byId.get('monster_collector').target === 3
      && serverNames.length > 0,
    byId.get('monster_collector'));
}

// --- 4. Panel: ilerleme çubuğu ve metni ------------------------------------
function makeDisplay(x, y, w = 0, h = 0, text = '') {
  return {
    x, y, w, h, text, visible: true, alpha: 1, destroyed: false, fill: null,
    _handlers: {},
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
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
function makePanelScene() {
  const inputHandlers = {};
  const input = {
    _handlers: inputHandlers,
    on(ev, fn) { (inputHandlers[ev] = inputHandlers[ev] || []).push(fn); },
    off(ev, fn) { inputHandlers[ev] = (inputHandlers[ev] || []).filter((f) => f !== fn); },
    emit(ev, ...args) { for (const fn of (inputHandlers[ev] || []).slice()) fn(...args); }
  };
  return {
    cameras: { main: { width: 1280, height: 720 } },
    input,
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
      text(x, y, value) {
        return makeDisplay(x, y, 10, 20, String(value));
      }
    }
  };
}
function panelTexts(panel) {
  return panel.group.children
    .filter((obj) => obj && typeof obj.text === 'string' && obj.visible !== false)
    .map((obj) => obj.text);
}

{
  const scene = makePanelScene();
  const panel = new AchievementsPanel(scene);
  panel.setProgress([
    { id: 'monster_collector', current: 1, target: 3, done: false },
    { id: 'veteran', current: 10, target: 25, done: false },
    { id: 'first_tree', current: 1, target: 1, done: true }
  ]);
  panel.setUnlocked(['first_tree']);
  panel.show();

  check('ilk sayfada kilitli başarımın ilerleme metni görünür',
    panelTexts(panel).includes('1 / 3'), panelTexts(panel).slice(0, 12));
  check('ilerleme çubuğu doğru oranda dolar (600px * 1/3 = 200px)',
    panel.group.children.some((obj) => obj && obj.fill === 0xb88cff && obj.w === 200),
    panel.group.children.filter((obj) => obj && obj.fill === 0xb88cff).map((obj) => obj.w));
  check('açılmış başarımda ilerleme çubuğu çizilmez',
    !panelTexts(panel).includes('1 / 1'));

  // Sayfa değişince ilerleme korunur (veteran 3. sayfada).
  panel.setPage(2);
  check('sonraki sayfada veteran ilerlemesi görünür',
    panelTexts(panel).includes('10 / 25')
      && panel.group.children.some((obj) => obj && obj.fill === 0xb88cff && obj.w === 240),
    panel.group.children.filter((obj) => obj && obj.fill === 0xb88cff).map((obj) => obj.w));

  // İlerleme güncellenince panel aynı sayfada tazelenir.
  panel.setProgress([{ id: 'veteran', current: 24, target: 25, done: false }]);
  check('ilerleme artınca çubuk ve metin güncellenir',
    panelTexts(panel).includes('24 / 25')
      && panel.group.children.some((obj) => obj && obj.fill === 0xb88cff && obj.w === 576),
    panel.group.children.filter((obj) => obj && obj.fill === 0xb88cff).map((obj) => obj.w));

  // Aynı ilerleme tekrar gelirse grup yeniden kurulmaz.
  const groupBefore = panel.group;
  panel.setProgress([{ id: 'veteran', current: 24, target: 25, done: false }]);
  check('değişmeyen ilerleme gereksiz yeniden çizim yapmaz',
    panel.group === groupBefore);

  // Başarım açılınca ilerleme çubuğu kalkar.
  panel.setUnlocked(['first_tree', 'veteran']);
  check('açılan başarımın ilerleme çubuğu kaldırılır',
    !panelTexts(panel).includes('24 / 25')
      && !panel.group.children.some((obj) => obj && obj.fill === 0xb88cff));
  panel.close();
}

console.log(failed === 0 ? '\nBaşarım ilerleme testi geçti' : `\nBaşarım ilerleme testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
