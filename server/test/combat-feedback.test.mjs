// Yakın dövüş savurma sesi ve tüm düşmanlar için ölüm mesajı testi.
// Çalıştır: node test/combat-feedback.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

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
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  const body = sharedFiles[name];
  if (!body) return { ok: false, status: 404 };
  return { ok: true, json: async () => body };
};
const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { SoundFX } = await import(new URL('../../src/core/SoundFX.js', import.meta.url).href);
const { Player } = await import(new URL('../../src/entities/Player.js', import.meta.url).href);
const { pickDeathMessage } = await import(new URL('../../src/ui/DeathScreen.js', import.meta.url).href);
const require = createRequire(import.meta.url);
const GameData = require('../game/GameData.js');

// --- 1. Savurma sesi --------------------------------------------------------
{
  const sfx = new SoundFX();
  check('SoundFX swing metodu tanımlı', typeof sfx.swing === 'function');
  let threw = false;
  try { sfx.swing(); } catch (error) { threw = true; }
  check('ses bağlamı yokken swing hata fırlatmaz', !threw);

  const calls = [];
  const fake = Object.create(Player.prototype);
  fake.charKey = 'char1';
  fake.scene = {
    time: { now: 1000 },
    sfx: { swing() { calls.push('swing'); } },
    anims: { exists: () => false }
  };
  fake.triggerAttack(300);
  check('yerel saldırı animasyonu savurma sesini bir kez çalar',
    calls.length === 1 && fake.attackUntil === 1300 && fake.attackAnimState !== undefined,
    { calls, attackUntil: fake.attackUntil });

  // Sahne sesi olmadan da saldırı çalışır (regresyon koruması).
  const bare = Object.create(Player.prototype);
  bare.charKey = 'char1';
  bare.scene = { time: { now: 50 }, anims: { exists: () => false } };
  let bareThrew = false;
  try { bare.triggerAttack(200); } catch (error) { bareThrew = true; }
  check('ses yokken saldırı tetikleme hata fırlatmaz', !bareThrew && bare.attackUntil === 250);
}

// --- 2. Tüm düşmanlar için ölüm mesajları -----------------------------------
{
  const messages = sharedFiles['gameplay.json'].events.deathMessages;
  const enemyNames = GameData.enemyNames();
  const enemiesWithMessages = Object.keys(messages.enemy || {}).filter((key) => key !== 'default');
  check('tanımlı tüm düşmanların kendi ölüm mesajı var',
    enemyNames.every((name) => Array.isArray(messages.enemy[name]) && messages.enemy[name].length >= 2),
    enemyNames.filter((name) => !messages.enemy[name]));
  check('yeni düşmanlar (Kum Hayaleti, Mor Canavar, Kırmızı Beyin) mesaj listesinde',
    ['Kum Hayaleti', 'Mor Canavar', 'Kırmızı Beyin'].every((name) =>
      enemiesWithMessages.includes(name)
      && messages.enemy[name].every((line) => typeof line === 'string' && line.trim().length > 4)));
  for (const name of ['Kum Hayaleti', 'Mor Canavar', 'Kırmızı Beyin']) {
    const picked = pickDeathMessage({ kind: 'enemy', name }, messages, () => 0);
    check(`${name} ölümü kendi mesaj havuzundan seçilir`,
      messages.enemy[name].includes(picked), picked);
  }
}

console.log(failed === 0 ? '\nSavaş geri bildirimi testi geçti' : `\nSavaş geri bildirimi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
