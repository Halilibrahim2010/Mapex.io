// Oyun mekaniği testleri: başarımlar, ölümde envanter düşürme, /reset-server
// iki adımlı onay, kalıcı dünya durumu ve karo koordinat dönüşümleri.
// Sunucu gerektirmez: node test/gameplay.test.mjs
import { createRequire } from 'module';
import * as shared from '../../shared/commands.js';

const require = createRequire(import.meta.url);
const GameData = require('../game/GameData.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { PlayerRegistry, GameClock } = require('../game/GameClock.js');
const { AdminStore } = require('../game/AdminStore.js');
const DebugCommands = require('../game/DebugCommands.js');
const { MemoryUserRepository } = require('../auth/MemoryUserRepository.js');
const CraftingData = require('../game/CraftingData.js');
const fs = require('fs');
const os = require('os');
const path = require('path');

let failed = 0;
const results = [];
function check(label, ok, detail) {
  results.push({ label, ok: Boolean(ok) });
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

const DAY = 15 * 60 * 1000;
const startHour = (10 / 24) * DAY;

// --- 1. Koordinat dönüşümü ------------------------------------------------
const world10 = shared.tileToWorld(10, -10, 32);
check('tileToWorld: (10,-10) -> (320, 320)',
  world10.x === 320 && world10.y === 320, world10);
const tileBack = shared.worldToTile(320, 320, 32);
check('worldToTile: (320,320) -> (10,-10)',
  tileBack.x === 10 && tileBack.y === -10, tileBack);
const originTile = shared.worldToTile(-4, 4, 32);
check('worldToTile: (0,0) negatif sifir uretmez',
  Object.is(originTile.x, 0) && Object.is(originTile.y, 0), originTile);

// --- 2. Başarımlar ---------------------------------------------------------
{
  const system = new AchievementSystem();
  const unlocked = [];
  system.onUnlock = (socketId, def) => unlocked.push({ socketId, id: def.id });
  const clock = { now: () => startHour + 1000 };
  system.register('p1', clock);
  const enemyNames = GameData.enemyNames();
  check('üç canavar türü tanımlı', enemyNames.length >= 3, enemyNames);

  system.recordChop('p1', 'log', clock);
  check('kütük kesmek ağaç başarımını açmaz', !unlocked.some((u) => u.id === 'first_tree'));
  system.recordChop('p1', 'tree', clock);
  check('ilk ağaç başarımı açıldı', unlocked.some((u) => u.id === 'first_tree'));

  system.recordKillEnemy('p1', { name: enemyNames[0] });
  check('ilk canavar başarımı açıldı', unlocked.some((u) => u.id === 'first_monster'));

  // 3'er canavar: koleksiyoncu başarımı.
  for (let i = 0; i < 3; i++) {
    for (const name of enemyNames) system.recordKillEnemy('p1', { name });
  }
  check('her türden 3 canavar koleksiyoncu başarımını açtı',
    unlocked.some((u) => u.id === 'monster_collector'));

  // Kırmızı Beyin sürüsü: 3 kişilik paket, ölmeden temizlenince açılır.
  system.register('p2', clock);
  for (let i = 0; i < 2; i++) {
    system.recordKillEnemy('p2', { name: 'Kırmızı Beyin', groupId: 'g1', groupSize: 3 });
  }
  check('eksik sürü avı başarımı açmadı',
    !unlocked.some((u) => u.socketId === 'p2' && u.id === 'brain_pack'));
  system.recordKillEnemy('p2', { name: 'Kırmızı Beyin', groupId: 'g1', groupSize: 3 });
  check('Kırmızı Beyin sürüsü ölmeden temizlenince başarım açıldı',
    unlocked.some((u) => u.socketId === 'p2' && u.id === 'brain_pack'));

  // Ölünce yarıda kalan sürü sıfırlanır.
  system.register('p3', clock);
  system.recordKillEnemy('p3', { name: 'Kırmızı Beyin', groupId: 'g2', groupSize: 2 });
  system.recordDeath('p3', clock);
  system.recordRespawn('p3', clock);
  system.recordKillEnemy('p3', { name: 'Kırmızı Beyin', groupId: 'g3', groupSize: 2 });
  check('ölümden sonra sürü sayacı sıfırlandı',
    !unlocked.some((u) => u.socketId === 'p3' && u.id === 'brain_pack'));

  // Üretim ve PvP.
  system.recordCraft('p1');
  check('ilk üretim başarımı açıldı', unlocked.some((u) => u.id === 'first_craft'));
  system.recordPlayerKill('p1');
  check('oyuncu öldürme başarımı açıldı', unlocked.some((u) => u.id === 'first_pvp'));

  // 5 gün hayatta kalma.
  system.register('p4', clock);
  let now = startHour + 1000;
  const movingClock = { now: () => now };
  system.players.get('p4').dayMarker = Math.floor((now - startHour) / DAY);
  for (let day = 1; day <= 4; day++) {
    now = startHour + day * DAY + 1000;
    system.tick(movingClock);
  }
  check('4 günde hayatta kalma başarımı açılmadı',
    !unlocked.some((u) => u.socketId === 'p4' && u.id === 'survive_5_days'));
  now = startHour + 5 * DAY + 1000;
  system.tick(movingClock);
  check('5 günde hayatta kalma başarımı açıldı',
    unlocked.some((u) => u.socketId === 'p4' && u.id === 'survive_5_days'));

  // Ölen oyuncu gün saymaz.
  system.register('p5', clock);
  system.recordDeath('p5', clock);
  now = startHour + 10 * DAY + 1000;
  system.tick(movingClock);
  check('ölen oyuncu hayatta kalma günü biriktirmez',
    !unlocked.some((u) => u.socketId === 'p5' && u.id === 'survive_5_days'));

  const defs = GameData.achievementsDefs().achievements || [];
  const baseIds = ['first_tree', 'first_monster', 'monster_collector', 'survive_5_days',
    'brain_pack', 'first_craft', 'first_pvp'];
  const baseGolds = baseIds.map((id) => (defs.find((d) => d.id === id) || {}).gold).join(',');
  check('temel başarım ödülleri JSON ile uyumlu (20/30/50/100/35/15/20)',
    baseGolds === '20,30,50,100,35,15,20', baseGolds);
  const hardIds = ['blood_moon_survivor', 'blood_moon_hunter', 'storm_angler',
    'alchemist', 'deep_wanderer', 'veteran'];
  check('zorlu/şansa bağlı yeni başarımlar tanımlı',
    hardIds.every((id) => defs.some((d) => d.id === id && Number(d.gold) > 0)),
    hardIds.filter((id) => !defs.some((d) => d.id === id)));

  // Yeni başarım tetikleyicileri: kanlı ay, fırtına balığı, nadir üretim, keşif.
  system.register('p6', clock);
  const bloodNow = 4 * DAY + (19.5 / 24) * DAY;
  const bloodClock = { now: () => bloodNow };
  for (let i = 0; i < 8; i++) {
    system.recordKillEnemy('p6', { name: enemyNames[0] }, bloodClock);
  }
  check('kanlı ayda 8 yaratık avı başarımı açıldı',
    unlocked.some((u) => u.socketId === 'p6' && u.id === 'blood_moon_hunter'));
  system.tick({ now: () => bloodNow });
  system.tick({ now: () => 4 * DAY + (6 / 24) * DAY });
  check('kanlı ay gecesini ölmeden atlatma başarımı açıldı',
    unlocked.some((u) => u.socketId === 'p6' && u.id === 'blood_moon_survivor'));
  system.recordFish('p6', 'rare_fish', 'clear');
  check('kuru havada nadir balık fırtına başarımını açmaz',
    !unlocked.some((u) => u.socketId === 'p6' && u.id === 'storm_angler'));
  system.recordFish('p6', 'rare_fish', 'rain');
  check('yağmurda nadir balık fırtına balıkçısı başarımını açtı',
    unlocked.some((u) => u.socketId === 'p6' && u.id === 'storm_angler'));
  system.recordCraft('p6', 'wood_sword');
  check('sıradan üretim simyacı başarımını açmaz',
    !unlocked.some((u) => u.socketId === 'p6' && u.id === 'alchemist'));
  system.recordCraft('p6', 'hero_brew');
  check('kahraman iksiri üretimi simyacı başarımını açtı',
    unlocked.some((u) => u.socketId === 'p6' && u.id === 'alchemist'));
  system.recordPosition('p6', 15900, 0);
  check('500 karodan kısa mesafe keşif başarımını açmaz',
    !unlocked.some((u) => u.socketId === 'p6' && u.id === 'deep_wanderer'));
  system.recordPosition('p6', 16000, 0);
  check('500 karo (16000px) uzağa gitmek keşif başarımını açtı',
    unlocked.some((u) => u.socketId === 'p6' && u.id === 'deep_wanderer'));
}

// --- 3. Ölümde envanterin yarısı düşer ------------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  const originalRandom = Math.random;
  try {
    inv.slots[0] = { itemId: 'wood', count: 5 };
    inv.slots[1] = { itemId: 'stone', count: 4 };
    inv.slots[2] = { itemId: 'rock', count: 1 };
    Math.random = () => 0.99; // tek sayıda artan düşmez
    const result = store.dropOnDeath('s1', 100, 200);
    const counts = {};
    for (const drop of result.drops) counts[drop.itemId] = (counts[drop.itemId] || 0) + 1;
    check('çift yığın yarısı düşer (wood 5 -> 2, stone 4 -> 2)',
      counts.wood === 2 && counts.stone === 2 && !counts.rock, counts);
    check('ölüm sonrası envanter boşalır',
      result.snapshot.slots.every((slot) => !slot));
    check('düşenler dünyaya eklendi', world.drops.length === 4, world.drops.length);

    inv.slots[0] = { itemId: 'wood', count: 5 };
    inv.slots[1] = { itemId: 'stone', count: 1 };
    Math.random = () => 0.01; // tek sayıda artan düşer
    const result2 = store.dropOnDeath('s1', 0, 0);
    const counts2 = {};
    for (const drop of result2.drops) counts2[drop.itemId] = (counts2[drop.itemId] || 0) + 1;
    check('tek sayıda %50 ihtimalle artan eşya düşer (5 -> 3, 1 -> 1)',
      counts2.wood === 3 && counts2.stone === 1, counts2);
  } finally {
    Math.random = originalRandom;
  }
}

// --- 3b. Sunucu yetkili envanter taşıma (cursor) --------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('move1', 'tracker-move');
  const inv = store.of('tracker-move');
  inv.slots[0] = { itemId: 'wood', count: 7 };
  const lifted = store.lift('move1', 0, false);
  check('lift tüm yığını sunucu imlecine aldı',
    lifted && inv.slots[0] === null && lifted.cursor
      && lifted.cursor.itemId === 'wood' && lifted.cursor.count === 7,
    lifted && { slot: inv.slots[0], cursor: lifted.cursor });
  const placed = store.placeCursor('move1', 2, false);
  check('place tüm yığını hedef slota taşıdı',
    placed && placed.cursor === null && inv.slots[2]
      && inv.slots[2].itemId === 'wood' && inv.slots[2].count === 7,
    inv.slots[2]);

  inv.slots[0] = { itemId: 'stone', count: 5 };
  const half = store.lift('move1', 0, true);
  check('sağ tık yarımı (5 -> 3) imlece alır',
    half && inv.slots[0].count === 2 && half.cursor.count === 3,
    { left: inv.slots[0], cursor: half && half.cursor });
  store.placeCursor('move1', 1, true);
  store.placeCursor('move1', 1, true);
  const afterOnes = store.snapshot('tracker-move');
  check('taşıma kipinde sağ tık hedefe tek tek koyar',
    inv.slots[1] && inv.slots[1].itemId === 'stone' && inv.slots[1].count === 2
      && afterOnes.cursor && afterOnes.cursor.count === 1,
    { slot1: inv.slots[1], cursor: afterOnes.cursor });
  const cancelled = store.cancelCursor('move1');
  check('iptal imleçtekini envantere iade eder',
    cancelled && cancelled.cursor === null && inv.slots[0].count === 3,
    inv.slots[0]);

  // Farklı türle takas: hedefteki yığın imlece geçer.
  inv.slots[3] = { itemId: 'berry', count: 4 };
  store.lift('move1', 2, false);
  const swapped = store.placeCursor('move1', 3, false);
  check('farklı dolu slota bırakma takas eder',
    inv.slots[3].itemId === 'wood' && inv.slots[3].count === 7
      && swapped.cursor && swapped.cursor.itemId === 'berry' && swapped.cursor.count === 4,
    { slot3: inv.slots[3], cursor: swapped.cursor });
  const dropped = store.dropCursor('move1', 12, 34);
  check('panel dışına bırakma imleçtekini yere düşürür',
    dropped && dropped.snapshot.cursor === null && dropped.drops.length === 4
      && dropped.drops.every((d) => d.itemId === 'berry' && d.x === 12 && d.y === 34),
    dropped && { drops: dropped.drops.length, cursor: dropped.snapshot.cursor });
  check('geçersiz slot/boş imleç işlemleri reddedilir',
    store.lift('move1', 99) === null && store.placeCursor('move1', 0, false) === null);
}

