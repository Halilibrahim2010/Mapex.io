// Kor Totemi testleri: tanım/görsel, tarif + başarım + dükkan, sunucu ve
// çevrimdışı periyodik hasar aurası, av kredisi ve kaldırılınca temizlik.
// Sunucu gerektirmez: node test/ember-totem.test.mjs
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

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const { Minimap } = await import(new URL('../../src/ui/Minimap.js', import.meta.url).href);
const GameData = require('../game/GameData.js');
const CraftingData = require('../game/CraftingData.js');
const { EnemySystem } = require('../game/EnemySystem.js');
const { AchievementSystem } = require('../game/AchievementSystem.js');

// --- 1. Tanım, görsel, tarif, başarım ve dükkan ------------------------------
{
  const def = GameData.def('ember_totem');
  const aura = def && def.placeable && def.placeable.aura;
  check('Kor Totemi tanımlı ve görseli diskte',
    Boolean(def && def.name === 'Kor Totemi' && def.placeable
      && def.sprite && fs.existsSync(path.join(root, def.sprite.textures[0]))),
    def && def.sprite);
  check('Kor Totemi hasar veren aura taşır (10 hasar/sn, 500 ms tick)',
    Boolean(aura && aura.kind === 'damageEnemies' && aura.radius === 190
      && aura.damagePerSecond === 10 && aura.tickMs === 500
      && Number.isFinite(Number(aura.color))),
    aura);
  check('Kor Totemi ışık yayar ve katı çarpışma kutusu vardır',
    Boolean(def.light && def.light.radius > 0 && def.placeable.collider
      && def.placeable.collider.w > 0), def.placeable);

  const recipe = CraftingData.getRecipe('ember_totem');
  check('Kor Totemi tarifi 2 Kor Parçası + 3 Taş + 1 Çubuk ister',
    Boolean(recipe && recipe.output.itemId === 'ember_totem'
      && recipe.inputs.some((i) => i.itemId === 'ember_shard' && i.count === 2)
      && recipe.inputs.some((i) => i.itemId === 'stone' && i.count === 3)
      && recipe.inputs.some((i) => i.itemId === 'stick' && i.count === 1)), recipe);
  check('Kor Totemi dükkanda alınır/satılır',
    (GameData.shopDefs() || []).some((entry) => entry.itemId === 'ember_totem' && entry.price > 0)
      && (GameData.shopSellDefs() || []).some((entry) => entry.itemId === 'ember_totem' && entry.price > 0));

  const achDef = (GameData.achievementsDefs().achievements || [])
    .find((ach) => ach.id === 'ember_keeper');
  check('Kor Bekçisi başarımı Kor Totemi üretimine bağlı',
    Boolean(achDef && achDef.trigger === 'craft_item' && achDef.itemId === 'ember_totem'
      && achDef.gold > 0 && achDef.name === 'Kor Bekçisi'), achDef);
  const ach = new AchievementSystem();
  const unlocked = [];
  ach.onUnlock = (socketId, defn) => unlocked.push(defn.id);
  ach.register('p1', { now: () => Date.now() });
  ach.recordCraft('p1', 'frost_totem');
  check('başka totem üretimi Kor Bekçisi başarımını açmaz', !unlocked.includes('ember_keeper'));
  ach.recordCraft('p1', 'ember_totem');
  check('Kor Totemi üretimi Kor Bekçisi başarımını açar', unlocked.includes('ember_keeper'));

  const help = sharedFiles['gameplay.json'].help.sections
    .flatMap((sec) => sec.lines).join('\n');
  check('yardım metni Kor Totemi etkisini Türkçe anlatır',
    help.includes('Kor Totemi kur') && help.includes('saniyede 10 hasar'), help.split('\n').filter((l) => l.includes('Kor Totemi')));

  const map = new Minimap({ player: { x: 0, y: 0 }, TILE_SIZE: 32 });
  check('mini haritada Kor Totemi kendi sıcak renk işaretine sahip',
    map.placedMarker({ itemId: 'ember_totem' }).color === 0xff7a2e,
    map.placedMarker({ itemId: 'ember_totem' }));
}

// --- 2. Sunucu EnemySystem: periyodik hasar ve av kredisi --------------------
{
  const system = new EnemySystem();
  const aura = GameData.def('ember_totem').placeable.aura;
  const perTick = aura.damagePerSecond * aura.tickMs / 1000;
  system.placed = [{ id: 'pl9', itemId: 'ember_totem', x: 0, y: 0, ownerId: 'owner1' }];
  const near = { id: 'near', name: 'Mor Canavar', x: 100, y: 0, health: 100, maxHealth: 100 };
  const far = { id: 'far', name: 'Ateş Canavarı', x: 400, y: 0, health: 100, maxHealth: 100 };
  system.enemies.set('near', near);
  system.enemies.set('far', far);
  const killed = [];
  system.onEnemyKilled = (enemy, byId, meta) => killed.push({ enemy, byId, meta });

  const t0 = 200000;
  system.applyPlacedAuras(t0, null);
  check('ilk çağrıda totem zamanlayıcıyı kurar, henüz hasar vermez',
    near.health === 100 && far.health === 100, near.health);
  system.applyPlacedAuras(t0 + aura.tickMs - 1, null);
  check('tick süresi dolmadan hasar uygulanmaz', near.health === 100, near.health);
  system.applyPlacedAuras(t0 + aura.tickMs, null);
  check('bir tick sonra menzildeki düşman 5 hasar alır, uzağı etkilenmez',
    near.health === 100 - perTick && far.health === 100, { near: near.health, far: far.health });

  // Ölümcül tick: av sahibine yazılır, düşman haritadan çıkar.
  near.health = perTick - 0.1;
  system.applyPlacedAuras(t0 + aura.tickMs * 2, null);
  check('totem öldürdüğü düşmanı sahibine yazar (silah: ember_totem)',
    killed.length === 1 && killed[0].enemy.id === 'near'
      && killed[0].byId === 'owner1' && killed[0].meta && killed[0].meta.weaponId === 'ember_totem',
    killed[0]);
  check('öldürülen düşman sunucu haritasından çıkar, uzaktaki yaşar',
    !system.enemies.has('near') && system.enemies.has('far'));

  // Totem kaldırılınca zaman kaydı temizlenir.
  system.placed = [];
  system.applyPlacedAuras(t0 + aura.tickMs * 3, null);
  check('kaldırılan totemin aura zaman kaydı temizlenir', system._auraTicks.size === 0, system._auraTicks.size);
}

