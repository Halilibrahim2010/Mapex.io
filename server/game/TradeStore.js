// Güvenli oyuncu-arası takas: teklifler sunucuda rehin alınır (escrow),
// iki taraf da onaylayana kadar hiçbir eşya el değiştirmez. Teklif değişince
// onaylar sıfırlanır; iptal/ölüm/bağlantı kopması/uzaklaşma durumunda rehin
// eşyalar sahibine iade edilir. Her taraf birden fazla eşya satırı önerebilir.
const GameData = require('./GameData');

const MAX_TRADE_DISTANCE = 260;
const REQUEST_TTL_MS = 20000;
const MAX_OFFER_LINES = 8;

function trackerIdOf(invStore, playerId) {
  return invStore && invStore.stats ? invStore.stats.idOf(playerId) : null;
}

function inventoryOf(invStore, playerId) {
  const trackerId = trackerIdOf(invStore, playerId);
  return trackerId ? invStore.of(trackerId) : null;
}

// Envanterden tam olarak `count` adet eşyayı (dayanıklılık meta verisiyle)
// çıkarır. Yetersizse hiçbir şey değiştirmez ve null döner.
function escrowFromInventory(invStore, playerId, itemId, count) {
  const inv = inventoryOf(invStore, playerId);
  if (!inv || !GameData.isDefinedItem(itemId)) return null;
  const want = Math.max(1, Math.floor(Number(count) || 1));
  const stacks = [];
  for (const slot of inv.slots) {
    if (!slot || slot.itemId !== itemId || !(slot.count > 0)) continue;
    stacks.push(slot);
  }
  const total = stacks.reduce((sum, slot) => sum + slot.count, 0);
  if (total < want) return null;
  let remaining = want;
  let durability;
  for (const slot of stacks) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, slot.count);
    if (durability === undefined && slot.durability !== undefined) durability = Number(slot.durability) || 0;
    slot.count -= take;
    remaining -= take;
    if (slot.count <= 0) {
      const index = inv.slots.indexOf(slot);
      if (index >= 0) inv.slots[index] = null;
    }
  }
  const offer = { itemId, count: want };
  if (durability !== undefined) offer.durability = durability;
  return offer;
}

function returnOfferToInventory(invStore, playerId, offer) {
  if (!offer || !offer.itemId || !(Number(offer.count) > 0)) return true;
  const inv = inventoryOf(invStore, playerId);
  if (!inv) return false;
  const result = GameData.addStackToInventory(inv, offer);
  return result.added >= offer.count;
}

function returnAllOffers(invStore, playerId, offers) {
  for (const offer of offers || []) returnOfferToInventory(invStore, playerId, offer);
}

class TradeStore {
  constructor(options = {}) {
    this.maxDistance = Math.max(40, Number(options.maxDistance) || MAX_TRADE_DISTANCE);
    this.requestTtlMs = Math.max(1000, Number(options.requestTtlMs) || REQUEST_TTL_MS);
    this.trades = new Map(); // id -> trade
    this.byPlayer = new Map(); // playerId -> tradeId
    this.requests = new Map(); // `${from}->${to}` -> { fromId, toId, fromName, toName, at }
    this.seq = 0;
  }

  _other(trade, playerId) {
    if (!trade) return null;
    return trade.a.id === playerId ? trade.b : (trade.b.id === playerId ? trade.a : null);
  }

  _side(trade, playerId) {
    if (!trade) return null;
    return trade.a.id === playerId ? trade.a : (trade.b.id === playerId ? trade.b : null);
  }

  snapshot(trade) {
    if (!trade) return null;
    const side = (entry) => ({
      id: entry.id,
      name: entry.name,
      offers: (entry.offers || []).map((offer) => ({ ...offer })),
      accepted: entry.accepted
    });
    return { id: trade.id, a: side(trade.a), b: side(trade.b) };
  }

  tradeOf(playerId) {
    const id = this.byPlayer.get(playerId);
    return id ? this.trades.get(id) || null : null;
  }

  request(fromId, fromName, toId, toName, now = Date.now()) {
    if (!fromId || !toId || fromId === toId) return { ok: false, error: 'Geçersiz takas isteği.' };
    if (this.tradeOf(fromId) || this.tradeOf(toId)) {
      return { ok: false, error: 'Taraflardan biri zaten bir takasta.' };
    }
    // Aynı hedefe bekleyen istek varsa yenilenir.
    this.requests.set(`${fromId}->${toId}`, { fromId, toId, fromName, toName, at: now });
    return { ok: true };
  }