// --- 4. Kalıcı dünya durumu ------------------------------------------------
{
  const repo = new MemoryUserRepository();
  await repo.saveWorldState({
    removed: [{ kind: 'tree', id: 'tree:0,0:7' }],
    drops: [{ id: 'd5', itemId: 'wood', x: 10, y: 20, at: 123 }],
    placed: [{ id: 'pl2', itemId: 'campfire', x: 40, y: -12, at: 55 }],
    placedSeq: 2,
    dropSeq: 5
  });
  const world = new GameWorld();
  const store = new InventoryStore(world);
  const loaded = await repo.loadWorldState();
  world.restorePersisted(loaded);
  store.restoreDropSeq(loaded.dropSeq);
  check('kayıtlı kesilen nesne dünyaya geri yüklendi',
    world.snapshot().removed.some((r) => r.id === 'tree:0,0:7'));
  check('kayıtlı yerdeki eşya geri yüklendi', world.drops.length === 1 && world.drops[0].id === 'd5');
  check('kayıtlı yerleştirilmiş nesne geri yüklendi',
    world.placed.length === 1 && world.placed[0].id === 'pl2' && world.placedSeq === 2,
    { placed: world.placed, seq: world.placedSeq });
  store._pushDrop('stone', 0, 0);
  check('dropSeq kayıttan devam etti', world.drops[1].id === 'd6', world.drops[1]);
  world.reset();
  check('world.reset nesneleri ve düşenleri temizler',
    world.snapshot().removed.length === 0 && world.drops.length === 0);
  await repo.resetWorldState();
  const empty = await repo.loadWorldState();
  check('repository.resetWorldState dünyayı sıfırlar',
    empty.removed.length === 0 && empty.drops.length === 0 && empty.dropSeq === 0);
  // Dosya yedekli bellek deposu: sunucu yeniden başlasa da dünya korunur.
  const diskFile = path.join(os.tmpdir(), `mapex-world-persist-${process.pid}.json`);
  try { fs.unlinkSync(diskFile); } catch (error) { /* yoksay */ }
  const diskRepo1 = new MemoryUserRepository({ worldFile: diskFile });
  await diskRepo1.saveWorldState({
    removed: [{ kind: 'tree', id: 'tree:1,2:3' }],
    drops: [{ id: 'd9', itemId: 'stone', x: 5, y: 6, at: 7 }],
    placed: [{ id: 'pl9', itemId: 'chest', x: 8, y: 9, at: 10, items: [{ itemId: 'wood', count: 2 }] }],
    dropSeq: 9,
    placedSeq: 9
  });
  const diskRepo2 = new MemoryUserRepository({ worldFile: diskFile });
  const diskLoaded = await diskRepo2.loadWorldState();
  check('dosya yedekli dünya yeniden başlatmada korunur',
    diskLoaded.removed.length === 1 && diskLoaded.removed[0].id === 'tree:1,2:3'
      && diskLoaded.drops[0].id === 'd9' && diskLoaded.placed[0].items[0].itemId === 'wood'
      && diskLoaded.dropSeq === 9 && diskLoaded.placedSeq === 9,
    diskLoaded);
  await diskRepo2.resetWorldState();
  const diskReset = new MemoryUserRepository({ worldFile: diskFile });
  const resetState = await diskReset.loadWorldState();
  check('dosya yedekli dünya sıfırlanınca disk de temizlenir',
    resetState.removed.length === 0 && resetState.drops.length === 0 && resetState.placed.length === 0);
  try { fs.unlinkSync(diskFile); } catch (error) { /* yoksay */ }

  await repo.saveAchievements('missing-user', ['first_tree']);
  check('olmayan kullanıcıya başarım yazılmaz', (await repo.readAchievements('missing-user')).length === 0);
  const user = await repo.createUser({ email: 'a@b.c', username: 'abc', passwordHash: 'x' });
  await repo.saveAchievements(user.id, ['first_tree', 'first_craft']);
  check('başarımlar repositoryde saklanır',
    (await repo.readAchievements(user.id)).join(',') === 'first_tree,first_craft');
}

