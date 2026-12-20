// Uçtan uca oyuncu takası testi: istek/onay, rehin (escrow), çift onay ile
// atomik takas, iptalde iade, uzaklaşma ve kopma guard'ları. Sunucuyu kendisi
// izole portta başlatır. Çalıştır: node test/e2e-trade.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 12193;
const URL = `http://localhost:${PORT}`;
const ADMIN_FILE = path.join(os.tmpdir(), `mapex-e2e-trade-admin-${process.pid}.json`);
const WORLD_FILE = path.join(os.tmpdir(), `mapex-e2e-trade-world-${process.pid}.json`);
const ACCOUNT_FILE = path.join(os.tmpdir(), `mapex-e2e-trade-accounts-${process.pid}.json`);
try { fs.unlinkSync(ACCOUNT_FILE); } catch (error) { /* yoksay */ }
try { fs.unlinkSync(WORLD_FILE); } catch (error) { /* yoksay */ }
fs.writeFileSync(ADMIN_FILE, JSON.stringify({ admins: ['Ahmet'], blocked: [] }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : ''));
}

function connect(name) {
  return new Promise((resolve) => {
    const socket = io(URL, { auth: { version: '1.3.0' }, forceNew: true, reconnection: false });
    const events = {
      chatMessage: [], inventoryState: [], sessionState: [], welcome: [],
      tradeIncoming: [], tradeState: [], tradeNotice: [], tradeDone: [], tradeClosed: [],
      shopResult: []
    };
    for (const key of Object.keys(events)) socket.on(key, (d) => events[key].push(d));
    socket.on('connect', () => {
      socket.emit('hello', { name, char: 1 });
      setTimeout(() => resolve({ socket, events, name }), 450);
    });
  });
}

