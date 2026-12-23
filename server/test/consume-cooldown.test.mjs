// Tüketim bekleme süresi ve geri bildirim testi: sunucu SocketHandlers ile
// çevrimdışı LocalServer aynı cooldown kuralını uygular, reddedilen tüketimde
// consumeFailed (cooldown/empty) yayınlar; JSON'da Türkçe bildirim şablonları var.
// Sunucu gerektirmez: node test/consume-cooldown.test.mjs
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

const { ensureGameData, getObjectDef } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
loadCraftingData(sharedFiles['gameplay.json'].crafting);
const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
const GameData = require('../game/GameData.js');

// --- 1. Şablonlar ve sunucu kaynağı ----------------------------------------
{
  const events = (GameData.eventsDefs ? GameData.eventsDefs() : sharedFiles['gameplay.json'].events) || {};
  check('consumeCooldown ve consumeEmpty Türkçe bildirim şablonları tanımlı',
    Boolean(events.consumeCooldown && events.consumeCooldown.title
      && events.consumeCooldown.text.includes('{seconds}')
      && events.consumeEmpty && events.consumeEmpty.text),
    { cooldown: events.consumeCooldown, empty: events.consumeEmpty });
  const handlersSrc = fs.readFileSync(path.join(root, 'server/game/SocketHandlers.js'), 'utf8');
  check('sunucu tüketim handlerı cooldown/empty reddini consumeFailed ile bildirir',
    handlersSrc.includes("socket.emit('consumeFailed'")
      && handlersSrc.includes("reason: 'cooldown'")
      && handlersSrc.includes("reason: 'empty'"));
  const netSrc = fs.readFileSync(path.join(root, 'src/network/NetworkManager.js'), 'utf8');
  check('istemci consumeFailed olayını sahneye iletir',
    netSrc.includes('this.on("consumeFailed"') && netSrc.includes('onConsumeFailed'));
  const sceneSrc = fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8');
  check('sahne consumeFailed için kalan saniyeyi Türkçe şablona yazar',
    sceneSrc.includes('onConsumeFailed(data)')
      && sceneSrc.includes("replace('{seconds}'"));
}

// --- 2. Çevrimdışı LocalServer davranışı -----------------------------------
function makeScene() {
  return {
    playerName: 'Test',
    player: {
      x: 0, y: 0, health: 40, maxHealth: 100,
      setHealth(value, max) { this.health = Math.min(max, value); this.maxHealth = max; }
    },
    terrain: { isWaterAt: () => false },
    session: {
      xp: 0, gold: 0,
      addXp() { return { ok: true, level: 1, xp: 0 }; },
      addGold() { return { ok: true }; },
      snapshot() { return { gold: 0, xp: 0, level: 1 }; }
    },
    onLocalHealthChanged() {}
  };
}

{
  const local = new LocalServer(makeScene());
  const consumed = [];
  const failed = [];
  local.on('itemConsumed', (payload) => consumed.push(payload));
  local.on('consumeFailed', (payload) => failed.push(payload));

  const berry = getObjectDef('berry');
  const cooldown = Number(berry.consume.cooldownMs);
  check('çilek bekleme süresi tanımlı', cooldown > 0, cooldown);

  local.inventory[0] = { itemId: 'berry', count: 3 };
  local._consume({ itemId: 'berry' });
  check('ilk çilek tüketilir ve can artar',
    consumed.length === 1 && local.scene.player.health === 55
      && local.inventory[0].count === 2,
    { consumed: consumed.length, health: local.scene.player.health,
      count: local.inventory[0].count });

  // Hemen ikinci deneme: bekleme süresi dolmadı -> red + consumeFailed.
  local._consume({ itemId: 'berry' });
  check('bekleme süresi dolmadan ikinci tüketim reddedilir',
    consumed.length === 1 && local.scene.player.health === 55
      && local.inventory[0].count === 2,
    { consumed: consumed.length, health: local.scene.player.health });
  const cooldownFail = failed.find((entry) => entry.reason === 'cooldown');
  check('reddin nedeni cooldown ve kalan süre bildirilir',
    Boolean(cooldownFail && cooldownFail.itemId === 'berry'
      && Number(cooldownFail.remainingMs) > 0
      && Number(cooldownFail.remainingMs) <= cooldown),
    cooldownFail);

  // Bekleme süresi geçmiş gibi davran: tüketim yeniden çalışır.
  local._lastConsumeAt = Date.now() - cooldown - 10;
  local._consume({ itemId: 'berry' });
  check('bekleme süresi dolunca tüketim yeniden çalışır',
    consumed.length === 2 && local.scene.player.health === 70
      && local.inventory[0].count === 1,
    { consumed: consumed.length, health: local.scene.player.health });

  // Farklı tür yiyecek de son kullanım zamanına tabidir (sunucuyla aynı).
  local.inventory[1] = { itemId: 'hearty_stew', count: 1 };
  local._consume({ itemId: 'hearty_stew' });
  check('farklı yiyecek bekleme süresi dolmadan reddedilir',
    consumed.length === 2 && local.inventory[1].count === 1
      && failed.filter((entry) => entry.reason === 'cooldown').length === 2,
    failed);

  // Eşya bitince empty nedeniyle bildirim çıkar.
  local._lastConsumeAt = 0;
  local.inventory[0] = null;
  local._consume({ itemId: 'berry' });
  check('envanterde olmayan eşyada empty reddi bildirilir',
    consumed.length === 2
      && failed.some((entry) => entry.reason === 'empty' && entry.itemId === 'berry'),
    failed);

  // Ölüyken tüketim isteği işlenmez.
  local.dead = true;
  const before = failed.length;
  local._consume({ itemId: 'hearty_stew' });
  check('ölüyken tüketim isteği yok sayılır',
    failed.length === before && consumed.length === 2);
}

console.log(failed === 0 ? '\nTüketim bekleme testi geçti' : `\nTüketim bekleme testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