// --- 4b. Yere nesne koyma (kamp ateşi) ------------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s2', 'tracker-2');
  const inv = store.of('tracker-2');
  const campfireDef = GameData.def('campfire');
  check('kamp ateşi yerleştirilebilir tanıma sahip',
    Boolean(campfireDef && campfireDef.placeable && campfireDef.placeable.healPerSecond > 0));
  check('kamp ateşi tarifi mevcut',
    Boolean(CraftingData.getRecipe('campfire')));
  inv.slots[0] = { itemId: 'campfire', count: 2 };
  const placedResult = store.placeItem('s2', 'campfire', 100, 200);
  check('yerleştirme envanterden 1 düşürdü',
    placedResult && inv.slots[0].count === 1 && world.placed.length === 1,
    { count: inv.slots[0] && inv.slots[0].count, placed: world.placed.length });
  check('yerleştirilen nesne benzersiz kimlik aldı',
    placedResult.placed.id === 'pl1' && placedResult.placed.itemId === 'campfire');
  const snapshot = world.persistenceState();
  check('kalıcılık anlık görüntüsü yerleştirilenleri içerir',
    snapshot.placed.length === 1 && snapshot.placedSeq === 1);

  // Envanterde yoksa yerleştirilmez.
  const missing = store.placeItem('s2', 'stone_axe', 0, 0);
  check('yerleştirilemeyen eşya reddedildi', missing === null);

  // E ile geri alma.
  const removedResult = store.removePlaced('s2', 'pl1');
  check('geri alma envantere 1 ekledi ve dünyadan sildi',
    removedResult && inv.slots[0] && inv.slots[0].count === 2 && world.placed.length === 0,
    { count: inv.slots[0] && inv.slots[0].count, placed: world.placed.length });
  const none = store.removePlaced('s2', 'pl1');
  check('olmayan yerleştirilmiş nesne geri alınamaz', none === null);

  // Envanter doluysa geri alma reddedilir, nesne dünyada kalır.
  const held = world.addPlaced('campfire', 0, 0);
  for (let i = 0; i < inv.slots.length; i++) inv.slots[i] = { itemId: 'wood', count: 999 };
  const fullResult = store.removePlaced('s2', held.id);
  check('dolu envanterde geri alma reddedildi',
    fullResult && fullResult.full === true && world.placed.length === 1);

  world.reset();
  check('world.reset yerleştirilenleri de temizler',
    world.placed.length === 0 && world.placedSeq === 0);
}