  respond(toId, fromId, accept, now = Date.now()) {
    const key = `${fromId}->${toId}`;
    const req = this.requests.get(key);
    if (!req || now - req.at > this.requestTtlMs) {
      this.requests.delete(key);
      return { ok: false, error: 'Takas isteği bulunamadı veya süresi doldu.' };
    }
    this.requests.delete(key);
    if (!accept) return { ok: true, accepted: false, fromId, toId };
    if (this.tradeOf(fromId) || this.tradeOf(toId)) {
      return { ok: false, error: 'Taraflardan biri zaten bir takasta.' };
    }
    const trade = {
      id: `trade-${++this.seq}`,
      a: { id: fromId, name: req.fromName || 'Oyuncu', offers: [], accepted: false },
      b: { id: toId, name: req.toName || 'Oyuncu', offers: [], accepted: false },
      createdAt: now
    };
    this.trades.set(trade.id, trade);
    this.byPlayer.set(fromId, trade.id);
    this.byPlayer.set(toId, trade.id);
    return { ok: true, accepted: true, trade };
  }

  // Teklif satırı ekler (veya aynı eşya+dayanıklılık satırını büyütür).
  // Eşya envanterden rehin alınır; iki tarafın onayı da sıfırlanır.
  offerAdd(playerId, itemId, count, invStore) {
    const trade = this.tradeOf(playerId);
    if (!trade) return { ok: false, error: 'Aktif bir takas yok.' };
    const side = this._side(trade, playerId);
    if (!GameData.isDefinedItem(itemId)) return { ok: false, error: 'Geçersiz eşya.' };
    if ((side.offers || []).length >= MAX_OFFER_LINES && !side.offers.some((o) => o.itemId === itemId)) {
      return { ok: false, error: 'Teklif listesi dolu.' };
    }
    const inv = inventoryOf(invStore, playerId);
    if (!inv) return { ok: false, error: 'Envanter bulunamadı.' };
    const owned = inv.slots.reduce((sum, slot) => (slot && slot.itemId === itemId ? sum + slot.count : sum), 0);
    if (owned <= 0) return { ok: false, error: 'Envanterde bu eşyadan yok.' };
    const already = side.offers.reduce((sum, o) => (o.itemId === itemId ? sum + o.count : sum), 0);
    const requestCount = Math.max(1, Math.min(owned, Math.floor(Number(count) || 1)));
    if (already + requestCount > owned) {
      return { ok: false, error: 'Bu eşyadan en fazla envanterindeki kadar önerebilirsin.' };
    }
    const offer = escrowFromInventory(invStore, playerId, itemId, requestCount);
    if (!offer) return { ok: false, error: 'Eşya rehin alınamadı.' };
    const existing = side.offers.find((o) => o.itemId === itemId
      && (Number(o.durability) || 0) === (Number(offer.durability) || 0));
    if (existing) existing.count += offer.count;
    else side.offers.push(offer);
    trade.a.accepted = false;
    trade.b.accepted = false;
    return {
      ok: true,
      offer: { ...offer },
      snapshot: invStore.snapshot(trackerIdOf(invStore, playerId))
    };
  }

  // Teklif satırını (veya bir bölümünü) sahibine iade eder.
  offerRemove(playerId, index, count, invStore) {
    const trade = this.tradeOf(playerId);
    if (!trade) return { ok: false, error: 'Aktif bir takas yok.' };
    const side = this._side(trade, playerId);
    const line = side.offers[Math.floor(Number(index))];
    if (!line) return { ok: false, error: 'Teklif satırı bulunamadı.' };
    const take = Math.max(1, Math.min(line.count, Math.floor(Number(count) || line.count)));
    const part = { itemId: line.itemId, count: take };
    if (line.durability !== undefined) part.durability = line.durability;
    if (!returnOfferToInventory(invStore, playerId, part)) {
      return { ok: false, error: 'Envanter dolu; eşya geri alınamadı.' };
    }
    line.count -= take;
    if (line.count <= 0) side.offers.splice(Math.floor(Number(index)), 1);
    trade.a.accepted = false;
    trade.b.accepted = false;
    return { ok: true, snapshot: invStore.snapshot(trackerIdOf(invStore, playerId)) };
  }

  // Bütün teklifi geri çeker.
  clearOffers(playerId, invStore) {
    const trade = this.tradeOf(playerId);
    if (!trade) return { ok: false, error: 'Aktif bir takas yok.' };
    const side = this._side(trade, playerId);
    if (side.offers.length) {
      const inv = inventoryOf(invStore, playerId);
      if (!inv) return { ok: false, error: 'Envanter bulunamadı.' };
      // Hepsinin sığıp sığmadığını simüle et: satırlar tek tek döner.
      const returns = side.offers.splice(0, side.offers.length);
      for (const offer of returns) {
        if (!returnOfferToInventory(invStore, playerId, offer)) {
          // Sığmadı: döneni geri rehin al, kalanı da eski halinde kalsın.
          returnOfferToInventory(invStore, playerId, offer);
          side.offers.push(...returns);
          trade.a.accepted = false;
          trade.b.accepted = false;
          return { ok: false, error: 'Envanter dolu; teklif geri alınamadı.' };
        }
      }
      trade.a.accepted = false;
      trade.b.accepted = false;
      return { ok: true, snapshot: invStore.snapshot(trackerIdOf(invStore, playerId)) };
    }
    return { ok: true };
  }

