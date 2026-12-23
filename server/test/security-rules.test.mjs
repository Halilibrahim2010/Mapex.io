// Güvenlik kuralları birim testleri: yönetici yetkisinin hesap oturumuna
// bağlanması, isim/karakter doğrulaması ve üretim modunda yetki reddi.
// Sunucu gerektirmez: node test/security-rules.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

const { AdminStore } = require('../game/AdminStore.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameClock, PlayerRegistry } = require('../game/GameClock.js');
const DebugCommands = require('../game/DebugCommands.js');
const { clientIp } = require('../auth/middleware.js');

// --- 1. İsim ve karakter doğrulaması ----------------------------------------
{
  const players = new PlayerRegistry();
  players.create('s1');
  players.setName('s1', { name: '  A\u0000h\tmet   x  ' });
  const player = players.get('s1');
  check('isim kontrol karakterlerinden arındırılır ve kısaltılır',
    player.name === 'Ahmet x' && player.name.length <= 20, player.name);
  const long = 'Ç'.repeat(60);
  players.setName('s1', { name: long });
  check('aşırı uzun isim 20 karaktere kırpılır', players.get('s1').name.length === 20);
  players.setChar('s1', 14);
  check('geçerli karakter (14) kabul edilir', players.get('s1').char === 14);
  players.setChar('s1', 18);
  check('dünya dosyasındaki 14 karakterin üstü reddedilir', players.get('s1').char === 14);
  players.setChar('s1', 0);
  check('geçersiz karakter (0) reddedilir', players.get('s1').char === 14);
}

// --- 2. Yönetici yetkisi hesap oturumu ister ---------------------------------
{
  const adminFile = path.join(os.tmpdir(), `mapex-security-admin-${process.pid}.json`);
  fs.writeFileSync(adminFile, JSON.stringify({ admins: ['Ahmet'], blocked: [] }));
  const adminStore = new AdminStore(adminFile);
  const events = [];
  const io = { emit(event, data) { events.push({ event, data }); } };
  const players = new PlayerRegistry();
  const world = new GameWorld();
  const store = new InventoryStore(world);
  const clock = new GameClock(io);
  const debugState = { hitbox: false, grid: false, ray: false, ai: false };
  for (const id of ['guest', 'spoof', 'accountAdmin', 'roleAdmin']) {
    players.create(id);
    store.stats.assign(id, 'tracker-' + id);
  }
  players.setName('guest', { name: 'Mehmet' });
  players.setName('spoof', { name: 'Ahmet' });
  players.setName('accountAdmin', { name: 'Başkaİsim' });
  players.setName('roleAdmin', { name: 'RolAdmin' });
  const sessions = new Map([
    ['guest', { isGuest: true, isAdmin: false, displayName: 'Mehmet' }],
    ['spoof', { isGuest: true, isAdmin: false, displayName: 'Ahmet' }],
    ['accountAdmin', { isGuest: false, isAdmin: false, displayName: 'Ahmet' }],
    ['roleAdmin', { isGuest: false, isAdmin: true, displayName: 'RolAdmin' }]
  ]);
  const ctx = (id) => ({
    io, socket: { id }, players, store, clock, world, debugState,
    adminStore, sessions, context: 'client'
  });
  const guestHit = await DebugCommands.run(ctx('guest'), '/hitbox on');
  check('misafir yönetici komutu kullanamaz',
    !guestHit.ok && guestHit.reply.includes('engellendi') && !debugState.hitbox, guestHit);
  const spoofHit = await DebugCommands.run(ctx('spoof'), '/hitbox on');
  check('yönetici adını alan misafir yetki kazanamaz',
    !spoofHit.ok && !debugState.hitbox, spoofHit);
  const accountHit = await DebugCommands.run(ctx('accountAdmin'), '/hitbox on');
  check('kullanıcı adı yönetici listesinde olan kayıtlı hesap yetkili olur',
    accountHit.ok && debugState.hitbox === true, accountHit);
  await DebugCommands.run(ctx('accountAdmin'), '/hitbox off');
  const roleHit = await DebugCommands.run(ctx('roleAdmin'), '/hitbox on');
  check('rolü admin olan kayıtlı hesap yetkili olur',
    roleHit.ok && debugState.hitbox === true, roleHit);
  await DebugCommands.run(ctx('roleAdmin'), '/hitbox off');
  check('yönetici olmayanın /tp isteği reddedilir',
    !(await DebugCommands.run(ctx('guest'), '/tp 10 10')).ok);
  try { fs.unlinkSync(adminFile); } catch (error) { /* yoksay */ }
}

// --- 3. Hız sınırı IP'si sahte başlıkla değiştirilemez ----------------------
{
  const req = {
    headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' },
    ip: '10.0.0.7',
    socket: { remoteAddress: '::ffff:10.0.0.7' }
  };
  const saved = process.env.MAPEX_TRUST_PROXY;
  delete process.env.MAPEX_TRUST_PROXY;
  check('x-forwarded-for güvenilmeyen ortamda yok sayılır',
    clientIp(req) === '10.0.0.7', clientIp(req));
  process.env.MAPEX_TRUST_PROXY = '1';
  check('MAPEX_TRUST_PROXY=1 iken ilk x-forwarded-for kullanılır',
    clientIp(req) === '1.2.3.4', clientIp(req));
  if (saved === undefined) delete process.env.MAPEX_TRUST_PROXY;
  else process.env.MAPEX_TRUST_PROXY = saved;
}

console.log(failed ? `\n${failed} kontrol başarısız` : '\nGüvenlik kuralları testleri geçti');
process.exit(failed ? 1 : 0);
