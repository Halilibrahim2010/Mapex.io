// Sunucu tarafı envanter deposu: oyuncuların envanteri + yerdeki eşyalar.
// Kalıcı depolama yok; sunucu yeniden başlayınca sıfırlanır (bellek içi state).
const GameData = require('./GameData');
const CraftingData = require('./CraftingData');
const StatsTracker = require('./StatsTracker').StatsTracker;
const MAX_DROPS = 200;

class InventoryStore {
  constructor(gameWorld) {
    this.gameWorld = gameWorld;
    this.byTracker = new Map();
    this.stats = new StatsTracker();
    this.dropSeq = 0;
  }

  of(trackerId) {
    if (!trackerId) return null;
    let inv = this.byTracker.get(trackerId);
    if (!inv) {
      inv = GameData.emptyInventory();
      this.byTracker.set(trackerId, inv);
    }
    return inv;
  }

  // Kayitli oyuncunun veritabanindaki esyalarini (yalnizca bu oturumda henuz
  // envanteri yoksa) bellekteki envantere geri yukler.
  loadItems(trackerId, items) {
    if (!trackerId || this.byTracker.has(trackerId)) return false;
    const inv = this.of(trackerId);
    let loaded = false;
    for (const item of items || []) {
      if (!item || !GameData.isDefinedItem(item.itemId)) continue;
      const count = Math.max(1, Math.floor(Number(item.count) || 1));
      const result = GameData.addToInventory(inv, item.itemId, count);
      if (result.added > 0) loaded = true;
    }
    return loaded;
  }

  snapshot(trackerId) {
    const inv = this.of(trackerId);
    return {
      slots: inv ? inv.slots : [],
      stats: this.stats.get(trackerId),
      drops: this.gameWorld.drops
    };
  }