// --- 4c. Tüketilebilir eşya (çilek) ---------------------------------------
{
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s3', 'tracker-3');
  const inv = store.of('tracker-3');
  const berryDef = GameData.def('berry');
  const bushDef = GameData.def('berryBush');
  check('çilek tüketilebilir tanıma sahip (can + enerji)',
    Boolean(berryDef && berryDef.consume && berryDef.consume.health > 0 && berryDef.consume.energy > 0));
  check('çilek çalısı çilek düşürür ve elle toplanır',
    Boolean(bushDef && bushDef.drop && bushDef.drop.itemId === 'berry' && bushDef.interaction === 'hold'));
  inv.slots[0] = { itemId: 'berry', count: 2 };
  const first = store.consume('s3', 'berry');
  check('çilek tüketimi envanterden 1 düşürdü',
    first && inv.slots[0].count === 1 && first.consume.health === berryDef.consume.health);
  const second = store.consume('s3', 'berry');
  check('son çilek de tüketilince slot boşaldı',
    second && inv.slots[0] === null);
  const empty = store.consume('s3', 'berry');
  check('envanterde çilek yokken tüketim reddedildi', empty === null);
  inv.slots[1] = { itemId: 'wood', count: 1 };
  const notConsumable = store.consume('s3', 'wood');
  check('tüketilemeyen eşya reddedildi', notConsumable === null);
  const stewDef = GameData.def('hearty_stew');
  check('çilek yahnisi tarifi + güçlü şifa tanımı var',
    Boolean(stewDef && stewDef.consume && stewDef.consume.health === 45 && CraftingData.getRecipe('hearty_stew')));
  const torchDef = GameData.def('torch');
  check('meşale yerleştirilebilir ve ışık yayar',
    Boolean(torchDef && torchDef.placeable && torchDef.light && torchDef.light.radius > 0 && CraftingData.getRecipe('torch')));

  // Düşman ganimeti: her canavar türünün loot tanımı ve yere serpme.
  const lootNames = GameData.enemyNames();
  check('her canavar türünün loot tanımı var',
    lootNames.every((name) => {
      const def = GameData.enemyDef(name);
      return Boolean(def && Array.isArray(def.loot) && def.loot.length > 0 && GameData.def(def.loot[0].itemId));
    }), lootNames.map((n) => (GameData.enemyDef(n) || {}).loot));
  const dropped = store.dropLoot(12, 34, [{ itemId: 'red_essence', count: 1, countMax: 1 }, { itemId: 'shadow_dust', count: 2, countMax: 2 }]);
  check('dropLoot ganimeti dünyaya ekledi',
    dropped.length === 3 && world.drops.some((d) => d.itemId === 'red_essence' && d.x === 12 && d.y === 34),
    dropped);
  const brewDef = GameData.def('hero_brew');
  check('kahraman iksiri dört girdili tarifle üretilir ve tam şifa verir',
    Boolean(brewDef && brewDef.consume && brewDef.consume.health === 100 && CraftingData.getRecipe('hero_brew')));

  const stoneSkinDef = GameData.def('stone_skin');
  check('taş deri iksiri hasar azaltma ve tarif tanımına sahip',
    Boolean(stoneSkinDef && stoneSkinDef.consume && stoneSkinDef.consume.damageReduction
      && stoneSkinDef.consume.damageReduction.multiplier < 1
      && stoneSkinDef.consume.damageReduction.durationMs > 0
      && CraftingData.getRecipe('stone_skin')));
  const tonicDef = GameData.def('speed_tonic');
  check('rüzgar iksiri hız artışı ve tarif tanımına sahip',
    Boolean(tonicDef && tonicDef.consume && tonicDef.consume.speedBoost
      && tonicDef.consume.speedBoost.multiplier > 1
      && tonicDef.consume.speedBoost.durationMs > 0
      && CraftingData.getRecipe('speed_tonic')));

  // Balık tutma: olta şartı ve ağırlıklı havuz seçimi.
  const fishWorld = new GameWorld();
  const fishStore = new InventoryStore(fishWorld);
  fishStore.stats.assign('s6', 'tracker-6');
  const fishInv = fishStore.of('tracker-6');
  const fishingDefs = GameData.fishingDefs();
  check('balıkçılık tanımı havuz ve olta ister',
    fishingDefs && fishingDefs.requiresItem === 'fishing_rod' && Array.isArray(fishingDefs.pool)
      && fishingDefs.pool.length >= 2);
  check('olta olmadan balık tutulamaz', fishStore.fish('s6', fishingDefs) === null);
  fishInv.slots[0] = { itemId: 'fishing_rod', count: 1 };
  const originalRandom = Math.random;
  try {
    Math.random = () => 0.0; // ilk havuz öğesi
    const caught = fishStore.fish('s6', fishingDefs);
    check('olta ile balık tutuldu ve envantere eklendi',
      Boolean(caught) && caught.itemId === fishingDefs.pool[0].itemId
        && fishInv.slots.some((slot) => slot && slot.itemId === caught.itemId),
      caught);
  } finally {
    Math.random = originalRandom;
  }
  const axeDef = GameData.def('stone_axe');
  check('taş balta kesme hızını artırıyor',
    Boolean(axeDef && axeDef.tool && axeDef.tool.action === 'chop'
      && Number(axeDef.tool.speedMultiplier) > 1), axeDef && axeDef.tool);
  // Kullanıcı tanımlı silah görselleri ve üretim tarifleri.
  const weaponTextures = {
    wood_sword: 'assets/weapons/001.png',
    stone_sword: 'assets/weapons/002.png',
    wood_knife: 'assets/weapons/016.png',
    stone_knife: 'assets/weapons/017.png',
    wood_axe: 'assets/weapons/031.png',
    stone_axe: 'assets/weapons/032.png'
  };
  for (const [id, texture] of Object.entries(weaponTextures)) {
    const def = GameData.def(id);
    check(`${id} doğru silah görselini kullanıyor`,
      Boolean(def && def.sprite && def.sprite.textures[0] === texture),
      def && def.sprite && def.sprite.textures);
    check(`${id} üretim tarifi var`, Boolean(CraftingData.getRecipe(id)));
  }
  const barrelDef = GameData.def('barrel');
  check('fıçı depolama ve yerleştirme tanımına sahip',
    Boolean(barrelDef && barrelDef.storage && barrelDef.storage.slots > 0
      && barrelDef.placeable && barrelDef.placeable.collider
      && CraftingData.getRecipe('barrel')), barrelDef && barrelDef.storage);
  const chestBoxDef = GameData.def('chest');
  check('sandık tahta kutu görseli ve çarpışma kutusu kullanıyor',
    Boolean(chestBoxDef && chestBoxDef.sprite
      && chestBoxDef.sprite.textures[0] === 'assets/Objects/Box/3.png'
      && chestBoxDef.placeable && chestBoxDef.placeable.collider),
    chestBoxDef && chestBoxDef.sprite && chestBoxDef.sprite.textures);
  const breakableCrate = GameData.def('crate');
  check('dünyadaki kırılabilir sandık Box 3/4/5 görsellerini kullanıyor',
    Boolean(breakableCrate && breakableCrate.sprite
      && breakableCrate.sprite.textures.join(',') === [
        'assets/Objects/Box/3.png',
        'assets/Objects/Box/4.png',
        'assets/Objects/Box/5.png'
      ].join(',')
      && breakableCrate.variants.length === 3),
    breakableCrate && breakableCrate.sprite && breakableCrate.sprite.textures);
  const rodDef = GameData.def('fishing_rod');
  check('olta alet tanımına ve tarife sahip',
    Boolean(rodDef && rodDef.tool && rodDef.tool.action === 'fish' && CraftingData.getRecipe('fishing_rod')));
  const skewerDef = GameData.def('fish_skewer');
  check('balık şişi tarifi ve güçlü şifa tanımı var',
    Boolean(skewerDef && skewerDef.consume && skewerDef.consume.health === 50
      && CraftingData.getRecipe('fish_skewer')));

  // Envanter sıralama: türe ve ada göre, boşluklar sona.
  const sortWorld = new GameWorld();
  const sortStore = new InventoryStore(sortWorld);
  sortStore.stats.assign('s5', 'tracker-5');
  const sortInv = sortStore.of('tracker-5');
  sortInv.slots[0] = { itemId: 'wood', count: 3 };
  sortInv.slots[1] = null;
  sortInv.slots[2] = { itemId: 'stone', count: 2 };
  sortInv.slots[3] = { itemId: 'berry', count: 4 };
  sortInv.slots[4] = { itemId: 'wood', count: 1 };
  const sorted = sortStore.sortInventory('s5');
  check('envanter sıralandı ve boşluklar sona taşındı',
    Boolean(sorted)
      && sortInv.slots[0].itemId === 'berry'
      && sortInv.slots[1].itemId === 'wood' && sortInv.slots[1].count === 3
      && sortInv.slots[2].itemId === 'wood' && sortInv.slots[2].count === 1
      && sortInv.slots[3].itemId === 'stone'
      && sortInv.slots[14] === null,
    sortInv.slots.slice(0, 5));

  // İnşa edilebilir yapılar: duvar ve çit katı çarpışma kutusuna sahip.
  for (const [id, recipeId] of [['stone_wall', 'stone_wall'], ['wood_fence', 'wood_fence']]) {
    const def = GameData.def(id);
    check(`${id} yerleştirilebilir ve çarpışma kutusu var`,
      Boolean(def && def.placeable && def.placeable.collider
        && Number(def.placeable.collider.w) > 0 && Number(def.placeable.collider.h) > 0
        && CraftingData.getRecipe(recipeId)), def && def.placeable);
  }

  // Yerleştirilebilir sandık: depolama taşıma kuralları.
  const chestDef = GameData.def('chest');
  check('sandık 15 slot depolama ve tarif tanımına sahip',
    Boolean(chestDef && chestDef.storage && chestDef.storage.slots === 15
      && chestDef.placeable && CraftingData.getRecipe('chest')));
  const chestWorld = new GameWorld();
  const chestStore = new InventoryStore(chestWorld);
  chestStore.stats.assign('s4', 'tracker-4');
  const chestInv = chestStore.of('tracker-4');
  chestInv.slots[0] = { itemId: 'wood', count: 5 };
  const chest = chestWorld.addPlaced('chest', 0, 0);
  chest.items = new Array(15).fill(null);
  const stored = chestStore.chestStore('s4', chest, 0);
  check('envanterdeki yığın sandığa taşındı',
    Boolean(stored) && chestInv.slots[0] === null && chest.items[0] && chest.items[0].itemId === 'wood'
      && chest.items[0].count === 5);
  const taken = chestStore.chestTake('s4', chest, 0);
  check('sandıktaki yığın envantere geri alındı',
    Boolean(taken) && chest.items[0] === null && chestInv.slots[0] && chestInv.slots[0].count === 5);
  const emptyStore = chestStore.chestStore('s4', chest, 3);
  check('boş slottan sandığa taşıma reddedilir', emptyStore === null);
  // Kalıcılık: sandık içeriği persistenceState içinde taşınır.
  chestInv.slots[0] = { itemId: 'berry', count: 2 };
  chestStore.chestStore('s4', chest, 0);
  const persistedChest = chestWorld.persistenceState();
  check('sandık içeriği kalıcı dünya durumunda saklanır',
    persistedChest.placed[0].items[0] && persistedChest.placed[0].items[0].itemId === 'berry');

  check('her canavar türü altın ödülü tanımlıyor',
    lootNames.every((name) => Number((GameData.enemyDef(name) || {}).gold) > 0),
    lootNames.map((n) => (GameData.enemyDef(n) || {}).gold));

  // Erzak sandığı: loot listesindeki eşyalar kesince yere serpilir.
  const crateDef = GameData.def('crate');
  check('erzak sandığı loot tanımına sahip',
    Boolean(crateDef && Array.isArray(crateDef.loot) && crateDef.loot.length >= 2));
  const beforeDrops = world.drops.length;
  const chopped = store.chop('s3', 'crate', 'crate:0,0:1', 50, 60);
  check('sandık kesilince loot eşyaları düştü',
    Boolean(chopped && chopped.removed === true && chopped.drops.length >= 3 && world.drops.length > beforeDrops),
    chopped && { drops: chopped.drops.length, removed: chopped.removed });
  check('sandık düşenleri kaynak konumunda',
    chopped.drops.every((d) => d.x === 50 && d.y === 60));
}

