// Vahşi hayat testleri: shared/wildlife.json tanım geçerliliği, istemci/sunucu
// sprite paritesi, AnimalSystem davranışı (kaçma, domuz saldırısı, av doğrulama,
// doğuş/uzaklaşma), av ödülleri (ganimet/XP/başarım) ve av ekonomi bağlantısı
// (pişmiş et tarifi, dükkan, tüy yem). Sunucu gerektirmez:
//   node server/test/wildlife.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
const last = (list) => list[list.length - 1];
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
const wildlifeSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'wildlife.json'), 'utf8'));
const economySource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'economy.json'), 'utf8'));
const gameplaySource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
const creaturesSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'creatures.json'), 'utf8'));

// İstemci veri katmanı gerçek yükleme yolundan sınanır: ObjectDefs shared/*.json
// dosyalarını fetch ile çeker, burada dosya sisteminden besleniyor.
const sharedFiles = {
  'world.json': objectSource,
  'wildlife.json': wildlifeSource,
  'economy.json': economySource,
  'gameplay.json': gameplaySource,
  'creatures.json': creaturesSource
};
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const { ensureGameData, wildlifeSpriteList } = await import(
  new URL('../../src/core/ObjectDefs.js', import.meta.url).href
);
await ensureGameData();

const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { AnimalSystem } = require('../game/AnimalSystem.js');
const { WorldCollision } = require('../game/WorldCollision.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

// --- 1. Tür tanımları geçerli ve asset'ler repoda ----------------------------
{
  const names = Object.keys(wildlifeSource.animals || {});
  check('vahşi hayat türleri tanımlı', names.length >= 13, names);
  check('varlık paketindeki eksik türler eklendi',
    ['Bull', 'Calf', 'Chick', 'Lamb', 'Piglet', 'Rooster', 'Sheep', 'Turkey']
      .every((name) => names.includes(name)), names);
  check('tüm hayvanlar 3x ölçekte çizilir',
    names.every((name) => Number(wildlifeSource.animals[name].render?.scale) === 3),
    names.map((name) => [name, wildlifeSource.animals[name].render?.scale]));
  check('sunucu tür listesi JSON ile aynı',
    JSON.stringify(GameData.animalNames()) === JSON.stringify(names), GameData.animalNames());

  let missing = null;
  let badAnim = null;
  for (const [name, def] of Object.entries(wildlifeSource.animals)) {
    for (const file of Object.keys(def.sprites || {})) {
      if (!fs.existsSync(path.join(root, file))) missing = missing || [name, file];
    }
    for (const [animName, cfg] of Object.entries(def.anims || {})) {
      const sprite = (def.sprites || {})[cfg.sheet];
      const frames = Number(cfg.frames) || (sprite && Number(sprite.frames)) || 0;
      if (!sprite || !(Number(cfg.frameRate) > 0) || frames < 1) badAnim = badAnim || [name, animName, cfg];
    }
    if (!(Number(def.stats?.health) > 0) || !(Number(def.stats?.speed) > 0)) badAnim = badAnim || [name, 'stats'];
    for (const entry of def.loot || []) {
      if (!GameData.isDefinedItem(entry.itemId)) badAnim = badAnim || [name, 'loot', entry.itemId];
    }
  }
  check('hayvan sprite dosyaları repoda mevcut', !missing, missing);
  check('animasyon/ganimet tanımları geçerli', !badAnim, badAnim);
  check('av XP değeri tanımlı', names.every((n) => Number(wildlifeSource.animals[n].xp) > 0));
  check('otçul türler kaçıyor (flee.radius > 0)',
    names.filter((n) => wildlifeSource.animals[n].temperament === 'prey')
      .every((n) => Number(wildlifeSource.animals[n].flee?.radius) > 0));
  const boar = wildlifeSource.animals.Boar || {};
  check('yaban domuzu saldırgan (hasar + menzil)',
    boar.temperament === 'aggressive'
      && Number(boar.stats?.damage) > 0
      && Number(boar.attack?.hitRange) > 0, boar.temperament);
  const globalCfg = wildlifeSource.global || {};
  check('doğuş menzili tutarlı', Number(globalCfg.spawn?.minDistanceFromPlayer) > 0
    && Number(globalCfg.spawn?.maxDistanceFromPlayer) > Number(globalCfg.spawn?.minDistanceFromPlayer),
  globalCfg.spawn);
  check('canlı hayvan üst sınırı ve tür başına sınır var',
    Number(globalCfg.spawn?.maxAlive) >= 5
      && names.every((n) => Number(wildlifeSource.animals[n].spawn?.maxAlive) > 0));
}

// --- 2. İstemci/sunucu sprite paritesi ---------------------------------------
{
  const clientSheets = new Map(wildlifeSpriteList().map((entry) => [entry.key, entry]));
  let mismatch = null;
  for (const [name, def] of Object.entries(wildlifeSource.animals)) {
    for (const [file, sprite] of Object.entries(def.sprites || {})) {
      const entry = clientSheets.get(file);
      if (!entry || entry.file !== file
        || entry.frameWidth !== Number(def.frame?.width)
        || entry.frameHeight !== Number(def.frame?.height)) {
        mismatch = mismatch || [name, file, entry];
      }
      if (entry && entry.frames !== Number(sprite.frames)) mismatch = mismatch || [name, file, 'frames'];
    }
  }
  check('istemci sprite listesi tüm sayfaları aynı kadrajla yükler', !mismatch, mismatch);

  // Yön satırları: sayfalar 4 yön satırı içerir; oyun yalnızca SOL (2) ve SAĞ (3)
  // satırlarından animasyon üretir, aşağı/yukarı satırları hiç kullanılmaz.
  const { createAnimalAnims, animalAnimKey } = await import(
    new URL('../../src/entities/Animal.js', import.meta.url).href
  );
  const sheetCfg = wildlifeSource.global.spriteSheet || {};
  check('yön satırı ayarları JSON\'da tanımlı',
    Number.isInteger(sheetCfg.leftRow) && Number.isInteger(sheetCfg.rightRow)
      && sheetCfg.leftRow !== sheetCfg.rightRow,
    sheetCfg);
  const built = new Map();
  const fakeScene = {
    textures: { exists: () => true },
    anims: {
      exists: (key) => built.has(key),
      generateFrameNumbers: (sheet, cfg) => ({ sheet, ...cfg }),
      create: (cfg) => built.set(cfg.key, cfg)
    }
  };
  createAnimalAnims(fakeScene, 'Deer');
  const deerDef = wildlifeSource.animals.Deer;
  const perRow = deerDef.sprites[deerDef.anims.idle.sheet].frames;
  const leftKey = animalAnimKey('Deer', 'idle', true);
  const rightKey = animalAnimKey('Deer', 'idle', false);
  check('her animasyon sol ve sağ olmak üzere iki yönlü üretilir',
    built.has(leftKey) && built.has(rightKey)
      && !built.has('Deer_idle') && !built.has('Deer_idle_up') && !built.has('Deer_idle_down'),
    [...built.keys()].slice(0, 4));
  check('sol animasyon yalnızca sol satırdaki kareleri kullanır',
    built.get(leftKey) && built.get(leftKey).frames.start === sheetCfg.leftRow * perRow
      && built.get(leftKey).frames.end === (sheetCfg.leftRow + 1) * perRow - 1,
    built.get(leftKey) && built.get(leftKey).frames);
  check('sağ animasyon yalnızca sağ satırdaki kareleri kullanır',
    built.get(rightKey) && built.get(rightKey).frames.start === sheetCfg.rightRow * perRow
      && built.get(rightKey).frames.end === (sheetCfg.rightRow + 1) * perRow - 1,
    built.get(rightKey) && built.get(rightKey).frames);
  check('kullanılan satırlar sayfa yüksekliği içinde (4 satır)',
    (sheetCfg.rightRow + 1) * perRow <= 4 * perRow, { perRow, rows: 4 });
}

// --- 2b. Tek sayfalı yeni türler: 6 sütun, 8 satır, sol/sağ animasyon ---------
{
  const { createAnimalAnims, animalAnimKey } = await import(
    new URL('../../src/entities/Animal.js', import.meta.url).href
  );
  const built = new Map();
  const fakeScene = {
    textures: { exists: () => true },
    anims: {
      exists: (key) => built.has(key),
      generateFrameNumbers: (sheet, cfg) => ({ sheet, ...cfg }),
      create: (cfg) => built.set(cfg.key, cfg)
    }
  };
  const bull = wildlifeSource.animals.Bull;
  createAnimalAnims(fakeScene, 'Bull');
  const idleLeft = built.get(animalAnimKey('Bull', 'idle', true));
  const idleRight = built.get(animalAnimKey('Bull', 'idle', false));
  const walkLeft = built.get(animalAnimKey('Bull', 'walk', true));
  const walkRight = built.get(animalAnimKey('Bull', 'walk', false));
  check('yeni türlerde 6 sütunlu tek sayfa kullanılır',
    Number(bull.frameColumns) === 6
      && Number(bull.anims.walk.leftRow) === 2 && Number(bull.anims.walk.rightRow) === 3,
    { frameColumns: bull.frameColumns, walk: bull.anims.walk });
  check('yeni tür idle animasyonu 6/7 satırlarından 4 kare üretir',
    idleLeft && idleRight
      && idleLeft.frames.start === 6 * 6 && idleLeft.frames.end === 6 * 6 + 3
      && idleRight.frames.start === 7 * 6 && idleRight.frames.end === 7 * 6 + 3,
    { idleLeft: idleLeft && idleLeft.frames, idleRight: idleRight && idleRight.frames });
  check('yeni tür yürüme animasyonu 2/3 satırlarından 6 kare üretir',
    walkLeft && walkRight
      && walkLeft.frames.start === 2 * 6 && walkLeft.frames.end === 2 * 6 + 5
      && walkRight.frames.start === 3 * 6 && walkRight.frames.end === 3 * 6 + 5,
    { walkLeft: walkLeft && walkLeft.frames, walkRight: walkRight && walkRight.frames });
  check('yeni türlerde aşağı/yukarı yön animasyonu üretilmez',
    ![...built.keys()].some((key) => /_(up|down)$/.test(key)), [...built.keys()].slice(0, 6));
}

// --- 3. Doğuş kuralları (biyom + su/engel) -----------------------------------
const collision = new WorldCollision();
const system = new AnimalSystem(collision);
const clockNoon = { getTimeString: () => '12:00', now: () => 12 * 60 * 60 * 1000 };
const clockNight = { getTimeString: () => '22:00', now: () => 22 * 60 * 60 * 1000 };

function findOpenSpot(name, originX = 0, originY = 0) {
  for (let radius = 460; radius < 2600; radius += 40) {
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2;
      const x = originX + Math.cos(angle) * radius;
      const y = originY + Math.sin(angle) * radius;
      if (system.isSpawnableAt(name, x, y)) return { x, y };
    }
  }
  return null;
}

