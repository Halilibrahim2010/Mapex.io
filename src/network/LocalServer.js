// Sunucu yoksa devreye giren yerel (offline) mod. Aynı olay sözleşmesini
// taklit eder: envanter, düşen eşya ve dünya durumu bellekte tutulur.
// Böylece oyun backend olmadan da tek kişilik oynanabilir.
import {
  getObjectDef, getGameData, emptyStats, statsList, getEnemyDefs,
  getAdminSettings, getCombatDefs, getAchievementsDefs, getProgressionDefs,
  getFishingDefs, getShopDefs, getShopSellDefs, getWeatherDefs
} from '../core/ObjectDefs.js';
import { getRecipe } from '../core/Crafting.js';
import {
  pickRespawnPoint, PICKUP_RANGE, PICKUP_TARGET_RANGE, isPointBlocked,
  dayInfoAt, WeatherTimeline, fishingRareMultiplier, ruinAt
} from '../core/SharedRules.js';
import {
  parseCommand,
  helpText,
  usageError,
  clockPartsFromMs,
  formatClock,
  timePeriod,
  tileToWorld,
  worldToTile,
  TELEPORT_BESIDE_OFFSET
} from '../../shared/commands.js';

const ADMIN_DENIED = 'Yönetici olmayanlar için bu komut engellendi.';
const ADMIN_COMMANDS = new Set(['hitbox', 'grid', 'ray', 'ai', 'hp', 'heal', 'invincible', 'give', 'tp', 'spawn']);

export class LocalServer {
  constructor(scene) {
    this.scene = scene;
    // LocalServer da bir "oyuncu kimliği" tasinir: istemci kodu socket.id
    // yerine bu degeri gorebilir (tek kisilikte tek oyuncu = 'local').
    this.id = 'local';
    this.handlers = new Map();
    this.inventory = new Array(getGameData().inventorySlots).fill(null);
    // Sunucu yetkili sürükleme kipi: imleçte taşınan yığın.
    this.cursor = null;
    this.stats = emptyStats();
    this.drops = [];
    this.dropSeq = 0;
    // Oyuncunun yere koyduğu nesneler (ör. kamp ateşi) + şifa zamanlayıcısı.
    this.placed = [];
    this.placedSeq = 0;
    this._campHealTimer = 0;
    this.startedAt = Date.now();
    const weatherDefs = getWeatherDefs() || {};
    this.weatherTimeline = new WeatherTimeline(weatherDefs.cycle || {}, { seed: 7919 });
    this._timeOffsetMs = (10 / 24) * this._dayLength();
    this._lastTimeStateKey = null;
    // Tek kişilik modda sohbet: mesajlar yalnızca bu istemcide tutulur.
    this.chatLog = [];
    this._skipMs = 0;
    this.debugState = { hitbox: false, grid: false, ray: false, ai: false };
    this.localEnemies = [];
    this.localEnemySeq = 0;
    this.localGroupSeq = 0;
    this._welcomed = false;
    this.dead = false;
    this._ruinState = new Map();
    this._ruinGuardianCooldown = new Map();
    this._ruinSiteCache = null;
    this._ruinScanAt = 0;
    this._lastLocalEnemyBroadcastAt = 0;
    // Başarımlar (offline): sunucudaki AchievementSystem'in hafif karşılığı.
    this.achievements = new Set();
    this.killsByName = {};
    this.treesChopped = 0;
    this.craftsMade = 0;
    this.craftedItems = {};
    this.bloodMoonSeen = false;
    this.bloodMoonKills = 0;
    this.maxDistance = 0;
    this.surviveDays = 0;
    this.dayMarker = Math.floor(this._localNowMs() / this._dayLength());
    this.alive = true;
    this.pack = null;
  }

  _playerName() {
    const name = this.scene && this.scene.playerName;
    return (name && String(name).trim()) || 'Oyuncu';
  }

  // Sunucu tarafiyle ayni yonetici kurali: shared/adminSettings.json'daki
  // admins listesinde olup blocked listesinde olmayan isimler yetkilidir.
  _normalizeName(value) {
    let text = String(value || '').trim();
    try {
      text = text.toLocaleLowerCase('tr-TR');
    } catch (error) {
      text = text.toLowerCase();
    }
    return text;
  }

  _isAdmin(name) {
    const key = this._normalizeName(name);
    if (!key) return false;
    const settings = getAdminSettings();
    const admins = new Set(settings.admins.map((n) => this._normalizeName(n)));
    const blocked = new Set(settings.blocked.map((n) => this._normalizeName(n)));
    return admins.has(key) && !blocked.has(key);
  }

  _requiresAdmin(parsed) {
    if (parsed.name === 'time' && parsed.action === 'get') return false;
    if (parsed.name === 'help') return false;
    if (parsed.name === 'time') return true;
    return ADMIN_COMMANDS.has(parsed.name);
  }

