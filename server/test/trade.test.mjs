// Oyuncu takası (TradeStore) birim testleri: rehin (escrow) akışı, çift onay,
// atomik takas, iptalde iade ve envanter dolu koruması. Sunucu gerektirmez:
// node test/trade.test.mjs
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const GameData = require('../game/GameData.js');
const { GameWorld } = require('../game/GameWorld.js');
const { InventoryStore } = require('../game/InventoryStore.js');
const { TradeStore } = require('../game/TradeStore.js');

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

function makeFixture() {
  const world = new GameWorld();
  const store = new InventoryStore(world);
  store.stats.assign('s1', 'tracker-1');
  store.stats.assign('s2', 'tracker-2');
  const a = store.of('tracker-1');
  const b = store.of('tracker-2');
  a.slots[0] = { itemId: 'wood', count: 10 };
  a.slots[1] = { itemId: 'stone_axe', count: 1, durability: 12 };
  b.slots[0] = { itemId: 'berry', count: 4 };
  const trades = new TradeStore();
  return { world, store, trades, a, b };
}

function countOf(inv, itemId) {
  return inv.slots.reduce((sum, slot) => (slot && slot.itemId === itemId ? sum + slot.count : sum), 0);
}

// --- 1. İstek / karşılık ----------------------------------------------------
{
  const { store, trades } = makeFixture();
  const req = trades.request('s1', 'Ali', 's2', 'Ayşe');
  check('takas isteği kaydedildi', req.ok, req);
  const dup = trades.request('s1', 'Ali', 's2', 'Ayşe');
  check('aynı istek yenilenebilir', dup.ok, dup);
  const self = trades.request('s1', 'Ali', 's1', 'Ali');
  check('kendine takas isteği reddedilir', !self.ok && Boolean(self.error), self);

  const accepted = trades.respond('s2', 's1', true);
  check('istek kabul edilince takas açıldı', accepted.ok && accepted.accepted && accepted.trade, accepted);
  check('takas her iki taraf için görünür',
    trades.tradeOf('s1') && trades.tradeOf('s2') && trades.tradeOf('s1').id === trades.tradeOf('s2').id);
  check('bekleyen istek temizlendi', trades.requests.size === 0);
  const again = trades.respond('s2', 's1', true);
  check('geçersiz/onaysız yanıt reddedilir', !again.ok, again);
  void store;
}

// --- 2. Red + süre aşımı -----------------------------------------------------
{
  const { trades } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  const rejected = trades.respond('s2', 's1', false);
  check('red yanıtları takas açmaz', rejected.ok && rejected.accepted === false && !trades.tradeOf('s1'));
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  const stale = trades.respond('s2', 's1', true, Date.now() + trades.requestTtlMs + 10);
  check('süresi dolan istek kabul edilmez', !stale.ok && Boolean(stale.error), stale);
}

// --- 3. Rehin (escrow) + çift onay + atomik takas ----------------------------
{
  const { store, trades, a, b } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  const trade = trades.respond('s2', 's1', true).trade;

  const offerA = trades.offerAdd('s1', 'wood', 3, store);
  check('teklif satırı eklendi', offerA.ok && offerA.offer.count === 3, offerA);
  check('rehinlenen eşya envanterden düştü', countOf(a, 'wood') === 7, countOf(a, 'wood'));
  const overOffer = trades.offerAdd('s1', 'wood', 99, store);
  check('envanterden fazlası teklif edilemez', !overOffer.ok, overOffer);

  // Teklif değişince onaylar sıfırlanır.
  trades.offerAdd('s1', 'wood', 1, store);
  const earlyAccept = trades.setAccepted('s1', true, store);
  check('karşı teklif yokken onay reddedilir', !earlyAccept.ok, earlyAccept);

  trades.offerAdd('s2', 'berry', 4, store);
  check('rehin eşya karşılıklı tek tek sayılır', countOf(b, 'berry') === 0, countOf(b, 'berry'));
  const firstAccept = trades.setAccepted('s1', true, store);
  check('tek taraflı onay takası tamamlamaz', firstAccept.ok && !firstAccept.completed);
  const secondAccept = trades.setAccepted('s2', true, store);
  check('çift onay takası tamamladı', secondAccept.ok && secondAccept.completed, secondAccept);
  check('mal A -> B geçti', countOf(b, 'wood') === 4, countOf(b, 'wood'));
  check('mal B -> A geçti', countOf(a, 'berry') === 4, countOf(a, 'berry'));
  check('takas kapandı', !trades.tradeOf('s1') && !trades.tradeOf('s2') && trades.trades.size === 0);
  void trade;
}