{
  system.refreshWindows();
  check('gece türü gündüz etkin değil (Tilki)', system.isActive('Fox') === false, system.isActive('Fox'));
  system.clock = clockNight;
  system.refreshWindows();
  check('gece türü gece etkin (Tilki)', system.isActive('Fox') === true);
  check('gündüz türü gece de tanımlı pencereyle çalışıyor (Geyik)',
    typeof system.isActive('Deer') === 'boolean');
  system.clock = clockNoon;
  system.refreshWindows();

  const spot = findOpenSpot('Hare');
  check('tavşan için uygun doğuş noktası bulunuyor', Boolean(spot), spot);
  check('su hayvan doğuşunu engeller', (() => {
    for (let cy = -30; cy <= 30; cy++) {
      for (let cx = -30; cx <= 30; cx++) {
        for (let r = 0; r < 16; r += 2) {
          const x = (cx * 16 + r) * 32;
          const y = (cy * 16 + r) * 32;
          if (collision.isWaterAt(x, y) && system.isSpawnableAt('Hare', x, y)) return false;
        }
      }
    }
    return true;
  })());
  check('yanlış biyomda doğuş reddedilir', (() => {
    // Türün biyom listesiyle örtüşmeyen bir nokta ara.
    for (let cy = -40; cy <= 40; cy++) {
      for (let cx = -40; cx <= 40; cx++) {
        const x = (cx * 16 + 8) * 32;
        const y = (cy * 16 + 8) * 32;
        const biome = system.biomeAtWorld(x, y);
        const biomes = GameData.animalDef('Fox').spawn.biomes;
        if (!collision.isBlockedAt(x, y) && !biomes.includes(biome)) {
          return system.isSpawnableAt('Fox', x, y) === false;
        }
      }
    }
    return true;
  })());

  const animal = system.createAnimal('Deer', spot.x, spot.y, 1000);
  check('hayvan tam canla doğar', animal.health === animal.maxHealth
    && animal.maxHealth === GameData.animalDef('Deer').stats.health, animal.health);
  system.animals.clear();

  // Kenar doğuşu: hayvan ekranın hemen dışında ama görüş payası içinde doğar.
  const spawned = (() => {
    const player = { id: 'p', x: spot.x, y: spot.y, health: 100, viewport: { width: 1280, height: 720 } };
    for (let i = 0; i < 300; i++) {
      const born = system.spawnNearPlayer('Deer', player, 2000);
      if (born) return { born, player };
    }
    return null;
  })();
  check('doğuş ekran kenarının hemen dışında olur', (() => {
    if (!spawned) return false;
    const { born, player } = spawned;
    const dx = Math.abs(born.x - player.x);
    const dy = Math.abs(born.y - player.y);
    const distance = Math.hypot(dx, dy);
    const halfW = player.viewport.width / 2;
    const halfH = player.viewport.height / 2;
    const spawnCfg = wildlifeSource.global.spawn;
    return dx > halfW || dy > halfH                              // ekranda değil
      && dx < halfW + 200 && dy < halfH + 200                    // ama çok da uzak değil
      && distance >= spawnCfg.minDistanceFromPlayer
      && distance <= spawnCfg.maxDistanceFromPlayer;
  })(), spawned && [Math.abs(spawned.born.x - spawned.player.x), Math.abs(spawned.born.y - spawned.player.y)]);
  system.animals.clear();
}

