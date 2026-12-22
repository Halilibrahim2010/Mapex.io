// Çadır (yeniden doğuş çapası) testleri: JSON tanımı/tarif/dükkan/başarım,
// paylaşılan doğuş noktası kuralı (çadır yakını, engelden kaçma), sunucu
// envanter yerleştirme akışı ve çevrimdışı (LocalServer) paritesi.
// Sunucu gerektirmez: node test/tent.test.mjs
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

global.Phaser = {
  Math: { DegToRad: (deg) => (deg * Math.PI) / 180 },
  Physics: { Arcade: { Sprite: class {} } }
};

const objectSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
const gameplaySource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
const economySource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'economy.json'), 'utf8'));
const wildlifeSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'wildlife.json'), 'utf8'));
const creaturesSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'creatures.json'), 'utf8'));
const sharedFiles = {
  'world.json': objectSource,
  'gameplay.json': gameplaySource,
  'economy.json': economySource,
  'wildlife.json': wildlifeSource,
  'creatures.json': creaturesSource
};
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const Rules = require('../../shared/worldRules.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameWorld } = require('../game/GameWorld.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

// --- 1. Tanım, tarif, dükkan, başarım, yardım -------------------------------
{
  const def = GameData.def('tent');
  check('çadır tanımlı, yerleştirilebilir ve yeniden doğuş çapası',
    Boolean(def && def.placeable && def.placeable.respawnAnchor === true
      && def.placeable.collider && def.placeable.collider.w > 0
      && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))),
    def && def.placeable);
  check('çadır sığınak ışığı taşır', Boolean(def.light && def.light.radius > 0), def.light);
  const recipe = CraftingData.getRecipe('tent');
  check('çadır tarifi odun + deri + çubuk ister',
    Boolean(recipe) && recipe.inputs.some((i) => i.itemId === 'wood')
      && recipe.inputs.some((i) => i.itemId === 'hide')
      && recipe.inputs.some((i) => i.itemId === 'stick')
      && recipe.output.itemId === 'tent',
    recipe);
  const shop = GameData.shopDefs();
  const sell = GameData.shopSellDefs();
  check('çadır dükkanda alınır ve satılır',
    shop.some((entry) => entry.itemId === 'tent' && entry.price > 0)
      && sell.some((entry) => entry.itemId === 'tent' && entry.price > 0));
  const achievements = GameData.achievementsDefs().achievements || [];
  check('çadır üretimi başarımı tanımlı',
    achievements.some((a) => a.trigger === 'craft_item' && a.itemId === 'tent'));
  const help = JSON.stringify(GameData.helpDefs ? GameData.helpDefs() : gameplaySource.help);
  check('yardım metni çadırla yeniden doğuşu anlatır', help.includes('Çadır kur'));
}

// --- 2. Paylaşılan doğuş noktası kuralı -------------------------------------
{
  const anchor = { x: 1000, y: -500 };
  const point = Rules.pickRespawnPoint({
    anchors: [anchor],
    from: { x: 1000, y: -500 },
    isBlocked: () => false,
    random: () => 0.5
  });
  const dist = Math.hypot(point.x - anchor.x, point.y - anchor.y);
  check('çadır varken doğuş noktası çadırın yakınında ve ızgaraya hizalı',
    dist >= 64 && dist <= 260 && point.x % 32 === 0 && point.y % 32 === 0,
    { point, dist });

  const nearAnchor = { x: 64, y: 64 };
  const farAnchor = { x: 2000, y: 2000 };
  const nearest = Rules.pickRespawnPoint({
    anchors: [farAnchor, nearAnchor],
    from: { x: 0, y: 0 },
    isBlocked: () => false,
    random: () => 0.5
  });
  check('ölüm noktasına en yakın çadır tercih edilir',
    Math.hypot(nearest.x - nearAnchor.x, nearest.y - nearAnchor.y) < 400,
    nearest);

  const blocked = (x, y) => Math.abs(x - 1000) < 180 && Math.abs(y + 500) < 180;
  const safe = Rules.pickRespawnPoint({
    anchors: [anchor],
    from: anchor,
    isBlocked: blocked,
    random: () => 0.5
  });
  check('çadır çevresindeki engelli alanlar atlanır',
    !blocked(safe.x, safe.y) && Math.hypot(safe.x - anchor.x, safe.y - anchor.y) < 500,
    safe);

  const blockedPoint = Rules.pickRespawnPoint({
    anchors: [{ x: 0, y: 0 }],
    isBlocked: (x, y) => Math.hypot(x, y) < 400,
    random: () => 0.5,
    attempts: 3
  });
  check('tüm çevre engelliyse genel rastgele doğuşa düşülür',
    blockedPoint.x % 32 === 0 && blockedPoint.y % 32 === 0 && Math.hypot(blockedPoint.x, blockedPoint.y) >= 400,
    blockedPoint);
}

// --- 3. Sunucu envanter yerleştirme / geri alma -----------------------------
{
  const store = new InventoryStore(new GameWorld());
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  inv.slots[0] = GameData.makeSlotStack('tent', 1);
  const placed = store.placeItem('s1', 'tent', 120, 240);
  check('çadır envanterden düşüp dünyaya eklenir',
    Boolean(placed) && placed.placed.itemId === 'tent'
      && placed.placed.x === 120 && placed.placed.y === 240
      && !inv.slots.some((slot) => slot && slot.itemId === 'tent'),
    placed && placed.placed);
  const removed = store.removePlaced('s1', placed.placed.id);
  check('yerleştirilmiş çadır envantere geri alınır',
    Boolean(removed) && inv.slots.some((slot) => slot && slot.itemId === 'tent'),
    removed && removed.snapshot);
}

// --- 4. Çevrimdışı (LocalServer) doğuş noktası ------------------------------
{
  const scene = {
    playerName: 'Test',
    player: { x: 811, y: 111, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
    layer: { colliders: [] },
    session: {
      xp: 0, gold: 0,
      addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
      addGold(amount) { this.gold += amount; return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local.placed = [
    { id: 'pl1', itemId: 'tent', x: 800, y: 93 },
    { id: 'pl2', itemId: 'tent', x: -3200, y: -3200 }
  ];
  const point = local._pickRespawnPoint();
  check('çevrimdışı doğuş en yakın çadırın yanına düşer',
    Math.hypot(point.x - 800, point.y - 93) < 320
      && point.x % 32 === 0 && point.y % 32 === 0,
    point);
  local.placed = [];
  const randomPoint = local._pickRespawnPoint();
  check('çadır yokken çevrimdışı doğuş eski rastgele davranışını korur',
    randomPoint.x % 32 === 0 && randomPoint.y % 32 === 0
      && randomPoint.x >= -3200 && randomPoint.x <= 3200,
    randomPoint);
}

// --- 5. Başarım tetiklemesi -------------------------------------------------
{
  const system = new AchievementSystem();
  const unlocked = [];
  system.onUnlock = (socketId, def) => unlocked.push({ socketId, id: def.id });
  system.register('p1', { now: () => Date.now() });
  system.recordCraft('p1', 'tent');
  check('çadır üretince Evim Tatlı Evim başarımı açılır',
    unlocked.some((entry) => entry.id === 'home_sweet_home'), unlocked);
}

console.log(failed === 0 ? '\nÇadır testi geçti' : `\nÇadır testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
