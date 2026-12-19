// Uçtan uca komut testi (başsız istemci): istemci sohbetinden gönderilen
// komutların sunucu yetkili etkilerini ve görsel debug senkronunu doğrular.
// Sunucu 12090'da çalışıyor olmalı:  node server/test/e2e-commands.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const URL = process.env.SERVER_URL || 'http://localhost:12090';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_FILE = process.env.MAPEX_ADMIN_FILE || path.join(__dirname, '..', '..', 'shared', 'adminSettings.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Test sunucusunda Ahmet yonetici olsun; dosya test bitince eski haline doner.
let adminBackup = null;
function setupAdmin() {
  try { adminBackup = fs.readFileSync(ADMIN_FILE, 'utf8'); } catch (error) { adminBackup = null; }
  let current = {};
  try { current = JSON.parse(adminBackup || '{}'); } catch (error) { current = {}; }
  const admins = Array.isArray(current.admins) ? current.admins.slice() : [];
  const key = (value) => String(value || '').trim().toLocaleLowerCase('tr-TR');
  if (!admins.some((name) => key(name) === 'ahmet')) admins.push('ahmet');
  const blocked = Array.isArray(current.blocked) ? current.blocked : [];
  fs.mkdirSync(path.dirname(ADMIN_FILE), { recursive: true });
  fs.writeFileSync(ADMIN_FILE, JSON.stringify({ ...current, admins, blocked }, null, 2) + '\n');
}
function restoreAdmin() {
  try {
    if (adminBackup === null) fs.unlinkSync(ADMIN_FILE);
    else fs.writeFileSync(ADMIN_FILE, adminBackup);
  } catch (error) { /* yoksay */ }
}
process.on('exit', restoreAdmin);
const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : ''));
}

function connect(name) {
  return new Promise((resolve) => {
    const socket = io(URL, { auth: { version: '1.3.0' }, forceNew: true, reconnection: false });
    const events = {
      chatMessage: [], debugState: [], playerTeleport: [],
      playerHealthUpdate: [], playerInvincibleUpdate: [], inventoryState: [],
      enemiesUpdate: [], timeState: [], adminState: []
    };
    for (const key of Object.keys(events)) socket.on(key, (d) => events[key].push(d));
    socket.on('connect', () => {
      socket.emit('hello', { name, char: 1 });
      setTimeout(() => resolve({ socket, events, name }), 450);
    });
  });
}

const total = (state, itemId) =>
  (state?.slots || []).filter((s) => s && s.itemId === itemId).reduce((a, s) => a + s.count, 0);

async function command(player, text, waitMs = 280) {
  const before = player.events.chatMessage.length;
  player.socket.emit('chatSend', { kind: 'chat', text });
  await sleep(waitMs);
  const replies = player.events.chatMessage.slice(before).filter((m) => m.kind === 'system');
  return replies;
}

