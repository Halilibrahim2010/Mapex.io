// Shift ile zaman hızlandırma yetkisinin yalnızca yönetici (op) için
// çalıştığını doğrular: yetkisizken ne istemci saati hızlanır ne de sunucuya
// timeSkip isteği gider; yetki verilince ikisi de çalışır.
// Çalıştır: node test/time-skip.test.mjs
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

global.localStorage = {
  getItem: () => null,
  setItem: () => {}
};

const { DayNightCycle, DAY_LENGTH_MS } = await import(
  new URL('../../src/world/DayNightCycle.js', import.meta.url).href
);

const sent = [];
const scene = { network: { sendTimeSkip: (ms) => sent.push(ms) } };
const cycle = new DayNightCycle(scene);
cycle.fastForwardKey = { isDown: true };
cycle.overlay = { setVisible() {} };
const noon = (12 / 24) * DAY_LENGTH_MS;

// --- Sunucuya bağlı senkron saat: yetkisiz istek gönderilmez ----------------
cycle.syncedTime = { serverNow: noon, dayLength: DAY_LENGTH_MS, recvAt: performance.now() };
cycle.update(200);
cycle.update(200);
cycle.update(200);
check('yönetici olmayan timeSkip isteği göndermez', sent.length === 0, sent);
check('yönetici olmayan hızlandırma biriktirmez',
  cycle._skipAccumulator === 0 && cycle._skipSendTimer === 0,
  { acc: cycle._skipAccumulator, timer: cycle._skipSendTimer });

// --- Yetki verilince istek gönderilir --------------------------------------
cycle.setAdmin(true);
cycle.update(200);
cycle.update(200);
check('yönetici timeSkip isteği gönderir', sent.length === 1 && sent[0] > 0, sent);

// --- Yetki kalkınca birikmiş istek sıfırlanır ------------------------------
cycle._skipAccumulator = 123;
cycle._skipSendTimer = 50;
cycle.setAdmin(false);
check('yetki kalkınca birikmiş hızlandırma sıfırlanır',
  cycle._skipAccumulator === 0 && cycle._skipSendTimer === 0,
  { acc: cycle._skipAccumulator, timer: cycle._skipSendTimer });

// --- Çevrimdışı (senkronsuz) saat de yetkisiz hızlanmaz --------------------
cycle.syncedTime = null;
cycle.elapsedMs = noon;
cycle.update(100);
const normalDelta = cycle.elapsedMs - noon;
check('yönetici olmayan çevrimdışı saat normal ilerler',
  Math.abs(normalDelta - 100) < 1e-6, normalDelta);
cycle.setAdmin(true);
const beforeSkip = cycle.elapsedMs;
cycle.update(100);
const skipDelta = cycle.elapsedMs - beforeSkip;
check('yönetici çevrimdışı saati hızlandırır', skipDelta > 1000, skipDelta);

console.log(failed === 0 ? 'Zaman hızlandırma yetki testi geçti' : `Zaman hızlandırma yetki testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