  // NetworkManager ile aynı arayüz: olay dinleyicileri burada tutulur.
  on(event, callback) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(callback);
  }

  emit(event, data) {
    this._handle(event, data);
  }

  _fire(event, data) {
    for (const callback of this.handlers.get(event) || []) callback(data);
  }

  _handle(event, data) {
    switch (event) {
      case 'hello':
        this._fire('currentPlayers', {});
        this._fire('worldState', {
          removed: [],
          drops: this.drops,
          placed: this.placed,
          enemies: this.localEnemies.map((enemy) => ({ ...enemy })),
          projectiles: []
        });
        this._emitTimeState();
        this._fire('debugState', { ...this.debugState });
        this._fire('adminState', { isAdmin: this._isAdmin(this._playerName()) });
        this._fire('inventoryState', this._snapshot());
        this._fire('sessionState', this._sessionState());
        this._fire('welcome', { firstJoin: !this._welcomed });
        this._welcomed = true;
        break;
      case 'playerHealth': {
        const health = Number(data && data.health);
        if (Number.isFinite(health) && health <= 0) this._handlePlayerDeath();
        else if (Number.isFinite(health) && health > 0) this._handleRespawn();
        break;
      }
      case 'playerDeath':
        this._handlePlayerDeath();
        break;
      case 'pick': {
        const itemId = data && data.itemId;
        const added = this._add(itemId, 1);
        if (added > 0) this._grantXp('pick');
        this._fire('pickResult', { ok: added > 0, itemId, added });
        break;
      }
      case 'drop':
        this._breakdown(data);
        break;
      case 'pickup':
        this._takeDrop(data.id);
        break;
      case 'craft':
        this._craft(data);
        break;
      case 'place':
        this._place(data);
        break;
      case 'removePlaced':
        this._removePlaced(data);
        break;
      case 'consume':
        this._consume(data);
        break;
      case 'fish':
        this._fish();
        break;
      case 'shopBuy':
        this._shopBuy(data);
        break;
      case 'shopSell':
        this._shopSell(data);
        break;
      case 'sortInventory':
        this._sortInventory();
        break;
      case 'inventoryLift':
        this._inventoryLift(data);
        break;
      case 'inventoryPlace':
        this._inventoryPlace(data);
        break;
      case 'inventoryCancel':
        this._inventoryCancel();
        break;
      case 'inventoryDrop':
        this._inventoryDrop(data);
        break;
      case 'chestOpen':
        this._chestOpen(data);
        break;
      case 'chestStore':
        this._chestStore(data);
        break;
      case 'chestTake':
        this._chestTake(data);
        break;
      case 'harvest':
        this._harvest(data);
        break;
      case 'playerAttack':
        this._playerAttack(data);
        break;
      case 'objectRemoved':
        this._fire('inventoryState', this._snapshot());
        break;
      case 'chatSend':
        this._chatSend(data);
        break;
      // Offline modda takas karşı tarafı yoktur: kibarca bildir, durum bozulmasın.
      case 'tradeRequest':
      case 'tradeRespond':
      case 'tradeOffer':
      case 'tradeOfferRemove':
      case 'tradeClearOffers':
      case 'tradeAccept':
      case 'tradeCancel':
        this._fire('tradeNotice', { error: 'Tek kişilik modda takas yapılamaz.' });
        break;
      case 'chatRequest':
        this._fire('chatHistory', this.chatLog.slice());
        break;
      case 'timeSkip': {
        // Zaman hizlandirmasi yalnizca yonetici (op) icin; yetkisiz istek yok sayilir.
        if (!this._isAdmin(this._playerName())) break;
        const ms = Number(data && data.ms);
        if (!Number.isFinite(ms) || ms <= 0) break;
        this._skipMs = (this._skipMs || 0) + Math.min(ms, 30000);
        this._emitTimeState();
        break;
      }
      default:
        break;
    }
  }

  // Yerel modda sunucu yok: kendi mesajımızı yalnizca kendimize yayınlarız.
  // "/" ile baslayan metin komuttur: sohbete dusmez, ortak ayristiriciyla
  // yerelde calisir (sunucu terminaliyle ayni kurallar, "client" baglami).
  _chatSend(data) {
    if (!data || !data.text) return;
    const text = String(data.text).trim();
    if (text.startsWith('/')) {
      this._runCommand(text);
      return;
    }
    const ownName = this._playerName();
    const entry = {
      id: this.chatLog.length + 1,
      kind: data.kind === 'private' ? 'private' : 'chat',
      fromId: null,
      from: ownName,
      to: data.kind === 'private' ? (data.to || null) : null,
      text: String(data.text).slice(0, 140),
      at: Date.now()
    };
    this.chatLog.push(entry);
    if (this.chatLog.length > 50) this.chatLog.shift();
    this._fire('chatMessage', entry);
  }

  _dayLength() {
    return 15 * 60 * 1000;
  }

  _localNowMs() {
    const dayLength = this._dayLength();
    return Date.now() - this.startedAt + (10 / 24) * dayLength + (this._skipMs || 0);
  }

  _weatherState(nowMs) {
    const weather = getWeatherDefs() || {};
    if (weather.enabled === false) return { type: 'clear', since: 0, until: 0 };
    return this.weatherTimeline.stateAt(Math.max(0, nowMs - this._timeOffsetMs));
  }

  _timeState() {
    this._checkSurvivalDays();
    const now = this._localNowMs();
    const dayLength = this._dayLength();
    const info = dayInfoAt(now, dayLength);
    return {
      serverNow: Math.floor(now),
      dayLength,
      dayNumber: info.dayNumber,
      bloodMoon: info.bloodMoon,
      weather: this._weatherState(now)
    };
  }

  _timeStateKey(state) {
    return `${state.dayNumber}:${state.bloodMoon}:${state.weather.type}:${state.weather.until}`;
  }

  _emitTimeState() {
    const state = this._timeState();
    this._lastTimeStateKey = this._timeStateKey(state);
    this._fire('timeState', state);
    return state;
  }

  // --- Sunucu yetkili envanter taşıma (InventoryStore ile aynı kurallar) --
  _inventoryLift(data) {
    if (this.dead || this.cursor) return;
    const index = Math.floor(Number(data && data.index));
    if (!Number.isInteger(index) || index < 0 || index >= this.inventory.length) return;
    const slot = this.inventory[index];
    if (!slot || !slot.itemId || slot.count <= 0) return;
    const total = Math.max(1, Math.floor(slot.count));
    const itemId = slot.itemId;
    const take = data && data.half ? Math.max(1, Math.ceil(total / 2)) : total;
    const remaining = total - take;
    const cursor = { itemId, count: take };
    if (slot.durability !== undefined) cursor.durability = Number(slot.durability) || 0;
    if (remaining > 0) slot.count = remaining;
    else this.inventory[index] = null;
    this.cursor = cursor;
    this._fire('inventoryState', this._snapshot());
  }

  _inventoryPlace(data) {
    if (this.dead || !this.cursor) return;
    const index = Math.floor(Number(data && data.index));
    if (!Number.isInteger(index) || index < 0 || index >= this.inventory.length) return;
    const one = Boolean(data && data.one);
    const cursor = this.cursor;
    const target = this.inventory[index];
    const limit = this._stackLimitOf(cursor.itemId);
    if (one) {
      if (target && target.itemId !== cursor.itemId) return;
      if (target && target.count >= limit) return;
      if (target) target.count += 1;
      else this.inventory[index] = { itemId: cursor.itemId, count: 1 };
      cursor.count -= 1;
      if (cursor.count <= 0) this.cursor = null;
    } else if (!target) {
      const entry = { itemId: cursor.itemId, count: cursor.count };
      if (cursor.durability !== undefined) entry.durability = cursor.durability;
      this.inventory[index] = entry;
      this.cursor = null;
    } else if (target.itemId === cursor.itemId && cursor.durability === undefined) {
      const space = Math.max(0, limit - target.count);
      if (space <= 0) return;
      const moved = Math.min(space, cursor.count);
      target.count += moved;
      cursor.count -= moved;
      if (cursor.count <= 0) this.cursor = null;
    } else {
      const previous = { itemId: target.itemId, count: target.count };
      if (target.durability !== undefined) previous.durability = target.durability;
      const entry = { itemId: cursor.itemId, count: cursor.count };
      if (cursor.durability !== undefined) entry.durability = cursor.durability;
      this.inventory[index] = entry;
      this.cursor = previous;
    }
    this._fire('inventoryState', this._snapshot());
  }

  _inventoryCancel() {
    if (!this.cursor || !this.cursor.itemId || this.cursor.count <= 0) return;
    const cursor = this.cursor;
    const durDef = getObjectDef(cursor.itemId) && getObjectDef(cursor.itemId).durability;
    let added = 0;
    if (durDef && cursor.durability !== undefined) {
      const empty = this.inventory.findIndex((slot) => slot === null);
      if (empty >= 0) {
        this.inventory[empty] = { itemId: cursor.itemId, count: cursor.count, durability: cursor.durability };
        added = cursor.count;
      }
    } else {
      added = this._addToSlotArray(this.inventory, cursor.itemId, cursor.count);
    }
    const remaining = cursor.count - added;
    if (remaining > 0) cursor.count = remaining;
    else this.cursor = null;
    this._fire('inventoryState', this._snapshot());
  }

  _inventoryDrop(data) {
    if (this.dead || !this.cursor || !this.cursor.itemId || this.cursor.count <= 0) return;
    const player = this.scene && this.scene.player;
    const x = Number.isFinite(Number(data && data.x)) ? Number(data.x) : (player ? Number(player.x) || 0 : 0);
    const y = Number.isFinite(Number(data && data.y)) ? Number(data.y) : (player ? Number(player.y) || 0 : 0);
    const cursor = this.cursor;
    this.cursor = null;
    const drops = [];
    for (let i = 0; i < cursor.count; i++) {
      drops.push({ id: `d${++this.dropSeq}`, itemId: cursor.itemId, x, y, at: Date.now() });
    }
    this.drops.push(...drops);
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
  }

  // Envanteri sıralar (sunucudaki InventoryStore.sortInventory ile aynı kural).
  _sortInventory() {
    if (this.cursor) this._inventoryCancel();
    const kindOrder = { resource: 0, harvestable: 1, obstacle: 2, decor: 3 };
    const info = (slot) => {
      const def = getObjectDef(slot.itemId) || {};
      const kindRank = Object.prototype.hasOwnProperty.call(kindOrder, def.kind)
        ? kindOrder[def.kind] : 4;
      return { kindRank, name: String(def.name || slot.itemId || '') };
    };
    const filled = this.inventory.filter((slot) => slot && slot.itemId && slot.count > 0);
    filled.sort((a, b) => {
      const ra = info(a);
      const rb = info(b);
      if (ra.kindRank !== rb.kindRank) return ra.kindRank - rb.kindRank;
      const byName = ra.name.localeCompare(rb.name, 'tr');
      if (byName !== 0) return byName;
      return (b.count || 0) - (a.count || 0);
    });
    this.inventory = this.inventory.map((_, index) => filled[index] || null);
    this._fire('inventoryState', this._snapshot());
  }

  // --- Sandık / depolama (offline) -----------------------------------------
  _chestOf(id) {
    if (typeof id !== 'string') return null;
    const placed = this.placed.find((item) => item && item.id === id);
    if (!placed) return null;
    const def = getObjectDef(placed.itemId);
    if (!def || !def.storage) return null;
    const capacity = Math.max(1, Math.min(60, Math.floor(Number(def.storage.slots) || 15)));
    if (!Array.isArray(placed.items)) placed.items = new Array(capacity).fill(null);
    if (placed.items.length !== capacity) placed.items = placed.items.slice(0, capacity);
    while (placed.items.length < capacity) placed.items.push(null);
    const player = this.scene && this.scene.player;
    const range = Math.max(40, Number(def.storage.range) || 96);
    if (!player || Math.hypot((Number(player.x) || 0) - placed.x, (Number(player.y) || 0) - placed.y) > range + 8) {
      return null;
    }
    return { placed, capacity };
  }

  // Alet dayanıklılığı (offline): kullanılabilir mi, kullanınca aşınır.
  _toolUsable(itemId) {
    const def = getObjectDef(itemId);
    const dur = def && def.durability;
    if (!dur || !(Number(dur.max) > 0)) return false;
    return this.inventory.some((slot) => slot && slot.itemId === itemId
      && (slot.durability === undefined || Number(slot.durability) > 0));
  }

  _wearTool(itemId, amount = 1) {
    const def = getObjectDef(itemId);
    const dur = def && def.durability;
    if (!dur || !(Number(dur.max) > 0)) return false;
    let target = null;
    for (const slot of this.inventory) {
      if (!slot || slot.itemId !== itemId) continue;
      const value = slot.durability === undefined ? Number(dur.max) : Number(slot.durability);
      if (value <= 0) continue;
      const targetValue = target
        ? (target.durability === undefined ? Number(dur.max) : Number(target.durability))
        : -1;
      if (!target || value > targetValue) target = slot;
    }
    if (!target) return false;
    const before = target.durability === undefined ? Number(dur.max) : Number(target.durability);
    target.durability = Math.max(0, before - Math.max(1, Math.floor(Number(amount) || 1)));
    return true;
  }

  _stackLimitOf(itemId) {
    const def = getObjectDef(itemId);
    const limit = def && Number(def.maxStack);
    if (limit > 0) return limit;
    return Number(getGameData().inventoryMaxStack) || 99;
  }

  _addToSlotArray(slots, itemId, count) {
    const def = getObjectDef(itemId);
    const limit = this._stackLimitOf(itemId);
    const durDef = def && def.durability && Number(def.durability.max) > 0 ? def.durability : null;
    let remaining = Math.max(0, Math.floor(Number(count) || 0));
    let added = 0;
    if (!durDef) {
      for (const slot of slots) {
        if (remaining <= 0) break;
        if (slot && slot.itemId === itemId && slot.count < limit) {
          const take = Math.min(remaining, limit - slot.count);
          slot.count += take;
          remaining -= take;
          added += take;
        }
      }
    }
    for (let i = 0; i < slots.length && remaining > 0; i++) {
      if (slots[i] === null) {
        const take = Math.min(remaining, limit);
        const stack = { itemId, count: take };
        if (durDef) stack.durability = Math.max(1, Math.floor(Number(durDef.max) || 1));
        slots[i] = stack;
        remaining -= take;
        added += take;
      }
    }
    return added;
  }

  _emitChest(id, chest) {
    this._fire('chestState', { id, slots: chest.placed.items, capacity: chest.capacity });
  }

  _chestOpen(data) {
    if (this.dead) return;
    const chest = this._chestOf(data && data.id);
    if (!chest) return;
    this._emitChest(data.id, chest);
  }

  _chestStoreOne(chest, index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.inventory.length) return false;
    const slot = this.inventory[index];
    if (!slot || !slot.itemId || slot.count <= 0) return false;
    const added = this._addToSlotArray(chest.placed.items, slot.itemId, slot.count);
    if (added <= 0) return false;
    const remaining = slot.count - added;
    if (remaining > 0) slot.count = remaining;
    else this.inventory[index] = null;
    return true;
  }

  _chestTakeOne(chest, index) {
    if (!Number.isInteger(index) || index < 0 || index >= chest.placed.items.length) return false;
    const slot = chest.placed.items[index];
    if (!slot || !slot.itemId || slot.count <= 0) return false;
    const added = this._addToSlotArray(this.inventory, slot.itemId, slot.count);
    if (added <= 0) return false;
    const remaining = slot.count - added;
    if (remaining > 0) slot.count = remaining;
    else chest.placed.items[index] = null;
    return true;
  }

  _chestStore(data) {
    if (this.dead || !data) return;
    const chest = this._chestOf(data.id);
    if (!chest) return;
    let moved = false;
    if (data.slotIndex === 'all') {
      for (let i = 0; i < this.inventory.length; i++) {
        if (this._chestStoreOne(chest, i)) moved = true;
      }
    } else {
      moved = this._chestStoreOne(chest, Math.floor(Number(data.slotIndex)));
    }
    if (!moved) return;
    this._fire('inventoryState', this._snapshot());
    this._emitChest(data.id, chest);
  }

  _chestTake(data) {
    if (this.dead || !data) return;
    const chest = this._chestOf(data.id);
    if (!chest) return;
    let moved = false;
    if (data.slotIndex === 'all') {
      for (let i = 0; i < chest.placed.items.length; i++) {
        if (this._chestTakeOne(chest, i)) moved = true;
      }
    } else {
      moved = this._chestTakeOne(chest, Math.floor(Number(data.slotIndex)));
    }
    if (!moved) return;
    this._fire('inventoryState', this._snapshot());
    this._emitChest(data.id, chest);
  }

  // Dükkan satın alma (offline): altın düşer, eşya envantere eklenir.
  _shopBuy(data) {
    if (this.dead || !data) return;
    const entry = getShopDefs().find((item) => item && item.id === data.id);
    if (!entry || !getObjectDef(entry.itemId)) {
      this._fire('shopResult', { ok: false, error: 'Ürün bulunamadı.' });
      return;
    }
    const count = Math.max(1, Math.floor(Number(entry.count) || 1));
    const preview = this.inventory.map((slot) => (slot ? { ...slot } : null));
    const addedPreview = this._addToSlotArray(preview, entry.itemId, count);
    if (addedPreview < count) {
      this._fire('shopResult', { ok: false, error: 'Envanter dolu.' });
      return;
    }
    const session = this.scene && this.scene.session;
    const price = Math.max(1, Math.floor(Number(entry.price) || 1));
    const finish = (paid) => {
      if (!paid || !paid.ok) {
        this._fire('shopResult', { ok: false, error: (paid && paid.error) || 'Yetersiz altın.' });
        return;
      }
      const added = this._addSilent(entry.itemId, count);
      if (added < count) {
        if (session && typeof session.addGold === 'function') session.addGold(price);
        this._fire('shopResult', { ok: false, error: 'Envanter dolu.' });
        return;
      }
      this._fire('inventoryState', this._snapshot());
      this._fire('sessionState', this._sessionState());
      const def = getObjectDef(entry.itemId) || {};
      this._fire('shopResult', {
        ok: true,
        id: entry.id,
        itemId: entry.itemId,
        count: added,
        name: def.name || entry.itemId,
        price,
        economy: this._economy()
      });
    };
    if (session && typeof session.spendGold === 'function') {
      try {
        const paid = session.spendGold(price, 'shop:' + entry.id);
        if (paid && typeof paid.then === 'function') {
          paid.then(finish).catch(() => this._fire('shopResult', { ok: false, error: 'Ödeme yapılamadı.' }));
        } else {
          finish(paid);
        }
      } catch (error) {
        this._fire('shopResult', { ok: false, error: 'Ödeme yapılamadı.' });
      }
      return;
    }
    // Oturum yoksa (çok nadir): mevcut altınla doğrudan düş.
    const economy = this._economy();
    if (Number(economy.gold || 0) < price) {
      this._fire('shopResult', { ok: false, error: 'Yetersiz altın.' });
      return;
    }
    finish({ ok: true });
  }

  // Dükkan satışı (offline): envanterden eşya düşer, altın eklenir.
  _shopSell(data) {
    if (this.dead || !data) return;
    const entry = getShopSellDefs().find((item) => item && item.itemId === data.itemId);
    if (!entry) {
      this._fire('shopResult', { ok: false, error: 'Bu eşya satılamaz.' });
      return;
    }
    const count = Math.max(1, Math.min(99, Math.floor(Number(data.count) || 1)));
    let have = 0;
    for (const slot of this.inventory) {
      if (slot && slot.itemId === entry.itemId && slot.count > 0) have += slot.count;
    }
    if (have < count) {
      this._fire('shopResult', { ok: false, error: 'Envanterde yeterli eşya yok.' });
      return;
    }
    let remaining = count;
    for (let i = 0; i < this.inventory.length && remaining > 0; i++) {
      const slot = this.inventory[i];
      if (!slot || slot.itemId !== entry.itemId || slot.count <= 0) continue;
      const take = Math.min(remaining, slot.count);
      slot.count -= take;
      remaining -= take;
      if (slot.count <= 0) this.inventory[i] = null;
    }
    const earned = entry.price * count;
    this._addGold(earned, 'shopSell:' + entry.itemId);
    this._fire('inventoryState', this._snapshot());
    this._fire('sessionState', this._sessionState());
    const def = getObjectDef(entry.itemId) || {};
    this._fire('shopResult', {
      ok: true,
      action: 'sell',
      itemId: entry.itemId,
      name: def.name || entry.itemId,
      count,
      goldEarned: earned,
      price: entry.price,
      economy: this._economy()
    });
  }

  // Balık tutma (offline): olta envanterde olmalı, havuz ağırlıklı seçilir.
  _fish() {
    if (this.dead) return;
    const defs = getFishingDefs();
    const now = Date.now();
    if (now - (this._lastFishAt || 0) < defs.cooldownMs) return;
    if (defs.requiresItem && !this.inventory.some((slot) =>
      slot && slot.itemId === defs.requiresItem && slot.count > 0)) return;
    const terrain = this.scene && this.scene.terrain;
    let waterKind = null;
    const player = this.scene && this.scene.player;
    if (terrain && typeof terrain.isWaterAt === 'function' && player) {
      const range = Number(defs.range) > 0 ? Number(defs.range) : 96;
      for (let r = 1; r <= 2 && !waterKind; r++) {
        const dist = range * (r === 1 ? 0.55 : 1);
        for (let i = 0; i < 12 && !waterKind; i++) {
          const angle = (i / 12) * Math.PI * 2 + (r - 1) * 0.26;
          const wx = player.x + Math.cos(angle) * dist;
          const wy = player.y + Math.sin(angle) * dist;
          if (terrain.isWaterAt(wx, wy)) {
            waterKind = typeof terrain.waterKindAt === 'function'
              ? (terrain.waterKindAt(wx, wy) || 'lake')
              : 'lake';
          }
        }
      }
    }
    const weatherType = (this._timeState().weather && this._timeState().weather.type) || 'clear';
    const rareMultiplier = fishingRareMultiplier(
      defs, getWeatherDefs(), waterKind || 'lake', weatherType
    );
    const rareIds = Array.isArray(defs.rareItems) ? defs.rareItems : [];
    const pool = defs.pool
      .filter((entry) => entry && entry.itemId && getObjectDef(entry.itemId) && Number(entry.weight) > 0)
      .map((entry) => {
        const rare = Boolean(entry.rare) || rareIds.includes(entry.itemId);
        return { ...entry, weight: Number(entry.weight) * (rare ? rareMultiplier : 1) };
      });
    const total = pool.reduce((sum, entry) => sum + Number(entry.weight), 0);
    if (!pool.length || total <= 0) return;
    let roll = Math.random() * total;
    let chosen = pool[pool.length - 1];
    for (const entry of pool) {
      roll -= Number(entry.weight);
      if (roll < 0) { chosen = entry; break; }
    }
    const count = Math.max(1, Math.floor(Number(chosen.count) || 1));
    const added = this._addSilent(chosen.itemId, count);
    if (added <= 0) return;
    this._lastFishAt = now;
    if (defs.requiresItem) this._wearTool(defs.requiresItem, 1);
    this._fire('inventoryState', this._snapshot());
    const def = getObjectDef(chosen.itemId) || {};
    this._fire('fishCaught', {
      itemId: chosen.itemId,
      name: def.name || chosen.itemId,
      count: added
    });
    this._fire('fishWater', { waterKind: waterKind || 'lake', weather: weatherType });
    this._unlockByTrigger('fish_catch', (achievement) =>
      (!achievement.itemId || achievement.itemId === chosen.itemId)
      && (!achievement.weather || achievement.weather === weatherType));
    this._grantXp('fish');
  }

  _consume(data) {
    if (!data || typeof data.itemId !== 'string') return;
    if (this.dead) return;
    const def = getObjectDef(data.itemId);
    const cfg = def && def.consume;
    if (!cfg) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    const removed = this._remove(data.itemId, 1);
    if (removed < 1) return;
    // Sunucu tarafındaki tüketim kuralının aynısı: can sınırlı artar, enerji
    // istemcide uygulanır ve itemConsumed olayıyla bildirilir.
    const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
    const health = Number(player.health) || 0;
    const healthGain = Math.max(0, Number(cfg.health) || 0);
    if (healthGain > 0 && health > 0) {
      player.setHealth(Math.min(max, health + healthGain), max);
    }
    if (cfg.damageReduction && Number(cfg.damageReduction.durationMs) > 0) {
      const mult = Number(cfg.damageReduction.multiplier);
      player.armorMultiplier = Math.max(0.1, Math.min(1, Number.isFinite(mult) ? mult : 1));
      player.armorUntil = Date.now() + Math.max(0, Number(cfg.damageReduction.durationMs) || 0);
    }
    this._fire('inventoryState', this._snapshot());
    this._fire('itemConsumed', {
      itemId: data.itemId,
      health: player.health,
      maxHealth: max,
      energy: Math.max(0, Number(cfg.energy) || 0),
      speedBoost: cfg.speedBoost || null,
      damageReduction: cfg.damageReduction || null
    });
  }

  // Her karede çağrılır (MainScene): gün dönümlerini, 5 gün başarımını ve
  // kamp ateşi şifasını izler.
  tick(deltaMs) {
    this._checkSurvivalDays();
    this._updateCampfireHeal(Number(deltaMs) || 0);
    this._updateRuinGuardians(Number(deltaMs) || 0);
    this._updateLocalEnemies(Number(deltaMs) || 0);
    // Sunucu yetkili saat/hava/kanlı ay değişimini istemciye yayınla.
    const previousKey = this._lastTimeStateKey;
    const state = this._timeState();
    const key = this._timeStateKey(state);
    if (key !== previousKey) {
      this._lastTimeStateKey = key;
      this._fire('timeState', state);
    }
    // Kanlı ay başarımları (offline): geceyi ölmeden tamamla.
    if (this.alive) {
      if (state.bloodMoon) {
        this.bloodMoonSeen = true;
      } else if (this.bloodMoonSeen) {
        this.bloodMoonSeen = false;
        this._unlockByTrigger('survive_blood_moon');
      }
      // Keşif mesafesi: başlangıç noktasından uzaklaşma.
      const player = this.scene && this.scene.player;
      if (player) {
        const distance = Math.hypot(Number(player.x) || 0, Number(player.y) || 0);
        if (distance > this.maxDistance) {
          this.maxDistance = distance;
          this._unlockByTrigger('explore_distance');
        }
      }
    }
  }

  // Offline harabe bekçileri: oyuncu harabeye yaklaşınca 2 bekçi doğar.
  _updateRuinGuardians(deltaMs) {
    if (this.dead || !this.scene || !this.scene.player) return;
    const data = getGameData() || {};
    const ruinCfg = data.terrain && data.terrain.ruins;
    if (!ruinCfg) return;
    const terrain = this.scene.terrain;
    const player = this.scene.player;
    const chunkSize = Number(data.chunkSize) || 16;
    const tileSize = Number(data.tileSize) || 32;
    const worldSize = chunkSize * tileSize;
    const now = Date.now();
    const cx = Math.floor((Number(player.x) || 0) / worldSize);
    const cy = Math.floor((Number(player.y) || 0) / worldSize);
    const key = `${cx},${cy}`;
    if (!this._ruinSiteCache || this._ruinSiteCache.key !== key || now - this._ruinScanAt > 4000) {
      const sites = [];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const site = ruinAt(chunkSize, tileSize, ruinCfg, cx + dx, cy + dy);
          if (!site) continue;
          if (terrain && typeof terrain.isWaterAt === 'function' && terrain.isWaterAt(site.x, site.y)) continue;
          sites.push(site);
        }
      }
      this._ruinSiteCache = { key, sites };
      this._ruinScanAt = now;
    }
    const defs = getEnemyDefs() || {};
    const guardianName = Object.keys(defs).find((name) => {
      const def = defs[name];
      return def && def.spawn && def.spawn.ruinGuardian;
    });
    if (!guardianName) return;
    const cfg = defs[guardianName];
    const spawnCfg = cfg.spawn || {};
    const count = Math.max(1, Math.floor(Number(spawnCfg.guardianCount) || 2));
    const detectRange = Math.max(300, Number(spawnCfg.guardianDetectRange) || 680);
    const active = new Map();
    for (const site of this._ruinSiteCache.sites) {
      const dist = Math.hypot(site.x - player.x, site.y - player.y);
      active.set(site.id, { site, near: dist <= detectRange });
    }
    // Uzaktaki bekçileri kaldır.
    for (const [siteId, state] of Array.from(this._ruinState.entries())) {
      if (active.has(siteId)) continue;
      this.localEnemies = this.localEnemies.filter((e) => e.ruinId !== siteId);
      this._ruinState.delete(siteId);
    }
    for (const [siteId, entry] of active.entries()) {
      const { site, near } = entry;
      const alive = this.localEnemies.filter((e) => e.ruinId === siteId);
      let state = this._ruinState.get(siteId);
      if (!state) {
        state = { nextAt: 0, hadAlive: false };
        this._ruinState.set(siteId, state);
      }
      if (!near) {
        if (alive.length) this.localEnemies = this.localEnemies.filter((e) => e.ruinId !== siteId);
        state.hadAlive = false;
        continue;
      }
      if (alive.length) { state.hadAlive = true; continue; }
      if (state.hadAlive && state.nextAt <= now) {
        state.nextAt = now + 90000;
        state.hadAlive = false;
        continue;
      }
      const cooldown = this._ruinGuardianCooldown.get(siteId) || 0;
      if (now < cooldown || now < state.nextAt) continue;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + 0.55;
        this._spawnLocalEnemy(
          guardianName, 1,
          site.x + Math.cos(angle) * (84 + i * 20),
          site.y + Math.sin(angle) * (72 + i * 16)
        );
        const spawned = this.localEnemies[this.localEnemies.length - 1];
        if (spawned) {
          spawned.ruinId = siteId;
          spawned.manual = true;
        }
      }
      state.hadAlive = count > 0;
    }
  }

  // Offline düşmanlar için basit takip/saldırı: bekçiler ve /spawn yaratıkları
  // oyuncunun çevresinde dolaşır, yaklaşınca saldırır.
  _updateLocalEnemies(deltaMs) {
    if (!this.localEnemies.length || this.dead) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    const dt = Math.max(0, Math.min(250, Number(deltaMs) || 0)) / 1000;
    if (dt <= 0) return;
    const defs = getEnemyDefs() || {};
    let changed = false;
    for (const enemy of this.localEnemies) {
      const def = defs[enemy.name] || {};
      const ai = def.ai || {};
      const dx = player.x - enemy.x;
      const dy = player.y - enemy.y;
      const dist = Math.hypot(dx, dy) || 1;
      const detect = Number(ai.detectionRange) || 500;
      if (dist > detect) continue;
      const speed = Number(def.stats && def.stats.speed) || 70;
      const attackRange = Number(def.attack && def.attack.range) || 60;
      if (dist > attackRange) {
        const nextX = enemy.x + (dx / dist) * speed * dt;
        const nextY = enemy.y + (dy / dist) * speed * dt;
        const terrain = this.scene.terrain;
        if (!terrain || typeof terrain.isWaterAt !== 'function' || !terrain.isWaterAt(nextX, nextY)) {
          enemy.x = nextX;
          enemy.y = nextY;
          enemy.facingLeft = dx < 0;
          enemy.anim = 'walk';
          changed = true;
        }
      } else if (Date.now() - (enemy.lastAttackAt || 0) >= (Number(def.attack && def.attack.cooldownMs) || 1200)) {
        enemy.lastAttackAt = Date.now();
        const damage = Math.max(0, Number(def.stats && def.stats.damage) || 0);
        if (damage > 0 && player.setHealth) {
          const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
          const next = Math.max(0, (Number(player.health) || max) - damage);
          player.setHealth(next, max);
          if (this.scene.onLocalHealthChanged) this.scene.onLocalHealthChanged(next);
        }
      }
    }
    const now = Date.now();
    if (changed && now - this._lastLocalEnemyBroadcastAt > 150) {
      this._lastLocalEnemyBroadcastAt = now;
      this._fire('enemiesUpdate', {
        t: now,
        enemies: this.localEnemies.map((entry) => ({ ...entry })),
        projectiles: []
      });
    }
  }

  _updateCampfireHeal(deltaMs) {
    if (!this.placed.length) return;
    this._campHealTimer += deltaMs;
    if (this._campHealTimer < 500) return;
    this._campHealTimer = 0;
    const player = this.scene && this.scene.player;
    if (!player || this.dead) return;
    const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
    const health = Number(player.health) || 0;
    if (health <= 0 || health >= max) return;
    for (const placed of this.placed) {
      const def = getObjectDef(placed.itemId);
      const placeable = def && def.placeable;
      if (!placeable || !(Number(placeable.healPerSecond) > 0)) continue;
      const radius = Math.max(1, Number(placeable.healRadius) || 120);
      if (Math.hypot(player.x - placed.x, player.y - placed.y) > radius) continue;
      const weatherType = (this._timeState().weather && this._timeState().weather.type) || 'clear';
      const effects = (getWeatherDefs() && getWeatherDefs().effects) || {};
      const effect = effects[weatherType] || {};
      const healMult = Number(effect.campfireHealMultiplier) > 0
        ? Number(effect.campfireHealMultiplier) : 1;
      const amount = Math.max(0.5, Number(placeable.healPerSecond) * 0.5 * healMult);
      if (player.setHealth) player.setHealth(Math.min(max, health + amount), max);
      break;
    }
  }

  _place(data) {
    if (!data || typeof data.itemId !== 'string') return;
    const def = getObjectDef(data.itemId);
    if (!def || !def.placeable) return;
    const player = this.scene && this.scene.player;
    const x = Number(data.x);
    const y = Number(data.y);
    if (!player || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const range = Math.max(40, Number(def.placeable.range) || 90) + 40;
    if (Math.hypot(x - player.x, y - player.y) > range) return;
    const terrain = this.scene && this.scene.terrain;
    if (terrain && typeof terrain.isWaterAt === 'function' && terrain.isWaterAt(x, y)) return;
    const removed = this._remove(data.itemId, 1);
    if (removed < 1) return;
    const placed = { id: `pl${++this.placedSeq}`, itemId: data.itemId, x, y, at: Date.now() };
    this.placed.push(placed);
    this._fire('inventoryState', this._snapshot());
    this._fire('objectPlaced', placed);
  }

  _removePlaced(data) {
    if (!data || typeof data.id !== 'string') return;
    const player = this.scene && this.scene.player;
    const index = this.placed.findIndex((item) => item.id === data.id);
    if (index === -1) return;
    const placed = this.placed[index];
    if (player && Math.hypot(placed.x - player.x, placed.y - player.y) > 96) return;
    const def = getObjectDef(placed.itemId);
    if (!def) return;
    const before = JSON.stringify(this.inventory);
    this._addSilent(placed.itemId, 1);
    if (JSON.stringify(this.inventory) === before) return; // envanter dolu
    this.placed.splice(index, 1);
    this._fire('inventoryState', this._snapshot());
    this._fire('placedRemoved', { id: placed.id });
  }

  _checkSurvivalDays() {
    const day = Math.floor(this._localNowMs() / this._dayLength());
    if (!this.alive) {
      this.dayMarker = day;
      return;
    }
    if (day > this.dayMarker) {
      this.surviveDays += day - this.dayMarker;
      this.dayMarker = day;
      this._unlockByTrigger('survive_days');
    } else if (day < this.dayMarker) {
      this.dayMarker = day;
    }
  }

  // --- Oturum / başarım yardımcıları --------------------------------------
  _economy() {
    const session = this.scene && this.scene.session;
    if (!session) return { gold: 0, gems: 0, level: 1, xp: 0, items: [] };
    if (session.economy) return session.economy;
    if (typeof session.snapshot === 'function') return session.snapshot();
    return { gold: 0, gems: 0, level: 1, xp: 0, items: [] };
  }

  _sessionState() {
    const session = this.scene && this.scene.session;
    const economy = this._economy();
    if (session && typeof session.describe === 'function') {
      return {
        ...session.describe(),
        isAuthenticated: Boolean(session.isAuthenticated),
        capabilities: session.capabilities,
        economy,
        achievements: Array.from(this.achievements)
      };
    }
    return {
      kind: 'offline',
      isGuest: true,
      displayName: this._playerName(),
      storageKey: 'offline:local',
      isAuthenticated: false,
      capabilities: { chat: false, trade: false, ranked: false, persist: false, inventory: true },
      economy,
      achievements: Array.from(this.achievements)
    };
  }

  _addGold(amount, reason) {
    const gold = Math.max(0, Math.floor(Number(amount) || 0));
    if (gold <= 0) return;
    const session = this.scene && this.scene.session;
    if (!session) return;
    if (typeof session.addGold === 'function') {
      try {
        const result = session.addGold(gold, reason || 'achievement');
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (error) { /* ekonomi hatası oyunu durdurmasın */ }
      return;
    }
    const economy = session.economy || (session._economy || null);
    if (economy) economy.gold = Number(economy.gold || 0) + gold;
  }

  _unlockAchievement(def) {
    if (!def || this.achievements.has(def.id)) return;
    this.achievements.add(def.id);
    const gold = Number(def.gold) || 0;
    this._addGold(gold);
    const economy = this._economy();
    this._fire('sessionState', this._sessionState());
    this._fire('achievementUnlocked', {
      id: def.id,
      name: def.name,
      desc: def.desc,
      gold,
      economy
    });
    this._grantXp('achievement');
  }

  // Deneyim puanı (shared/economy.json (progression)): seviye atlanırsa levelUp yayınlar.
  _grantXp(reasonKey) {
    const session = this.scene && this.scene.session;
    if (!session || typeof session.addXp !== 'function') return;
    const progression = getProgressionDefs();
    const amount = Number(progression.xp[reasonKey]);
    if (!Number.isFinite(amount) || amount <= 0) return;
    try {
      const result = session.addXp(amount, reasonKey, progression.xpPerLevel);
      if (result && typeof result.then === 'function') {
        result.then((value) => this._afterXp(value)).catch(() => {});
      } else {
        this._afterXp(result);
      }
    } catch (error) { /* oyunu durdurmasın */ }
  }

  _afterXp(result) {
    if (!result || !result.ok) return;
    this._fire('sessionState', this._sessionState());
    if (result.leveledUp) {
      // Her yeni seviye kalıcı can ve enerji tavanı kazandırır (economy.json).
      const progression = getProgressionDefs() || {};
      const per = progression.perLevel || {};
      const player = this.scene && this.scene.player;
      let maxHealth;
      let maxEnergy;
      if (player) {
        const previousApplied = Math.max(1, Number(this._levelApplied) || 1);
        const newLevel = Math.max(previousApplied, Number(result.level) || previousApplied);
        const gained = newLevel - previousApplied;
        this._levelApplied = newLevel;
        if (gained > 0) {
          const hpBonus = Math.max(0, Number(per.maxHealth) || 0) * gained;
          const enBonus = Math.max(0, Number(per.maxEnergy) || 0) * gained;
          const oldMax = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
          const oldHealth = Number(player.health) || 0;
          if (hpBonus > 0 && oldHealth > 0) {
            player.maxHealth = oldMax + hpBonus;
            player.setHealth(Math.min(player.maxHealth, oldHealth + hpBonus), player.maxHealth);
          } else if (hpBonus > 0) {
            player.maxHealth = oldMax + hpBonus;
          }
          const oldMaxEnergy = Number(player.maxEnergy) > 0 ? Number(player.maxEnergy) : 100;
          if (enBonus > 0) {
            player.maxEnergy = oldMaxEnergy + enBonus;
            if (player.setEnergy) {
              player.setEnergy(Math.min(player.maxEnergy, (Number(player.energy) || oldMaxEnergy) + enBonus), player.maxEnergy);
            }
          }
          maxHealth = player.maxHealth;
          maxEnergy = player.maxEnergy;
        }
      }
      this._fire('levelUp', {
        level: result.level,
        xp: result.xp,
        reason: result.reason,
        economy: this._economy(),
        maxHealth,
        maxEnergy
      });
    }
  }

  _unlockByTrigger(trigger, predicate = null) {
    for (const def of getAchievementsDefs()) {
      if (!def || def.trigger !== trigger || this.achievements.has(def.id)) continue;
      if (predicate && !predicate(def)) continue;
      const needed = Number(def.count ?? def.days ?? 1) || 1;
      let value = 1;
      if (trigger === 'chop') {
        if (this.treesChopped < needed) continue;
      } else if (trigger === 'kill_enemy') {
        value = Object.values(this.killsByName).reduce((a, b) => a + b, 0);
        if (value < needed) continue;
      } else if (trigger === 'kill_each_enemy') {
        const names = Object.keys(getEnemyDefs() || {});
        const perType = Number(def.countPerType) || 3;
        if (!names.length || !names.every((n) => (this.killsByName[n] || 0) >= perType)) continue;
      } else if (trigger === 'craft') {
        if (this.craftsMade < needed) continue;
      } else if (trigger === 'survive_days') {
        value = this.surviveDays;
        if (value < needed) continue;
      } else if (trigger === 'kill_blood_moon') {
        value = this.bloodMoonKills;
        if (value < needed) continue;
      } else if (trigger === 'explore_distance') {
        if (this.maxDistance < (Number(def.distance) || 2400)) continue;
      }
      this._unlockAchievement(def);
    }
  }

  _recordEnemyKill(enemy) {
    if (!enemy || !enemy.name) return;
    const name = enemy.name;
    // Düşman ganimeti (offline): creatures.json "loot" listesi yere serilir.
    const enemyDefs = getEnemyDefs() || {};
    const loot = (enemyDefs[name] && Array.isArray(enemyDefs[name].loot)) ? enemyDefs[name].loot : [];
    if (loot.length) {
      const drops = [];
      const ex = Number(enemy.x) || 0;
      const ey = Number(enemy.y) || 0;
      for (const entry of loot) {
        if (!entry || !getObjectDef(entry.itemId)) continue;
        const min = Math.max(1, Math.floor(Number(entry.count) || 1));
        const max = Math.max(min, Math.floor(Number(entry.countMax) || min));
        const count = min + Math.floor(Math.random() * (max - min + 1));
        for (let i = 0; i < count; i++) {
          drops.push({ id: `d${++this.dropSeq}`, itemId: entry.itemId, x: ex, y: ey, at: Date.now() });
        }
      }
      if (drops.length) {
        this.drops.push(...drops);
        this._fire('dropsSpawned', { drops });
      }
    }
    const goldReward = Math.max(0, Math.floor(Number(enemyDefs[name] && enemyDefs[name].gold) || 0));
    if (goldReward > 0) {
      this._addGold(goldReward, 'enemy:' + name);
      this._fire('sessionState', this._sessionState());
      this._fire('goldGained', {
        amount: goldReward,
        reason: 'enemy:' + name,
        economy: this._economy()
      });
    }
    if (enemy.ruinId) this._ruinGuardianCooldown.set(enemy.ruinId, Date.now() + 90000);
    this.killsByName[name] = (this.killsByName[name] || 0) + 1;
    if (this._timeState().bloodMoon) {
      this.bloodMoonKills += 1;
      this._unlockByTrigger('kill_blood_moon');
    }
    this._unlockByTrigger('kill_enemy');
    this._unlockByTrigger('kill_each_enemy');
    // Sürü avı: aynı gruptaki tüm düşmanlar ölmeden ölmemek gerekir.
    for (const def of getAchievementsDefs()) {
      if (!def || def.trigger !== 'kill_pack' || this.achievements.has(def.id)) continue;
      if (def.enemy && def.enemy !== name) continue;
      if (!enemy.groupId || (Number(enemy.groupSize) || 0) < 2) continue;
      if (!this.pack || this.pack.groupId !== enemy.groupId || this.pack.enemy !== name) {
        this.pack = { groupId: enemy.groupId, enemy: name, count: 0, target: Number(enemy.groupSize) || 2 };
      }
      this.pack.count += 1;
      if (this.pack.count >= this.pack.target) this._unlockAchievement(def);
    }
  }

  _handlePlayerDeath() {
    if (this.dead) return;
    this.dead = true;
    this.alive = false;
    this.surviveDays = 0;
    this.dayMarker = Math.floor(this._localNowMs() / this._dayLength());
    this.pack = null;
    this.bloodMoonSeen = false;
    this.bloodMoonKills = 0;
    if (this.cursor) {
      const c = this.cursor;
      this.cursor = null;
      this._addToSlotArray(this.inventory, c.itemId, c.count);
    }
    const drops = [];
    const player = this.scene && this.scene.player;
    const px = player ? Number(player.x) || 0 : 0;
    const py = player ? Number(player.y) || 0 : 0;
    for (let i = 0; i < this.inventory.length; i++) {
      const slot = this.inventory[i];
      if (!slot || !slot.itemId || slot.count <= 0) continue;
      const count = Math.floor(slot.count);
      let dropCount = Math.floor(count / 2);
      if (count % 2 === 1 && Math.random() < 0.5) dropCount += 1;
      this.inventory[i] = null;
      for (let n = 0; n < dropCount; n++) {
        drops.push({ id: `d${++this.dropSeq}`, itemId: slot.itemId, x: px, y: py, at: Date.now() });
      }
    }
    this.drops.push(...drops);
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
  }

  _pickRespawnPoint() {
    const scene = this.scene;
    const terrain = scene && scene.terrain;
    const layer = scene && scene.layer;
    const isBlocked = (x, y) => isPointBlocked(x, y, {
      isWaterAt: terrain && typeof terrain.isWaterAt === 'function'
        ? (wx, wy) => terrain.isWaterAt(wx, wy)
        : null,
      colliders: layer && layer.colliders
    });
    return pickRespawnPoint({ isBlocked });
  }

  _handleRespawn() {
    if (!this.dead) return;
    this.dead = false;
    this.alive = true;
    this.surviveDays = 0;
    this.dayMarker = Math.floor(this._localNowMs() / this._dayLength());
    this.pack = null;
    const point = this._pickRespawnPoint();
    this._fire('playerTeleport', {
      id: 'local',
      x: point.x,
      y: point.y,
      respawn: true
    });
  }

  _say(message) {
    const entry = {
      id: this.chatLog.length + 1, kind: 'system', fromId: null,
      from: 'Sistem', to: null, text: message, at: Date.now()
    };
    this.chatLog.push(entry);
    if (this.chatLog.length > 50) this.chatLog.shift();
    this._fire('chatMessage', entry);
  }

  _localPlayerTarget(targetName) {
    const player = this.scene && this.scene.player;
    if (!player) return { error: 'Oyuncu bulunamadı.' };
    if (!targetName) return { id: 'local', player, self: true };
    const wanted = String(targetName).trim().toLocaleLowerCase('tr-TR');
    const own = this._playerName().toLocaleLowerCase('tr-TR');
    if (wanted && own.startsWith(wanted)) return { id: 'local', player, self: true };
    return { error: `"${targetName}" adlı oyuncu bulunamadı.` };
  }

  _setLocalTime(hour, minute) {
    const dayLength = this._dayLength();
    const current = this._localNowMs();
    const inDay = ((current % dayLength) + dayLength) % dayLength;
    const target = ((hour * 60 + minute) / (24 * 60)) * dayLength;
    let delta = target - inDay;
    if (delta < 0) delta += dayLength;
    this._skipMs = (this._skipMs || 0) + delta;
    this._emitTimeState();
  }

  _spawnLocalEnemy(enemyName, count, x, y) {
    const defs = getEnemyDefs() || {};
    const config = defs[enemyName];
    if (!config) return [];
    const total = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
    const baseX = Number(x) || 0;
    const baseY = Number(y) || 0;
    const health = Number(config.stats && config.stats.health) || 100;
    const created = [];
    const groupCfg = (config.spawn && config.spawn.group) || {};
    const groupId = total > 1 && groupCfg.enabled ? `local_g${++this.localGroupSeq}` : null;
    for (let i = 0; i < total; i++) {
      let px = baseX;
      let py = baseY;
      if (total > 1) {
        const angle = (i / total) * Math.PI * 2;
        const radius = Math.min(96, 28 + total * 4);
        px += Math.cos(angle) * radius;
        py += Math.sin(angle) * radius;
      }
      const enemy = {
        id: `local_e${++this.localEnemySeq}`,
        name: enemyName,
        charKey: config.charKey || 'char1',
        x: px,
        y: py,
        vx: 0,
        vy: 0,
        facingLeft: false,
        anim: 'idle',
        attackSeq: 0,
        health,
        maxHealth: health,
        leaving: false,
        aiState: 'IDLE',
        targetId: null,
        targetName: null,
        groupId,
        groupSize: groupId ? total : 1
      };
      this.localEnemies.push(enemy);
      created.push(enemy);
    }
    this._fire('enemiesUpdate', {
      t: Date.now(),
      enemies: this.localEnemies.map((enemy) => ({ ...enemy })),
      projectiles: []
    });
    return created;
  }

  // Tek oyunculu komutlar: ortak shared/commands.js ayristiricisi + yerel
  // durum isleyicileri. Cok oyunculuda ayni isi sunucu yapar
  // (server/game/DebugCommands.js).
  _runCommand(text) {
    const enemyNames = Object.keys(getEnemyDefs() || {});
    const player = this.scene && this.scene.player;
    const parsed = parseCommand(text, {
      context: 'client',
      enemyNames,
      issuer: player ? { x: player.x, y: player.y } : { x: 0, y: 0 }
    });
    if (!parsed.isCommand) return;
    if (!parsed.ok) {
      this._say(parsed.error);
      return;
    }
    if (this._requiresAdmin(parsed) && !this._isAdmin(this._playerName())) {
      this._say(ADMIN_DENIED);
      return;
    }
    const name = parsed.name;
    if (name === 'help') {
      this._say(helpText('client'));
      return;
    }
    if (name === 'achievements') {
      if (parsed.targetName) {
        const target = this._localPlayerTarget(parsed.targetName);
        if (target.error) { this._say(target.error); return; }
      }
      const defs = getAchievementsDefs();
      const lines = defs.map((def) =>
        `${this.achievements.has(def.id) ? '[x]' : '[ ]'} ${def.name} (+${Number(def.gold) || 0} altın)`
      );
      this._say(`${this._playerName()} başarımları (${this.achievements.size}/${defs.length}):\n${lines.join('\n')}`);
      return;
    }
    if (name === 'top') {
      const economy = this._economy();
      const level = Math.max(1, Number(economy.level) || 1);
      const xp = Math.max(0, Number(economy.xp) || 0);
      const gold = Math.max(0, Number(economy.gold) || 0);
      this._say(`Liderlik tablosu:\n1. ${this._playerName()} - Sv.${level} (${xp} XP, ${gold} altın, ${this.achievements.size} başarım)`);
      return;
    }
    if (name === 'roll') {
      const max = Math.max(1, Math.floor(Number(parsed.max) || 100));
      const value = 1 + Math.floor(Math.random() * max);
      this._say(`${this._playerName()} zar attı: ${value} (1-${max})`);
      return;
    }
    if (name === 'who') {
      this._say(`Cevrimici oyuncular (1): ${this._playerName()}`);
      return;
    }
    if (name === 'where') {
      if (parsed.targetName) {
        const target = this._localPlayerTarget(parsed.targetName);
        if (target.error) { this._say(target.error); return; }
      }
      const tileSize = getGameData().tileSize || 32;
      const tile = worldToTile(Number(player && player.x) || 0, Number(player && player.y) || 0, tileSize);
      this._say(`${this._playerName()} konumu: (${tile.x}, ${tile.y}).`);
      return;
    }
    if (name === 'stats') {
      if (parsed.targetName) {
        const target = this._localPlayerTarget(parsed.targetName);
        if (target.error) { this._say(target.error); return; }
      }
      const parts = statsList().map((stat) => `${stat.label}: ${Number(this.stats[stat.id]) || 0}`);
      parts.push(`Başarım: ${this.achievements.size}/${getAchievementsDefs().length}`);
      this._say(`${this._playerName()} istatistikleri: ${parts.join(', ')}.`);
      return;
    }
    if (name === 'hitbox' || name === 'grid' || name === 'ray' || name === 'ai') {
      const current = Boolean(this.debugState[name]);
      const next = parsed.mode === null ? !current : Boolean(parsed.mode);
      this.debugState[name] = next;
      this._fire('debugState', { ...this.debugState });
      const labels = {
        hitbox: 'Hitboxlar',
        grid: 'Chunk izgarasi',
        ray: 'Isin cizgileri',
        ai: 'AI durum etiketleri'
      };
      this._say(`${labels[name]} ${next ? 'açıldı' : 'kapatıldı'}.`);
      return;
    }
    if (name === 'time') {
      if (parsed.action === 'get') {
        const parts = clockPartsFromMs(this._localNowMs(), this._dayLength());
        this._say(`Saat: ${parts.text} (${timePeriod(parts.hour)}).`);
        return;
      }
      this._setLocalTime(parsed.hour, parsed.minute);
      const textOut = formatClock(parsed.hour, parsed.minute);
      this._say(`Saat ${textOut} (${timePeriod(parsed.hour)}) olarak ayarlandi.`);
      return;
    }
    if (name === 'hp') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const targetName = this._playerName();
      if (parsed.amount === null) {
        this._say(`${targetName} cani: ${Math.ceil(Number(p.health) || 0)}/${p.maxHealth}.`);
        return;
      }
      const max = Number(p.maxHealth) > 0 ? Number(p.maxHealth) : 100;
      const clamped = Math.max(0, Math.min(max, Math.floor(parsed.amount)));
      if (p.setHealth) p.setHealth(clamped, max);
      this._say(`${targetName} cani ${clamped} yapildi.`);
      return;
    }
    if (name === 'heal') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const max = Number(p.maxHealth) > 0 ? Number(p.maxHealth) : 100;
      if (p.setHealth) p.setHealth(max, max);
      this._say(`${this._playerName()} cani dolduruldu (${max}/${max}).`);
      return;
    }
    if (name === 'invincible') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const current = Boolean(p.invincible);
      const next = parsed.mode === null ? !current : Boolean(parsed.mode);
      p.invincible = next;
      this._fire('playerInvincibleUpdate', { id: 'local', invincible: next });
      this._say(`${this._playerName()} dokunulmazlığı ${next ? 'açıldı' : 'kapatıldı'}.`);
      return;
    }
    if (name === 'give') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const itemId = String(parsed.itemId || '').trim();
      if (!getObjectDef(itemId)) {
        this._say(usageError('give', 'client', `Bilinmeyen eşya: ${itemId}.`));
        return;
      }
      const added = this._add(itemId, parsed.count);
      if (!(added > 0)) {
        this._say(`Envanter dolu; ${itemId} eklenemedi.`);
        return;
      }
      const extra = added < parsed.count
        ? ` (istenen ${parsed.count}, envanter siniri)`
        : '';
      this._say(`${this._playerName()} envanterine ${itemId} x${added} eklendi${extra}.`);
      return;
    }
    if (name === 'tp') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const tileSize = getGameData().tileSize || 32;
      let x;
      let y;
      if (parsed.mode === 'coords') {
        const world = tileToWorld(parsed.x, parsed.y, tileSize);
        x = world.x;
        y = world.y;
      } else {
        const dest = this._localPlayerTarget(parsed.destName);
        if (dest.error) { this._say(dest.error); return; }
        x = (Number(dest.player.x) || 0) + TELEPORT_BESIDE_OFFSET;
        y = Number(dest.player.y) || 0;
      }
      const p = target.player;
      if (p.setPosition) p.setPosition(x, y);
      if (this.scene && this.scene.playerNameText) {
        this.scene.playerNameText.setPosition(x, y - 44);
      }
      if (this.scene && this.scene.movementSync) this.scene.movementSync.reset();
      const tile = worldToTile(x, y, tileSize);
      this._say(`${this._playerName()} ışınlandı: (${tile.x}, ${tile.y}).`);
      return;
    }
    if (name === 'spawn') {
      const defs = getEnemyDefs() || {};
      if (!defs[parsed.enemyName]) {
        this._say(usageError('spawn', 'client', `Bilinmeyen yaratik tipi: ${parsed.enemyName}.`));
        return;
      }
      const tileSize = getGameData().tileSize || 32;
      let spawnX = Number(parsed.x);
      let spawnY = Number(parsed.y);
      if (!parsed.coordsDefaulted) {
        const world = tileToWorld(parsed.x, parsed.y, tileSize);
        spawnX = world.x;
        spawnY = world.y;
      }
      const created = this._spawnLocalEnemy(parsed.enemyName, parsed.count, spawnX, spawnY);
      const tile = worldToTile(spawnX, spawnY, tileSize);
      this._say(`${parsed.enemyName} x${created.length} doğuruldu (${tile.x}, ${tile.y}).`);
      return;
    }
    this._say(usageError('help', 'client'));
  }

  _localClockParts() {
    return clockPartsFromMs(this._localNowMs(), this._dayLength());
  }

  _localClock() {
    return this._localClockParts().text;
  }

  _snapshot() {
    return {
      slots: this.inventory,
      stats: { ...this.stats },
      drops: this.drops,
      cursor: this.cursor ? { ...this.cursor } : null
    };
  }

  // Toplanan kaynağa bağlı sayaçları artırır (JSON'daki "stats" tanımından).
  // "source" alanı olan sayaçlar yalnızca ilgili nesne kırıldığında artar.
  _creditResource(itemId, amount) {
    for (const stat of statsList()) {
      if (stat.resource === itemId && !stat.source) {
        this.stats[stat.id] = (this.stats[stat.id] || 0) + amount;
      }
    }
  }

  // Kırılan nesne türüne bağlı sayaçlar (ağaç / kütük ayrımı).
  _creditSource(kind, amount = 1) {
    for (const stat of statsList()) {
      if (stat.source === kind) this.stats[stat.id] = (this.stats[stat.id] || 0) + amount;
    }
  }

  _add(itemId, count) {
    const def = getObjectDef(itemId);
    if (!def) return 0;
    const limit = def.maxStack || getGameData().inventoryMaxStack;
    const defDur = def.durability && Number(def.durability.max) > 0 ? def.durability : null;
    let remaining = count;
    if (!defDur) {
      for (const slot of this.inventory) {
        if (remaining <= 0) break;
        if (slot && slot.itemId === itemId && slot.count < limit) {
          const take = Math.min(remaining, limit - slot.count);
          slot.count += take;
          remaining -= take;
        }
      }
    }
    for (let i = 0; i < this.inventory.length && remaining > 0; i++) {
      if (this.inventory[i] !== null) continue;
      const take = Math.min(remaining, limit);
      const stack = { itemId, count: take };
      if (defDur) stack.durability = Math.max(1, Math.floor(Number(defDur.max) || 1));
      this.inventory[i] = stack;
      remaining -= take;
    }
    const added = count - remaining;
    this._creditResource(itemId, added);
    this._fire('inventoryState', this._snapshot());
    return added;
  }

  _remove(itemId, count) {
    let remaining = count;
    for (let i = this.inventory.length - 1; i >= 0 && remaining > 0; i--) {
      const slot = this.inventory[i];
      if (!slot || slot.itemId !== itemId) continue;
      const take = Math.min(remaining, slot.count);
      slot.count -= take;
      remaining -= take;
      if (slot.count <= 0) this.inventory[i] = null;
    }
    return count - remaining;
  }

  // Tek oyunculu düşmana yumruk: mesafe/bekleme/hasar sunucuyla aynı kurallar.
  _playerAttack(data) {
    if (!data) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    const enemyId = data.enemyId || data.id;
    const index = this.localEnemies.findIndex((enemy) => enemy.id === enemyId);
    if (index === -1) return;
    const enemy = this.localEnemies[index];
    if ((Number(enemy.health) || 0) <= 0) return;
    const combat = getCombatDefs() || {};
    const attack = (combat.player && combat.player.attack) || {};
    const range = Number(attack.range) || 95;
    const cooldown = Number(attack.cooldownMs) || 420;
    const heldDef = player.heldItemId ? getObjectDef(player.heldItemId) : null;
    const usable = heldDef ? this._toolUsable(player.heldItemId) : false;
    const weaponBonus = heldDef && heldDef.weapon && usable
      ? Math.max(0, Number(heldDef.weapon.damageBonus) || 0)
      : 0;
    const damage = (Number(attack.damage) || 25) + weaponBonus;
    const now = Date.now();
    if (now - (this._lastAttackAt || 0) < cooldown) return;
    const distance = Math.hypot(enemy.x - player.x, enemy.y - player.y);
    if (distance > range) return;
    this._lastAttackAt = now;
    enemy.health = Math.max(0, (Number(enemy.health) || 0) - damage);
    if (heldDef && heldDef.weapon && usable) {
      this._wearTool(player.heldItemId, 1);
      this._fire('inventoryState', this._snapshot());
    }
    if (enemy.health <= 0) {
      this.localEnemies.splice(index, 1);
      this._recordEnemyKill(enemy);
      this._grantXp('killEnemy');
    }
    this._fire('enemiesUpdate', {
      t: now,
      enemies: this.localEnemies.map((entry) => ({ ...entry })),
      projectiles: []
    });
  }

  // Kesme tamamlandı: tanımdaki drop eşyası 1..countMax arası rastgele adet
  // yere serilir (sunucudaki davranışın yerel eşdeğeri).
  _harvest(data) {
    if (!data) return;
    const def = getObjectDef(data.kind);
    const drop = def && def.drop;
    const drops = [];
    if (drop) {
      const min = Math.max(1, Math.floor(drop.count || 1));
      const max = Math.max(min, Math.floor(drop.countMax || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) {
        drops.push({ id: `d${++this.dropSeq}`, itemId: drop.itemId, x: data.x, y: data.y, at: Date.now() });
      }
    }
    // Ekstra ganimet (ör. erzak sandığı): "loot" listesi de yere serpilir.
    if (def && Array.isArray(def.loot) && def.loot.length) {
      for (const entry of def.loot) {
        if (!entry || !getObjectDef(entry.itemId)) continue;
        const min = Math.max(1, Math.floor(Number(entry.count) || 1));
        const max = Math.max(min, Math.floor(Number(entry.countMax) || min));
        const count = min + Math.floor(Math.random() * (max - min + 1));
        for (let i = 0; i < count; i++) {
          drops.push({ id: `d${++this.dropSeq}`, itemId: entry.itemId, x: data.x, y: data.y, at: Date.now() });
        }
      }
    }
    if (drops.length) this.drops.push(...drops);
    // Sayaç: ağaç ve kütük ayrı sayılır (JSON'daki "source" alanı).
    this._creditSource(data.kind, 1);
    const heldId = this.scene && this.scene.player && this.scene.player.heldItemId;
    if (heldId) {
      const heldDef = getObjectDef(heldId);
      if (heldDef && heldDef.tool && heldDef.tool.action === 'chop') this._wearTool(heldId, 1);
    }
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
    if (data.kind === 'tree') {
      this.treesChopped += 1;
      this._unlockByTrigger('chop', (def) => (def.source || 'tree') === 'tree');
      this._grantXp('chopTree');
    } else {
      this._grantXp('chopLog');
    }
  }

  _breakdown(data) {
    const removed = this._remove(data.itemId, Math.max(0, Math.floor(data.n || 0)));
    const drops = [];
    for (let i = 0; i < removed; i++) {
      drops.push({ id: `d${++this.dropSeq}`, itemId: data.itemId, x: data.x, y: data.y, at: Date.now() });
    }
    this.drops.push(...drops);
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
  }

  // Yerdeki aynı türden eşyaları atomik olarak toplar. Envanter hepsini
  // alamıyorsa hiçbir değişiklik yapılmaz ve hiçbir drop kaldırılmaz.
  _takeDrop(id) {
    if (typeof id !== 'string') return;
    const index = this.drops.findIndex((drop) => drop && drop.id === id);
    if (index === -1) return;
    const target = this.drops[index];
    const player = this.scene && this.scene.player;
    const px = player ? Number(player.x) || 0 : 0;
    const py = player ? Number(player.y) || 0 : 0;
    const tx = Number(target.x) || 0;
    const ty = Number(target.y) || 0;
    const candidates = this.drops.filter((drop) => drop && drop.itemId === target.itemId && (
      drop.id === target.id ||
      Math.hypot((Number(drop.x) || 0) - px, (Number(drop.y) || 0) - py) <= PICKUP_RANGE ||
      Math.hypot((Number(drop.x) || 0) - tx, (Number(drop.y) || 0) - ty) <= PICKUP_TARGET_RANGE
    ));
    const total = candidates.length;
    if (total <= 0) return;
    const preview = this.inventory.map((slot) => (slot ? { ...slot } : null));
    const added = this._addToSlotArray(preview, target.itemId, total);
    if (added < total) {
      // Envanter dolu: hiçbir eşya alınmaz/kaldırılmaz; durum değişmeden bildirilir.
      this._fire('inventoryState', this._snapshot());
      this._fire('pickupResult', {
        ok: false, itemId: target.itemId, count: 0, removedIds: []
      });
      return;
    }
    this.inventory = preview;
    const removeIds = new Set(candidates.map((drop) => drop.id));
    const removedIds = candidates.map((drop) => drop.id);
    this.drops = this.drops.filter((drop) => !removeIds.has(drop.id));
    this._creditResource(target.itemId, total);
    this._fire('inventoryState', this._snapshot());
    for (const removedId of removedIds) this._fire('dropRemoved', { id: removedId });
    this._fire('pickupResult', {
      ok: true, itemId: target.itemId, count: total, removedIds
    });
  }

  // Tek oyunculu üretim: tarif doğrulanır, girdiler düşer, çıktı eklenir.
  // (Çok oyunculuda aynı işi sunucu yapar; bkz. server/game/InventoryStore.craft)
  _craft(data) {
    if (!data || typeof data.recipeId !== 'string') return;
    const recipe = getRecipe(data.recipeId);
    if (!recipe) return;
    const norm = (data.slots || []).map((slot) =>
      slot && slot.itemId ? { itemId: slot.itemId, count: Math.floor(slot.count) || 0 } : null
    );
    while (norm.length < 4) norm.push(null);
    for (let i = 0; i < 4; i++) {
      const want = recipe.inputs[i] || null;
      const got = norm[i];
      if (!want && !got) continue;
      if (!want || !got) return;
      if (want.itemId !== got.itemId || got.count < want.count) return;
    }
    for (const input of recipe.inputs) {
      let total = 0;
      for (const slot of this.inventory) {
        if (slot && slot.itemId === input.itemId) total += slot.count;
      }
      if (total < input.count) return;
    }
    if (recipe.repair) {
      const toolId = recipe.output.itemId;
      const def = getObjectDef(toolId);
      const dur = def && def.durability;
      if (!dur || !(Number(dur.max) > 0)) return;
      const max = Number(dur.max);
      const target = this.inventory.find((slot) => slot && slot.itemId === toolId
        && Number(slot.durability === undefined ? max : slot.durability) < max);
      if (!target) return;
      const materials = recipe.inputs.filter((input) => input.itemId !== toolId);
      for (const input of materials) {
        let total = 0;
        for (const slot of this.inventory) if (slot && slot.itemId === input.itemId) total += slot.count;
        if (total < input.count) return;
      }
      for (const input of materials) this._remove(input.itemId, input.count);
      const current = Number(target.durability === undefined ? max : target.durability) || 0;
      const boost = recipe.repairAmount > 0 ? recipe.repairAmount : Math.ceil(max * 0.35);
      target.durability = Math.min(max, current + boost);
      this.craftsMade += 1;
      this._unlockByTrigger('craft');
      this._unlockByTrigger('craft_item', (achievement) =>
        !achievement.itemId || achievement.itemId === toolId);
      this._grantXp('craft');
      this._fire('inventoryState', this._snapshot());
      return;
    }
    const removed = [];
    for (const input of recipe.inputs) {
      const got = this._remove(input.itemId, input.count);
      removed.push({ itemId: input.itemId, count: got });
      if (got < input.count) {
        for (const back of removed) {
          if (back.count > 0) this._addSilent(back.itemId, back.count);
        }
        this._fire('inventoryState', this._snapshot());
        return;
      }
    }
    const before = JSON.stringify(this.inventory);
    // Cikti objectDefs'te tanimli; normal ekleme yeterli.
    this._add(recipe.output.itemId, recipe.output.count);
    // Çıktı sığmadıysa (envanter dolu) işlemi geri al.
    if (JSON.stringify(this.inventory) === before) {
      for (const back of removed) {
        if (back.count > 0) this._addSilent(back.itemId, back.count);
      }
      this._fire('inventoryState', this._snapshot());
      return;
    }
    // _add zaten inventoryState yayinlar.
    this.craftsMade += 1;
    const outputId = recipe.output && recipe.output.itemId;
    if (outputId) this.craftedItems[outputId] = (this.craftedItems[outputId] || 0) + 1;
    this._unlockByTrigger('craft');
    this._unlockByTrigger('craft_item', (achievement) =>
      !achievement.itemId || achievement.itemId === outputId);
    this._grantXp('craft');
  }

  _addSilent(itemId, count) {
    const def = getObjectDef(itemId) || { maxStack: getGameData().inventoryMaxStack };
    const limit = def.maxStack || getGameData().inventoryMaxStack;
    const total = Math.max(0, Math.floor(Number(count) || 0));
    let remaining = total;
    for (const slot of this.inventory) {
      if (remaining <= 0) break;
      if (slot && slot.itemId === itemId && slot.count < limit) {
        const take = Math.min(remaining, limit - slot.count);
        slot.count += take;
        remaining -= take;
      }
    }
    for (let i = 0; i < this.inventory.length && remaining > 0; i++) {
      if (this.inventory[i] !== null) continue;
      const take = Math.min(remaining, limit);
      this.inventory[i] = { itemId, count: take };
      remaining -= take;
    }
    return total - remaining;
  }
}