// --- 4. Davranış: otçul kaçar, domuz saldırır --------------------------------
{
  const io = { emit() {} };
  const player = {
    id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100,
    viewport: { width: 960, height: 540 }
  };
  const players = [player];
  const spot = findOpenSpot('Hare');
  const system2 = new AnimalSystem(collision, { clock: clockNoon });
  const hare = system2.createAnimal('Hare', spot.x, spot.y, 1000);
  // Kaçma yarıçapının içine taşı.
  const fleeRadius = GameData.animalDef('Hare').flee.radius;
  hare.x = spot.x;
  hare.y = spot.y;
  player.x = hare.x - fleeRadius * 0.5;
  player.y = hare.y;
  const startX = hare.x;
  for (let i = 0; i < 90; i++) system2.update(io, players, 16, 1000 + i * 16);
  check('otçul yaklaşan oyuncudan kaçar', hare.x > startX + 20 && hare.panicUntil > 1000,
    { startX, x: hare.x, state: hare.state });
  check('kaçarken oyuncuya dönük değil, kaçış yönüne bakar',
    hare.facingLeft === false, { facingLeft: hare.facingLeft, vx: hare.vx });
  player.x = 0;
  player.y = 0;

  // Domuz: yakındaki oyuncuyu kovalar ve hasar verir.
  const system3 = new AnimalSystem(collision, { clock: clockNoon });
  const hits = [];
  system3.onAttackPlayer = (target, damage) => hits.push({ id: target.id, damage });
  const boarSpot = findOpenSpot('Boar');
  check('domuz için uygun doğuş noktası bulunuyor', Boolean(boarSpot), boarSpot);
  const boar = system3.createAnimal('Boar', boarSpot.x, boarSpot.y, 1000);
  player.x = boar.x - 60;
  player.y = boar.y;
  let now = 1000;
  for (let i = 0; i < 400 && !hits.length; i++) {
    now += 16;
    system3.update(io, players, 16, now);
  }
  check('yaban domuzu oyuncuya hasar verir', hits.length > 0 && hits[0].damage > 0, hits.slice(0, 2));
  check('domuz kovalarken koşar (anim=run/attack)',
    boar.anim === 'run' || boar.anim === 'attack' || boar.anim === 'walk', boar.anim);
  player.x = 0;
  player.y = 0;
}