  // Kaynak toplama: sunucu envanteri ve istatistikleri günceller.
  // Hangi kaynağın hangi sayacı artırdığı JSON'daki "stats" alanından gelir.
  pick(socketId, itemId) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isKnownItem(itemId)) return null;
    const result = GameData.addToInventory(this.of(trackerId), itemId, 1);
    if (result.added > 0) this._creditResource(trackerId, itemId, result.added);
    return { snapshot: this.snapshot(trackerId), added: result.added };
  }

  // Komutla eşya verme: hedefin envanterine ekler ve güncel snapshot döndürür.
  give(socketId, itemId, count = 1) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isDefinedItem(itemId)) return null;
    const requested = Math.max(1, Math.floor(Number(count) || 1));
    const result = GameData.addToInventory(this.of(trackerId), itemId, requested);
    if (result.added > 0) {
      this._creditResource(trackerId, itemId, result.added);
    }
    return { added: result.added, requested, snapshot: this.snapshot(trackerId) };
  }

  // Toplanan kaynağa bağlı sayaçları artırır (tanım yoksa hiçbir şey yapmaz).
  _creditResource(trackerId, itemId, amount) {
    for (const stat of GameData.statsForResource(itemId)) {
      this.stats.applyDelta(trackerId, stat.id, amount);
    }
  }

  // Kırılan nesneye bağlı sayaçları artırır: kesilen ağaç ve kesilen kütük
  // aynı eşyayı (odun) verse de ayrı sayaçlarda sayılır (JSON'daki "source").
  _creditSource(trackerId, kind, amount = 1) {
    for (const stat of GameData.statsForSource(kind)) {
      this.stats.applyDelta(trackerId, stat.id, amount);
    }
  }

  // Kesme tamamlandı: nesne dünyadan düşer ve tanımındaki "drop" eşyası
  // (count..countMax arası rastgele adet) yere serilir. Rastgelelik sunucuda
  // üretilir; böylece tüm istemciler aynı düşenleri görür.
  chop(socketId, kind, id, x, y) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const ox = Number(x) || 0;
    const oy = Number(y) || 0;

    const def = GameData.def(kind);
    const drop = def && def.drop;
    const drops = [];
    if (drop) {
      const min = Math.max(1, Math.floor(drop.count || 1));
      const max = Math.max(min, Math.floor(drop.countMax || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) drops.push(this._pushDrop(drop.itemId, ox, oy));
    }
    // Ekstra ganimet (ör. erzak sandığı): "loot" listesi de yere serpilir.
    if (def && Array.isArray(def.loot) && def.loot.length) {
      drops.push(...this.dropLoot(ox, oy, def.loot));
    }

    // Nesne zaten başka istemci tarafından kaldırılmışsa düşenleri yine de ver.
    const removed = this.gameWorld.remove(kind, id);
    if (!removed && drops.length === 0) return null;
    // Sayaç yalnızca gerçekten kırıldığında artar (çift sayım olmaz).
    if (removed) this._creditSource(trackerId, kind, 1);
    return { drops, removed, kind };
  }

  // Düşman ödülü: shared/creatures.json'daki "loot" listesine göre yere eşya serper.
  dropLoot(x, y, lootList) {
    const drops = [];
    for (const loot of lootList || []) {
      if (!loot || !GameData.isDefinedItem(loot.itemId)) continue;
      const min = Math.max(1, Math.floor(Number(loot.count) || 1));
      const max = Math.max(min, Math.floor(Number(loot.countMax) || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) {
        drops.push(this._pushDrop(loot.itemId, x, y));
      }
    }
    return drops;
  }

  // Yere eşya bırakma: envanterden düşer, dünya drop listesine eklenir.
  breakdown(socketId, itemId, n, x, y) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isKnownItem(itemId)) return null;
    const requested = Math.max(0, Math.min(99, Math.floor(Number(n) || 0)));
    if (requested === 0) return this.snapshot(trackerId);
    const result = GameData.removeFromInventory(this.of(trackerId), itemId, requested);
    if (result.removed === 0) return this.snapshot(trackerId);
    const drops = [];
    for (let i = 0; i < result.removed; i++) {
      drops.push(this._pushDrop(itemId, x, y));
    }
    return { snapshot: this.snapshot(trackerId), drops };
  }

  _pushDrop(itemId, x, y) {
    const drop = { id: `d${++this.dropSeq}`, itemId, x: Number(x) || 0, y: Number(y) || 0, at: Date.now() };
    this.gameWorld.drops.push(drop);
    while (this.gameWorld.drops.length > MAX_DROPS) this.gameWorld.drops.shift();
    return drop;
  }

  // Ölüm: envanterdeki her yığının yarısı yere düşer, kalan yarısı kaybolur.
  // Tek adetli (tek sayı) yığınlarda artan 1 eşya %50 düşer, %50 yok olur.
  dropOnDeath(socketId, x, y) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const inv = this.of(trackerId);
    const drops = [];
    const px = Number(x) || 0;
    const py = Number(y) || 0;
    for (let i = 0; i < inv.slots.length; i++) {
      const slot = inv.slots[i];
      if (!slot || !slot.itemId || slot.count <= 0) continue;
      const count = Math.floor(slot.count);
      let dropCount = Math.floor(count / 2);
      if (count % 2 === 1 && Math.random() < 0.5) dropCount += 1;
      inv.slots[i] = null;
      for (let n = 0; n < dropCount; n++) {
        drops.push(this._pushDrop(slot.itemId, px, py));
      }
    }
    return { drops, snapshot: this.snapshot(trackerId) };
  }

  // Tüketilebilir eşya (ör. çilek): envanterden 1 adet düşer, tanımdaki
  // "consume" bloğundaki can/enerji kazancı çağıran tarafından uygulanır.
  consume(socketId, itemId) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isDefinedItem(itemId)) return null;
    const def = GameData.def(itemId);
    if (!def || !def.consume) return null;
    const inv = this.of(trackerId);
    const result = GameData.removeFromInventory(inv, itemId, 1);
    if (result.removed < 1) return null;
    return { itemId, consume: def.consume, snapshot: this.snapshot(trackerId) };
  }

  // Balık tutma: olta envanterde olmalı; gameplay.json fishing havuzundan ağırlıklı
  // rastgele bir av seçilip envantere eklenir.
  fish(socketId, defs) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const inv = this.of(trackerId);
    const cfg = defs || {};
    const requires = cfg.requiresItem;
    if (requires && !inv.slots.some((slot) => slot && slot.itemId === requires && slot.count > 0)) {
      return null;
    }
    const pool = (cfg.pool || []).filter((entry) =>
      entry && entry.itemId && GameData.isDefinedItem(entry.itemId) && Number(entry.weight) > 0);
    const total = pool.reduce((sum, entry) => sum + Number(entry.weight), 0);
    if (!pool.length || total <= 0) return null;
    let roll = Math.random() * total;
    let chosen = pool[pool.length - 1];
    for (const entry of pool) {
      roll -= Number(entry.weight);
      if (roll < 0) { chosen = entry; break; }
    }
    const count = Math.max(1, Math.floor(Number(chosen.count) || 1));
    const added = GameData.addToInventory(inv, chosen.itemId, count);
    if (added.added <= 0) return null;
    return { itemId: chosen.itemId, count: added.added, snapshot: this.snapshot(trackerId) };
  }

  // Envanterden belirtilen adette eşya çıkarır (dükkana satış vb.).
  // Yığınlar sırayla eksiltilir; yetersizse hiçbir şey değiştirilmez.
  removeItem(socketId, itemId, count = 1) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isDefinedItem(itemId)) return null;
    const inv = this.of(trackerId);
    if (!inv) return null;
    const want = Math.max(1, Math.floor(Number(count) || 1));
    let have = 0;
    for (const slot of inv.slots) {
      if (slot && slot.itemId === itemId && slot.count > 0) have += slot.count;
    }
    if (have < want) return null;
    let remaining = want;
    for (let i = 0; i < inv.slots.length && remaining > 0; i++) {
      const slot = inv.slots[i];
      if (!slot || slot.itemId !== itemId || slot.count <= 0) continue;
      const take = Math.min(remaining, slot.count);
      slot.count -= take;
      remaining -= take;
      if (slot.count <= 0) inv.slots[i] = null;
    }
    return { removed: want, snapshot: this.snapshot(trackerId) };
  }

  // Envanteri sıralar: türe, sonra tanım adına göre; boşluklar sona.
  sortInventory(socketId) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const inv = this.of(trackerId);
    const rankOf = (slot) => {
      const def = GameData.def(slot.itemId) || {};
      const kindOrder = { resource: 0, harvestable: 1, obstacle: 2, decor: 3 };
      const kindRank = Object.prototype.hasOwnProperty.call(kindOrder, def.kind) ? kindOrder[def.kind] : 4;
      return { kindRank, name: String(def.name || slot.itemId || '') };
    };
    const filled = inv.slots.filter((slot) => slot && slot.itemId && slot.count > 0);
    filled.sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      if (ra.kindRank !== rb.kindRank) return ra.kindRank - rb.kindRank;
      const byName = ra.name.localeCompare(rb.name, 'tr');
      if (byName !== 0) return byName;
      return (b.count || 0) - (a.count || 0);
    });
    inv.slots = inv.slots.map((_, index) => filled[index] || null);
    return this.snapshot(trackerId);
  }

  // Sandık benzeri depolama: envanterdeki bir yığını sandığa taşır.
  chestStore(socketId, chest, slotIndex) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !chest || !Array.isArray(chest.items)) return null;
    const index = Math.floor(Number(slotIndex));
    const inv = this.of(trackerId);
    if (!Number.isInteger(index) || index < 0 || index >= inv.slots.length) return null;
    const slot = inv.slots[index];
    if (!slot || !slot.itemId || slot.count <= 0) return null;
    const result = GameData.addToInventory({ slots: chest.items }, slot.itemId, slot.count);
    if (result.added <= 0) return null;
    const remaining = slot.count - result.added;
    if (remaining > 0) slot.count = remaining;
    else inv.slots[index] = null;
    return { slots: chest.items, snapshot: this.snapshot(trackerId) };
  }

  // Sandıktaki bir yığını envantere geri alır.
  chestTake(socketId, chest, slotIndex) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !chest || !Array.isArray(chest.items)) return null;
    const index = Math.floor(Number(slotIndex));
    if (!Number.isInteger(index) || index < 0 || index >= chest.items.length) return null;
    const slot = chest.items[index];
    if (!slot || !slot.itemId || slot.count <= 0) return null;
    const inv = this.of(trackerId);
    const result = GameData.addToInventory(inv, slot.itemId, slot.count);
    if (result.added <= 0) return null;
    const remaining = slot.count - result.added;
    if (remaining > 0) slot.count = remaining;
    else chest.items[index] = null;
    return { slots: chest.items, snapshot: this.snapshot(trackerId) };
  }

  // Yere nesne koyma (ör. kamp ateşi): envanterden 1 adet düşer, dünyaya eklenir.
  placeItem(socketId, itemId, x, y) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !GameData.isDefinedItem(itemId)) return null;
    const def = GameData.def(itemId);
    if (!def || !def.placeable) return null;
    if (!this.gameWorld || typeof this.gameWorld.addPlaced !== 'function') return null;
    const inv = this.of(trackerId);
    const result = GameData.removeFromInventory(inv, itemId, 1);
    if (result.removed < 1) return null;
    const placed = this.gameWorld.addPlaced(itemId, x, y);
    return { placed, snapshot: this.snapshot(trackerId) };
  }

  // Yere konan nesneyi geri al: dünyadan silinir, envantere döner.
  removePlaced(socketId, id) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !this.gameWorld || typeof this.gameWorld.removePlaced !== 'function') return null;
    const index = this.gameWorld.placed.findIndex((item) => item.id === id);
    if (index === -1) return null;
    const placed = this.gameWorld.placed[index];
    const inv = this.of(trackerId);
    const addResult = GameData.addToInventory(inv, placed.itemId, 1);
    if (addResult.added < 1) return { full: true, snapshot: this.snapshot(trackerId) };
    this.gameWorld.placed.splice(index, 1);
    return { placed, snapshot: this.snapshot(trackerId) };
  }

  restoreDropSeq(seq) {
    const value = Math.max(0, Math.floor(Number(seq) || 0));
    if (value > this.dropSeq) this.dropSeq = value;
  }

  resetDrops() {
    this.dropSeq = 0;
  }

  // Yerdeki aynı türden eşyaları ATOMİK olarak toplar: hepsi envantere
  // sığmıyorsa hiçbiri alınmaz (envanter ve yerdeki eşyalar değişmez).
  // Başarıda { snapshot, removedIds, itemId, count } döner.
  takeDrops(socketId, dropIds) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !Array.isArray(dropIds)) return null;
    const uniqueIds = [];
    const seen = new Set();
    for (const id of dropIds) {
      if (typeof id !== 'string' || seen.has(id)) continue;
      seen.add(id);
      uniqueIds.push(id);
    }
    if (!uniqueIds.length) return null;
    const drops = this.gameWorld.drops || [];
    const found = [];
    for (const id of uniqueIds) {
      const drop = drops.find((d) => d && d.id === id);
      if (drop) found.push(drop);
    }
    if (!found.length) return null;
    const itemId = found[0].itemId;
    const matching = found.filter((d) => d.itemId === itemId);
    if (!matching.length) return null;
    const total = matching.length;
    const inv = this.of(trackerId);
    const previewSlots = inv.slots.map((slot) => (slot ? { ...slot } : null));
    const added = GameData.addToInventory({ slots: previewSlots }, itemId, total);
    if (added.added < total) {
      // Envanter dolu: hiçbir şey değişmez, hiçbir eşya kaldırılmış sayılmaz.
      return {
        snapshot: this.snapshot(trackerId),
        removedIds: [],
        itemId,
        count: 0,
        full: true
      };
    }
    inv.slots = previewSlots;
    const removeSet = new Set(matching.map((d) => d.id));
    const removedIds = matching.map((d) => d.id);
    for (let i = this.gameWorld.drops.length - 1; i >= 0; i--) {
      if (removeSet.has(this.gameWorld.drops[i].id)) this.gameWorld.drops.splice(i, 1);
    }
    this._creditResource(trackerId, itemId, total);
    return {
      snapshot: this.snapshot(trackerId),
      removedIds,
      itemId,
      count: total,
      full: false
    };
  }

  // Geriye uyumlu tek çağrı: varsayılan olarak aynı türden tüm yerdeki
  // eşyaları toplar; options.ids veya options.range ile sınırlanabilir.
  takeDrop(socketId, dropId, options = {}) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    if (typeof dropId !== 'string') return null;
    const drops = this.gameWorld.drops || [];
    const target = drops.find((d) => d && d.id === dropId);
    if (!target) return null;
    let ids;
    if (Array.isArray(options)) {
      ids = options;
    } else if (options && Array.isArray(options.ids)) {
      ids = options.ids;
    } else {
      const hasRange = options && Number.isFinite(Number(options.range)) && Number(options.range) > 0;
      const range = hasRange ? Number(options.range) : Infinity;
      ids = drops
        .filter((d) => d && d.itemId === target.itemId && (
          d.id === dropId || range === Infinity ||
          Math.hypot((Number(d.x) || 0) - (Number(target.x) || 0),
            (Number(d.y) || 0) - (Number(target.y) || 0)) <= range
        ))
        .map((d) => d.id);
    }
    const result = this.takeDrops(socketId, ids);
    if (!result) return null;
    const snapshot = result.snapshot;
    snapshot.removedIds = result.removedIds;
    snapshot.collectedItemId = result.itemId;
    snapshot.collectedCount = result.count;
    snapshot.full = Boolean(result.full);
    return snapshot;
  }

  // Üretim: istemci tarif kimliği + slot içeriğini gönderir, sunucu doğrular.
  // Tarif eşleşmezse, girdi yetersizse veya çıktı sığmazsa üretim yapılmaz.
  craft(socketId, recipeId, slots) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || typeof recipeId !== 'string') return null;
    const recipe = CraftingData.getRecipe(recipeId);
    if (!recipe) return null;
    // İstemcinin gönderdiği slotlar tarifle birebir eşleşmeli (sıra + adet).
    const norm = (slots || []).map((slot) =>
      slot && slot.itemId ? { itemId: slot.itemId, count: Math.floor(slot.count) || 0 } : null
    );
    while (norm.length < 4) norm.push(null);
    let matched = true;
    for (let i = 0; i < 4; i++) {
      const want = recipe.inputs[i] || null;
      const got = norm[i];
      if (!want && !got) continue;
      if (!want || !got) { matched = false; break; }
      if (want.itemId !== got.itemId || got.count < want.count) { matched = false; break; }
    }
    if (!matched) return null;
    const inv = this.of(trackerId);
    // Girdiler gerçekten envanterde mi? (istemci yalan söylüyor olabilir)
    for (const input of recipe.inputs) {
      let total = 0;
      for (const slot of inv.slots) {
        if (slot && slot.itemId === input.itemId) total += slot.count;
      }
      if (total < input.count) return null;
    }
    // Önce girdileri düş, sonra çıktıyı ekle (çıktı sığmazsa girdiler iade).
    const removed = [];
    for (const input of recipe.inputs) {
      const result = GameData.removeFromInventory(inv, input.itemId, input.count);
      removed.push({ itemId: input.itemId, count: result.removed });
      if (result.removed < input.count) {
        for (const back of removed) {
          if (back.count > 0) GameData.addToInventory(inv, back.itemId, back.count);
        }
        return null;
      }
    }
    // Uretilen esya objectDefs'te tanimli (tarif dogrulamada bakildi).
    const outResult = GameData.addToInventory(inv, recipe.output.itemId, recipe.output.count);
    if (outResult.added < recipe.output.count) {
      // Çıktı tam sığmadı: ekleneni geri al, girdileri iade et.
      if (outResult.added > 0) GameData.removeFromInventory(inv, recipe.output.itemId, outResult.added);
      for (const back of removed) {
        if (back.count > 0) GameData.addToInventory(inv, back.itemId, back.count);
      }
      return null;
    }
    return this.snapshot(trackerId);
  }

  disconnect(socketId) {
    this.stats.disconnect(socketId);
  }
}

module.exports = { InventoryStore };