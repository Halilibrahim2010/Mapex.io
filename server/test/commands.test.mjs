// Ortak komut ayristiricisi ve sunucu komut yurutucusu testi.
// Sunucu gerektirmez; iki baglam (client/server) kurallarini dogrular.
import { createRequire } from 'module';
import * as shared from '../../shared/commands.js';

const require = createRequire(import.meta.url);
const DebugCommands = require('../game/DebugCommands.js');
const { PlayerRegistry, GameClock } = require('../game/GameClock.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { GameWorld } = require('../game/GameWorld.js');
const { AdminStore } = require('../game/AdminStore.js');
const fs = require('fs');
const os = require('os');
const path = require('path');

let failed = 0;
const results = [];
function check(label, ok, detail) {
  results.push({ label, ok: Boolean(ok) });
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

const enemyNames = ['Kırmızı Beyin', 'Mor Canavar', 'Ateş Canavarı'];
function parse(text, context = 'client', issuer = { x: 120, y: 240 }) {
  return shared.parseCommand(text, { context, enemyNames, issuer });
}

// --- 1. Katalog ve baglam kurallari ----------------------------------------
const clientHelp = shared.helpText('client');
const serverHelp = shared.helpText('server');
check('istemci yardiminda /exit yok', !clientHelp.includes('/exit'));
check('sunucu yardiminda /exit var', serverHelp.includes('/exit'));
check('yardim tum istenen komutlari listeler',
  ['/help','/hitbox','/grid','/ray','/ai','/time','/hp','/heal','/invincible','/give','/tp','/spawn']
    .every((name) => clientHelp.includes(name)));

for (const alias of ['/hb', '/g', '/t']) {
  const parsed = parse(alias);
  check(`kisayol yok: ${alias}`, parsed.isCommand && !parsed.ok && parsed.error.includes('Bilinmeyen komut'));
}
check('istemcide /exit bilinmeyen komut', !parse('/exit', 'client').ok);
check('sunucuda /exit gecerli', parse('/exit', 'server').ok);
check('/roll varsayilan 100', parse('/roll').ok && parse('/roll').max === 100);
check('/roll 20 gecerli', parse('/roll 20').ok && parse('/roll 20').max === 20);
check('/roll 0 ve metin reddedilir', !parse('/roll 0').ok && !parse('/roll abc').ok);
check('/top parametresiz calisir, fazla arguman reddedilir',
  parse('/top').ok && !parse('/top fazla').ok);

// --- 2. Toggle komutlari ----------------------------------------------------
for (const name of ['hitbox', 'grid', 'ray', 'ai']) {
  check(`${name} deger yoksa durum cevirir`, parse(`/${name}`).mode === null);
  check(`${name} on acik`, parse(`/${name} on`).mode === true);
  check(`${name} off kapali`, parse(`/${name} off`).mode === false);
  check(`${name} 1 acik`, parse(`/${name} 1`).mode === true);
  check(`${name} 0 kapali`, parse(`/${name} 0`).mode === false);
  const bad = parse(`/${name} belki`);
  check(`${name} gecersiz deger kullanim verir`, !bad.ok && bad.error.includes(`/ ${name}`.replace(' ', '')));
}

// --- 3. Zaman ---------------------------------------------------------------
check('/time deger yoksa getirir', parse('/time').action === 'get');
const clock22 = parse('/time 22:30');
check('/time SS:DD ayarlar', clock22.ok && clock22.hour === 22 && clock22.minute === 30);
check('/time day = 08:00', parse('/time day').hour === 8 && parse('/time day').minute === 0);
check('/time noon = 12:00', parse('/time noon').hour === 12 && parse('/time noon').minute === 0);
check('/time night = 22:00', parse('/time night').hour === 22 && parse('/time night').minute === 0);
check('/time eski set bicimi reddedilir', !parse('/time set 10:00').ok);

// --- 4. Oyuncu komutlari: istemci vs sunucu --------------------------------
const hpClientGet = parse('/hp');
check('istemci /hp hedefsiz kendini okur', hpClientGet.ok && hpClientGet.targetName === null && hpClientGet.amount === null);
const hpClientSet = parse('/hp 80');
check('istemci /hp 80 kendini ayarlar', hpClientSet.ok && hpClientSet.targetName === null && hpClientSet.amount === 80);
const hpServerMissing = parse('/hp 80', 'server');
check('sunucu /hp 80 isim ister', !hpServerMissing.ok && hpServerMissing.error.includes('Oyuncu adi gerekli'));
const hpServerSet = parse('/hp Ahmet 80', 'server');
check('sunucu /hp Ahmet 80 hedefi ayarlar', hpServerSet.ok && hpServerSet.targetName === 'Ahmet' && hpServerSet.amount === 80);

check('istemci /heal kendini hedefler', parse('/heal').targetName === null);
check('sunucu /heal isim ister', !parse('/heal', 'server').ok);
check('istemci /invincible toggle', parse('/invincible').targetName === null && parse('/invincible').mode === null);
check('istemci /invincible on', parse('/invincible on').targetName === null && parse('/invincible on').mode === true);
check('sunucu /invincible on isim ister', !parse('/invincible on', 'server').ok);
check('istemci /invincible Ahmet 0', parse('/invincible Ahmet 0').targetName === 'Ahmet' && parse('/invincible Ahmet 0').mode === false);

check('istemci /give wood varsayilan 1', parse('/give wood').itemId === 'wood' && parse('/give wood').count === 1);
check('istemci /give wood 5', parse('/give wood 5').itemId === 'wood' && parse('/give wood 5').count === 5);
check('istemci /give Ahmet wood 5', parse('/give Ahmet wood 5').targetName === 'Ahmet' && parse('/give Ahmet wood 5').count === 5);
check('sunucu /give wood isim ister', !parse('/give wood', 'server').ok);
check('sunucu /give Ahmet wood', parse('/give Ahmet wood', 'server').ok && parse('/give Ahmet wood', 'server').count === 1);
check('gecersiz adet kullanim verir', !parse('/give wood 0').ok && !parse('/give Ahmet wood abc', 'server').ok);

// --- 5. Isinlama ------------------------------------------------------------
const tpClientSelf = parse('/tp 500 -300');
check('istemci /tp x y kendini isinlar', tpClientSelf.ok && tpClientSelf.targetName === null && tpClientSelf.mode === 'coords' && tpClientSelf.x === 500 && tpClientSelf.y === -300);
const tpClientSelfPlayer = parse('/tp Ahmet');
check('istemci /tp Ahmet yanina isinlar', tpClientSelfPlayer.ok && tpClientSelfPlayer.targetName === null && tpClientSelfPlayer.mode === 'player' && tpClientSelfPlayer.destName === 'Ahmet');
const tpClientOther = parse('/tp Ahmet Mehmet');
check('istemci /tp Ahmet Mehmet hedefe isinlar', tpClientOther.ok && tpClientOther.targetName === 'Ahmet' && tpClientOther.destName === 'Mehmet');
const tpServerCoords = parse('/tp Ahmet 500 -300', 'server');
check('sunucu /tp Ahmet x y', tpServerCoords.ok && tpServerCoords.targetName === 'Ahmet' && tpServerCoords.x === 500);
check('sunucu /tp x y isim ister', !parse('/tp 500 -300', 'server').ok);
check('sunucu /tp Ahmet tek basina reddedilir', !parse('/tp Ahmet', 'server').ok);
check('eksik koordinat kullanim verir', !parse('/tp 500').ok && !parse('/tp Ahmet 500').ok && !parse('/tp Ahmet 500 abc').ok);

// --- 6. Yaratık dogurma -----------------------------------------------------
const spawnClient = parse('/spawn mor_canavar');
check('istemci /spawn varsayilan adet 1', spawnClient.ok && spawnClient.enemyName === 'Mor Canavar' && spawnClient.count === 1);
check('istemci /spawn koordinati sahibinin +40px yani', spawnClient.x === 160 && spawnClient.y === 240 && !spawnClient.warning);
const spawnExplicit = parse('/spawn Ateş Canavarı 3 10 -20');
check('cok kelimeli yaratik adi ve acik koordinat', spawnExplicit.ok && spawnExplicit.enemyName === 'Ateş Canavarı' && spawnExplicit.count === 3 && spawnExplicit.x === 10 && spawnExplicit.y === -20);
const spawnServer = parse('/spawn Kırmızı Beyin', 'server');
check('sunucu /spawn koordinatsiz dunya merkezini kullanir ve uyarir',
  spawnServer.ok && spawnServer.x === 0 && spawnServer.y === 0 && Boolean(spawnServer.warning));
check('bilinmeyen yaratik kullanim verir', !parse('/spawn ejderha').ok && parse('/spawn ejderha').error.includes('/spawn'));
check('gecersiz adet kullanim verir', !parse('/spawn mor_canavar 0').ok && !parse('/spawn mor_canavar 101').ok);
check('eksik/bozuk koordinat kullanim verir', !parse('/spawn mor_canavar 1 10').ok && !parse('/spawn mor_canavar 1 x y').ok);

// --- 7. Sunucu yurutucusu: yetkili islemler ---------------------------------
const events = [];
const emittedTo = [];
const io = {
  emit(event, data) { events.push({ event, data }); },
  to(id) { return { emit(event, data) { emittedTo.push({ id, event, data }); } }; }
};
const players = new PlayerRegistry();
const world = new GameWorld();
const store = new InventoryStore(world);
const clock = new GameClock(io);
players.create('s1');
players.create('s2');
players.setName('s1', { name: 'Ahmet' });
players.setName('s2', { name: 'Mehmet' });
players.move('s1', { x: 100, y: 200 });
players.move('s2', { x: 400, y: 500 });
store.stats.assign('s1', 'tracker-1');
store.stats.assign('s2', 'tracker-2');
const debugState = { hitbox: false, grid: false, ray: false, ai: false };
// Yonetici listesi shared/adminSettings.json'da yasar; testler gecici dosya kullanir.
const adminFile = path.join(os.tmpdir(), `mapex-admin-${process.pid}.json`);
fs.writeFileSync(adminFile, JSON.stringify({ admins: ['Ahmet'], blocked: ['Yasakli'] }));
const adminStore = new AdminStore(adminFile);
const baseCtx = { io, players, store, clock, world, debugState, adminStore };
const clientSocket = { id: 's1' };
const otherSocket = { id: 's2' };

const helpReply = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/help');
check('sunucu /help cevabi /exit icerir', helpReply.ok && helpReply.reply.includes('/exit'));
const clientExit = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/exit');
check('istemci /exit reddedilir', clientExit && !clientExit.ok && clientExit.reply.includes('Bilinmeyen komut'));

const nonAdmin = await DebugCommands.run({ ...baseCtx, socket: otherSocket, context: 'client' }, '/hitbox');
check('istemci yonetici olmayan komutu engellenir',
  nonAdmin && !nonAdmin.ok && nonAdmin.reply === 'Yönetici olmayanlar için bu komut engellendi.');
const clientOp = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/op Mehmet');
check('istemci /op reddedilir', clientOp && !clientOp.ok && !adminStore.isAdmin('Mehmet'));
const serverOp = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/op Mehmet');
check('sunucu /op yetkiyi acar ve JSONa yazar',
  serverOp.ok && adminStore.isAdmin('Mehmet') && JSON.parse(fs.readFileSync(adminFile, 'utf8')).admins.includes('mehmet'));
const serverOpOff = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/op Mehmet');
check('sunucu /op ikinci cagrida yetkiyi kapatir', serverOpOff.ok && !adminStore.isAdmin('Mehmet'));
const blockedOp = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/op Yasakli');
check('engelli kullaniciya op verilmez', blockedOp && !blockedOp.ok && !adminStore.isAdmin('Yasakli'));
const clientTimeGet = await DebugCommands.run({ ...baseCtx, socket: otherSocket, context: 'client' }, '/time');
check('istemci /time okuma herkese acik', clientTimeGet && clientTimeGet.ok);

const toggle = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/hitbox');
check('istemci /hitbox durumu cevirir', toggle.ok && debugState.hitbox === true && toggle.broadcast?.data.hitbox === true);
const toggle2 = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/hitbox off');
check('istemci /hitbox off kapatir', toggle2.ok && debugState.hitbox === false);
await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/ray on');
check('sunucu /ray on acar', debugState.ray === true);

const hpSet = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/hp Ahmet 40');
check('sunucu /hp Ahmet 40 cani ayarlar', hpSet.ok && players.get('s1').health === 40 && hpSet.broadcast?.event === 'playerHealthUpdate');
const hpServerDefaultSelf = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/hp Mehmet');
check('sunucu /hp Mehmet cani okur', hpServerDefaultSelf.ok && hpServerDefaultSelf.reply.includes('100/100'));
const hpClientSelf = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/hp 75');
check('istemci /hp 75 kendi canini ayarlar', hpClientSelf.ok && players.get('s1').health === 75);
const heal = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/heal');
check('istemci /heal kendini doldurur', heal.ok && players.get('s1').health === 100);

const inv = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/invincible on');
check('istemci /invincible on kendini dokunulmaz yapar', inv.ok && players.get('s1').invincible === true);
const invToggle = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/invincible Mehmet');
check('sunucu /invincible Mehmet durumu cevirir', invToggle.ok && players.get('s2').invincible === true);

emittedTo.length = 0;
const give = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/give Ahmet wood 3');
check('sunucu /give esyayi envantere ekler', give.ok && store.snapshot('tracker-1').slots.some((s) => s && s.itemId === 'wood' && s.count === 3));
check('give hedefe inventoryState yollar', emittedTo.some((e) => e.id === 's1' && e.event === 'inventoryState'));
const giveBad = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/give olmayan_esya');
check('bilinmeyen esya kullanim verir', giveBad && !giveBad.ok && giveBad.reply.includes('/give'));

const tp = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/tp Ahmet 12 34');
check('sunucu /tp oyuncuyu karo koordinatina isinlar',
  tp.ok && players.get('s1').x === 12 * 32 && players.get('s1').y === -34 * 32
  && tp.broadcast?.event === 'playerTeleport' && tp.reply.includes('(12, 34)'),
  `${players.get('s1').x},${players.get('s1').y} | ${tp.reply}`);
const tpBeside = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/tp Mehmet');
check('istemci /tp baska oyuncunun yanina isinlar',
  tpBeside.ok && players.get('s1').x === 400 + shared.TELEPORT_BESIDE_OFFSET && players.get('s1').y === 500);

const spawn = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/spawn mor_canavar 2');
check('istemci /spawn dusman dogurur', spawn.ok && spawn.reply.includes('2') && world.enemySystem.enemies.size === 2);
const created = Array.from(world.enemySystem.enemies.values());
const spawnBaseX = players.get('s1').x + shared.SPAWN_NEAR_OFFSET_X;
const spawnBaseY = players.get('s1').y;
check('istemci /spawn sahibinin +40px yaninda dogurur',
  created.length === 2
  && created.every((e) => Math.hypot(e.x - spawnBaseX, e.y - spawnBaseY) <= 100));

const whoReply = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/who');
check('/who cevrimici oyunculari listeler',
  whoReply.ok && whoReply.reply.includes('Ahmet') && whoReply.reply.includes('Mehmet')
  && parse('/who').ok && !parse('/who ekstra').ok, whoReply.reply);
const whereSelf = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/where');
check('/where kendi karo konumunu gosterir',
  whereSelf.ok && whereSelf.reply.includes('(14, -16)'), whereSelf.reply);
const whereServer = await DebugCommands.run({ ...baseCtx, socket: null, context: 'server' }, '/where Mehmet');
check('sunucu /where oyuncu ister ve konumu gosterir',
  whereServer.ok && whereServer.reply.includes('(13, -16)')
  && !parse('/where', 'server').ok, whereServer.reply);
const statsReply = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/stats');
check('/stats istatistik ve basarim sayisi gosterir',
  statsReply.ok && statsReply.reply.includes('Kesilen Ağaç') && statsReply.reply.includes('Basarim:'),
  statsReply.reply);
check('/stats sunucu baglaminda isim ister', !parse('/stats', 'server').ok && parse('/stats Ahmet', 'server').ok);

const timeSet = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/time night');
const timeGet = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/time');
check('istemci /time night ayarlar ve /time okur', timeSet.ok && timeSet.reply.includes('22:00') && timeGet.ok && timeGet.reply.includes('22:0'));

const bad = await DebugCommands.run({ ...baseCtx, socket: clientSocket, context: 'client' }, '/hitbox belki');
check('gecersiz parametre kisa kullanim dondurur', bad && !bad.ok && bad.reply === shared.usageError('hitbox', 'client'));

// --- 8. Coklu istemci sohbet yankisi / ChatService tekrar onleme -------------
const { ChatService } = await import('../../src/chat/ChatService.js');
const net = {
  remotePlayers: new Map(),
  handlers: {},
  on(event, fn) { (this.handlers[event] ||= []).push(fn); },
  emit() {}
};
const chat = new ChatService({});
chat.setPlayerName('Oyuncu');
chat.attach(net);
chat.send('/help');
chat.onIncoming({ kind: 'system', from: 'Sistem', text: 'satir1\nsatir2' });
check('cok satirli sistem cevabi ayri gunluk satirlari olur',
  chat.model.journal.filter((e) => e.text === 'satir1').length === 1
  && chat.model.journal.filter((e) => e.text === 'satir2').length === 1);
const before = chat.model.journal.length;
chat.send('tekrar etmeyen mesaj');
check('genel mesaj yerel olarak hemen yazilir', chat.model.journal.length === before + 1);
chat.onIncoming({ kind: 'chat', from: 'Oyuncu', text: 'tekrar etmeyen mesaj' });
check('kendi genel mesaj yankisi ikinci kez yazilmaz', chat.model.journal.length === before + 1);
chat.onIncoming({ kind: 'chat', from: 'Ali', text: 'baskasinin mesaji' });
check('baskasinin mesaji gunluge yazilir', chat.model.journal.length === before + 2);

try { fs.unlinkSync(adminFile); } catch (error) { /* gecici dosya */ }
console.log(failed === 0 ? `Komut testi gecti (${results.length} kontrol)` : `Komut testi BASARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