// --- 5. Av: sunucu yetkili vuruş doğrulaması ---------------------------------
{
  const players = new Map();
  const player = { id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100, heldItem: null, viewport: { width: 960, height: 540 } };
  players.set('p1', player);
  const system4 = new AnimalSystem(collision, { clock: clockNoon });
  const kills = [];
  system4.onKill = (animal, byId) => kills.push({ name: animal.name, byId });
  const spot = findOpenSpot('Deer');
  const deer = system4.createAnimal('Deer', spot.x, spot.y, 1000);

  const far = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, 2000);
  check('uzaktaki vuruş reddedilir', far === null, far);

  player.x = deer.x - 40;
  player.y = deer.y;
  const weaponDamage = 25 + (GameData.def('stone_axe').weapon?.damageBonus || 0);
  player.heldItem = 'stone_axe';
  const first = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, 3000);
  check('vuruş sunucu hesabıyla hasar verir',
    first && first.damage === weaponDamage && first.health === deer.maxHealth - weaponDamage, first);
  const throttled = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, 3010);
  check('vuruş bekleme süresi kısıtlı', throttled === null, throttled);

  let time = 4000;
  let result = first;
  for (let i = 0; i < 30 && !result.killed; i++) {
    time += 600;
    result = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, time);
    if (!result) { time += 200; result = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, time); }
  }
  check('vuruşlar geyiği avlar', result && result.killed && deer.health === 0, result);
  check('av yalnızca bir kez ödül tetikler', kills.length === 1, kills);
  check('ölü hayvan ölüm animasyonunda', deer.state === 'dead' && deer.anim === 'death', deer.state);
  const afterDeath = system4.handlePlayerAttack(players, 'p1', { targetId: deer.id }, time + 5000);
  check('ölü hayvana vurulamaz', afterDeath === null, afterDeath);

  // Ölü beden bir süre sonra temizlenir.
  for (let i = 0; i < 400; i++) {
    time += 50;
    system4.update({ emit() {} }, [player], 16, time);
  }
  check('ölü beden görüş dışına çıkınca temizlenir',
    !system4.animals.has(deer.id) || system4.animals.get(deer.id).state !== 'dead'
      || time > deer.deadUntil);
}

// --- 6. Av ekonomi bağlantısı: tarif, dükkan, yem ----------------------------
{
  const recipes = CraftingData.recipes();
  const cooked = recipes.find((recipe) => recipe.id === 'cooked_meat');
  check('çiğ et pişirme tarifi tanımlı',
    cooked && cooked.output.itemId === 'cooked_meat'
      && cooked.inputs.every((input) => GameData.isDefinedItem(input.itemId)), cooked);
  for (const id of ['bandage', 'feather_lure']) {
    const recipe = recipes.find((entry) => entry.id === id);
    check(`${id} tarifi tanımlı ve eşyalar geçerli`,
      recipe && GameData.isDefinedItem(recipe.output.itemId)
        && recipe.inputs.every((input) => GameData.isDefinedItem(input.itemId)), recipe);
  }
  for (const itemId of ['raw_meat', 'cooked_meat', 'hide', 'feather', 'bandage', 'feather_lure']) {
    check(`${itemId} eşya tanımı var`, GameData.isDefinedItem(itemId));
  }
  const sellPrices = new Map((economySource.shop.sell || []).map((entry) => [entry.itemId, Number(entry.price)]));
  check('av ürünleri dükkanda satılabilir',
    ['raw_meat', 'hide', 'feather'].every((itemId) => Number(sellPrices.get(itemId)) > 0),
    [...sellPrices].slice(-6));
  const buyBandage = (economySource.shop.items || []).find((entry) => entry.itemId === 'bandage');
  check('dükkanda alınan sargı satış fiyatının en az 3 katı (pahalı)',
    buyBandage && (buyBandage.price / buyBandage.count) / Number(sellPrices.get('bandage')) >= 3,
    buyBandage && { price: buyBandage.price / buyBandage.count, sell: Number(sellPrices.get('bandage')) });
  check('av için XP tablosu tanımlı', Number(economySource.progression.xp.killAnimal) > 0);
  const helpSection = (gameplaySource.help.sections || []).find((s) => s.heading === 'Vahşi Hayat');
  check('yardım ekranında vahşi hayat bölümü var',
    helpSection && (helpSection.lines || []).length >= 4, helpSection);
  check('ilk av ipucu metni tanımlı', Boolean(gameplaySource.events.firstHuntHint?.text));
}

