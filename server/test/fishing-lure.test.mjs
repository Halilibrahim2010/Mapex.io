// Tüy Yem (olta yemi) testi: tanım, çevrimdışı nadir av çarpanı/tüketimi,
// sunucu fishCaught yem bildirimi, istemci şeridi ve yardım metni.
// Çalıştır: node test/fishing-lure.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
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
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const { ensureGameData, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);

const lureDef = getObjectDef('feather_lure');
check('Tüy Yem tanımlı ve nadir av çarpanı x1.6',
  Boolean(lureDef && lureDef.lure && lureDef.lure.rareMultiplier === 1.6), lureDef && lureDef.lure);
check('Tüy Yem tarifi ve ikonu mevcut',
  Boolean(lureDef && fs.existsSync(path.join(root, lureDef.sprite.textures[0])))
  && sharedFiles['gameplay.json'].crafting.recipes.some((recipe) =>
    recipe.id === 'feather_lure' && recipe.output.itemId === 'feather_lure'));
check('yardım metni Tüy Yem etkisini açıklar',
  sharedFiles['gameplay.json'].help.sections.some((section) =>
    (section.lines || []).some((line) => line.includes('Tüy Yem') && line.includes('x1.6'))));

function makeLocal() {
  const fired = [];
  const scene = {
    playerName: 'Test',
    player: { x: 0, y: 0, health: 100, maxHealth: 100, xp: 0, energy: 100, maxEnergy: 100 },
    terrain: { isWaterAt: () => false },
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
  local._fire = (event, payload) => fired.push({ event, payload });
  local._timeState = () => ({ weather: { type: 'clear' } });
  return { local, fired };
}

// 0.6 zar: yemsiz toplam 103 -> 61.8 (balık); yemli toplam 115.6 -> 69.36
// (66 sonrası 3.36 kalır, nadir balık ağırlığı 18*1.6=28.8 olduğundan nadir).
function withRandom(value, fn) {
  const original = Math.random;
  Math.random = () => value;
  try { return fn(); } finally { Math.random = original; }
}

{
  const { local, fired } = makeLocal();
  local.inventory[0] = { itemId: 'fishing_rod', count: 1 };
  withRandom(0.6, () => local._fish());
  const caught = fired.find((entry) => entry.event === 'fishCaught');
  check('yemsiz av aynı zarda sıradan balık tutar ve lureUsed yok',
    Boolean(caught && caught.payload.itemId === 'fish' && !caught.payload.lureUsed),
    caught && caught.payload);
}

{
  const { local, fired } = makeLocal();
  local.inventory[0] = { itemId: 'fishing_rod', count: 1 };
  local.inventory[1] = { itemId: 'feather_lure', count: 2 };
  withRandom(0.6, () => local._fish());
  const caught = fired.find((entry) => entry.event === 'fishCaught');
  check('yemli av nadir balığa çevirir ve yem harcandığını bildirir',
    Boolean(caught && caught.payload.itemId === 'rare_fish'
      && caught.payload.lureUsed === 'feather_lure'),
    caught && caught.payload);
  const lureSlot = local.inventory.find((slot) => slot && slot.itemId === 'feather_lure');
  check('yemli avda yemden 1 adet düşer', Boolean(lureSlot && lureSlot.count === 1), lureSlot);
  check('yem bildirimi inventoryState ile senkron gider',
    fired.some((entry) => entry.event === 'inventoryState'));
}

{
  const { local, fired } = makeLocal();
  local.inventory[0] = { itemId: 'fishing_rod', count: 1 };
  local.inventory[1] = { itemId: 'feather_lure', count: 1 };
  withRandom(0.6, () => local._fish());
  check('son yem harcanınca slot boşalır',
    !local.inventory.some((slot) => slot && slot.itemId === 'feather_lure'),
    local.inventory);
  // Envanter dolu değilse başarısız av yem tüketmemeli: olta yoksa av yok.
  const { local: noRod, fired: noRodFired } = makeLocal();
  noRod.inventory[0] = { itemId: 'feather_lure', count: 1 };
  withRandom(0.6, () => noRod._fish());
  check('olta yokken yem tüketilmez',
    noRodFired.every((entry) => entry.event !== 'fishCaught')
      && noRod.inventory.some((slot) => slot && slot.itemId === 'feather_lure'));
}

// Sunucu ve istemci bağlantıları.
{
  const handlers = fs.readFileSync(path.join(root, 'server/game/SocketHandlers.js'), 'utf8');
  check('sunucu fishCaught yüküne lureUsed ekler',
    handlers.includes('result.lureUsed') && handlers.includes('caughtPayload.lureUsed'));
  const mainScene = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('istemci yem harcandı şeridini gösterir',
    mainScene.includes('data.lureUsed') && mainScene.includes('defs.lureUsed'));
  const event = (sharedFiles['gameplay.json'].events || {}).lureUsed;
  check('Türkçe yem harcandı şablonu tanımlı',
    Boolean(event && event.title && String(event.text).includes('{item}') && event.durationMs > 0),
    event);
  const invView = fs.readFileSync(path.join(root, 'src/ui/InventoryView.js'), 'utf8');
  check('envanter ipucu yem tüketimini açıklar',
    invView.includes('nadir balık şansı') && invView.includes('1 adet harcanır'));
}

console.log(failed === 0 ? '\nTüy Yem testi geçti' : `\nTüy Yem testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