async function main() {
  setupAdmin();
  const ahmet = await connect('Ahmet');
  const mehmet = await connect('Mehmet');

  // --- 0. Yetki kapisi -----------------------------------------------------
  const denied = await command(mehmet, '/hitbox on');
  check('yonetici olmayan komut engellenir',
    denied.some((m) => m.text === 'Yönetici olmayanlar için bu komut engellendi.'), denied);
  const clientOp = await command(ahmet, '/op Mehmet');
  check('istemci /op calismaz', clientOp.some((m) => m.text.includes('Bilinmeyen komut')), clientOp);
  const publicTime = await command(mehmet, '/time');
  check('/time okuma herkese acik', publicTime.some((m) => m.text.includes('Saat:')), publicTime);
  const ahmetAdmin = ahmet.events.adminState[ahmet.events.adminState.length - 1];
  const mehmetAdmin = mehmet.events.adminState[mehmet.events.adminState.length - 1];
  check('yönetici istemciye bildirildi', ahmetAdmin && ahmetAdmin.isAdmin === true, JSON.stringify(ahmetAdmin));
  check('yönetici olmayan istemciye bildirildi', mehmetAdmin && mehmetAdmin.isAdmin === false, JSON.stringify(mehmetAdmin));

  // --- 1. Yanlış komut / parametre kullanım ipucu verir --------------------
  const unknownAlias = await command(ahmet, '/hb');
  check('kısayol /hb reddedildi', unknownAlias.some((m) => m.text.includes('Bilinmeyen komut')));
  const clientExit = await command(ahmet, '/exit');
  check('istemci /exit bilinmiyor', clientExit.some((m) => m.text.includes('Bilinmeyen komut')));
  const oldCollider = await command(ahmet, '/collider show');
  check('eski /collider komutu kaldırıldı', oldCollider.some((m) => m.text.includes('Bilinmeyen komut')));
  const oldTimeSet = await command(ahmet, '/time set 10:00');
  check('eski /time set kaldırıldı', oldTimeSet.some((m) => m.text.includes('/time [SS:DD')));
  const badToggle = await command(ahmet, '/hitbox belki');
  check('geçersiz toggle kullanım ipucu verir', badToggle.some((m) => m.text.includes('/hitbox [on|off|1|0]')));

  // --- 2. /help bağlama duyarlı -------------------------------------------
  const help = await command(ahmet, '/help');
  const helpText = help.map((m) => m.text).join('\n');
  check('istemci /help komutları listeler',
    ['/hitbox', '/grid', '/ray', '/ai', '/time', '/hp', '/heal', '/invincible', '/give', '/tp', '/spawn']
      .every((c) => helpText.includes(c)));
  check('istemci /help /exit göstermez', !helpText.includes('/exit'));

  // --- 3. Görsel debug durumu tüm istemcilere senkronlanır ----------------
  ahmet.events.debugState.length = 0;
  mehmet.events.debugState.length = 0;
  await command(ahmet, '/hitbox on');
  await sleep(200);
  const hitboxState = mehmet.events.debugState[mehmet.events.debugState.length - 1];
  check('hitbox durumu karşı tarafa senkronlandı', hitboxState && hitboxState.hitbox === true,
    JSON.stringify(hitboxState));
  await command(ahmet, '/grid on');
  await command(ahmet, '/ray on');
  await command(ahmet, '/ai on');
  await sleep(200);
  const allState = mehmet.events.debugState[mehmet.events.debugState.length - 1];
  check('grid/ray/ai açık durumu yayınlandı',
    allState && allState.grid === true && allState.ray === true && allState.ai === true,
    JSON.stringify(allState));
  await command(ahmet, '/hitbox off');
  await command(ahmet, '/grid off');
  await command(ahmet, '/ray off');
  await command(ahmet, '/ai off');
  await sleep(200);
  const offState = mehmet.events.debugState[mehmet.events.debugState.length - 1];
  check('debug bayrakları kapatıldı',
    offState && !offState.hitbox && !offState.grid && !offState.ray && !offState.ai,
    JSON.stringify(offState));

  // --- 4. Zaman ------------------------------------------------------------
  mehmet.events.timeState.length = 0;
  const timeSetReply = await command(ahmet, '/time night');
  check('/time night ayarlandı', timeSetReply.some((m) => m.text.includes('22:00')));
  await sleep(200);
  check('timeState tüm istemcilere yayınlandı', mehmet.events.timeState.length >= 1);
  const timeGet = await command(ahmet, '/time');
  check('/time değersiz saat getirir', timeGet.some((m) => m.text.includes('Saat:')));
  await command(ahmet, '/time day');
  await sleep(150);
  const baseTime = mehmet.events.timeState[mehmet.events.timeState.length - 1];
  mehmet.events.timeState.length = 0;
  mehmet.socket.emit('timeSkip', { ms: 1000 });
  await sleep(220);
  // Periyodik sync yayını bu pencereye denk gelebilir; hızlandırma olup
  // olmadığını sunucu saatinin ~1000 ms atmamasından anlarız.
  const jumpedByNonAdmin = baseTime
    ? mehmet.events.timeState.some((s) => s.serverNow - baseTime.serverNow >= 800)
    : false;
  check('yönetici olmayan zaman hızlandıramaz', !jumpedByNonAdmin,
    { count: mehmet.events.timeState.length, jumpedByNonAdmin });
  ahmet.events.timeState.length = 0;
  ahmet.socket.emit('timeSkip', { ms: 1000 });
  await sleep(220);
  check('yönetici zaman hızlandırabilir', ahmet.events.timeState.length >= 1,
    ahmet.events.timeState.length);

  // --- 5. Can / iyileştirme / dokunulmazlık --------------------------------
  const hpSet = await command(ahmet, '/hp 60');
  check('/hp 60 kendi canını ayarladı', hpSet.some((m) => m.text.includes('60')));
  mehmet.events.playerHealthUpdate.length = 0;
  ahmet.events.playerHealthUpdate.length = 0;
  const hpOther = await command(ahmet, '/hp Mehmet 35');
  check('/hp Mehmet 35 hedefi ayarladı', hpOther.some((m) => m.text.includes('35')));
  await sleep(200);
  const hpPacket = mehmet.events.playerHealthUpdate.find((p) => p.id === mehmet.socket.id);
  check('hedefe can güncellemesi gitti', hpPacket && hpPacket.health === 35, JSON.stringify(hpPacket));
  const heal = await command(ahmet, '/heal Mehmet');
  check('/heal Mehmet canı doldurdu', heal.some((m) => m.text.includes('100')));
  const hpGet = await command(ahmet, '/hp');
  check('/hp değersiz kendi canını okur', hpGet.some((m) => m.text.includes('Ahmet cani: 60/100')));

  const inv = await command(ahmet, '/invincible');
  check('/invincible durumu çevirdi', inv.some((m) => m.text.includes('acildi')));
  const invPacket = mehmet.events.playerInvincibleUpdate.find((p) => p.id === ahmet.socket.id);
  check('dokunulmazlık güncellemesi karşı tarafa gitti', invPacket && invPacket.invincible === true);
  await command(ahmet, '/invincible off');

  // --- 6. Eşya verme -------------------------------------------------------
  const invBefore = total(mehmet.events.inventoryState[mehmet.events.inventoryState.length - 1], 'wood');
  mehmet.events.inventoryState.length = 0;
  const give = await command(ahmet, '/give Mehmet wood 3');
  await sleep(200);
  const invAfterState = mehmet.events.inventoryState[mehmet.events.inventoryState.length - 1];
  check('/give Mehmet wood 3 envantere ekledi',
    total(invAfterState, 'wood') === invBefore + 3,
    `${invBefore} -> ${total(invAfterState, 'wood')}`);
  check('/give cevabı hedefi bildirdi', give.some((m) => m.text.includes('wood x3')));
  const giveAny = await command(ahmet, '/give Mehmet rock 1');
  check('objectDefs içindeki herhangi bir eşya verilebilir', giveAny.some((m) => m.text.includes('rock x1')));
  const giveUnknown = await command(ahmet, '/give Mehmet olmayan_esya');
  check('bilinmeyen eşya kullanım ipucu verir', giveUnknown.some((m) => m.text.includes('/give')));

  // --- 7. Işınlama ---------------------------------------------------------
  ahmet.events.playerTeleport.length = 0;
  mehmet.events.playerTeleport.length = 0;
  const tp = await command(ahmet, '/tp 500 -300');
  await sleep(200);
  const tpSelf = ahmet.events.playerTeleport.find((p) => p.id === ahmet.socket.id);
  check('/tp 500 -300 kendini karo koordinatına ışınladı',
    tpSelf && tpSelf.x === 500 * 32 && tpSelf.y === 300 * 32, JSON.stringify(tpSelf));
  check('ışınlama karşı tarafa da yayınlandı', mehmet.events.playerTeleport.some((p) => p.id === ahmet.socket.id));
  const tpOther = await command(ahmet, '/tp Mehmet Ahmet');
  await sleep(200);
  const tpMehmet = mehmet.events.playerTeleport.find((p) => p.id === mehmet.socket.id);
  check('/tp Mehmet Ahmet hedefi yanına ışınladı',
    tpMehmet && tpMehmet.x === 500 * 32 + 48 && tpMehmet.y === 300 * 32, JSON.stringify(tpMehmet));
  check('/tp cevabı üretildi', tp.some((m) => m.text.includes('isinlandi')));

  // --- 8. Yaratık doğurma --------------------------------------------------
  const spawn = await command(ahmet, '/spawn mor_canavar 2');
  await sleep(300);
  check('/spawn 2 yaratık doğurdu', spawn.some((m) => m.text.includes('Mor Canavar x2')));
  const enemySnap = ahmet.events.enemiesUpdate[ahmet.events.enemiesUpdate.length - 1];
  const spawned = (enemySnap?.enemies || []).filter((e) => e.name === 'Mor Canavar');
  check('yaratıklar enemiesUpdate ile geldi', spawned.length >= 2,
    `${spawned.length} adet`);
  check('enemy snapshot AI alanları içeriyor',
    spawned.every((e) => typeof e.aiState === 'string' && 'targetId' in e && 'targetName' in e));
  const spawnBad = await command(ahmet, '/spawn olmayan 1');
  check('bilinmeyen yaratık kullanım ipucu verir', spawnBad.some((m) => m.text.includes('/spawn')));

  // --- 9. Genel sohbet komut olarak çalışmaz --------------------------------
  ahmet.events.chatMessage.length = 0;
  mehmet.events.chatMessage.length = 0;
  ahmet.socket.emit('chatSend', { kind: 'chat', text: 'merhaba dunya' });
  await sleep(350);
  const chatEcho = ahmet.events.chatMessage.find((m) => m.text === 'merhaba dunya');
  check('normal sohbet hâlâ çalışıyor', Boolean(chatEcho));
  check('normal sohbet karşı tarafa gitti', mehmet.events.chatMessage.some((m) => m.text === 'merhaba dunya'));

  ahmet.socket.close();
  mehmet.socket.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} komut kontrolü geçti`);
  if (failed.length) {
    console.log('BAŞARISIZ: ' + failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