// --- 4a-bis. Animasyon tanımları, toplu/atomik toplama ve doğuş aralığı ----
{
  const animDefs = GameData.animationsDefs() || {};
  check('ölüm animasyonu #9 (96-107) ve doğuş animasyonu #10 (108-119) tanımlı',
    Boolean(animDefs.death && animDefs.respawn)
      && animDefs.death.start === 96 && animDefs.death.end === 107
      && animDefs.respawn.start === 108 && animDefs.respawn.end === 119
      && animDefs.death.repeat === 0 && animDefs.respawn.repeat === 0,
    { death: animDefs.death, respawn: animDefs.respawn });

  const bulkWorld = new GameWorld();
  const bulkStore = new InventoryStore(bulkWorld);
  bulkStore.stats.assign('sb', 'tracker-b');
  const bulkInv = bulkStore.of('tracker-b');
  for (let i = 0; i < 10; i++) bulkWorld.drops.push({ id: `w${i}`, itemId: 'wood', x: 5, y: 6, at: 1 });
  bulkWorld.drops.push({ id: 'stone1', itemId: 'stone', x: 5, y: 6, at: 1 });
  const bulkResult = bulkStore.takeDrop('sb', 'w0');
  check('aynı türden 10 düşen tek çağrıda toplandı',
    Boolean(bulkResult) && bulkResult.collectedItemId === 'wood'
      && bulkResult.collectedCount === 10 && bulkResult.removedIds.length === 10
      && bulkInv.slots[0] && bulkInv.slots[0].itemId === 'wood' && bulkInv.slots[0].count === 10,
    bulkResult && { count: bulkResult.collectedCount, removed: bulkResult.removedIds.length });
  check('farklı türdeki düşen toplanmadı',
    bulkWorld.drops.length === 1 && bulkWorld.drops[0].id === 'stone1');

  // Dolu envanterde atomik geri alma: hiçbir eşya alınmaz, hiçbiri kaldırılmaz.
  const rollbackWorld = new GameWorld();
  const rollbackStore = new InventoryStore(rollbackWorld);
  rollbackStore.stats.assign('sr', 'tracker-r');
  const rollbackInv = rollbackStore.of('tracker-r');
  for (let i = 0; i < 14; i++) rollbackInv.slots[i] = { itemId: 'stone', count: 99 };
  rollbackInv.slots[14] = { itemId: 'wood', count: 95 };
  const snapshotBefore = JSON.stringify(rollbackInv.slots);
  for (let i = 0; i < 6; i++) rollbackWorld.drops.push({ id: `rw${i}`, itemId: 'wood', x: 0, y: 0, at: 1 });
  const rollbackResult = rollbackStore.takeDrops('sr', ['rw0', 'rw1', 'rw2', 'rw3', 'rw4', 'rw5']);
  check('dolu envanterde toplu toplama tamamen geri alındı',
    Boolean(rollbackResult) && rollbackResult.full === true
      && rollbackResult.removedIds.length === 0
      && JSON.stringify(rollbackInv.slots) === snapshotBefore
      && rollbackWorld.drops.length === 6,
    rollbackResult && { full: rollbackResult.full, removed: rollbackResult.removedIds.length, drops: rollbackWorld.drops.length });

  const respawn = require('../game/Respawn.js');
  const rangePoints = [];
  for (let i = 0; i < 100; i++) rangePoints.push(respawn.pickRespawnPoint({ random: Math.random }));
  check('rastgele doğuş noktası [-100, 100] karo → [-3200, 3200] piksel',
    rangePoints.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y)
      && p.x % 32 === 0 && p.y % 32 === 0
      && Number.isInteger(p.tileX) && Number.isInteger(p.tileY)
      && p.tileX >= -100 && p.tileX <= 100 && p.tileY >= -100 && p.tileY <= 100
      && p.x >= -3200 && p.x <= 3200 && p.y >= -3200 && p.y <= 3200));
  let blockedCalls = 0;
  const blockedPoint = respawn.pickRespawnPoint({
    random: () => 0.5,
    isBlocked: () => { blockedCalls++; return blockedCalls < 3; },
    attempts: 5
  });
  check('doğuş noktası engelli konumdan kaçınır',
    blockedCalls >= 3
      && blockedPoint.x % 32 === 0 && blockedPoint.y % 32 === 0
      && blockedPoint.x >= -3200 && blockedPoint.x <= 3200
      && blockedPoint.y >= -3200 && blockedPoint.y <= 3200);
}

