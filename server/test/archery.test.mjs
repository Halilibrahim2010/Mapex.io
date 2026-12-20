// Okçuluk (Yay & Ok) birim testleri: JSON tanımları, germe kareleri,
// mesafeye bağlı hasar eğrisi, tarifler/onarım, sunucu mermi simülasyonu,
// düşman/hayvan/PvP isabeti, ok tüketimi ve yay dayanıklılığı.
// Sunucu gerektirmez: node test/archery.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const ArcheryRules = require('../../shared/archeryRules.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { PlayerRegistry } = require('../game/GameClock.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

let failed = 0;
let passed = 0;
function check(label, ok, detail) {
  if (ok) {
    passed++;
    console.log(`PASS  ${label}`);
  } else {
    failed++;
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
  }
}

// --- 1. JSON tanımları ve sprite dosyaları ---------------------------------
{
  const bow = GameData.def('bow');
  const arrow = GameData.def('arrow');
  check('yay tanımı menzilli silah olarak tanımlı',
    Boolean(bow && ArcheryRules.isRangedWeapon(bow) && bow.durability && bow.maxStack === 1),
    bow && bow.weapon);
  check('ok tanımı ammo bloğuna sahip',
    Boolean(arrow && arrow.ammo && arrow.sprite && arrow.sprite.textures[0] === 'assets/weapons/105.png'),
    arrow);
  const drawTextures = (bow && bow.weapon && bow.weapon.drawTextures) || [];
  check('yay 4 aşamalı germe sprite listesine sahip ve hepsi diskte',
    drawTextures.length === 4 && drawTextures.every((file) => fs.existsSync(path.join(root, file))),
    drawTextures);

  // Üretim ve onarım tarifleri
  const bowRecipe = CraftingData.getRecipe('bow');
  const arrowRecipe = CraftingData.getRecipe('arrow');
  const repairBow = CraftingData.getRecipe('repair_bow');
  check('yay, ok ve yay onarım tarifleri tanımlı',
    Boolean(bowRecipe && arrowRecipe && repairBow && repairBow.repair && arrowRecipe.output.count >= 4),
    { bowRecipe: Boolean(bowRecipe), arrowRecipe, repairBow });

  const matchedBow = CraftingData.matchRecipe([
    { itemId: 'wood', count: 2 },
    { itemId: 'stick', count: 3 },
    null,
    null
  ]);
  check('wood2 + stick3 tarifi yayı seçer', matchedBow && matchedBow.id === 'bow', matchedBow && matchedBow.id);

  const matchedArrow = CraftingData.matchRecipe([
    { itemId: 'stick', count: 1 },
    { itemId: 'stone', count: 1 },
    { itemId: 'feather', count: 1 },
    null
  ]);
  check('stick1 + stone1 + feather1 tarifi oku seçer',
    matchedArrow && matchedArrow.id === 'arrow', matchedArrow && matchedArrow.id);

  const shop = GameData.shopDefs();
  const sell = GameData.shopSellDefs();
  check('yay ve ok dükkan alış/satış listesinde',
    shop.some((e) => e.itemId === 'bow') && shop.some((e) => e.itemId === 'arrow')
      && sell.some((e) => e.itemId === 'bow') && sell.some((e) => e.itemId === 'arrow'));
}