function total(state, itemId) {
  return (state?.slots || []).filter((s) => s && s.itemId === itemId).reduce((a, s) => a + s.count, 0);
}
const last = (list) => list[list.length - 1];

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), MAPEX_ADMIN_FILE: ADMIN_FILE, MAPEX_WORLD_FILE: WORLD_FILE, MAPEX_ACCOUNT_FILE: ACCOUNT_FILE },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  await sleep(1800);

  const ahmet = await connect('Ahmet');
  const mehmet = await connect('Mehmet');

  // Hazırlık: iki oyuncu aynı noktada, envanterlerde takas edilecek mallar.
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet wood 5' });
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Mehmet berry 4' });
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp 0 0' });
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Mehmet 0 0' });
  await sleep(600);
  check('Ahmet 5 odun aldı', total(last(ahmet.events.inventoryState), 'wood') >= 5,
    total(last(ahmet.events.inventoryState), 'wood'));
  check('Mehmet 4 çilek aldı', total(last(mehmet.events.inventoryState), 'berry') >= 4,
    total(last(mehmet.events.inventoryState), 'berry'));

  // --- 1. İstek + onay -------------------------------------------------------
  ahmet.socket.emit('tradeRequest', { to: mehmet.socket.id });
  await sleep(350);
  const incoming = last(mehmet.events.tradeIncoming);
  check('takas isteği karşı tarafa ulaştı',
    incoming && incoming.from === ahmet.socket.id && incoming.fromName === 'Ahmet', JSON.stringify(incoming));

  mehmet.socket.emit('tradeRespond', { from: ahmet.socket.id, accept: true });
  await sleep(350);
  const stateOpenAhmet = last(ahmet.events.tradeState);
  const stateOpenMehmet = last(mehmet.events.tradeState);
  check('takas tahtası iki tarafta da açıldı',
    stateOpenAhmet && stateOpenMehmet && stateOpenAhmet.id === stateOpenMehmet.id,
    JSON.stringify({ a: stateOpenAhmet?.id, b: stateOpenMehmet?.id }));
  const ahmetSideOf = (snapshot) => (snapshot.a.id === ahmet.socket.id ? snapshot.a : snapshot.b);
  check('taraflar ve isimler doğru',
    stateOpenAhmet && ahmetSideOf(stateOpenAhmet).name === 'Ahmet'
      && ahmetSideOf(stateOpenAhmet).offers.length === 0, JSON.stringify(stateOpenAhmet));

  // --- 2. Rehin (escrow) -----------------------------------------------------
  ahmet.socket.emit('tradeOffer', { itemId: 'wood', count: 3 });
  await sleep(350);
  check('rehinlenen odun envanterden düştü (5 -> 2)',
    total(last(ahmet.events.inventoryState), 'wood') === 2, total(last(ahmet.events.inventoryState), 'wood'));
  const stateAfterOffer = last(mehmet.events.tradeState);
  check('teklif karşı tarafa görüntülendi',
    ahmetSideOf(stateAfterOffer).offers.some((offer) => offer.itemId === 'wood' && offer.count === 3),
    JSON.stringify(ahmetSideOf(stateAfterOffer).offers));

  // Rehinli mal dükkana satılamaz (çifte harcama koruması).
  ahmet.events.shopResult.length = 0;
  ahmet.socket.emit('shopSell', { itemId: 'wood', count: 5 });
  await sleep(350);
  check('rehinli eşyanın tamamı satılamaz', last(ahmet.events.shopResult)?.ok === false,
    JSON.stringify(last(ahmet.events.shopResult)));

  ahmet.socket.emit('tradeOffer', { itemId: 'wood', count: 99 });
  await sleep(300);
  check('envanterden fazlası teklif edilemez',
    last(ahmet.events.tradeNotice)?.error !== undefined, JSON.stringify(last(ahmet.events.tradeNotice)));

  // --- 3. Tek taraflı onay yetmez, çift onay tamamlar ------------------------
  mehmet.socket.emit('tradeOffer', { itemId: 'berry', count: 4 });
  await sleep(300);
  ahmet.socket.emit('tradeAccept', { accept: true });
  await sleep(300);
  check('tek taraflı onay takası bitirmedi', ahmet.events.tradeDone.length === 0
    && ahmetSideOf(last(ahmet.events.tradeState)).accepted === true);
  mehmet.socket.emit('tradeAccept', { accept: true });
  await sleep(400);
  check('çift onay takası tamamladı', ahmet.events.tradeDone.length === 1
    && mehmet.events.tradeDone.length === 1);
  check('odun Mehmede geçti', total(last(mehmet.events.inventoryState), 'wood') === 3,
    total(last(mehmet.events.inventoryState), 'wood'));
  check('çilek Ahmete geçti', total(last(ahmet.events.inventoryState), 'berry') === 4,
    total(last(ahmet.events.inventoryState), 'berry'));
  check('takas sonrası tahta kapandı', ahmet.events.tradeClosed.length === 0
    && total(last(ahmet.events.inventoryState), 'wood') === 2);

  // --- 4. İptalde rehin iadesi ------------------------------------------------
  ahmet.socket.emit('tradeRequest', { to: mehmet.socket.id });
  await sleep(300);
  mehmet.socket.emit('tradeRespond', { from: ahmet.socket.id, accept: true });
  await sleep(300);
  ahmet.socket.emit('tradeOffer', { itemId: 'berry', count: 4 });
  await sleep(300);
  check('yeni takasta çilek rehin alındı', total(last(ahmet.events.inventoryState), 'berry') === 0,
    total(last(ahmet.events.inventoryState), 'berry'));
  ahmet.socket.emit('tradeCancel', {});
  await sleep(350);
  check('iptal iki tarafa da duyuruldu',
    last(ahmet.events.tradeClosed)?.reason === 'cancelled' && mehmet.events.tradeClosed.length >= 1,
    JSON.stringify(last(ahmet.events.tradeClosed)));
  check('iptalde rehin çilek geri döndü', total(last(ahmet.events.inventoryState), 'berry') === 4,
    total(last(ahmet.events.inventoryState), 'berry'));

  // --- 5. Red -----------------------------------------------
  mehmet.events.tradeNotice.length = 0;
  ahmet.events.tradeNotice.length = 0;
  ahmet.socket.emit('tradeRequest', { to: mehmet.socket.id });
  await sleep(300);
  mehmet.socket.emit('tradeRespond', { from: ahmet.socket.id, accept: false });
  await sleep(300);
  check('red gönderene bildirildi',
    (last(ahmet.events.tradeNotice)?.error || '').includes('reddetti'),
    JSON.stringify(last(ahmet.events.tradeNotice)));
  check('red sonrası takas açılmadı', ahmet.events.tradeDone.length === 1);

  // --- 6. Uzaklaşma takası iptal eder -----------------------------------------
  ahmet.events.tradeClosed.length = 0;
  mehmet.events.tradeClosed.length = 0;
  ahmet.socket.emit('tradeRequest', { to: mehmet.socket.id });
  await sleep(300);
  mehmet.socket.emit('tradeRespond', { from: ahmet.socket.id, accept: true });
  await sleep(300);
  ahmet.socket.emit('tradeOffer', { itemId: 'wood', count: 2 });
  await sleep(300);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp 60 0' });
  await sleep(1200);
  check('uzaklaşınca takas kapandı', last(ahmet.events.tradeClosed)?.reason === 'too_far',
    JSON.stringify(last(ahmet.events.tradeClosed)));
  check('uzaklaşmada rehin iade edildi', total(last(ahmet.events.inventoryState), 'wood') === 2,
    total(last(ahmet.events.inventoryState), 'wood'));

  // --- 7. Kopma: rehinler sahibine döner --------------------------------------
  const zeynep = await connect('Zeynep');
  // Ahmet önceki bölümde 60,0 karonuna ışınlandı: Zeynep de yanına gelir.
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Zeynep 60 0' });
  await sleep(400);
  ahmet.events.tradeClosed.length = 0;
  ahmet.socket.emit('tradeRequest', { to: zeynep.socket.id });
  await sleep(300);
  zeynep.socket.emit('tradeRespond', { from: ahmet.socket.id, accept: true });
  await sleep(300);
  ahmet.socket.emit('tradeOffer', { itemId: 'berry', count: 2 });
  await sleep(300);
  check('Zeynep ile takasta çilek rehinli', total(last(ahmet.events.inventoryState), 'berry') === 2,
    total(last(ahmet.events.inventoryState), 'berry'));
  zeynep.socket.close();
  await sleep(500);
  check('kopma takası kapattı', last(ahmet.events.tradeClosed)?.reason === 'left',
    JSON.stringify(last(ahmet.events.tradeClosed)));
  check('kopmada rehin geri döndü', total(last(ahmet.events.inventoryState), 'berry') === 4,
    total(last(ahmet.events.inventoryState), 'berry'));

  // --- 8. Uzak mesafedeki oyuncuya istek reddedilir ----------------------------
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Mehmet 200 0' });
  await sleep(400);
  ahmet.events.tradeNotice.length = 0;
  ahmet.socket.emit('tradeRequest', { to: mehmet.socket.id });
  await sleep(350);
  check('çok uzaktaki oyuncuya istek reddedilir',
    (last(ahmet.events.tradeNotice)?.error || '').includes('uzak'),
    JSON.stringify(last(ahmet.events.tradeNotice)));

  ahmet.socket.close();
  mehmet.socket.close();
  child.kill('SIGTERM');
  try { fs.unlinkSync(ADMIN_FILE); } catch (error) { /* yoksay */ }
  try { fs.unlinkSync(WORLD_FILE); } catch (error) { /* yoksay */ }
  try { fs.unlinkSync(ACCOUNT_FILE); } catch (error) { /* yoksay */ }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} takas e2e kontrolü geçti`);
  if (failed.length) {
    console.log('BAŞARISIZ: ' + failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