// --- 4b. Dükkan tanımları ve altın harcama --------------------------------
{
  const shop = GameData.shopDefs();
  check('dükkan ürünleri tanımlı ve geçerli eşyalara işaret ediyor',
    shop.length >= 10 && shop.every((entry) => GameData.isDefinedItem(entry.itemId)
      && Number(entry.price) > 0 && Number(entry.count) >= 1),
    shop.length);
  const sellDefs = GameData.shopSellDefs();
  check('dükkan satış listesi geçerli eşya ve fiyatlara sahip',
    sellDefs.length >= 10 && sellDefs.every((entry) => GameData.isDefinedItem(entry.itemId)
      && Number(entry.price) > 0), sellDefs.length);
  const { GuestSession } = require('../auth/GuestSession.js');
  const guest = new GuestSession({ displayName: 'Alici' });
  guest.addGold(50);
  const bundle = shop.find((entry) => entry.id === 'berry_bundle');
  const paid = await guest.spendGold(bundle ? bundle.price : 18, 'shop:berry_bundle');
  check('misafir oturumu altın harcayabilir',
    paid.ok && guest.snapshot().gold === 50 - (bundle ? bundle.price : 18),
    JSON.stringify(paid));
  const sellWood = sellDefs.find((entry) => entry.itemId === 'wood');
  const buyWood = shop.find((entry) => entry.id === 'wood_bundle');
  check('dükkan kazık: alış fiyatı satış fiyatının kat kat üzerinde',
    Boolean(sellWood && buyWood && buyWood.price / buyWood.count >= sellWood.price * 4),
    { buy: buyWood && buyWood.price, count: buyWood && buyWood.count, sell: sellWood && sellWood.price });
  // Envanterden eşya çıkarma (satış): yığınlar eksilir, yetersizse değişmez.
  {
    const sellWorld = new GameWorld();
    const sellStore = new InventoryStore(sellWorld);
    sellStore.stats.assign('s7', 'tracker-7');
    const sellInv = sellStore.of('tracker-7');
    sellInv.slots[0] = { itemId: 'stone', count: 3 };
    sellInv.slots[1] = { itemId: 'stone', count: 2 };
    const removed = sellStore.removeItem('s7', 'stone', 4);
    check('dükkana satışta 4 taş envanterden düştü',
      Boolean(removed) && removed.removed === 4
        && sellInv.slots[0] === null
        && sellInv.slots[1] && sellInv.slots[1].count === 1, removed && removed.removed);
    check('yetersiz eşya satışı reddedilir',
      sellStore.removeItem('s7', 'stone', 5) === null
        && sellInv.slots[1] && sellInv.slots[1].count === 1);
  }
  const poor = await guest.spendGold(9999, 'shop:hero_brew');
  check('yetersiz altında harcama reddedilir',
    !poor.ok && guest.snapshot().gold === 50 - (bundle ? bundle.price : 18));
}