// --- 2. Germe kareleri ve mesafeye bağlı hasar eğrisi ----------------------
{
  const bow = GameData.def('bow');
  const arrow = GameData.def('arrow');
  const idleTex = ArcheryRules.drawStageTexture(bow, 0, false);
  const stage1 = ArcheryRules.drawStageTexture(bow, 0.05, true);
  const stage2 = ArcheryRules.drawStageTexture(bow, 0.5, true);
  const stage3 = ArcheryRules.drawStageTexture(bow, 1.0, true);
  check('germe animasyon kareleri 104 -> 106 -> 107 -> 108 sırasıyla ilerler',
    idleTex === 'assets/weapons/104.png'
      && stage1 === 'assets/weapons/106.png'
      && stage2 === 'assets/weapons/107.png'
      && stage3 === 'assets/weapons/108.png',
    { idleTex, stage1, stage2, stage3 });

  const lowCharge = ArcheryRules.arrowFlightParams(bow, arrow, 0);
  const fullCharge = ArcheryRules.arrowFlightParams(bow, arrow, 1);
  check('tam germe daha hızlı, daha uzun menzilli ve daha güçlü ok üretir',
    fullCharge.speed > lowCharge.speed
      && fullCharge.maxRange > lowCharge.maxRange
      && fullCharge.baseDamage > lowCharge.baseDamage,
    { lowCharge, fullCharge });

  // Scroll ile ateş uzunluğu ayarlama: ilk başta küçük başlar, max rangeMax'ı aşamaz
  const bounds = ArcheryRules.bowRangeBounds(bow);
  check('scroll menzil başlangıçta küçük gelir ve max mevcut menzili aşmaz',
    bounds.min < bounds.defaultRange && bounds.defaultRange < bounds.max && bounds.max === 580,
    bounds);
  const shortShot = ArcheryRules.arrowFlightParams(bow, arrow, 1, bounds.defaultRange);
  const overMaxShot = ArcheryRules.arrowFlightParams(bow, arrow, 1, 9999);
  const underMinShot = ArcheryRules.arrowFlightParams(bow, arrow, 1, 10);
  check('scroll menzili okun maxRange değerini alt/üst sınırlar içinde tutar',
    shortShot.maxRange === bounds.defaultRange
      && overMaxShot.maxRange === bounds.max
      && underMinShot.maxRange === bounds.min,
    { short: shortShot.maxRange, over: overMaxShot.maxRange, under: underMinShot.maxRange });

  const distCfg = bow.weapon.projectile.distanceDamage;
  const nearDmg = ArcheryRules.arrowDamageAtDistance(fullCharge.baseDamage, 30, distCfg);
  const optDmg = ArcheryRules.arrowDamageAtDistance(fullCharge.baseDamage, distCfg.optimalDistance, distCfg);
  const farDmg = ArcheryRules.arrowDamageAtDistance(fullCharge.baseDamage, distCfg.maxDistance, distCfg);
  check('hasar mesafeye göre değişir: ideal menzil yakından ve en uzaktan güçlüdür',
    nearDmg < optDmg && farDmg < optDmg && nearDmg < farDmg,
    { nearDmg, optDmg, farDmg });
}

