// Kum Hayaleti (çöl yaratığı), Çöl Camı ve Çöl Şerbeti testleri: tanımlar +
// varlıklar, tarif/başarım/dükkan, biyom kısıtlı doğum (sunucu + çevrimdışı)
// ve tüketim etkileri.
// Sunucu gerektirmez: node test/sand-wraith.test.mjs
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

const { ensureGameData, getEnemyDefs, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { EnemySystem } = require('../game/EnemySystem.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const { WorldCollision } = require('../game/WorldCollision.js');

// --- 1. Tanımlar ve varlıklar ----------------------------------------------
{
  const characters = sharedFiles['world.json'].characters;
  check('Char 20 sprite listesinde ve diskte',
    characters.files.includes('20.png')
      && fs.existsSync(path.join(root, 'assets/Characters/Char 20/20.png')));
  check('seçilebilir karakter sayısı değişmedi (14)', characters.count === 14);

  const def = GameData.enemyDef('Kum Hayaleti');
  check('Kum Hayaleti yaratık tanımında var', Boolean(def));
  check('Kum Hayaleti char20 kullanır ve yalnızca çölde doğar',
    Boolean(def && def.charKey === 'char20' && def.spawn
      && Array.isArray(def.spawn.biomes) && def.spawn.biomes.includes('desert')
      && def.spawn.biomes.length === 1
      && def.spawn.maxAlive > 0 && def.spawn.ratePerSecond > 0),
    def && def.spawn);
  check('Kum Hayaleti Çöl Camı düşürür',
    Boolean(def && Array.isArray(def.loot)
      && def.loot.some((entry) => entry.itemId === 'sand_glass')
      && def.loot.every((entry) => GameData.def(entry.itemId))),
    def && def.loot);

  const glass = GameData.def('sand_glass');
  const sherbet = GameData.def('sand_sherbet');
  check('Çöl Camı ve Çöl Şerbeti tanımlı, görselleri diskte',
    Boolean(glass && sherbet
      && fs.existsSync(path.join(root, glass.sprite.textures[0]))
      && fs.existsSync(path.join(root, sherbet.sprite.textures[0]))));
  check('Çöl Şerbeti can, enerji ve kısa hız artışı verir',
    Boolean(sherbet.consume && sherbet.consume.health > 0 && sherbet.consume.energy > 0
      && sherbet.consume.speedBoost && sherbet.consume.speedBoost.multiplier > 1
      && sherbet.consume.speedBoost.durationMs > 0
      && sherbet.consume.cooldownMs > 0), sherbet.consume);

  const recipe = CraftingData.getRecipe('sand_sherbet');
  check('Çöl Şerbeti tarifi Çöl Camı ister',
    Boolean(recipe && recipe.inputs.some((input) => input.itemId === 'sand_glass')
      && recipe.output.itemId === 'sand_sherbet'), recipe);
  check('Çöl Serinliği başarımı Çöl Şerbeti üretimine bağlı',
    (GameData.achievementsDefs().achievements || []).some((ach) =>
      ach.id === 'sand_cooler' && ach.trigger === 'craft_item'
      && ach.itemId === 'sand_sherbet' && ach.gold > 0));
  check('Çöl Şerbeti dükkanda alınır/satılır, Çöl Camı satılır',
    (GameData.shopDefs() || []).some((entry) => entry.itemId === 'sand_sherbet')
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'sand_sherbet')
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'sand_glass'));
}

// --- 2. Sunucu: biyom kısıtlı doğum ----------------------------------------
{
  const system = new EnemySystem();
  const config = GameData.enemyDef('Kum Hayaleti');
  const player = { id: 'p1', x: 0, y: 0, health: 100, viewport: { width: 960, height: 540 } };
  // Tüm noktalar orman biyomunda: Kum Hayaleti doğmamalı.
  const originalBiome = system.worldCollision.biomeAt.bind(system.worldCollision);
  system.worldCollision.biomeAt = () => 'forest';
  const forestPoint = system.pickSpawnPoint(player, config);
  check('orman biyomunda Kum Hayaleti doğum noktası bulunamaz', forestPoint === null, forestPoint);

  // Çöl biyomunda nokta bulunur ve görüş alanı dışındadır.
  system.worldCollision.biomeAt = () => 'desert';
  const desertPoint = system.pickSpawnPoint(player, config);
  check('çöl biyomunda görüş dışı doğum noktası bulunur',
    Boolean(desertPoint && Math.hypot(desertPoint.x, desertPoint.y) >= 240
      && (Math.abs(desertPoint.x) > 480 || Math.abs(desertPoint.y) > 270)),
    desertPoint);
  system.worldCollision.biomeAt = originalBiome;

  // Sahte biyomla spawnForConfig: ormanda 0, çölde 1 düşman.
  const makeSystemWithBiome = (biome) => {
    const sys = new EnemySystem();
    sys.worldCollision.biomeAt = () => biome;
    return sys;
  };
  const forestSys = makeSystemWithBiome('forest');
  const forestSpawn = forestSys.spawnForConfig('Kum Hayaleti', config, [player], 1000);
  check('orman biyomunda Kum Hayaleti doğmaz',
    forestSpawn === 0 && forestSys.enemies.size === 0, forestSpawn);
  const desertSys = makeSystemWithBiome('desert');
  const desertSpawn = desertSys.spawnForConfig('Kum Hayaleti', config, [player], 1000);
  check('çöl biyomunda Kum Hayaleti doğar',
    desertSpawn === 1 && desertSys.enemies.size === 1, desertSpawn);
}

