// Alev Yağı testleri: tanım/görsel, tarif + başarım + dükkan, paylaşılan
// hasar artırma kuralı, sunucu (düşman/av/PvP) ve çevrimdışı LocalServer
// vuruşlarına yansıması, envanter açıklaması ve süre bitimi.
// Sunucu gerektirmez: node test/flame-oil.test.mjs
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
const SharedRules = await import(new URL('../../src/core/SharedRules.js', import.meta.url).href);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { EnemySystem } = require('../game/EnemySystem.js');
const { AnimalSystem } = require('../game/AnimalSystem.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');
const Rules = require('../../shared/worldRules.js');

// --- 1. Tanım, görsel, tarif, başarım, dükkan ve yardım ----------------------
{
  const def = GameData.def('flame_oil');
  check('Alev Yağı tanımlı ve görseli diskte',
    Boolean(def && def.name === 'Alev Yağı' && def.consume
      && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))),
    def && def.sprite);
  check('Alev Yağı 20 sn boyunca %35 yakın dövüş hasarı artırır',
    Boolean(def.consume.damageBoost
      && def.consume.damageBoost.multiplier === 1.35
      && def.consume.damageBoost.durationMs === 20000
      && def.consume.cooldownMs > 0), def.consume);

  const recipe = CraftingData.getRecipe('flame_oil');
  check('Alev Yağı tarifi 1 Kor Parçası + 1 çilek + 1 çubuk ister',
    Boolean(recipe && recipe.output.itemId === 'flame_oil'
      && recipe.inputs.some((i) => i.itemId === 'ember_shard' && i.count === 1)
      && recipe.inputs.some((i) => i.itemId === 'berry' && i.count === 1)
      && recipe.inputs.some((i) => i.itemId === 'stick' && i.count === 1)), recipe);
  check('Alev Yağı dükkanda alınır/satılır',
    (GameData.shopDefs() || []).some((entry) => entry.itemId === 'flame_oil' && entry.price > 0)
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'flame_oil' && entry.price > 0));

  const achDef = (GameData.achievementsDefs().achievements || [])
    .find((ach) => ach.id === 'firestarter');
  check('Ateşleyici başarımı Alev Yağı üretimine bağlı',
    Boolean(achDef && achDef.trigger === 'craft_item' && achDef.itemId === 'flame_oil'
      && achDef.gold > 0 && achDef.name === 'Ateşleyici'), achDef);
  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, defn) => unlocked.push(defn.id);
  ach.register('p1', { now: () => Date.now() });
  ach.recordCraft('p1', 'speed_tonic');
  check('başka iksir üretimi Ateşleyici başarımını açmaz', !unlocked.includes('firestarter'));
  ach.recordCraft('p1', 'flame_oil');
  check('Alev Yağı üretimi Ateşleyici başarımını açar', unlocked.includes('firestarter'));

  const help = sharedFiles['gameplay.json'].help.sections.flatMap((s) => s.lines).join('\n');
  check('yardım metni Alev Yağı etkisini Türkçe anlatır',
    help.includes('Alev Yağı') && help.includes('%35'));
  const invView = fs.readFileSync(path.join(root, 'src/ui/InventoryView.js'), 'utf8');
  check('envanter ipucu hasar artışını gösterir', invView.includes('def.consume.damageBoost'));
  const sceneSrc = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('sahne aktif hasar artışını HUD ipuçlarında gösterir',
    sceneSrc.includes('damageBoostUntil > wallNow') && sceneSrc.includes('Hasar x'));
  const netSrc = fs.readFileSync(path.join(root, 'src/network/NetworkManager.js'), 'utf8');
  check('istemci itemConsumed içindeki damageBoost etkisini uygular',
    netSrc.includes('data.damageBoost') && netSrc.includes('applyDamageBoost'));
}

// --- 2. Paylaşılan kural: süre, güçlü etki korunur, süre uzar ----------------
{
  const target = {};
  const t0 = 10000;
  const first = SharedRules.applyDamageBoostEffect(
    { multiplier: 1.35, durationMs: 20000 }, t0, target);
  check('etki hedefe çarpan ve bitiş zamanı yazar',
    target.damageBoostMultiplier === 1.35
      && target.damageBoostUntil === t0 + 20000
      && first.multiplier === 1.35, { target, first });
  check('etkin hasar artışı temel hasarı yuvarlar',
    SharedRules.applyDamageBoost(25, target, t0 + 5000) === 34,
    SharedRules.applyDamageBoost(25, target, t0 + 5000));
  const weaker = SharedRules.applyDamageBoostEffect(
    { multiplier: 1.2, durationMs: 20000 }, t0 + 1000, target);
  check('daha zayıf etki güçlü çarpanı düşürmez, süreyi uzatır',
    target.damageBoostMultiplier === 1.35
      && target.damageBoostUntil === t0 + 21000
      && weaker.multiplier === 1.35, { target, weaker });
  const stronger = SharedRules.applyDamageBoostEffect(
    { multiplier: 1.5, durationMs: 5000 }, t0 + 2000, target);
  check('daha güçlü etki çarpanı yükseltir',
    target.damageBoostMultiplier === 1.5
      && target.damageBoostUntil >= t0 + 21000
      && stronger.multiplier === 1.5, { target, stronger });
  check('süre dolunca hasar artışı uygulanmaz',
    SharedRules.applyDamageBoost(25, target, t0 + 21001) === 25,
    SharedRules.applyDamageBoost(25, target, t0 + 21001));
  check('geçersiz etki tanımı hedefi değiştirmez',
    SharedRules.applyDamageBoostEffect({ multiplier: 1, durationMs: 0 }, t0, target) === null
      && target.damageBoostMultiplier === 1.5);
}

