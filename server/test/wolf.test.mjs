// Gece kurdu (Wolf) testleri: tanım/görseller, gece doğuş penceresi, saldırgan
// davranış, Kurt Dişi ganimeti + dükkan, Gece Avcısı başarımı, ölüm mesajları
// ve çevrimdışı LocalServer paritesi.
// Sunucu gerektirmez: node test/wolf.test.mjs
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

const { ensureGameData, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const { AnimalSystem } = require('../game/AnimalSystem.js');
const { WorldCollision } = require('../game/WorldCollision.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

// --- 1. Tanım, görseller ve ganimet -----------------------------------------
{
  const def = GameData.animalDef('Wolf');
  check('Kurt tanımı var ve Türkçe adı "Kurt"',
    Boolean(def && def.displayName === 'Kurt'), def && def.displayName);
  check('Kurt saldırgan ve gece penceresinde (19:30-04:30) doğar',
    Boolean(def && def.temperament === 'aggressive'
      && def.spawn && def.spawn.startTime === '19:30' && def.spawn.endTime === '04:30'
      && def.spawn.biomes.includes('forest') && def.spawn.biomes.includes('plains')),
    def && def.spawn);
  check('Kurt saldırı hasarı ve menzili tanımlı',
    Boolean(def && def.stats && def.stats.damage === 16
      && def.attack && def.attack.hitRange > 0 && def.attack.cooldownMs > 0),
    def && def.attack);
  const sheets = Object.keys((def && def.sprites) || {});
  check('Kurt animasyon sayfaları diskte var (5 sayfa)',
    sheets.length === 5 && sheets.every((file) => fs.existsSync(path.join(root, file))),
    sheets);
  check('Kurt saldırı animasyonu koşu sayfasını kullanır',
    Boolean(def.anims && def.anims.attack && def.anims.attack.sheet === def.anims.run.sheet));

  const fang = GameData.def('wolf_fang');
  check('Kurt Dişi eşyası tanımlı ve görseli diskte',
    Boolean(fang && fang.name === 'Kurt Dişi'
      && fang.sprite && fs.existsSync(path.join(root, fang.sprite.textures[0]))),
    fang);
  check('Kurt ganimeti çiğ et, deri ve Kurt Dişi içerir',
    Boolean(def && Array.isArray(def.loot)
      && def.loot.some((entry) => entry.itemId === 'raw_meat')
      && def.loot.some((entry) => entry.itemId === 'hide')
      && def.loot.some((entry) => entry.itemId === 'wolf_fang' && entry.chance > 0)),
    def && def.loot);
  check('Kurt Dişi dükkanda satılır',
    (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'wolf_fang' && entry.price > 0));
}

// --- 2. Başarım ve ölüm mesajları -------------------------------------------
{
  const achDef = (GameData.achievementsDefs().achievements || [])
    .find((ach) => ach.id === 'wolf_hunter');
  check('Gece Avcısı başarımı 5 kurt avına bağlı',
    Boolean(achDef && achDef.trigger === 'kill_animal_type'
      && achDef.animal === 'Wolf' && achDef.count === 5 && achDef.gold > 0
      && achDef.name === 'Gece Avcısı'), achDef);
  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, defn) => unlocked.push(defn.id);
  ach.register('p1', { now: () => Date.now() });
  for (let i = 0; i < 4; i++) ach.recordKillAnimal('p1', { name: 'Wolf' });
  check('4 kurtta Gece Avcısı açılmaz', !unlocked.includes('wolf_hunter'));
  ach.recordKillAnimal('p1', { name: 'Wolf' });
  check('5 kurtta Gece Avcısı açılır', unlocked.includes('wolf_hunter'));

  const msgs = sharedFiles['gameplay.json'].events.deathMessages.animal.Wolf;
  check('Kurt ölüm mesajları Türkçe tanımlı',
    Array.isArray(msgs) && msgs.length >= 2);
  const help = sharedFiles['gameplay.json'].help.sections.flatMap((s) => s.lines).join('\n');
  check('yardım metni kurt penceresini ve ganimetini anlatır',
    help.includes('Kurtlar gece') && help.includes('Kurt Dişi'));
}

// --- 3. Sunucu: pencere, doğuş ve saldırı -----------------------------------
{
  const collision = new WorldCollision();
  const system = new AnimalSystem(collision);
  const noon = { getTimeString: () => '12:00', now: () => 12 * 60 * 60 * 1000 };
  const night = { getTimeString: () => '22:00', now: () => 22 * 60 * 60 * 1000 };
  system.clock = noon;
  system.refreshWindows();
  check('Kurt gündüz etkin değil', system.isActive('Wolf') === false);
  system.clock = night;
  system.refreshWindows();
  check('Kurt gece etkin', system.isActive('Wolf') === true);
  check('şafakta (05:00) kurt pencere dışında', (() => {
    system.clock = { getTimeString: () => '05:00', now: () => 5 * 60 * 60 * 1000 };
    system.refreshWindows();
    return system.isActive('Wolf') === false;
  })());

  const wolf = system.createAnimal('Wolf', 0, 0, 1000);
  check('Kurt tam canla doğar (88)', wolf.health === 88 && wolf.maxHealth === 88, wolf.health);
  const hits = [];
  system.onAttackPlayer = (target, damage, at, animal) => hits.push({ damage, name: animal.name });
  system.startAttack(wolf, 2000);
  check('Kurt saldırısı 16 hasar için bekleyen vuruş oluşturur',
    wolf.anim === 'attack' && wolf.pendingAttack && wolf.pendingAttack.damage === 16,
    wolf.pendingAttack);
  system.resolveAttack(wolf, [{ id: 'p1', x: 30, y: 0, health: 100 }], 2300);
  check('menzildeki oyuncuya Kurt saldırısı iletilir',
    hits.length === 1 && hits[0].damage === 16 && hits[0].name === 'Wolf', hits);
  system.resolveAttack(wolf, [{ id: 'p1', x: 300, y: 0, health: 100 }], 2400);
  check('menzil dışındaki oyuncuya saldırı iletilmez', hits.length === 1, hits);
}

// --- 4. Çevrimdışı LocalServer: pencere, av ödülü, başarım ------------------
function makeScene() {
  return {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
      setHealth(value, max) { this.health = Math.min(max || 100, value); }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'forest' },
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
  const local = new LocalServer(makeScene());
  local._gameMinutes = () => 22 * 60;
  check('çevrimdışı Kurt gece etkin', local._animalWindowActive('Wolf') === true);
  local._gameMinutes = () => 12 * 60;
  check('çevrimdışı Kurt gündüz etkin değil', local._animalWindowActive('Wolf') === false);

  const originalRandom = Math.random;
  Math.random = () => 0.1;
  try {
    local._recordAnimalKill({ name: 'Wolf', x: 10, y: 20 });
  } finally {
    Math.random = originalRandom;
  }
  const ids = local.drops.map((drop) => drop.itemId);
  check('çevrimdışı Kurt avı çiğ et, deri ve Kurt Dişi düşürür',
    ids.includes('raw_meat') && ids.includes('hide') && ids.includes('wolf_fang'), ids);
  for (let i = 0; i < 4; i++) local._recordAnimalKill({ name: 'Wolf', x: 10, y: 20 });
  check('çevrimdışı 5. kurtta Gece Avcısı açılır', local.achievements.has('wolf_hunter'),
    [...local.achievements]);
}

console.log(failed === 0 ? '\nKurt testi geçti' : `\nKurt testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