// --- 4. Dayanıklılık meta verisi korunur ------------------------------------
{
  const { store, trades, a, b } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  trades.respond('s2', 's1', true);
  const offerAxe = trades.offerAdd('s1', 'stone_axe', 1, store);
  check('körelmiş alet teklifi dayanıklılığını taşır',
    offerAxe.ok && Number(offerAxe.offer.durability) === 12, offerAxe.offer);
  trades.offerAdd('s2', 'berry', 1, store);
  trades.setAccepted('s1', true, store);
  const done = trades.setAccepted('s2', true, store);
  check('takas tamamlandı (alet el değiştirdi)', done.ok && done.completed, done);
  const received = b.slots.find((slot) => slot && slot.itemId === 'stone_axe');
  check('karşı taraf aleti aynı dayanıklılıkla aldı',
    received && Number(received.durability) === 12, received);
  check('veren tarafta alet kalmadı', countOf(a, 'stone_axe') === 0);
}

// --- 5. İptalde rehin iadesi --------------------------------------------------
{
  const { store, trades, a, b } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  trades.respond('s2', 's1', true);
  trades.offerAdd('s1', 'wood', 4, store);
  trades.offerAdd('s1', 'stone_axe', 1, store);
  trades.offerAdd('s2', 'berry', 2, store);
  const cancelled = trades.cancel('s1', store, 'too_far');
  check('iptal sonucu döndü', Boolean(cancelled && cancelled.trade), cancelled);
  check('A tüm rehilerini geri aldı', countOf(a, 'wood') === 10 && countOf(a, 'stone_axe') === 1, countOf(a, 'wood'));
  check('B rehisini geri aldı', countOf(b, 'berry') === 4, countOf(b, 'berry'));
  check('kırık alet iadesinde dayanıklılık korundu',
    (a.slots.find((slot) => slot && slot.itemId === 'stone_axe') || {}).durability === 12);
  check('iptal sonrası takas yok', !trades.tradeOf('s1') && !trades.tradeOf('s2'));
}

// --- 6. Teklif satırı geri çekme ---------------------------------------------
{
  const { store, trades, a } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  trades.respond('s2', 's1', true);
  trades.offerAdd('s1', 'wood', 6, store);
  const removed = trades.offerRemove('s1', 0, 2, store);
  check('kısmi geri çekme eşyayı iade etti', removed.ok && countOf(a, 'wood') === 6, countOf(a, 'wood'));
  const trade = trades.tradeOf('s1');
  check('satır kalan miktarla güncellendi', trade.a.offers[0].count === 4, trade.a.offers);
  const cleared = trades.clearOffers('s1', store);
  check('tüm teklifler geri çekildi', cleared.ok && countOf(a, 'wood') === 10 && !trade.a.offers.length);
  void store;
}

// --- 7. Envanter dolu: atomik iptal ------------------------------------------
{
  const { store, trades, a, b } = makeFixture();
  // B'nin envanteri tıklım tıklım (rehin sonrası açılan tek yuvaya A'nın iki
  // farklı eşyası sığmaz): takas hiçbir şey el değiştirmeden iptal olmalı.
  for (let i = 0; i < b.slots.length; i++) {
    b.slots[i] = i === 0 ? { itemId: 'berry', count: 4 } : { itemId: 'rock', count: 99 };
  }
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  trades.respond('s2', 's1', true);
  trades.offerAdd('s1', 'wood', 3, store);
  trades.offerAdd('s1', 'stone_axe', 1, store);
  trades.offerAdd('s2', 'berry', 4, store);
  trades.setAccepted('s1', true, store);
  const done = trades.setAccepted('s2', true, store);
  check('sığmayan takas reddedilir', !done.ok && Boolean(done.error), done);
  check('hiçbir eşya el değiştirmedi (A)',
    countOf(a, 'wood') === 10 && countOf(a, 'stone_axe') === 1 && countOf(a, 'berry') === 0,
    { wood: countOf(a, 'wood'), berry: countOf(a, 'berry') });
  check('hiçbir eşya el değiştirmedi (B)', countOf(b, 'berry') === 4 && countOf(b, 'wood') === 0,
    countOf(b, 'berry'));
  check('takas kapandı (yarım durum bırakmaz)', !trades.tradeOf('s1') && !trades.tradeOf('s2'));
}

// --- 8. Snapshot biçimi -------------------------------------------------------
{
  const { store, trades } = makeFixture();
  trades.request('s1', 'Ali', 's2', 'Ayşe');
  const trade = trades.respond('s2', 's1', true).trade;
  trades.offerAdd('s1', 'wood', 2, store);
  const snapshot = trades.snapshot(trade);
  check('snapshot tarafları ve teklifleri taşır',
    snapshot.a.name === 'Ali' && snapshot.b.name === 'Ayşe'
    && snapshot.a.offers.length === 1 && snapshot.a.offers[0].itemId === 'wood', snapshot);
  check('onaylar snapshotta görünür', snapshot.a.accepted === false && snapshot.b.accepted === false);
  void store;
}

// GameData kullanılıyor mu (lint koruması): eşya tanımları TradeStore'da lazım.
check('GameData eşya doğrulaması aktif', GameData.isDefinedItem('wood') && !GameData.isDefinedItem('nope'));

console.log(failed ? `\nTakas testi BAŞARISIZ (${failed})` : '\nTakas testi geçti');
process.exit(failed ? 1 : 0);