// --- 3. Çevrimdışı LocalServer: biyom kısıtı + ganimet + şerbet ------------
function makeScene(biome = 'desert') {
  return {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 50, maxHealth: 100,
      viewport: { width: 960, height: 540 },
      setHealth(value, max) { this.health = Math.min(max, value); this.maxHealth = max; }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => biome },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
}

{
  // Ormanda doğal doğum yok (zaman ve kanlı ay ayarlarına rağmen).
  const forest = new LocalServer(makeScene('forest'));
  // Saat 12:00: Ateş Canavarı penceresinde, diğerleri kapalı; Kum Hayaleti ormanda yok.
  for (let i = 0; i < 200; i++) forest._updateLocalEnemySpawns(50);
  const forestWraiths = forest.localEnemies.filter((enemy) => enemy.name === 'Kum Hayaleti');
  check('çevrimdışı ormanda Kum Hayaleti doğmaz', forestWraiths.length === 0, forestWraiths.length);

  // Çölde doğal doğum gerçekleşir ve hepsi görüş alanı dışındadır.
  // Rastgeleliği sabitle: test zamanlayıcı hızına bağlı kalmasın.
  const desert = new LocalServer(makeScene('desert'));
  let spawnedAny = false;
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    for (let i = 0; i < 400; i++) {
      desert._updateLocalEnemySpawns(50);
      if (desert.localEnemies.some((enemy) => enemy.name === 'Kum Hayaleti')) {
        spawnedAny = true;
        break;
      }
    }
  } finally {
    Math.random = originalRandom;
  }
  const wraiths = desert.localEnemies.filter((enemy) => enemy.name === 'Kum Hayaleti');
  check('çevrimdışı çölde Kum Hayaleti doğal olarak doğar',
    spawnedAny && wraiths.length > 0 && wraiths.length <= 4, wraiths.length);
  check('doğal düşmanlar görüş alanı dışında, canlı ve natural işaretli doğar',
    wraiths.every((enemy) => enemy.natural === true && enemy.health > 0
      && (Math.abs(enemy.x) > 480 || Math.abs(enemy.y) > 270)),
    wraiths.map((enemy) => [Math.round(enemy.x), Math.round(enemy.y)]));

  // Görülüp dışarı çıkan doğal düşman despawn süresi sonunda silinir.
  const seen = wraiths[0];
  seen.x = 1000;
  seen.y = 0;
  seen.seenInside = true;
  seen.createdAt = Date.now();
  seen.outsideSince = Date.now() - 10000;
  const before = desert.localEnemies.length;
  desert._updateLocalEnemySpawns(50);
  check('görülüp uzaklaşan doğal düşman despawn olur',
    !desert.localEnemies.includes(seen) && desert.localEnemies.length < before,
    { before, after: desert.localEnemies.length });

  // Çöl Camı düşüren düşman öldürünce yere Çöl Camı serpilir.
  const localScene = makeScene('desert');
  const local = new LocalServer(localScene);
  local._recordEnemyKill({ id: 'e1', name: 'Kum Hayaleti', x: 10, y: 20 });
  check('Kum Hayaleti ölünce Çöl Camı düşer',
    local.drops.some((drop) => drop.itemId === 'sand_glass'), local.drops);

  // Çöl Şerbeti içilince can/enerji/hız artışı bildirilir, envanterden düşer.
  const consumed = [];
  local.on('itemConsumed', (payload) => consumed.push(payload));
  local.inventory[0] = { itemId: 'sand_sherbet', count: 1 };
  local._consume({ itemId: 'sand_sherbet' });
  check('Çöl Şerbeti tüketimi canı artırır ve hız etkisi bildirir',
    consumed.length === 1 && local.scene.player.health === 85
      && consumed[0].energy === 45
      && consumed[0].speedBoost && consumed[0].speedBoost.multiplier > 1
      && !local.inventory.some((slot) => slot && slot.itemId === 'sand_sherbet'),
    { consumed, health: local.scene.player.health });
  local._lastConsumeAt = 0;
  local.inventory[0] = { itemId: 'sand_sherbet', count: 1 };
  local._consume({ itemId: 'sand_sherbet' });
  local._lastConsumeAt = 0;
  local.inventory[0] = { itemId: 'sand_sherbet', count: 1 };
  local._consume({ itemId: 'sand_sherbet' });
  local._lastConsumeAt = 0;
  local.inventory[0] = { itemId: 'sand_sherbet', count: 1 };
  local._consume({ itemId: 'sand_sherbet' });
  // Üretim başarımı: sand_sherbet üretmek sand_cooler başarımını açar.
  const achievements = new AchievementSystem();
  const clock = { now: () => 1000, state: () => ({ bloodMoon: false }) };
  achievements.register('s1', clock, []);
  const unlocked = [];
  achievements.onUnlock = (socketId, def) => unlocked.push(def.id);
  achievements.recordCraft('s1', 'sand_sherbet');
  check('Çöl Şerbeti üretmek Çöl Serinliği başarımını açar',
    unlocked.includes('sand_cooler'), unlocked);
}

console.log(failed === 0 ? '\nKum Hayaleti testi geçti' : `\nKum Hayaleti testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
