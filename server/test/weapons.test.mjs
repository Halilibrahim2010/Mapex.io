// Melee silah çeşitleri (mızrak / balyoz) testleri: ortak vuruş profili
// (menzil, bekleme, enerji, hasar), JSON tanımları, tarifler, onarım,
// dükkan, sunucu doğrulaması ve çevrimdışı (LocalServer) paritesi.
// Sunucu gerektirmez: node test/weapons.test.mjs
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
const { EnemySystem } = require('../game/EnemySystem.js');
const { AnimalSystem } = require('../game/AnimalSystem.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameWorld } = require('../game/GameWorld.js');

// --- 1. Tanımlar, asset'ler, tarifler, dükkan -------------------------------
{
  const ids = ['wood_spear', 'stone_spear', 'stone_maul'];
  for (const id of ids) {
    const def = GameData.def(id);
    check(`${id} tanımlı ve sprite dosyası var`,
      Boolean(def && def.weapon && def.durability && def.maxStack === 1
        && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))),
      def);
  }
  const woodSpear = GameData.def('wood_spear');
  const stoneSpear = GameData.def('stone_spear');
  const maul = GameData.def('stone_maul');
  check('mızrak menzil bonusu taşır, balyoz daha yavaş ve ağır vurur',
    woodSpear.weapon.rangeBonus > 20
      && stoneSpear.weapon.rangeBonus > woodSpear.weapon.rangeBonus
      && maul.weapon.damageBonus > stoneSpear.weapon.damageBonus
      && maul.weapon.cooldownMs > stoneSpear.weapon.cooldownMs,
    { woodSpear: woodSpear.weapon, stoneSpear: stoneSpear.weapon, maul: maul.weapon });

  for (const [id, inputs] of [
    ['wood_spear', [{ itemId: 'stick', count: 2 }, { itemId: 'wood', count: 2 }]],
    ['stone_spear', [{ itemId: 'stick', count: 2 }, { itemId: 'stone', count: 3 }, { itemId: 'wood', count: 1 }]],
    ['stone_maul', [{ itemId: 'wood', count: 3 }, { itemId: 'stone', count: 5 }, { itemId: 'stick', count: 2 }]]
  ]) {
    const recipe = CraftingData.getRecipe(id);
    check(`${id} tarifi doğru girdilerle tanımlı`,
      Boolean(recipe) && recipe.inputs.length === inputs.length
        && recipe.inputs.every((input, i) => input.itemId === inputs[i].itemId && input.count === inputs[i].count),
      recipe);
  }
  const repairIds = ['repair_wood_spear', 'repair_stone_spear', 'repair_stone_maul'];
  check('yeni silahların onarım tarifleri var',
    repairIds.every((id) => {
      const recipe = CraftingData.getRecipe(id);
      return recipe && recipe.repair && recipe.repairAmount > 0;
    }), repairIds.map((id) => CraftingData.getRecipe(id)));
  const shop = GameData.shopDefs();
  const sell = GameData.shopSellDefs();
  check('yeni silahlar dükkanda alınır/satılır',
    ids.every((id) => shop.some((entry) => entry.itemId === id) && sell.some((entry) => entry.itemId === id)),
    { shop: shop.filter((entry) => ids.includes(entry.itemId)), sell: sell.filter((entry) => ids.includes(entry.itemId)) });
}

// --- 2. Ortak melee profili --------------------------------------------------
{
  const base = Rules.meleeAttackProfile({ damage: 25, range: 95, cooldownMs: 420, punchCost: 10 }, null, {});
  check('silahsız yumruk profili temel değerleri korur',
    base.range === 95 && base.cooldownMs === 420 && base.energyCost === 10 && base.damage === 25,
    base);
  const woodSpear = Rules.meleeAttackProfile({ damage: 25, range: 95, cooldownMs: 420, punchCost: 10 }, GameData.def('wood_spear'), {});
  check('tahta mızrak menzili ve hasarı artırır',
    woodSpear.range === 129 && woodSpear.damage === 31 && woodSpear.cooldownMs === 460 && woodSpear.energyCost === 11,
    woodSpear);
  const stoneSpear = Rules.meleeAttackProfile({ damage: 25, range: 95, cooldownMs: 420, punchCost: 10 }, GameData.def('stone_spear'), {});
  check('taş mızrak daha uzun menzil ve hasar verir',
    stoneSpear.range === 137 && stoneSpear.damage === 40, stoneSpear);
  const maul = Rules.meleeAttackProfile({ damage: 25, range: 95, cooldownMs: 420, punchCost: 10 }, GameData.def('stone_maul'), {});
  check('balyoz yüksek hasar, uzun bekleme ve enerji maliyeti uygular',
    maul.damage === 65 && maul.cooldownMs === 640 && maul.energyCost === 16 && maul.range === 99, maul);
  const bow = Rules.meleeAttackProfile({ damage: 25, range: 95, cooldownMs: 420, punchCost: 10 }, GameData.def('bow'), {});
  check('menzilli silah melee profiline karışmaz', bow.damage === 25 && bow.range === 95, bow);
}

