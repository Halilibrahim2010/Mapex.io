// Sunucu tarafı envanter deposu: oyuncuların envanteri + yerdeki eşyalar.
// Kalıcı depolama yok; sunucu yeniden başlayınca sıfırlanır (bellek içi state).
const GameData = require('./GameData');
const CraftingData = require('./CraftingData');
const StatsTracker = require('./StatsTracker').StatsTracker;
const Rules = require('../../shared/worldRules.js');
const MAX_DROPS = Math.max(1, Math.floor(Number(Rules.MAX_DROPS) || 200));

class InventoryStore {
  constructor(gameWorld) {
    this.gameWorld = gameWorld;
    this.byTracker = new Map();
    this.stats = new StatsTracker();
    this.dropSeq = 0;
    // Sürükleme kipi (Minecraft benzeri): imleçte taşınan yığın istemcide
    // değil sunucuda tutulur. Böylece taşıma/bölme/takas işlemleri sunucu
    // yetkili olur ve eşya kopyalama imkânı kalmaz.
    this.cursors = new Map();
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
      const stack = { itemId: item.itemId, count };
      if (item.durability !== undefined && item.durability !== null) {
        stack.durability = Math.max(0, Number(item.durability) || 0);
      }
      const result = GameData.addStackToInventory(inv, stack);
      if (result.added > 0) loaded = true;
    }
    return loaded;
  }

  snapshot(trackerId) {
    const inv = this.of(trackerId);
    const cursor = this.cursors.get(trackerId);
    return {
      slots: inv ? inv.slots : [],
      stats: this.stats.get(trackerId),
      drops: this.gameWorld.drops,
      cursor: cursor ? { ...cursor } : null
    };
  }

  _stackLimit(itemId) {
    return GameData.stackLimit(itemId) || (GameData.data && Number(GameData.data.inventoryMaxStack)) || 99;
  }

  // Envanterden tüm yığını (ya da sağ tıkla yarısını) imlece alır.
  lift(socketId, slotIndex, half = false) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    if (this.cursors.has(trackerId)) return null;
    const inv = this.of(trackerId);
    const index = Math.floor(Number(slotIndex));
    if (!Number.isInteger(index) || index < 0 || index >= inv.slots.length) return null;
    const slot = inv.slots[index];
    if (!slot || !slot.itemId || slot.count <= 0) return null;
    const total = Math.max(1, Math.floor(slot.count));
    const itemId = slot.itemId;
    const take = half ? Math.max(1, Math.ceil(total / 2)) : total;
    const remaining = total - take;
    const cursor = { itemId, count: take };
    if (slot.durability !== undefined) cursor.durability = Number(slot.durability) || 0;
    if (remaining > 0) slot.count = remaining;
    else inv.slots[index] = null;
    this.cursors.set(trackerId, cursor);
    return this.snapshot(trackerId);
  }

  // İmleçteki yığını hedef slota bırakır. one=true ise tek adet (sağ tık),
  // aksi halde tüm yığın: aynı türle birleşir, boş slota geçer, farklı
  // dolu slotla takas edilir.
  placeCursor(socketId, slotIndex, one = false) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const cursor = this.cursors.get(trackerId);
    if (!cursor || !cursor.itemId || cursor.count <= 0) return null;
    const inv = this.of(trackerId);
    const index = Math.floor(Number(slotIndex));
    if (!Number.isInteger(index) || index < 0 || index >= inv.slots.length) return null;
    const target = inv.slots[index];
    const limit = this._stackLimit(cursor.itemId);
    if (one) {
      if (target && target.itemId !== cursor.itemId) return null;
      if (target && target.count >= limit) return null;
      if (target) target.count += 1;
      else inv.slots[index] = { itemId: cursor.itemId, count: 1 };
      cursor.count -= 1;
      if (cursor.count <= 0) this.cursors.delete(trackerId);
      return this.snapshot(trackerId);
    }
    if (!target) {
      const entry = { itemId: cursor.itemId, count: cursor.count };
      if (cursor.durability !== undefined) entry.durability = cursor.durability;
      inv.slots[index] = entry;
      this.cursors.delete(trackerId);
    } else if (target.itemId === cursor.itemId && cursor.durability === undefined) {
      const space = Math.max(0, limit - target.count);
      if (space <= 0) return null;
      const moved = Math.min(space, cursor.count);
      target.count += moved;
      cursor.count -= moved;
      if (cursor.count <= 0) this.cursors.delete(trackerId);
    } else {
      // Farklı türle (veya dayanıklılığı farklı aletle) takas: hedef imlece geçer.
      const previous = { itemId: target.itemId, count: target.count };
      if (target.durability !== undefined) previous.durability = target.durability;
      const entry = { itemId: cursor.itemId, count: cursor.count };
      if (cursor.durability !== undefined) entry.durability = cursor.durability;
      inv.slots[index] = entry;
      this.cursors.set(trackerId, previous);
    }
    return this.snapshot(trackerId);
  }

  // İmleçteki yığını envantere geri koyar (iptal / panel kapanışı).
  cancelCursor(socketId) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const cursor = this.cursors.get(trackerId);
    if (!cursor || !cursor.itemId || cursor.count <= 0) return null;
    const inv = this.of(trackerId);
    const added = GameData.addStackToInventory(inv, cursor);
    const remaining = cursor.count - added.added;
    if (remaining > 0) cursor.count = remaining;
    else this.cursors.delete(trackerId);
    return this.snapshot(trackerId);
  }

  // Panel dışına bırakma: imleçteki tüm yığın yere düşer.
  dropCursor(socketId, x, y) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const cursor = this.cursors.get(trackerId);
    if (!cursor || !cursor.itemId || cursor.count <= 0) return null;
    this.cursors.delete(trackerId);
    const drops = [];
    for (let i = 0; i < cursor.count; i++) {
      drops.push(this._pushDrop(cursor.itemId, x, y, cursor.durability));
    }
    return { drops, snapshot: this.snapshot(trackerId) };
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
    if (!trackerId || typeof kind !== 'string' || typeof id !== 'string') return null;
    const ox = Number(x) || 0;
    const oy = Number(y) || 0;

    // Yalnızca gerçekten kesilebilir (harvest tanımlı) dünya nesneleri
    // ödül üretir. İstemcinin uydurduğu "kind" veya zaten kaldırılmış bir
    // nesne için drop üretilmez (eski çoğaltma açığı).
    const def = GameData.def(kind);
    if (!def || !def.harvest) return null;
    const removed = this.gameWorld.remove(kind, id);
    if (!removed) return null;

    const drops = [];
    const drop = def.drop;
    if (drop) {
      const min = Math.max(1, Math.floor(drop.count || 1));
      const max = Math.max(min, Math.floor(drop.countMax || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) drops.push(this._pushDrop(drop.itemId, ox, oy));
    }
    // Ekstra ganimet (ör. erzak sandığı): "loot" listesi de yere serpilir.
    if (Array.isArray(def.loot) && def.loot.length) {
      drops.push(...this.dropLoot(ox, oy, def.loot));
    }

    this._creditSource(trackerId, kind, 1);
    return { drops, removed, kind };
  }

  // Düşman ödülü: shared/creatures.json'daki "loot" listesine göre yere eşya serper.
  dropLoot(x, y, lootList) {
    const drops = [];
    for (const loot of lootList || []) {
      if (!loot || !GameData.isDefinedItem(loot.itemId)) continue;
      // Şans alanı (0..1): yoksa her zaman düşer; varsa zar atılır.
      if (loot.chance !== undefined && loot.chance !== null) {
        const chance = Number(loot.chance);
        if (Number.isFinite(chance) && Math.random() > Math.max(0, Math.min(1, chance))) continue;
      }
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
    const inv = this.of(trackerId);
    const dur = GameData.durabilityOf(itemId);
    const drops = [];
    let removed = 0;
    if (dur) {
      // Dayanıklılık taşıyan eşyalar (alet/silah): her birim kendi
      // dayanıklılığıyla yere düşer. Önce en körelmiş olanlar bırakılır.
      for (let pass = 0; pass < requested * 2 && removed < requested; pass++) {
        let pick = -1;
        let pickValue = Infinity;
        for (let i = 0; i < inv.slots.length; i++) {
          const slot = inv.slots[i];
          if (!slot || slot.itemId !== itemId || !(slot.count > 0)) continue;
          const value = slot.durability === undefined ? Number(dur.max) : Number(slot.durability);
          if (value < pickValue) { pickValue = value; pick = i; }
        }
        if (pick < 0) break;
        const slot = inv.slots[pick];
        const value = slot.durability === undefined ? Number(dur.max) : Number(slot.durability);
        drops.push(this._pushDrop(itemId, x, y, value));
        slot.count -= 1;
        removed += 1;
        if (slot.count <= 0) inv.slots[pick] = null;
      }
      if (removed === 0) return { snapshot: this.snapshot(trackerId), drops: [] };
      return { snapshot: this.snapshot(trackerId), drops };
    }
    const result = GameData.removeFromInventory(inv, itemId, requested);
    removed = result.removed;
    if (removed === 0) return { snapshot: this.snapshot(trackerId), drops: [] };
    for (let i = 0; i < removed; i++) {
      drops.push(this._pushDrop(itemId, x, y));
    }
    return { snapshot: this.snapshot(trackerId), drops };
  }

  _pushDrop(itemId, x, y, durability) {
    const drop = { id: `d${++this.dropSeq}`, itemId, x: Number(x) || 0, y: Number(y) || 0, at: Date.now() };
    if (durability !== undefined && durability !== null) {
      drop.durability = Math.max(0, Number(durability) || 0);
    }
    this.gameWorld.drops.push(drop);
    // Sınır aşılınca en eski eşya dünyadan düşer; istemcilerin hayalet eşya
    // göstermemesi için kimliği kaydedilir ve çağıran taraf dropRemoved yayar.
    while (this.gameWorld.drops.length > MAX_DROPS) {
      const evicted = this.gameWorld.drops.shift();
      if (evicted && evicted.id) {
        if (!Array.isArray(this.gameWorld.evictedDropIds)) this.gameWorld.evictedDropIds = [];
        this.gameWorld.evictedDropIds.push(evicted.id);
      }
    }
    return drop;
  }

  // _pushDrop sırasında sınır nedeniyle dünyadan düşen eşya kimliklerini
  // döndürür ve temizler; SocketHandlers bunları dropRemoved olarak yayınlar.
  takeEvictedDropIds() {
    const ids = Array.isArray(this.gameWorld.evictedDropIds)
      ? this.gameWorld.evictedDropIds.splice(0)
      : [];
    return ids;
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
        drops.push(this._pushDrop(slot.itemId, px, py, slot.durability));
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
  fish(socketId, defs, context = {}) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return null;
    const inv = this.of(trackerId);
    const cfg = defs || {};
    const requires = cfg.requiresItem;
    if (requires) {
      const usable = GameData.durabilityOf(requires)
        ? this.hasUsableTool(socketId, requires)
        : inv.slots.some((slot) => slot && slot.itemId === requires && slot.count > 0);
      if (!usable) return null;
    }
    const rareMultiplierBase = Number(context && context.rareMultiplier) > 0
      ? Number(context.rareMultiplier) : 1;
    // Tüy Yem gibi yemler: nadir av şansını çarpar ve başarılı avda tüketilir.
    const lureSlot = this._lureSlot(inv);
    const lureDef = lureSlot ? GameData.def(lureSlot.itemId) : null;
    const lureMultiplier = lureDef && lureDef.lure
      ? Math.max(1, Number(lureDef.lure.rareMultiplier) || 1)
      : 1;
    const rareMultiplier = rareMultiplierBase * lureMultiplier;
    const rareIds = Array.isArray(cfg.rareItems) ? cfg.rareItems : [];
    const pool = (cfg.pool || [])
      .filter((entry) =>
        entry && entry.itemId && GameData.isDefinedItem(entry.itemId) && Number(entry.weight) > 0)
      .map((entry) => {
        const rare = Boolean(entry.rare) || rareIds.includes(entry.itemId);
        return {
          ...entry,
          weight: Number(entry.weight) * (rare ? rareMultiplier : 1)
        };
      });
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
    let lureUsed = null;
    if (lureSlot && lureMultiplier > 1) {
      lureSlot.count -= 1;
      if (lureSlot.count <= 0) inv.slots[inv.slots.indexOf(lureSlot)] = null;
      lureUsed = lureSlot.itemId;
    }
    const result = { itemId: chosen.itemId, count: added.added, snapshot: this.snapshot(trackerId) };
    if (lureUsed) result.lureUsed = lureUsed;
    return result;
  }

  // Nadir av şansı veren yem yuvası (world.json -> "lure"): solda en son bulunur.
  _lureSlot(inv) {
    if (!inv || !Array.isArray(inv.slots)) return null;
    for (const slot of inv.slots) {
      if (!slot || !slot.itemId || !(slot.count > 0)) continue;
      const def = GameData.def(slot.itemId);
      if (def && def.lure && Number(def.lure.rareMultiplier) > 1) return slot;
    }
    return null;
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
    const stack = { itemId: slot.itemId, count: slot.count };
    if (slot.durability !== undefined) stack.durability = Number(slot.durability) || 0;
    const result = GameData.addStackToInventory({ slots: chest.items }, stack);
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
    const stack = { itemId: slot.itemId, count: slot.count };
    if (slot.durability !== undefined) stack.durability = Number(slot.durability) || 0;
    const result = GameData.addStackToInventory(inv, stack);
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
    const placed = this.gameWorld.addPlaced(itemId, x, y, socketId);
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
    const dur = GameData.durabilityOf(itemId);
    let addedTotal = 0;
    if (dur) {
      // Dayanıklı eşyalar birleşmez; her biri kendi dayanıklılığıyla eklenir.
      for (const drop of matching) {
        const stack = { itemId, count: 1, durability: drop.durability === undefined ? Number(dur.max) : Number(drop.durability) };
        const added = GameData.addStackToInventory({ slots: previewSlots }, stack);
        if (added.added < 1) { addedTotal = -1; break; }
        addedTotal += 1;
      }
    } else {
      const added = GameData.addToInventory({ slots: previewSlots }, itemId, total);
      addedTotal = added.added;
    }
    if (addedTotal < total) {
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

  // Elde tutulan aletin kullanılabilir (kırılmamış) olup olmadığı.
  hasUsableTool(socketId, itemId) {
    if (!itemId) return false;
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId) return false;
    const def = GameData.def(itemId);
    const dur = GameData.durabilityOf(itemId);
    if (!def || !dur) return false;
    const inv = this.of(trackerId);
    return inv.slots.some((slot) => slot && slot.itemId === itemId
      && (slot.durability === undefined || Number(slot.durability) > 0));
  }

  // Alet dayanıklılığını (kullanım başına) azaltır; sıfırda eşya envanterde
  // kalır ama "körelmiş" olur, onarılana dek etkisizdir.
  wearTool(socketId, itemId, amount = 1) {
    const trackerId = this.stats.idOf(socketId);
    if (!trackerId || !itemId) return null;
    const dur = GameData.durabilityOf(itemId);
    if (!dur) return null;
    const inv = this.of(trackerId);
    // En yüksek dayanıklılığa sahip kullanılabilir aleti aşındır.
    let target = null;
    for (const slot of inv.slots) {
      if (!slot || slot.itemId !== itemId) continue;
      const value = slot.durability === undefined ? Number(dur.max) : Number(slot.durability);
      if (value <= 0) continue;
      if (!target || value > Number(target.durability === undefined ? dur.max : target.durability)) {
        target = slot;
      }
    }
    if (!target) return { changed: false, broken: false, snapshot: this.snapshot(trackerId) };
    const before = target.durability === undefined ? Number(dur.max) : Number(target.durability);
    const step = Math.max(1, Math.floor(Number(amount) || 1));
    const next = Math.max(0, before - step);
    target.durability = next;
    return {
      changed: next !== before,
      broken: next <= 0 && before > 0,
      durability: next,
      snapshot: this.snapshot(trackerId)
    };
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
    // Onarım tarifi: alet tüketilmez, dayanıklılığı artırılır; yalnızca
    // onarım malzemesi envanterden düşer. Alet zaten sağlamsa reddedilir.
    if (recipe.repair) {
      const toolId = recipe.output.itemId;
      const dur = GameData.durabilityOf(toolId);
      if (!dur) return null;
      const invSlots = inv.slots;
      const target = invSlots.find((slot) => slot && slot.itemId === toolId
        && Number(slot.durability === undefined ? dur.max : slot.durability) < Number(dur.max));
      if (!target) return null;
      const materials = recipe.inputs.filter((input) => input.itemId !== toolId);
      for (const input of materials) {
        let total = 0;
        for (const slot of invSlots) if (slot && slot.itemId === input.itemId) total += slot.count;
        if (total < input.count) return null;
      }
      for (const input of materials) {
        GameData.removeFromInventory(inv, input.itemId, input.count);
      }
      const max = Math.max(1, Number(dur.max) || 1);
      const current = Number(target.durability === undefined ? max : target.durability) || 0;
      const boost = recipe.repairAmount > 0 ? recipe.repairAmount : Math.ceil(max * 0.35);
      target.durability = Math.min(max, current + boost);
      return this.snapshot(trackerId);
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