// --- 3. Sunucu ok simülasyonu: düşman, hayvan ve PvP isabeti ---------------
{
  const world = new GameWorld();
  const players = new PlayerRegistry();
  const bowDef = GameData.def('bow');
  const arrowDef = GameData.def('arrow');
  const events = [];
  const io = { emit(event, data) { events.push({ event, data }); } };

  const shooter = players.create('p1');
  shooter.x = 0;
  shooter.y = 0;
  shooter.heldItem = 'bow';
  shooter.energy = 100;

  // Düşman 320px (ideal menzil) sağda
  const enemy = {
    id: 'e_far',
    name: 'Mor Canavar',
    charKey: 'char16',
    x: 320,
    y: 0,
    vx: 0,
    vy: 0,
    health: 200,
    maxHealth: 200,
    aggro: false,
    fitness: 0
  };
  world.enemySystem.enemies.set(enemy.id, enemy);

  const now = 10000;
  const proj = world.enemySystem.spawnPlayerArrow(
    players, 'p1', bowDef, arrowDef, { targetX: 320, targetY: 0, charge: 1 }, now
  );
  check('sunucu ok mermisi oluşturdu ve enerji düşürdü',
    Boolean(proj && proj.kind === 'arrow' && proj.vx > 0 && shooter.energy < 100),
    { proj: proj && { id: proj.id, vx: proj.vx }, energy: shooter.energy });

  // Mermiyi birkaç adımda hedefe ilerlet
  let t = now;
  for (let step = 0; step < 20 && world.enemySystem.projectiles.has(proj.id); step++) {
    t += 50;
    world.enemySystem.updateProjectiles(io, Object.values(players.all()), 0.05, t);
  }
  const farHit = events.find((e) => e.event === 'arrowHit' && e.data.targetId === 'e_far');
  check('ok uzak düşmana isabet etti, ideal mesafe bonusu verdi ve düşmanı kızdırdı',
    Boolean(farHit && farHit.data.sweetSpot && enemy.health < 200 && enemy.aggro),
    { farHit, health: enemy.health, aggro: enemy.aggro });

  // Yakın mesafe (45px) düşmana aynı tam germeyle atış: daha düşük hasar vermeli
  const nearEnemy = {
    id: 'e_near',
    name: 'Mor Canavar',
    charKey: 'char16',
    x: 50,
    y: 0,
    vx: 0,
    vy: 0,
    health: 200,
    maxHealth: 200,
    aggro: false,
    fitness: 0
  };
  world.enemySystem.enemies.set(nearEnemy.id, nearEnemy);
  const projNear = world.enemySystem.spawnPlayerArrow(
    players, 'p1', bowDef, arrowDef, { targetX: 50, targetY: 0, charge: 1 }, t + 500
  );
  let t2 = t + 500;
  for (let step = 0; step < 10 && world.enemySystem.projectiles.has(projNear.id); step++) {
    t2 += 20;
    world.enemySystem.updateProjectiles(io, Object.values(players.all()), 0.02, t2);
  }
  const nearHit = events.find((e) => e.event === 'arrowHit' && e.data.targetId === 'e_near');
  check('yakın mesafe ok hasarı ideal mesafe ok hasarından düşüktür',
    Boolean(nearHit && farHit && nearHit.data.damage < farHit.data.damage),
    { near: nearHit && nearHit.data.damage, far: farHit && farHit.data.damage });

  // Hayvana isabet
  const deer = world.animalSystem.createAnimal('Deer', 0, 220, t2);
  const startDeerHp = deer.health;
  const projAnimal = world.enemySystem.spawnPlayerArrow(
    players, 'p1', bowDef, arrowDef, { targetX: 0, targetY: 220, charge: 0.8 }, t2 + 500
  );
  let t3 = t2 + 500;
  for (let step = 0; step < 20 && world.enemySystem.projectiles.has(projAnimal.id); step++) {
    t3 += 50;
    world.enemySystem.updateProjectiles(io, Object.values(players.all()), 0.05, t3);
  }
  const animalHit = events.find((e) => e.event === 'arrowHit' && e.data.kind === 'animal');
  check('ok vahşi hayvana isabet edip hasar verir',
    Boolean(animalHit && deer.health < startDeerHp),
    { animalHit, startDeerHp, endHp: deer.health });

  // Başka oyuncuya (PvP) isabet
  const victim = players.create('p2');
  victim.x = -260;
  victim.y = 0;
  victim.health = 100;
  let pvpCalled = null;
  world.enemySystem.onPlayerArrowHitPlayer = (p, target, dmg, dist) => {
    pvpCalled = { shooter: p.ownerId, target: target.id, dmg, dist };
  };
  const projPvp = world.enemySystem.spawnPlayerArrow(
    players, 'p1', bowDef, arrowDef, { targetX: -260, targetY: 0, charge: 1 }, t3 + 500
  );
  let t4 = t3 + 500;
  for (let step = 0; step < 20 && world.enemySystem.projectiles.has(projPvp.id); step++) {
    t4 += 50;
    world.enemySystem.updateProjectiles(io, Object.values(players.all()), 0.05, t4);
  }
  check('ok PvP hedef oyuncuya isabet eder',
    Boolean(pvpCalled && pvpCalled.shooter === 'p1' && pvpCalled.target === 'p2' && pvpCalled.dmg > 0),
    pvpCalled);

  // Envanter ok tüketimi + yay dayanıklılığı
  const store = new InventoryStore(world);
  store.stats.assign('p1', 'tracker-archery');
  const inv = store.of('tracker-archery');
  inv.slots[0] = GameData.makeSlotStack('bow', 1);
  inv.slots[1] = { itemId: 'arrow', count: 3 };
  const removed = store.removeItem('p1', 'arrow', 1);
  const worn = store.wearTool('p1', 'bow', 1);
  check('atış sonrası ok eksilir ve yay dayanıklılığı düşer',
    Boolean(removed && inv.slots[1].count === 2 && worn && worn.durability === bowDef.durability.max - 1),
    { arrows: inv.slots[1], bow: inv.slots[0] });

  // Başarım: "Kimmiş Asıl Atıcı ?" (Ateş Canavarını yay ile öldür -> 15 altın)
  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, def) => unlocked.push({ socketId, id: def.id, name: def.name, gold: def.gold });
  const clockStub = { now: () => 0 };
  ach.register('p1', clockStub);
  ach.recordKillEnemy('p1', { name: 'Ateş Canavarı', weaponId: 'stone_sword' }, clockStub);
  check('kılıçla Ateş Canavarı kesmek okçu başarımını açmaz',
    !unlocked.some((u) => u.id === 'real_marksman'), unlocked);
  ach.recordKillEnemy('p1', { name: 'Mor Canavar', weaponId: 'bow' }, clockStub);
  check('yayla farklı canavar kesmek okçu başarımını açmaz',
    !unlocked.some((u) => u.id === 'real_marksman'), unlocked);
  ach.recordKillEnemy('p1', { name: 'Ateş Canavarı', weaponId: 'bow' }, clockStub);
  const marksman = unlocked.find((u) => u.id === 'real_marksman');
  check('yayla Ateş Canavarı kesince "Kimmiş Asıl Atıcı ?" (15 altın) açılır',
    Boolean(marksman && marksman.name === 'Kimmiş Asıl Atıcı ?' && marksman.gold === 15),
    marksman);
}

console.log(failed === 0 ? `\nOkçuluk testi geçti (${passed} kontrol)` : `\nOkçuluk testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