// --- 7. Tüy yem: nadir balık şansını artırır ve tüketilir --------------------
{
  const world = { drops: [], enemySystem: { worldCollision: collision } };
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  const inv = store.of('tracker-1');
  const defs = gameplaySource.fishing;
  inv.slots[0] = { itemId: 'fishing_rod', count: 1 };

  const trials = 3000;
  const reset = (withLure) => {
    inv.slots = GameData.emptyInventory().slots;
    inv.slots[0] = { itemId: 'fishing_rod', count: 1 };
    if (withLure) inv.slots[1] = { itemId: 'feather_lure', count: 1 };
  };
  const rareRate = (withLure) => {
    let rare = 0;
    for (let i = 0; i < trials; i++) {
      reset(withLure);
      const result = store.fish('s1', defs, { rareMultiplier: 1 });
      if (!result) continue;
      if (withLure && result.lureUsed !== 'feather_lure') continue;
      if (result.itemId === 'rare_fish') rare++;
    }
    return rare / trials;
  };
  const plain = rareRate(false);
  const lured = rareRate(true);
  check('tüy yem nadir balık şansını artırır', lured > plain * 1.2, { plain, lured });
  check('yem av başına tüketilir', (() => {
    reset(true);
    const result = store.fish('s1', defs, { rareMultiplier: 1 });
    const left = inv.slots.reduce((sum, slot) => (slot && slot.itemId === 'feather_lure' ? sum + slot.count : sum), 0);
    return result && result.lureUsed === 'feather_lure' && left === 0;
  })());
  check('yemsiz av yem tüketmez', (() => {
    reset(false);
    const result = store.fish('s1', defs, { rareMultiplier: 1 });
    return result && result.lureUsed === undefined;
  })());
  // Harabe ganimeti şans alanı: 0 asla, 1 her zaman düşer.
  const guaranteed = store.dropLoot(0, 0, [{ itemId: 'wood', chance: 0 }, { itemId: 'stone', chance: 1 }]);
  check('ganimet şansı 0 olan eşya düşmez, 1 olan düşer',
    guaranteed.every((drop) => drop.itemId === 'stone') && guaranteed.length === 1,
    guaranteed.map((drop) => drop.itemId));
  const chestDef = objectSource.objects.ruin_chest;
  const sampleLoot = [];
  for (let i = 0; i < 200; i++) sampleLoot.push(...store.dropLoot(0, 0, chestDef.loot));
  const kinds = new Set(sampleLoot.map((drop) => drop.itemId));
  check('harabe sandığı ganimet havuzundan nadir eşyalar çıkabiliyor',
    ['red_essence', 'shadow_dust', 'hero_brew', 'speed_tonic', 'stone_skin']
      .some((itemId) => kinds.has(itemId))
      && kinds.size >= 5,
    [...kinds]);
}

// --- 8. Başarımlar: ilk av, avcı, domuz avcısı -------------------------------
{
  const achievements = new AchievementSystem();
  let unlockedIds = [];
  achievements.onUnlock = (socketId, def) => unlockedIds.push(def.id);
  achievements.register('s1', clockNoon, []);
  achievements.recordKillAnimal('s1', { name: 'Hare' }, clockNoon);
  check('ilk av başarımı açılıyor', unlockedIds.includes('first_hunt'), unlockedIds);
  achievements.recordKillAnimal('s1', { name: 'Deer' }, clockNoon);
  for (let i = 0; i < 4; i++) achievements.recordKillAnimal('s1', { name: 'Boar' }, clockNoon);
  check('domuz avcısı 4 domuzda açılıyor', unlockedIds.includes('boar_slayer'), unlockedIds);
  unlockedIds = [];
  for (let i = 0; i < 20; i++) achievements.recordKillAnimal('s1', { name: 'Hare' }, clockNoon);
  check('avcı başarımı 15 avda açılıyor', unlockedIds.includes('hunter'), unlockedIds);
  check('yaratık avı sayacı hayvan avından ayrı tutulur', (() => {
    const state = achievements.players.get('s1');
    const total = Object.values(state.animalKillsByName).reduce((a, b) => a + b, 0);
    return Object.keys(state.killsByName).length === 0 && total === 26;
  })(), achievements.players.get('s1').animalKillsByName);
}