// --- 3. Çevrimdışı LocalServer paritesi --------------------------------------
{
  const aura = sharedFiles['world.json'].objects.ember_totem.placeable.aura;
  const perTick = aura.damagePerSecond * aura.tickMs / 1000;
  const makeScene = () => ({
    playerName: 'Test',
    player: { x: 5000, y: 0, health: 100, maxHealth: 100 },
    terrain: { isWaterAt: () => false },
    session: {
      xp: 0, gold: 0,
      addXp(amount) { this.xp += amount; return { ok: true, level: 1, xp: this.xp }; },
      addGold(amount) { this.gold += amount; return { ok: true }; },
      snapshot() { return { gold: this.gold, xp: this.xp, level: 1 }; }
    },
    onLocalHealthChanged() {}
  });
  const local = new LocalServer(makeScene());
  const events = [];
  local._fire = (event, payload) => events.push({ event, payload });
  local.placed.push({ id: 'pl1', itemId: 'ember_totem', x: 0, y: 0, ownerId: 'local' });
  local.localEnemies = [
    { id: 'near', name: 'Mor Canavar', x: 100, y: 0, vx: 0, vy: 0, health: 100, maxHealth: 100 },
    { id: 'far', name: 'Ateş Canavarı', x: 400, y: 0, vx: 0, vy: 0, health: 100, maxHealth: 100 }
  ];
  local._updateLocalEnemies(50);
  check('çevrimdışı ilk karede totem henüz hasar vermez',
    local.localEnemies[0].health === 100 && local.localEnemies[1].health === 100,
    local.localEnemies.map((e) => e.health));
  local._localAuraTicks.set('pl1', Date.now() - aura.tickMs - 10);
  local._updateLocalEnemies(50);
  check('çevrimdışı totem menzildeki düşmana tick hasarı verir, uzağı etkilemez',
    local.localEnemies[0].health === 100 - perTick && local.localEnemies[1].health === 100,
    local.localEnemies.map((e) => e.health));

  // Ölümcül tick: düşman kaldırılır, enemyKilled yayınlanır, ganimet düşer.
  local.localEnemies[0].health = perTick / 2;
  local._localAuraTicks.set('pl1', Date.now() - aura.tickMs - 10);
  local._updateLocalEnemies(50);
  const killEvent = events.find((entry) => entry.event === 'enemyKilled'
    && entry.payload && entry.payload.name === 'Mor Canavar');
  check('çevrimdışı totem avı öldürür ve enemyKilled yayınlar',
    local.localEnemies.length === 1 && local.localEnemies[0].id === 'far'
      && Boolean(killEvent) && killEvent.payload.by === 'local',
    { left: local.localEnemies.map((e) => e.id), killEvent });
  check('çevrimdışı totem avı ganimet ve XP kazandırır',
    events.some((entry) => entry.event === 'dropsSpawned')
      && local.scene.session.xp > 0,
    { events: events.map((e) => e.event), xp: local.scene.session.xp });

  // Yerleştirme kaydı sahibi taşır; geri alınınca aura temizlenir.
  const local2 = new LocalServer(makeScene());
  local2.scene.player.x = 0;
  local2.scene.player.y = 0;
  local2._fire = () => {};
  local2.inventory[0] = { itemId: 'ember_totem', count: 1 };
  local2.emit('place', { itemId: 'ember_totem', x: 40, y: 10 });
  check('çevrimdışı yerleştirme Kor Totemi kaydına sahip yazar',
    local2.placed.length === 1 && local2.placed[0].itemId === 'ember_totem'
      && local2.placed[0].ownerId === 'local', local2.placed[0]);
  local2.localEnemies = [{ id: 'near2', name: 'Mor Canavar', x: 50, y: 10, health: 100, maxHealth: 100 }];
  local2._updateLocalEnemies(50);
  check('çevrimdışı aura zamanlayıcısı kuruldu', local2._localAuraTicks.size === 1, local2._localAuraTicks.size);
  local2.placed = [];
  local2._updateLocalEnemies(50);
  check('çevrimdışı totem kaldırılınca aura zaman kaydı temizlenir', local2._localAuraTicks.size === 0);
}

// --- 4. Görsel katman kaynağı ------------------------------------------------
{
  const placedSrc = fs.readFileSync(path.join(root, 'src/systems/PlacedSystem.js'), 'utf8');
  check('yerleştirilmiş aura halkası JSON rengini kullanır (Kor Totemi turuncu)',
    placedSrc.includes('aura.color') && placedSrc.includes('0xff8a3c'));
  const minimapSrc = fs.readFileSync(path.join(root, 'src/ui/Minimap.js'), 'utf8');
  check('mini harita Kor Totemi için işaretçi tanımlar', minimapSrc.includes('ember_totem: { color: 0xff7a2e'));
}

console.log(failed === 0 ? '\nKor Totemi testi geçti' : `\nKor Totemi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