// --- 3. Sunucu düşman / hayvan / çevrimdışı vuruş doğrulaması ---------------
{
  const enemySystem = new EnemySystem();
  const enemy = { id: 'e1', name: 'Mor Canavar', x: 125, y: 0, health: 500, maxHealth: 500, fitness: 0 };
  enemySystem.enemies.set('e1', enemy);
  const makePlayer = (heldItem) => ({
    id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
    heldItem, heldBroken: false, lastAttackAt: 0, lastEnergyUseAt: 0
  });
  const punchPlayer = makePlayer(null);
  const punchPlayers = { get: (id) => (id === 'p1' ? punchPlayer : null) };
  check('mızraksız oyuncu 125px uzaktaki düşmana yetişemez',
    enemySystem.handlePlayerAttack({ emit() {} }, punchPlayers, 'p1', { enemyId: 'e1' }) === false);

  const spearPlayer = makePlayer('stone_spear');
  const spearPlayers = { get: (id) => (id === 'p1' ? spearPlayer : null) };
  const hit = enemySystem.handlePlayerAttack({ emit() {} }, spearPlayers, 'p1', { enemyId: 'e1' });
  check('taş mızrak 125px uzaktaki düşmanı vurur (menzil 137)',
    hit === true && enemy.health === 460 && spearPlayer.energy === 88, { hit, health: enemy.health, energy: spearPlayer.energy });

  const animalSystem = new AnimalSystem();
  const animal = { id: 'a1', name: 'Hare', state: 'alive', x: 160, y: 0, health: 100, maxHealth: 100 };
  animalSystem.animals.set('a1', animal);
  const animalPlayer = makePlayer('stone_spear');
  const animalPlayers = { get: (id) => (id === 'p1' ? animalPlayer : null) };
  const result = animalSystem.handlePlayerAttack(animalPlayers, 'p1', { targetId: 'a1' }, 10000);
  check('sunucu av vuruşunda mızrak menzili ve hasarı geçerli',
    Boolean(result) && result.damage === 40 && animal.health === 60, result);

  // Çevrimdışı (LocalServer) aynı mızrak menzilini kullanmalı.
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, heldItemId: 'stone_spear',
      setHealth(value, max) { this.health = Math.max(0, Math.min(max || 100, value)); }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
    session: {
      xp: 0, gold: 0,
      addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
      addGold(amount) { this.gold += amount; return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local._fire = (event, payload) => fired.push({ event, payload });
  local.inventory[0] = { itemId: 'stone_spear', count: 1, durability: 130 };
  local._lastAttackAt = 0;
  local.localEnemies = [{ id: 'e1', name: 'Mor Canavar', x: 125, y: 0, health: 500, maxHealth: 500 }];
  local._playerAttack({ enemyId: 'e1' });
  check('çevrimdışı modda taş mızrak 125px hedefi vurur',
    local.localEnemies[0].health === 460, local.localEnemies[0]);
  check('çevrimdışı vuruşta silah dayanıklılığı düşer',
    local.inventory[0] && local.inventory[0].durability === 129, local.inventory[0]);
}

// --- 4. Üretim + dayanıklılık + onarım akışı -------------------------------
{
  const store = new InventoryStore(new GameWorld());
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  inv.slots[0] = { itemId: 'stick', count: 2 };
  inv.slots[1] = { itemId: 'wood', count: 2 };
  const crafted = store.craft('s1', 'wood_spear', [
    { itemId: 'stick', count: 2 },
    { itemId: 'wood', count: 2 },
    null,
    null
  ]);
  const spear = crafted && crafted.slots.find((slot) => slot && slot.itemId === 'wood_spear');
  check('tahta mızrak üretimi dayanıklılıkla envantere gelir',
    Boolean(crafted) && Boolean(spear) && spear.durability === 85, { crafted, spear });
  const live = inv.slots.find((slot) => slot && slot.itemId === 'wood_spear');
  if (live) live.durability = 40;
  const empty = inv.slots.findIndex((slot) => !slot);
  inv.slots[empty] = { itemId: 'wood', count: 1 };
  const repairedAgain = store.craft('s1', 'repair_wood_spear', [
    { itemId: 'wood_spear', count: 1 },
    { itemId: 'wood', count: 1 },
    null,
    null
  ]);
  const fixed = repairedAgain && repairedAgain.slots.find((slot) => slot && slot.itemId === 'wood_spear');
  check('tahta mızrak odunla +24 onarılır', Boolean(fixed) && fixed.durability === 64, fixed);
}

console.log(failed === 0 ? '\nSilah testi geçti' : `\nSilah testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