  setAccepted(playerId, accept, invStore) {
    const trade = this.tradeOf(playerId);
    if (!trade) return { ok: false, error: 'Aktif bir takas yok.' };
    const side = this._side(trade, playerId);
    if (accept) {
      if (!(side.offers || []).length) return { ok: false, error: 'Önce teklifine bir eşya koy.' };
      const other = this._other(trade, playerId);
      if (!(other.offers || []).length) return { ok: false, error: 'Karşı taraf henüz teklif koymadı.' };
    }
    side.accepted = Boolean(accept);
    if (!trade.a.accepted || !trade.b.accepted) {
      return { ok: true, completed: false, trade };
    }
    // İki taraf da onayladı: takas kapatılıp atomik olarak uygulanır.
    this.trades.delete(trade.id);
    this.byPlayer.delete(trade.a.id);
    this.byPlayer.delete(trade.b.id);
    const wasA = trade.a.accepted;
    const wasB = trade.b.accepted;
    trade.a.accepted = false;
    trade.b.accepted = false;
    void wasA;
    void wasB;
    const completed = this._swap(trade, invStore);
    if (!completed.ok) {
      return { ok: false, error: completed.error || 'Takas tamamlanamadı.' };
    }
    return {
      ok: true,
      completed: true,
      trade,
      snapshots: {
        a: invStore.snapshot(trackerIdOf(invStore, trade.a.id)),
        b: invStore.snapshot(trackerIdOf(invStore, trade.b.id))
      }
    };
  }

  // İki yönlü ekleme; biri sığmazsa eklenenler geri alınır, rehinler iade
  // edilir ve hiçbir eşya el değiştirmemiş olur.
  _swap(trade, invStore) {
    const invA = inventoryOf(invStore, trade.a.id);
    const invB = inventoryOf(invStore, trade.b.id);
    if (!invA || !invB) return { ok: false, error: 'Envanter bulunamadı.' };
    const addedToB = [];
    for (const offer of trade.a.offers) {
      const result = GameData.addStackToInventory(invB, offer);
      addedToB.push({ offer, added: result.added });
      if (result.added < offer.count) {
        for (const entry of addedToB) {
          if (entry.added > 0) GameData.removeFromInventory(invB, entry.offer.itemId, entry.added);
        }
        returnAllOffers(invStore, trade.a.id, trade.a.offers);
        returnAllOffers(invStore, trade.b.id, trade.b.offers);
        return { ok: false, error: 'Karşı tarafın envanteri dolu; takas iptal edildi.' };
      }
    }
    const addedToA = [];
    for (const offer of trade.b.offers) {
      const result = GameData.addStackToInventory(invA, offer);
      addedToA.push({ offer, added: result.added });
      if (result.added < offer.count) {
        for (const entry of addedToA) {
          if (entry.added > 0) GameData.removeFromInventory(invA, entry.offer.itemId, entry.added);
        }
        for (const entry of addedToB) {
          if (entry.added > 0) GameData.removeFromInventory(invB, entry.offer.itemId, entry.added);
        }
        returnAllOffers(invStore, trade.a.id, trade.a.offers);
        returnAllOffers(invStore, trade.b.id, trade.b.offers);
        return { ok: false, error: 'Envanterin dolu; takas iptal edildi.' };
      }
    }
    return { ok: true };
  }

  // Takası iptal eder, iki tarafın rehinlerini sahiplerine iade eder.
  cancel(playerId, invStore, reason = 'cancelled') {
    const trade = this.tradeOf(playerId);
    if (!trade) return null;
    this.trades.delete(trade.id);
    this.byPlayer.delete(trade.a.id);
    this.byPlayer.delete(trade.b.id);
    returnAllOffers(invStore, trade.a.id, trade.a.offers);
    returnAllOffers(invStore, trade.b.id, trade.b.offers);
    const result = {
      trade,
      reason,
      snapshots: {
        a: invStore.snapshot(trackerIdOf(invStore, trade.a.id)),
        b: invStore.snapshot(trackerIdOf(invStore, trade.b.id))
      }
    };
    trade.a.offers = [];
    trade.b.offers = [];
    return result;
  }
}

module.exports = { TradeStore, MAX_TRADE_DISTANCE, REQUEST_TTL_MS };