// --- 9. Offline mod paritesi: LocalServer da sürüleri çalıştırır -------------
{
  const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
  const fired = [];
  const scene = {
    playerName: 'Halil',
    player: {
      x: 0, y: 0, health: 100, maxHealth: 100, heldItemId: null,
      setHealth(value, max) { this.health = Math.max(0, Math.min(max || 100, value)); }
    },
    terrain: { isWaterAt: () => false, biomeAt: () => 'plains' },
    session: {
      xp: 0,
      addXp(amount, reason) { this.xp += amount; return { ok: true, level: 1, xp: this.xp, reason }; },
      addGold(amount) { this.gold = (this.gold || 0) + amount; return { ok: true }; },
      snapshot() { return { gold: this.gold || 0, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local._fire = (event, payload) => fired.push({ event, payload });
  const emitted = (name) => fired.filter((entry) => entry.event === name);

  for (let i = 0; i < 6; i++) local.tick(1000);
  check('offline modda hayvanlar doğuyor', local.localAnimals.length > 0, local.localAnimals.length);
  check('offline hayvan karesi yayınlanıyor', emitted('animalsState').length > 0,
    emitted('animalsState').length);
  check('offline kareleri istemci alan biçimde', (() => {
    const frame = last(emitted('animalsState')).payload;
    const animal = (frame.animals || [])[0];
    return Boolean(animal) && ['id', 'name', 'x', 'y', 'health', 'maxHealth', 'anim'].every((key) => animal[key] !== undefined);
  })(), last(emitted('animalsState')).payload.animals && last(emitted('animalsState')).payload.animals[0]);

  // Kaçma: otçul bir hayvanı oyuncunun yanına koy ve tick'le — oyuncunun
  // yakınında panikleyip uzaklaşmalı. (Tür seçimi rastgele olduğu için türü
  // sabitliyoruz: test tavşan üzerinden deterministik kalsın.)
  const prey = local.localAnimals.find((animal) => !animal.dead);
  prey.name = 'Hare';
  prey.state = 'idle';
  prey.panicUntil = 0;
  prey.nextStateAt = 0;
  prey.x = 0;
  prey.y = 0;
  const fleeRadius = GameData.animalDef('Hare').flee.radius;
  scene.player.x = -fleeRadius * 0.5;
  scene.player.y = 0;
  const beforeX = prey.x;
  for (let i = 0; i < 120; i++) local.tick(16);
  const preyDistance = Math.hypot(prey.x - scene.player.x, prey.y - scene.player.y);
  check('offline otçul da oyuncudan kaçar',
    prey.x > beforeX + 20 && preyDistance > fleeRadius * 0.5,
    { beforeX, x: prey.x, preyDistance, fleeRadius });

  // Av: ganimet + XP + başarım offline akışta da çalışmalı.
  scene.player.x = prey.x - 30;
  scene.player.y = prey.y;
  const dropsBefore = local.drops.length;
  let guard = 0;
  while (!prey.dead && guard++ < 40) {
    scene.player.x = prey.x - 30;
    scene.player.y = prey.y;
    local._lastAnimalAttackAt = 0;
    local.emit('animalAttack', { targetId: prey.id });
  }
  check('offline av vuruşu hayvanı öldürür', prey.dead === true, { health: prey.health, guard });
  check('offline av ganimet düşürür', local.drops.length > dropsBefore
    && local.drops.some((drop) => drop.itemId === 'raw_meat'), local.drops.slice(-3));
  check('offline av XP verir', scene.session.xp > 0, scene.session.xp);
  check('offline ilk av başarımı açılıyor',
    local.achievements.has('first_hunt'), [...local.achievements]);
  check('offline av bildirimi yayınlıyor', emitted('animalHit').some((entry) => entry.payload.killed));

  // Domuz saldirganligi offline da geçerli (boar dogmussa onu, yoksa canli bir
  // hayvani domuz olarak kullan — tür seçimi rastgele).
  const boar = local.localAnimals.find((animal) => animal.name === 'Boar' && !animal.dead)
    || local.localAnimals.find((animal) => !animal.dead);
  boar.name = 'Boar';
  scene.player.health = 100;
  scene.player.maxHealth = 100;
  boar.lastAttackAt = 0;
  boar.angryUntil = 0;
  boar.x = scene.player.x + 20;
  boar.y = scene.player.y;
  // Domuz bölgesini (yuvasını) oyuncunun bulunduğu yere taşı: savunma içgüdüsü.
  boar.homeX = scene.player.x;
  boar.homeY = scene.player.y;
  local._updateLocalAnimals(16);
  check('offline domuz bölgesindeki oyuncuya hasar verir', scene.player.health < 100, scene.player.health);

  // Su engeli offline da geçerli: her yer suyken doğuş ve hareket durur.
  scene.terrain.isWaterAt = () => true;
  const walker = local.localAnimals.find((animal) => !animal.dead);
  const posBefore = walker ? { x: walker.x, y: walker.y } : null;
  const countBefore = local.localAnimals.length;
  for (let i = 0; i < 10; i++) local._spawnLocalAnimals(1);
  local._updateLocalAnimals(16);
  check('her yer suyken yeni hayvan doğmaz (offline)',
    local.localAnimals.length === countBefore, { countBefore, after: local.localAnimals.length });
  check('hayvan suya hareket etmez (offline)',
    Boolean(posBefore) && walker.x === posBefore.x && walker.y === posBefore.y, posBefore);
}

// --- 10. Offline harabe bekçileri: hemen kaybolmaz, yuvadan kopmaz -----------
{
  const Rules = require('../../shared/worldRules.js');
  const ruinCfg = objectSource.terrain.ruins;
  const chunkSize = objectSource.chunkSize;
  const tileSize = objectSource.tileSize;
  let site = null;
  for (let cy = -8; cy <= 8 && !site; cy++) {
    for (let cx = -8; cx <= 8 && !site; cx++) {
      const found = Rules.ruinAt(chunkSize, tileSize, ruinCfg, cx, cy);
      if (!found || collision.isWaterAt(found.x, found.y)) continue;
      if (!collision.ruinsNear(found.x, found.y, 1).length) continue;
      site = found;
    }
  }
  check('offline bekçi testi için harabe bulundu', Boolean(site), site);
  const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
  const fired = [];
  const scene = {
    playerName: 'Halil',
    player: { x: site.x, y: site.y, health: 100, maxHealth: 100, heldItemId: null, setHealth(v, m) { this.health = Math.max(0, Math.min(m || 100, v)); } },
    terrain: { isWaterAt: (x, y) => collision.isWaterAt(x, y), biomeAt: () => 'plains' },
    session: { addXp() { return { ok: true, level: 1, xp: 0 }; }, snapshot() { return {}; } },
    onLocalHealthChanged() {}
  };
  const local = new LocalServer(scene);
  local._fire = (event, payload) => fired.push({ event, payload });
  local._updateRuinGuardians(16);
  const spawnedGuardians = local.localEnemies.filter((enemy) => enemy.ruinId === site.id);
  check('offline harabeye yaklaşınca bekçiler doğar', spawnedGuardians.length >= 1, spawnedGuardians.length);
  check('offline bekçilerin yuvası harabe', spawnedGuardians.every((enemy) =>
    enemy.homeX === site.x && enemy.homeY === site.y), spawnedGuardians.map((enemy) => [enemy.homeX, enemy.homeY]));

  // Oyuncu uzaklaşınca hemen silinmezler; yapay zekâ onları yuvadan uzaklaştırmaz.
  scene.player.x = site.x + 4000;
  scene.player.y = site.y + 4000;
  for (let i = 0; i < 30; i++) {
    local._updateRuinGuardians(16);
    local._updateLocalEnemies(16);
  }
  const stayed = local.localEnemies.filter((enemy) => enemy.ruinId === site.id);
  check('offline bekçiler oyuncu uzaklaşınca hemen kaybolmaz', stayed.length === spawnedGuardians.length,
    { once: spawnedGuardians.length, now: stayed.length });
  check('offline bekçiler harabeden tether dışına çıkmaz', stayed.every((enemy) =>
    Math.hypot(enemy.x - site.x, enemy.y - site.y) <= (Number(GameData.enemyDef('Harabe Bekçisi').spawn.guardianLeashRadius) || 360) + 10),
  stayed.map((enemy) => Math.round(Math.hypot(enemy.x - site.x, enemy.y - site.y))));
}

// --- 11. Savunmacı domuz: bölge/hit tetiklemesi + engelden kaçınma -----------
{
  const systemB = new AnimalSystem(collision, { clock: clockNoon });
  const hits = [];
  systemB.onAttackPlayer = (player, damage, now, animal) => hits.push({ id: player.id, damage, name: animal && animal.name });
  const spot = findOpenSpot('Boar');
  const boar = systemB.createAnimal('Boar', spot.x, spot.y, 1000);
  boar.homeX = spot.x;
  boar.homeY = spot.y;
  const territory = Number(GameData.animalDef('Boar').territoryRadius) || 190;
  const detection = Number(GameData.animalDef('Boar').attack.detectionRange) || 210;
  const player = {
    id: 'p-def', x: spot.x + Math.min(detection - 10, territory + 10), y: spot.y,
    health: 100, maxHealth: 100, viewport: { width: 960, height: 540 }
  };
  let now = 1000;
  for (let i = 0; i < 90; i++) {
    now += 16;
    systemB.update({ emit() {} }, [player], 16, now);
  }
  check('domuz bölgesi dışındaki oyuncuyu kovalamaz',
    boar.state !== 'hunt' && hits.length === 0 && boar.angryUntil === 0,
    { state: boar.state, hits, angryUntil: boar.angryUntil });

  // Vurulunca kısa süre kendini savunur (angryUntil) ve yakındaki oyuncuya saldırır.
  systemB.applyDamage(boar, 1, 'p-def', now);
  check('vurulan domuz kendini savunmak için öfkelenir', boar.angryUntil > now, boar.angryUntil);
  player.x = boar.x + 40;
  player.y = boar.y;
  for (let i = 0; i < 200 && !hits.length; i++) {
    now += 16;
    systemB.update({ emit() {} }, [player], 16, now);
  }
  check('vurulduktan sonra domuz saldırır', hits.length > 0 && hits[0].name === 'Boar', hits.slice(0, 2));

  // Engelden kaçınma: düz yön kapalıyken açı kademeli açılır.
  const wallSystem = new AnimalSystem({
    isBlockedAt: (x, y) => x > 4 && Math.abs(y) < 500,
    resolveEntity() {},
    worldSize: 512,
    biomeAt: () => 'plains'
  }, { clock: clockNoon });
  const steered = wallSystem.avoidObstacles(
    { x: 0, y: 0, seed: 0 },
    1, 0,
    { probeNear: 30, probeFar: 60, avoidAngles: [25, 50, 75, 105, 140, 175] }
  );
  check('hayvan düz yol kapalıyken engelin etrafından dolaşacak yön seçer',
    steered && (steered.x < -0.01 || Math.abs(steered.y) > 0.2), steered);
  check('vahşi hayat JSON engelden kaçınma ayarlarını taşır',
    Number(GameData.wildlifeGlobal().steering?.probeNear) > 0
      && Number(GameData.wildlifeGlobal().steering?.probeFar) > Number(GameData.wildlifeGlobal().steering?.probeNear),
    GameData.wildlifeGlobal().steering);
}


// --- 12. Yaratık zekâsı, doğuş yayılımı ve tilki koşu yönü -------------------
{
  const CreatureRules = require('../../shared/creatureRules.js');
  const spawnCfg = wildlifeSource.global.spawn;
  check('hayvan doğuş yoğunluğu azaltılıp yayıldı',
    Number(spawnCfg.maxPerCell) <= 2
      && Number(spawnCfg.minSpacing) > 0
      && Number(spawnCfg.maxAlive) < 34 && Number(spawnCfg.maxAlive) >= 16,
    spawnCfg);
  const herd = [
    { x: 10, y: 10 }, { x: 300, y: 10 }
  ];
  check('aynı hücrede üst sınır kadar hayvan varken yenisi doğmaz',
    CreatureRules.spawnAllowed(herd, 10, 500, { cellSize: 900, maxPerCell: 2, minSpacing: 100 }) === false);
  check('çok yakın mesafeye yeni hayvan doğmaz',
    CreatureRules.spawnAllowed([{ x: 100, y: 100 }], 130, 100,
      { cellSize: 900, maxPerCell: 2, minSpacing: 190 }) === false);
  check('farklı hücrede ve aralıklı noktaya doğum izinli',
    CreatureRules.spawnAllowed(herd, 1200, 100, { cellSize: 900, maxPerCell: 2, minSpacing: 190 }) === true);

  // Tilki koşu sayfasının sol/sağ satırları diğer türlerin tersine yerleşmiş;
  // JSON'daki satır geçersiz kılması animasyonlara uygulanmalı.
  const foxDef = wildlifeSource.animals.Fox;
  check('tilki koşu satırları JSON\'da düzeltilmiş',
    Number(foxDef.anims.run.leftRow) === 3 && Number(foxDef.anims.run.rightRow) === 2,
    foxDef.anims.run);
  const built = new Map();
  const fakeScene = {
    textures: { exists: () => true },
    anims: {
      exists: (key) => built.has(key),
      generateFrameNumbers: (sheet, cfg) => ({ sheet, ...cfg }),
      create: (cfg) => built.set(cfg.key, cfg)
    }
  };
  const { createAnimalAnims, animalAnimKey } = await import(
    new URL('../../src/entities/Animal.js', import.meta.url).href
  );
  createAnimalAnims(fakeScene, 'Fox');
  const perRow = Number(foxDef.sprites[foxDef.anims.run.sheet].frames) || 6;
  const runLeft = built.get(animalAnimKey('Fox', 'run', true));
  const runRight = built.get(animalAnimKey('Fox', 'run', false));
  check('tilki koşu animasyonu doğru sol/sağ satırı kullanır',
    runLeft && runLeft.frames.start === 3 * perRow
      && runRight && runRight.frames.start === 2 * perRow,
    { left: runLeft && runLeft.frames, right: runRight && runRight.frames });

  // Akıllı kaçış: doğrudan kaçış yönü duvarla kapalıysa açık açı seçilir.
  const wall = (x, y) => x > 4 && Math.abs(y) < 500;
  const escape = CreatureRules.chooseFleeTarget(
    0, 0, 0,
    { probeNear: 30, probeFar: 60, avoidAngles: [25, 50, 75, 105, 140, 175] },
    wall,
    { distance: 260, seed: 0.1 }
  );
  check('kaçış yolu kapalıysa yaratık açık yöne kırılır',
    escape && !wall(escape.x, escape.y) && Math.abs(escape.angle) > 0.01, escape && escape.angle);
  // Ulaşılabilir gezinme: yol üzerinde engel varsa o hedef seçilmez.
  let seq = 0;
  const rand = () => { seq = (seq * 9301 + 49297) % 233280; return seq / 233280; };
  const wander = CreatureRules.pickWanderTarget(
    { x: 0, y: 0, homeX: 0, homeY: 0 },
    { wanderRadius: 150 },
    wall,
    rand
  );
  check('gezinme hedefi engelin arkasında kalmaz',
    wander && !wall(wander.x, wander.y) && wander.x <= 4, wander);
  const steered = CreatureRules.steerDirection(
    0, 0, 1, 0,
    { probeNear: 30, probeFar: 60, avoidAngles: [25, 50, 75, 105, 140, 175] },
    wall,
    { seed: 0.1 }
  );
  check('çok noktalı yoklama ile engelden kaçış yönü açık',
    steered && steered.detoured && !wall(steered.x * 50, steered.y * 50), steered && steered.angle);
}

console.log(failed === 0 ? '\nVahşi hayat testi geçti' : `\nVahşi hayat testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