// --- 3. Sunucu: düşman, av ve PvP vuruşlarında artış ------------------------
{
  const enemySystem = new EnemySystem();
  const enemy = { id: 'e1', name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500, fitness: 0 };
  enemySystem.enemies.set('e1', enemy);
  const makePlayer = () => ({
    id: 'p1', x: 0, y: 0, health: 100, maxHealth: 100, energy: 100, maxEnergy: 100,
    heldItem: null, heldBroken: false, lastAttackAt: 0, lastEnergyUseAt: 0,
    damageBoostUntil: Date.now() + 20000, damageBoostMultiplier: 1.35
  });
  const boostedPlayer = makePlayer();
  const hit = enemySystem.handlePlayerAttack(
    { emit() {} }, { get: (id) => (id === 'p1' ? boostedPlayer : null) },
    'p1', { enemyId: 'e1' });
  check('sunucuda güçlendirilmiş yumruk düşmana 34 hasar verir',
    hit === true && enemy.health === 466, enemy.health);

  const animalSystem = new AnimalSystem();
  const animal = { id: 'a1', name: 'Hare', state: 'alive', x: 40, y: 0, health: 100, maxHealth: 100 };
  animalSystem.animals.set('a1', animal);
  const boostedAnimalPlayer = makePlayer();
  const result = animalSystem.handlePlayerAttack(
    { get: (id) => (id === 'p1' ? boostedAnimalPlayer : null) },
    'p1', { targetId: 'a1' }, 10000);
  check('sunucuda güçlendirilmiş av vuruşu 34 hasar verir',
    Boolean(result) && result.damage === 34 && animal.health === 66, result);

  // PvP: SocketHandlers kaynağı hasar artışını uygular.
  const handlersSrc = fs.readFileSync(path.join(root, 'server/game/SocketHandlers.js'), 'utf8');
  check('sunucu PvP vuruşu hasar artışını uygular',
    handlersSrc.includes('Rules.applyDamageBoost(damage, attacker, now)'));
  check('sunucu consume işleyicisi damageBoost etkisini oyuncuya yazar ve bildirir',
    handlersSrc.includes('Rules.applyDamageBoostEffect(cfg.damageBoost, now, player)')
      && handlersSrc.includes('damageBoost: cfg.damageBoost || null'));
  const clockSrc = fs.readFileSync(path.join(root, 'server/game/GameClock.js'), 'utf8');
  check('sunucu oyuncu varsayılanları hasar artışı alanlarını içerir',
    clockSrc.includes('damageBoostUntil: 0') && clockSrc.includes('damageBoostMultiplier: 1'));
}

// --- 4. Çevrimdışı LocalServer: tüketim + düşman/av hasarı + süre -----------
function makeScene() {
  return {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 40, maxHealth: 100, energy: 50, maxEnergy: 100,
      heldItemId: null,
      setHealth(value, max) { this.health = Math.min(max || 100, value); }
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
}

{
  const local = new LocalServer(makeScene());
  const consumed = [];
  local.on('itemConsumed', (payload) => consumed.push(payload));
  local.inventory[0] = { itemId: 'flame_oil', count: 2 };
  local._consume({ itemId: 'flame_oil' });
  check('çevrimdışı Alev Yağı tüketimi etkiyi ve bildirimi üretir',
    consumed.length === 1 && consumed[0].damageBoost
      && consumed[0].damageBoost.multiplier === 1.35
      && local.scene.player.damageBoostMultiplier === 1.35
      && local.scene.player.damageBoostUntil > Date.now()
      && local.inventory[0].count === 1,
    { consumed, player: local.scene.player });

  local._lastAttackAt = 0;
  local.localEnemies = [{ id: 'e1', name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500 }];
  local._playerAttack({ enemyId: 'e1' });
  const boostedEnemyDamage = 500 - local.localEnemies[0].health;
  check('çevrimdışı güçlendirilmiş düşman vuruşu 34 hasar verir',
    boostedEnemyDamage === 34, boostedEnemyDamage);

  local._lastAnimalAttackAt = 0;
  local.localAnimals = [{ id: 'a1', name: 'Hare', x: 40, y: 0, health: 100, maxHealth: 100 }];
  const hits = [];
  local.on('animalHit', (payload) => hits.push(payload));
  local._animalAttack({ targetId: 'a1' });
  check('çevrimdışı güçlendirilmiş av vuruşu 34 hasar verir',
    hits.length === 1 && hits[0].damage === 34 && local.localAnimals[0].health === 66,
    hits);

  // Süre geçmişse artış uygulanmaz.
  local.scene.player.damageBoostUntil = Date.now() - 1000;
  local._lastAttackAt = 0;
  local.localEnemies = [{ id: 'e2', name: 'Mor Canavar', x: 40, y: 0, health: 500, maxHealth: 500 }];
  local._playerAttack({ enemyId: 'e2' });
  const expiredDamage = 500 - local.localEnemies[0].health;
  check('süre dolunca çevrimdışı vuruş normal hasara döner (25)',
    expiredDamage === 25, expiredDamage);
  check('çevrimdışı Player hasar artışı yöntemini taşır',
    fs.readFileSync(path.join(root, 'src/entities/Player.js'), 'utf8')
      .includes('applyDamageBoost(multiplier, durationMs)'));
}

console.log(failed === 0 ? '\nAlev Yağı testi geçti' : `\nAlev Yağı testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