// --- 5. /reset-server iki adımlı onay -------------------------------------
{
  const events = [];
  const io = { emit(event, data) { events.push({ event, data }); } };
  const world = new GameWorld();
  const store = new InventoryStore(world);
  const players = new PlayerRegistry();
  const clock = new GameClock(io);
  const adminFile = path.join(os.tmpdir(), `mapex-reset-admin-${process.pid}.json`);
  fs.writeFileSync(adminFile, JSON.stringify({ admins: ['Ahmet'], blocked: ['Yasakli'] }));
  const adminStore = new AdminStore(adminFile);
  const repository = new MemoryUserRepository();
  await repository.saveWorldState({
    removed: [{ kind: 'tree', id: 'tree:0,0:1' }],
    drops: [{ id: 'd1', itemId: 'wood', x: 0, y: 0 }],
    dropSeq: 1
  });
  world.remove('tree', 'tree:0,0:1');
  world.drops.push({ id: 'd1', itemId: 'wood', x: 0, y: 0 });
  const ctx = {
    io, players, store, clock, world, adminStore, repository,
    debugState: {}, context: 'server'
  };

  const first = await DebugCommands.run(ctx, '/reset-server');
  check('ilk /reset-server onay ister', first.ok && first.reply.includes('15') && !first.serverReset, first.reply);
  check('ilk çağrı dünyayı silmez', world.removed.size === 1 && world.drops.length === 1);

  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 16000;
    const expired = await DebugCommands.run(ctx, '/reset-server');
    check('15 saniye sonra onay düşer, yeniden sorar',
      expired.ok && !expired.serverReset && expired.reply.includes('15'), expired.reply);
    Date.now = originalNow;
  } finally {
    Date.now = originalNow;
  }

  const second = await DebugCommands.run(ctx, '/reset-server');
  check('ikinci /reset-server sıfırlar', second.ok && second.serverReset === true, second.reply);
  check('dünya nesneleri ve düşenleri temizlendi',
    world.removed.size === 0 && world.drops.length === 0);
  check('kalıcı dünya verisi temizlendi',
    (await repository.loadWorldState()).removed.length === 0);
  check('yetki listesi temizlendi ve dosyaya yazıldı',
    !adminStore.isAdmin('Ahmet')
    && JSON.parse(fs.readFileSync(adminFile, 'utf8')).admins.length === 0);
  check('istemcilere worldReset ve worldState yayınlandı',
    events.some((e) => e.event === 'worldReset') && events.some((e) => e.event === 'worldState'));
  const clientCall = await DebugCommands.run({ ...ctx, socket: null, context: 'client' }, '/reset-server');
  check('istemci /reset-server kullanamaz', !clientCall.ok);
  try { fs.unlinkSync(adminFile); } catch (error) { /* yoksay */ }
}

console.log(failed === 0 ? `Oyun mekaniği testi geçti (${results.length} kontrol)` : `Oyun mekaniği testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
