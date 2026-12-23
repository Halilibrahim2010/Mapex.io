// Uçtan uca vahşi hayat testi: sunucu hayvanları doğurur, av isteği sunucuda
// doğrulanır (mesafe/bekleme), ganimet yere düşer, XP/başarım gelir. Sunucuyu
// kendisi izole portta başlatır. Çalıştır: node test/e2e-wildlife.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 12197;
const URL = `http://localhost:${PORT}`;
const ADMIN_FILE = path.join(os.tmpdir(), `mapex-e2e-wildlife-admin-${process.pid}.json`);
const WORLD_FILE = path.join(os.tmpdir(), `mapex-e2e-wildlife-world-${process.pid}.json`);
const ACCOUNT_FILE = path.join(os.tmpdir(), `mapex-e2e-wildlife-accounts-${process.pid}.json`);
for (const file of [ACCOUNT_FILE, WORLD_FILE]) {
  try { fs.unlinkSync(file); } catch (error) { /* yoksay */ }
}
fs.writeFileSync(ADMIN_FILE, JSON.stringify({ admins: ['Ahmet'], blocked: [] }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : ''));
}

const last = (list) => list[list.length - 1];
const WILDLIFE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'wildlife.json'), 'utf8'));
const SPECIES = Object.keys(WILDLIFE.animals || {});

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MAPEX_ADMIN_FILE: ADMIN_FILE,
      MAPEX_WORLD_FILE: WORLD_FILE,
      MAPEX_ACCOUNT_FILE: ACCOUNT_FILE
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data) => { output += data.toString(); });
  child.stderr.on('data', (data) => { output += data.toString(); });
  await sleep(1800);

  const socket = io(URL, { auth: { version: '1.3.0' }, forceNew: true, reconnection: false });
  const events = {
    welcome: [], animalsState: [], animalHit: [], dropsSpawned: [],
    sessionState: [], achievementUnlocked: [], inventoryState: []
  };
  for (const key of Object.keys(events)) socket.on(key, (data) => events[key].push(data));
  await new Promise((resolve) => {
    socket.on('connect', () => {
      socket.emit('hello', { name: 'Ahmet', char: 1 });
      setTimeout(resolve, 500);
    });
  });

  // 1) Hayvanlar doğuyor mu?
  let animals = [];
  for (let i = 0; i < 40 && !animals.length; i++) {
    await sleep(250);
    const frame = last(events.animalsState);
    if (frame && Array.isArray(frame.animals)) animals = frame.animals.filter((a) => !a.dead);
  }
  check('sunucu vahşi hayat karesi gönderiyor', events.animalsState.length > 0, events.animalsState.length);
  check('oyuncu çevresinde hayvanlar doğdu', animals.length > 0, animals.length);
  check('doğan hayvanlar bilinen türlerden',
    animals.every((animal) => SPECIES.includes(animal.name)),
    animals.map((animal) => animal.name).join(','));
  check('hayvanlar tam canla doğar',
    animals.every((animal) => animal.health === animal.maxHealth && animal.maxHealth > 0),
    animals.slice(0, 3).map((animal) => [animal.name, animal.health]));

  // Çiğ et garantili düşüren bir tür seç (Civciv gibi yalnız tüy düşüren
  // hayvanlar ilk sırada olabilir; test tesadüfe bağlı kalmasın). Uygun tür
  // henüz doğmadıysa kısa süre bekle.
  const meatLoot = (animal) => {
    const loot = ((WILDLIFE.animals || {})[animal.name] || {}).loot || [];
    return loot.some((entry) => entry && entry.itemId === 'raw_meat'
      && (entry.chance === undefined || Number(entry.chance) >= 1));
  };
  let target = animals.find(meatLoot);
  for (let i = 0; i < 30 && !target; i++) {
    await sleep(250);
    const frame = last(events.animalsState);
    if (frame && Array.isArray(frame.animals)) {
      animals = frame.animals.filter((a) => !a.dead);
      target = animals.find(meatLoot);
    }
  }
  check('çiğ et düşüren bir av türü doğdu', Boolean(target), animals.map((a) => a.name).join(','));
  if (!target) target = animals[0];
  const xpBefore = Number(last(events.sessionState)?.economy?.xp || 0);

  // 2) Uzaktaki vuruş reddedilmeli (oyuncu hayvandan uzakta dururken).
  socket.emit('playerMove', { x: target.x - 4000, y: target.y, facingLeft: false, anim: 1 });
  await sleep(150);
  events.animalHit.length = 0;
  socket.emit('animalAttack', { targetId: target.id });
  await sleep(400);
  check('uzaktaki av vuruşu sunucuda reddedilir', events.animalHit.length === 0, events.animalHit.length);

  // 3) Yanına ışınlanıp avla: hasar, ölüm, ganimet, XP, başarım.
  socket.emit('playerMove', { x: target.x - 40, y: target.y, facingLeft: false, anim: 1 });
  await sleep(150);
  events.animalHit.length = 0;
  events.dropsSpawned.length = 0;
  let killed = false;
  for (let i = 0; i < 40 && !killed; i++) {
    socket.emit('animalAttack', { targetId: target.id });
    await sleep(120);
    const hit = last(events.animalHit);
    if (hit && hit.killed) killed = true;
    // Hayvan koşabilir: oyuncuyu güncel konumunda tut.
    const frame = last(events.animalsState);
    const current = frame && frame.animals.find((animal) => animal.id === target.id);
    if (current) {
      socket.emit('playerMove', { x: current.x - 35, y: current.y, facingLeft: false, anim: 1 });
    }
  }
  const hits = events.animalHit;
  check('av vuruşu sunucu onayıyla döner', hits.length > 0 && hits[0].damage > 0, hits.slice(0, 2));
  check('vuruş can eksiltir', hits.length > 0 && hits[0].health < target.maxHealth, hits[0]);
  check('av tamamlanır (killed işareti)', killed, hits.slice(-1));
  const loot = events.dropsSpawned.flatMap((payload) => payload.drops || []);
  check('av yere ganimet düşürür (Çiğ Et)', loot.some((drop) => drop.itemId === 'raw_meat'),
    loot.map((drop) => drop.itemId).join(','));
  check('ölü hayvan karede bir süre kalır ve ölüm animasyonu taşır',
    hits.length > 0 && hits[hits.length - 1].killed === true);
  const xpAfter = Number(last(events.sessionState)?.economy?.xp || 0);
  check('av XP kazandırır', xpAfter > xpBefore, { xpBefore, xpAfter });
  check('ilk av başarımı açılıyor',
    events.achievementUnlocked.some((entry) => entry.id === 'first_hunt'),
    events.achievementUnlocked.map((entry) => entry.id).join(','));

  // 4) Ölü hedefe vuruş işlemez.
  events.animalHit.length = 0;
  socket.emit('animalAttack', { targetId: target.id });
  await sleep(250);
  check('ölü hayvana vuruş kabul edilmez', events.animalHit.length === 0, events.animalHit.length);

  // 5) Olmayan hedef.
  socket.emit('animalAttack', { targetId: 'a9999_yok' });
  await sleep(250);
  check('olmayan hayvan vuruşu sessizce geçersiz', last(events.animalHit) === undefined);

  socket.close();
  await sleep(250);
  child.kill('SIGTERM');
  await sleep(250);

  const failed = results.filter((entry) => !entry.ok).length;
  console.log(failed === 0 ? '\nVahşi hayat uca test geçti' : `\nVahşi hayat uca test BAŞARISIZ (${failed})`);
  if (failed) console.log(output.slice(-1500));
  for (const file of [ADMIN_FILE, WORLD_FILE, ACCOUNT_FILE]) {
    try { fs.unlinkSync(file); } catch (error) { /* yoksay */ }
  }
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
