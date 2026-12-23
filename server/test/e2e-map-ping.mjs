// Uçtan uca (iki gerçek istemci): harita işaretçisi iki oyuncuya da yayılır,
// sahte isim kullanılamaz, menzil dışı ve bekleme süresi içindeki istekler
// sunucuda reddedilir.
// Sunucu 12090'da çalışıyor olmalı:  node test/e2e-map-ping.mjs
import { io } from 'socket.io-client';

const URL = process.env.SERVER_URL || 'http://localhost:12090';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : ''));
}

function connect(name) {
  return new Promise((resolve) => {
    const socket = io(URL, { auth: { version: '1.3.0' }, forceNew: true, reconnection: false });
    const pings = [];
    socket.on('mapPing', (ping) => pings.push(ping));
    socket.on('connect', () => {
      socket.emit('hello', { name, char: 1 });
      setTimeout(() => resolve({ socket, pings, name }), 400);
    });
  });
}

async function main() {
  const ali = await connect('AliPing');
  const veli = await connect('VeliPing');

  ali.pings.length = 0;
  veli.pings.length = 0;
  ali.socket.emit('mapPingRequest', { x: 240, y: -180, name: 'SahteAdmin' });
  await sleep(350);
  const aliPing = ali.pings[0];
  const veliPing = veli.pings[0];
  check('gönderen kendi işaretçisini görür',
    Boolean(aliPing) && aliPing.x === 240 && aliPing.y === -180, JSON.stringify(aliPing));
  check('diğer oyuncu da işaretçiyi görür',
    Boolean(veliPing) && veliPing.x === 240 && veliPing.y === -180, JSON.stringify(veliPing));
  check('işaretçi adı sunucudaki oyuncu adıdır (sahte isim reddedilir)',
    Boolean(aliPing) && aliPing.name === 'AliPing' && aliPing.name !== 'SahteAdmin',
    aliPing && aliPing.name);
  check('işaretçi süre ve renk ayarlarını taşır',
    Boolean(aliPing) && aliPing.durationMs === 4500 && aliPing.color === 0xffe066
      && Number.isFinite(aliPing.at), JSON.stringify(aliPing));

  ali.pings.length = 0;
  ali.socket.emit('mapPingRequest', { x: 250, y: -180 });
  await sleep(250);
  check('bekleme süresi içindeki ikinci istek yok sayılır', ali.pings.length === 0, ali.pings.length);

  await sleep(900);
  const before = veli.pings.length;
  veli.socket.emit('mapPingRequest', { x: 5000, y: 5000 });
  await sleep(250);
  check('menzil dışındaki işaretçi yayınlanmaz', veli.pings.length === before, veli.pings.length);

  veli.socket.emit('mapPingRequest', { x: 100, y: 100 });
  await sleep(250);
  const last = veli.pings[veli.pings.length - 1];
  check('geçerli ikinci oyuncu isteği yayınlanır',
    veli.pings.length === before + 1 && last && last.name === 'VeliPing', JSON.stringify(last));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} harita işaretçisi uç testi geçti`);
  ali.socket.close();
  veli.socket.close();
  if (failed.length) {
    console.log('BAŞARISIZ: ' + failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
  process.exit(0);
}

main();
