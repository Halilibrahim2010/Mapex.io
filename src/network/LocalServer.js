// Sunucu yoksa devreye giren yerel (offline) mod. Aynı olay sözleşmesini
// taklit eder: envanter, düşen eşya ve dünya durumu bellekte tutulur.
// Böylece oyun backend olmadan da tek kişilik oynanabilir.
import {
  getObjectDef, getGameData, emptyStats, statsList, getEnemyDefs, getEnemiesGlobal,
  getAdminSettings, getCombatDefs, getAchievementsDefs, getProgressionDefs,
  getFishingDefs, getShopDefs, getShopSellDefs, getWeatherDefs,
  getWildlifeDefs, getWildlifeGlobal, getPingDefs
} from '../core/ObjectDefs.js';
import { getRecipe } from '../core/Crafting.js';
import {
  pickRespawnPoint, PICKUP_RANGE, PICKUP_TARGET_RANGE, isPointBlocked,
  dayInfoAt, bloodMoonPressure, WeatherTimeline, fishingRareMultiplier, ruinAt,
  steerDirection, chooseFleeTarget, pickWanderTarget, findWaterEdge,
  chooseDetour, spawnAllowed, meleeAttackProfile,
  craftingStationNearby, achievementProgress,
  isRangedWeapon, arrowFlightParams, arrowDamageAtDistance, distanceMultiplierAt,
  applyKnockback, applyDamageBoost, applyDamageBoostEffect, MAX_DROPS,
  isEnemyWindowActive, philosophyOf, meleeDamageMultiplier, packCountOf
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
    this._localEnemySpawnAcc = new Map();
    this._localAuraTicks = new Map();
    this._localBloodMoon = false;
    this.localProjectiles = [];
    this.localProjectileSeq = 0;
    // Vahşi hayat (offline): sunucudaki AnimalSystem'in yerel karşılığı.
    this.localAnimals = [];
    this.localAnimalSeq = 0;
    this.animalKillsByName = {};
    this._animalSpawnAcc = 0;
    this._lastAnimalBroadcastAt = 0;
    this._lastAnimalAttackAt = 0;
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
    this.killsByWeapon = {};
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
          projectiles: this._serializeLocalProjectiles()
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
      case 'achievementsProgress':
        this._fire('achievementProgress', { entries: this._achievementProgress() });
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
      case 'animalAttack':
        this._animalAttack(data);
        break;
      case 'playerShootArrow':
        this._shootArrow(data);
        break;
      case 'objectRemoved':
        this._fire('inventoryState', this._snapshot());
        break;
      case 'mapPingRequest': {
        if (this.dead) break;
        const cfg = getPingDefs();
        if (!cfg.enabled) break;
        const player = this.scene && this.scene.player;
        const x = Number(data && data.x);
        const y = Number(data && data.y);
        if (!player || !Number.isFinite(x) || !Number.isFinite(y)) break;
        const dist = Math.hypot(x - (Number(player.x) || 0), y - (Number(player.y) || 0));
        if (dist > cfg.range) break;
        const now = Date.now();
        if (now - (this._lastPingAt || 0) < cfg.cooldownMs) break;
        this._lastPingAt = now;
        this._fire('mapPing', {
          id: 'local',
          name: this._playerName(),
          x,
          y,
          at: now,
          durationMs: cfg.durationMs,
          color: cfg.color
        });
        break;
      }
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

  // Yere yeni eşya koyar ve tüm istemci tarafına bildirir. Sunucudaki
  // MAX_DROPS sınırı gibi en eski kayıtlar düşürülür ve dropRemoved yayılır.
  _pushDrops(drops) {
    if (!Array.isArray(drops) || !drops.length) return;
    this.drops.push(...drops);
    const evicted = [];
    while (this.drops.length > MAX_DROPS) {
      const removed = this.drops.shift();
      if (removed && removed.id) evicted.push(removed.id);
    }
    this._fire('dropsSpawned', { drops });
    for (const id of evicted) this._fire('dropRemoved', { id });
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
      const drop = { id: `d${++this.dropSeq}`, itemId: cursor.itemId, x, y, at: Date.now() };
      if (cursor.durability !== undefined) drop.durability = cursor.durability;
      drops.push(drop);
    }
    this._fire('inventoryState', this._snapshot());
    this._pushDrops(drops);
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

  // Meta verisiyle (dayanıklılık) yığın ekler; dayanıklı eşyalar birleşmez.
  _addStackToSlots(slots, stack) {
    if (!stack || !stack.itemId || !getObjectDef(stack.itemId)) return 0;
    const count = Math.max(0, Math.floor(Number(stack.count) || 0));
    if (count <= 0) return 0;
    const def = getObjectDef(stack.itemId);
    const dur = def && def.durability && Number(def.durability.max) > 0 ? def.durability : null;
    if (dur && stack.durability !== undefined) {
      const empty = slots.findIndex((slot) => slot === null);
      if (empty < 0) return 0;
      const entry = { itemId: stack.itemId, count, durability: Math.max(0, Number(stack.durability) || 0) };
      slots[empty] = entry;
      return count;
    }
    return this._addToSlotArray(slots, stack.itemId, count);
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
    const stack = { itemId: slot.itemId, count: slot.count };
    if (slot.durability !== undefined) stack.durability = Number(slot.durability) || 0;
    const added = this._addStackToSlots(chest.placed.items, stack);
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
    const stack = { itemId: slot.itemId, count: slot.count };
    if (slot.durability !== undefined) stack.durability = Number(slot.durability) || 0;
    const added = this._addStackToSlots(this.inventory, stack);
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
    if (defs.requiresItem) {
      const rodDef = getObjectDef(defs.requiresItem);
      const hasRod = this.inventory.some((slot) =>
        slot && slot.itemId === defs.requiresItem && slot.count > 0
        && (slot.durability === undefined || Number(slot.durability) > 0));
      if (!hasRod) return;
      if (rodDef && rodDef.durability && !this._toolUsable(defs.requiresItem)) return;
    }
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
    // Su kenarında değilse balık tutulamaz (sunucuyla aynı kural).
    if (!waterKind) return;
    const timeState = this._timeState();
    const weatherType = (timeState.weather && timeState.weather.type) || 'clear';
    // Tüy Yem gibi yemler: nadir av şansını çarpar ve başarılı avda bir adet
    // harcanır (sunucudaki InventoryStore.fish ile aynı kural).
    const lureSlot = this.inventory.find((slot) => {
      if (!slot || !slot.itemId || !(slot.count > 0)) return false;
      const item = getObjectDef(slot.itemId);
      return Boolean(item && item.lure && Number(item.lure.rareMultiplier) > 1);
    }) || null;
    const lureDef = lureSlot ? getObjectDef(lureSlot.itemId) : null;
    const lureMultiplier = lureDef && lureDef.lure
      ? Math.max(1, Number(lureDef.lure.rareMultiplier) || 1)
      : 1;
    const rareMultiplier = fishingRareMultiplier(
      defs, getWeatherDefs(), waterKind || 'lake', weatherType
    ) * lureMultiplier;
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
    let lureUsed = null;
    if (lureSlot && lureMultiplier > 1) {
      this._remove(lureSlot.itemId, 1);
      lureUsed = lureSlot.itemId;
    }
    this._fire('inventoryState', this._snapshot());
    const def = getObjectDef(chosen.itemId) || {};
    const caught = {
      itemId: chosen.itemId,
      name: def.name || chosen.itemId,
      count: added
    };
    if (lureUsed) caught.lureUsed = lureUsed;
    this._fire('fishCaught', caught);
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
    // Sunucuyla aynı bekleme süresi: çok hızlı tüketim reddedilir ve bildirilir.
    const nowMs = Date.now();
    const cooldown = Math.max(0, Number(cfg.cooldownMs) || 0);
    const elapsed = nowMs - (this._lastConsumeAt || 0);
    if (elapsed < cooldown) {
      this._fire('consumeFailed', {
        itemId: data.itemId,
        reason: 'cooldown',
        remainingMs: Math.max(1, cooldown - elapsed)
      });
      return;
    }
    const removed = this._remove(data.itemId, 1);
    if (removed < 1) {
      this._fire('consumeFailed', { itemId: data.itemId, reason: 'empty' });
      return;
    }
    this._lastConsumeAt = nowMs;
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
    if (cfg.damageBoost) applyDamageBoostEffect(cfg.damageBoost, nowMs, player);
    // Kırağı Bombası (offline): menzildeki düşmanlara aynı yavaşlatma kuralı.
    let slowedEnemies = 0;
    const area = cfg.areaSlow;
    const areaRadius = Math.max(16, Number(area && area.radius) || 0);
    const areaMult = Number(area && area.multiplier);
    const areaMs = Number(area && area.durationMs);
    if (area && areaRadius > 0 && areaMult > 0 && areaMult < 1 && areaMs > 0) {
      const nowMs = Date.now();
      for (const enemy of this.localEnemies || []) {
        if (!enemy || Number(enemy.health) <= 0) continue;
        if (Math.hypot(Number(enemy.x) - Number(player.x), Number(enemy.y) - Number(player.y)) > areaRadius) continue;
        const active = Number(enemy.slowUntil) > nowMs;
        enemy.slowUntil = Math.max(active ? Number(enemy.slowUntil) : nowMs, nowMs + areaMs);
        enemy.slowMultiplier = active
          ? Math.min(Number(enemy.slowMultiplier) || 1, areaMult)
          : areaMult;
        slowedEnemies += 1;
      }
    }
    this._fire('inventoryState', this._snapshot());
    this._fire('itemConsumed', {
      itemId: data.itemId,
      health: player.health,
      maxHealth: max,
      energy: Math.max(0, Number(cfg.energy) || 0),
      speedBoost: cfg.speedBoost || null,
      damageReduction: cfg.damageReduction || null,
      damageBoost: cfg.damageBoost || null,
      areaSlow: cfg.areaSlow || null,
      slowedEnemies
    });
  }

  // Her karede çağrılır (MainScene): gün dönümlerini, 5 gün başarımını ve
  // kamp ateşi şifasını izler.
  tick(deltaMs) {
    this._checkSurvivalDays();
    this._updateCampfireHeal(Number(deltaMs) || 0);
    this._updateRuinGuardians(Number(deltaMs) || 0);
    this._updateLocalEnemySpawns(Number(deltaMs) || 0);
    this._updateLocalEnemies(Number(deltaMs) || 0);
    this._updateLocalProjectiles(Number(deltaMs) || 0);
    this._updateLocalAnimals(Number(deltaMs) || 0);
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

  // --- Doğal düşman doğumu (offline) ---------------------------------------
  // Sunucudaki EnemySystem.updateSpawning/triggerBloodMoonBurst ile aynı
  // kurallar: zaman penceresi, kanlı ay hız/canlı çarpanı, sürü doğumu,
  // viewport dışına doğma ve görülüp uzaklaşınca/ömrü dolunca despawn.
  _enemyTimeToMinutes(value) {
    if (typeof value !== 'string' || !value.includes(':')) return null;
    const [h, m] = value.split(':').map((part) => Number(part));
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  _enemyWindowActive(spawn, minutes, bloodMoon) {
    if (!spawn || spawn.ruinGuardian) return false;
    return isEnemyWindowActive(spawn, minutes, { bloodMoon });
  }

  _localPlayerViewport(player) {
    const g = getEnemiesGlobal() || {};
    const vp = (player && player.viewport) || {};
    return {
      width: Number(vp.width) > 0 ? Number(vp.width) : (Number(g.defaultViewportWidth) || 960),
      height: Number(vp.height) > 0 ? Number(vp.height) : (Number(g.defaultViewportHeight) || 540)
    };
  }

  _localEnemyInsideViewport(player, enemy) {
    const vp = this._localPlayerViewport(player);
    const dx = Math.abs((Number(enemy.x) || 0) - (Number(player.x) || 0));
    const dy = Math.abs((Number(enemy.y) || 0) - (Number(player.y) || 0));
    return dx <= vp.width / 2 && dy <= vp.height / 2;
  }

  _pickLocalEnemySpawnPoint(player, config) {
    const g = getEnemiesGlobal() || {};
    const vp = this._localPlayerViewport(player);
    const buffer = g.spawnBuffer || {};
    const margin = Number(buffer.margin) >= 0 ? Number(buffer.margin) : 80;
    const extraRange = Number(buffer.extraRange) >= 0 ? Number(buffer.extraRange) : 140;
    const minDistance = Number(buffer.minDistance) || 240;
    const maxDistance = Number(buffer.maxDistance) || 0;
    const halfW = vp.width / 2;
    const halfH = vp.height / 2;
    const terrain = this.scene && this.scene.terrain;
    const biomes = config && config.spawn && Array.isArray(config.spawn.biomes)
      && config.spawn.biomes.length ? config.spawn.biomes : null;
    const rand = (min, max) => min + Math.random() * (max - min);

    // Biyom kısıtlı türler: sunucuyla aynı chunk halkası araması.
    if (biomes) {
      if (!terrain || typeof terrain.biomeAt !== 'function') return null;
      const chunkWorldSize = Number(terrain.gen && terrain.gen.worldSize) > 0
        ? Number(terrain.gen.worldSize) : 512;
      for (let ring = 1; ring <= 6; ring++) {
        const pcx = Math.floor(player.x / chunkWorldSize);
        const pcy = Math.floor(player.y / chunkWorldSize);
        const chunks = [];
        for (let cx = pcx - ring; cx <= pcx + ring; cx++) {
          for (let cy = pcy - ring; cy <= pcy + ring; cy++) {
            if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) !== ring) continue;
            const biome = terrain.biomeAt(cx, cy);
            if (biome && biomes.includes(biome)) chunks.push([cx, cy]);
          }
        }
        if (!chunks.length) continue;
        for (let attempt = 0; attempt < 48; attempt++) {
          const chunk = chunks[Math.floor(Math.random() * chunks.length) % chunks.length];
          const x = chunk[0] * chunkWorldSize + Math.random() * chunkWorldSize;
          const y = chunk[1] * chunkWorldSize + Math.random() * chunkWorldSize;
          if (Math.abs(x - player.x) <= halfW + margin
            && Math.abs(y - player.y) <= halfH + margin) continue;
          if (Math.hypot(x - player.x, y - player.y) < minDistance) continue;
          if (terrain && typeof terrain.isWaterAt === 'function'
            && terrain.isWaterAt(x, y)) continue;
          return { x, y };
        }
      }
      return null;
    }

    for (let attempt = 0; attempt < 10; attempt++) {
      const side = Math.floor(Math.random() * 4);
      const out = margin + Math.random() * extraRange;
      let x;
      let y;
      if (side === 0) {
        x = player.x + halfW + out;
        y = player.y + rand(-halfH, halfH);
      } else if (side === 1) {
        x = player.x - halfW - out;
        y = player.y + rand(-halfH, halfH);
      } else if (side === 2) {
        x = player.x + rand(-halfW, halfW);
        y = player.y + halfH + out;
      } else {
        x = player.x + rand(-halfW, halfW);
        y = player.y - halfH - out;
      }
      let dx = x - player.x;
      let dy = y - player.y;
      let dist = Math.hypot(dx, dy) || 1;
      if (dist < minDistance) {
        const scale = minDistance / dist;
        x = player.x + dx * scale;
        y = player.y + dy * scale;
        dx = x - player.x;
        dy = y - player.y;
        dist = Math.hypot(dx, dy) || 1;
      }
      if (maxDistance > 0 && dist > maxDistance) {
        const scale = maxDistance / dist;
        const cappedX = player.x + dx * scale;
        const cappedY = player.y + dy * scale;
        const inside = Math.abs(cappedX - player.x) <= halfW + margin * 0.25
          && Math.abs(cappedY - player.y) <= halfH + margin * 0.25;
        if (!inside) { x = cappedX; y = cappedY; }
      }
      if (terrain && typeof terrain.isWaterAt === 'function'
        && terrain.isWaterAt(x, y)) continue;
      return { x, y };
    }
    return null;
  }

  _spawnLocalEnemyForConfig(name, config, player, maxAlive) {
    const group = (config.spawn && config.spawn.group) || {};
    const alive = this.localEnemies.filter((enemy) => enemy && enemy.name === name).length;
    let count = 1;
    if (group.enabled) {
      const minSize = Math.max(1, Number(group.minSize) || 2);
      const maxSize = Math.max(minSize, Number(group.maxSize) || minSize);
      const capacity = Math.max(0, maxAlive - alive);
      if (capacity < minSize) return 0;
      count = Math.min(minSize + Math.floor(Math.random() * (maxSize - minSize + 1)), capacity);
    } else if (alive >= maxAlive) {
      return 0;
    }
    const point = this._pickLocalEnemySpawnPoint(player, config);
    if (!point) return 0;
    const created = this._spawnLocalEnemy(name, count, point.x, point.y);
    const now = Date.now();
    for (const enemy of created) {
      enemy.natural = true;
      enemy.createdAt = now;
      enemy.seenInside = false;
      enemy.outsideSince = null;
    }
    // Sürü üyeleri aynı noktada üst üste doğmasın: hafifçe dağıt.
    if (created.length > 1) {
      const spread = Number(group.spread) || 70;
      for (let i = 0; i < created.length; i++) {
        const angle = (i / created.length) * Math.PI * 2;
        const radius = spread * 0.4 * (0.6 + Math.random() * 0.5);
        created[i].x = point.x + Math.cos(angle) * radius;
        created[i].y = point.y + Math.sin(angle) * radius;
      }
    }
    return created.length;
  }

  _updateLocalEnemySpawns(deltaMs) {
    const player = this.scene && this.scene.player;
    if (!player || this.dead) return;
    const playerHealth = Number(player.health);
    if (Number.isFinite(playerHealth) && playerHealth <= 0) return;
    const dtSec = Math.max(0, Math.min(250, Number(deltaMs) || 0)) / 1000;
    if (dtSec <= 0) return;
    const defs = getEnemyDefs() || {};
    const g = getEnemiesGlobal() || {};
    const despawnGlobal = g.despawn || {};
    const state = this._timeState();
    const bloodMoon = Boolean(state.bloodMoon);
    const nowAbs = Date.now();
    const minutes = this._gameMinutes();
    let despawned = false;

    // 1) Doğal düşmanların despawn'ı: görülüp viewport dışında kalma / ömür.
    for (let i = this.localEnemies.length - 1; i >= 0; i--) {
      const enemy = this.localEnemies[i];
      if (!enemy || !enemy.natural) continue;
      const def = defs[enemy.name] || {};
      const despawn = { ...despawnGlobal, ...(def.despawn || {}) };
      const outsideMs = Number(despawn.outsideViewportMs) >= 0
        ? Number(despawn.outsideViewportMs) : 3500;
      const maxLifetime = Number(despawn.maxLifetimeMs) || 0;
      const unseenGraceMs = Number(despawn.unseenGraceMs) || 12000;
      const createdAt = Number(enemy.createdAt) || 0;
      if (maxLifetime > 0 && nowAbs - createdAt >= maxLifetime) {
        this.localEnemies.splice(i, 1);
        despawned = true;
        continue;
      }
      if (this._localEnemyInsideViewport(player, enemy)) {
        enemy.seenInside = true;
        enemy.outsideSince = null;
      } else {
        const graceExpired = enemy.seenInside || nowAbs - createdAt >= unseenGraceMs;
        if (graceExpired) {
          if (enemy.outsideSince === null || enemy.outsideSince === undefined) {
            enemy.outsideSince = nowAbs;
          }
          if (nowAbs - Number(enemy.outsideSince) >= outsideMs) {
            this.localEnemies.splice(i, 1);
            despawned = true;
          }
        }
      }
    }
    // Zaman penceresi kapanan doğal düşmanlar hemen silinmez; sunucudaki
    // gibi "leaving" işaretlenip oyuncudan uzaklaşarak ayrılır.
    for (const enemy of this.localEnemies) {
      if (!enemy || !enemy.natural) continue;
      const def = defs[enemy.name] || {};
      if (!def.spawn) continue;
      const shouldLeave = !this._enemyWindowActive(def.spawn, minutes, bloodMoon);
      if (Boolean(enemy.leaving) !== shouldLeave) {
        enemy.leaving = shouldLeave;
        despawned = true;
      }
    }
    if (despawned) {
      this._fire('enemiesUpdate', {
        t: nowAbs,
        enemies: this.localEnemies.map((entry) => ({ ...entry })),
        projectiles: this._serializeLocalProjectiles()
      });
    }
    const pressure = bloodMoon ? bloodMoonPressure(this._localNowMs(), this._dayLength()) : 0;
    const rateMult = bloodMoon ? 1.5 + pressure * 0.9 : 1;
    const aliveMult = bloodMoon ? 1.4 + pressure * 0.6 : 1;
    const maxAliveFor = (config) => {
      const base = Math.max(1, Number(config.spawn && config.spawn.maxAlive) || 1);
      return bloodMoon ? Math.max(base, Math.ceil(base * aliveMult)) : base;
    };
    // Toplam doğal yaratık tavanı (sunucudaki maxNaturalAlive ile aynı kural).
    const globalCap = Math.max(0, Number(g.maxNaturalAlive) || 0);
    const naturalAlive = () => this.localEnemies.filter((enemy) => enemy && enemy.natural
      && !enemy.ruinId).length;

    // 2) Kanlı aya girer girmez tüm türlerden ani doğum dalgası. Önce her
    // türden en az bir tane, sonra tavan dahilinde doldur.
    if (bloodMoon && !this._localBloodMoon) {
      const naturalNames = Object.keys(defs).filter((name) => {
        const config = defs[name];
        return config && config.spawn && !config.spawn.ruinGuardian;
      });
      for (const name of naturalNames) {
        if (this.localEnemies.some((enemy) => enemy && enemy.name === name)) continue;
        this._spawnLocalEnemyForConfig(name, defs[name], player, maxAliveFor(defs[name]));
        this._localEnemySpawnAcc.set(name, 0);
      }
      for (const name of naturalNames) {
        const config = defs[name];
        const target = maxAliveFor(config);
        let guard = 0;
        while (this.localEnemies.filter((enemy) => enemy && enemy.name === name).length < target
          && guard++ < target + 6) {
          if (globalCap > 0 && naturalAlive() >= globalCap) break;
          if (this._spawnLocalEnemyForConfig(name, config, player, target) <= 0) break;
        }
        this._localEnemySpawnAcc.set(name, 0);
      }
    }
    this._localBloodMoon = bloodMoon;

    // 3) Zaman penceresine göre yavaş doğum.
    for (const name of Object.keys(defs)) {
      const config = defs[name];
      if (!config || !config.spawn || config.spawn.ruinGuardian) {
        this._localEnemySpawnAcc.set(name, 0);
        continue;
      }
      if (!this._enemyWindowActive(config.spawn, minutes, bloodMoon)) {
        this._localEnemySpawnAcc.set(name, 0);
        continue;
      }
      const rate = Math.max(0, Number(config.spawn.ratePerSecond) || 0) * rateMult;
      if (rate <= 0) continue;
      const maxAlive = maxAliveFor(config);
      let acc = (this._localEnemySpawnAcc.get(name) || 0) + rate * dtSec;
      if (this.localEnemies.filter((enemy) => enemy && enemy.name === name).length >= maxAlive) {
        this._localEnemySpawnAcc.set(name, Math.min(acc, 1));
        continue;
      }
      while (acc >= 1) {
        if (this.localEnemies.filter((enemy) => enemy && enemy.name === name).length >= maxAlive) break;
        if (globalCap > 0 && naturalAlive() >= globalCap) {
          acc = Math.min(acc, 0.5);
          break;
        }
        acc -= 1;
        if (this._spawnLocalEnemyForConfig(name, config, player, maxAlive) <= 0) {
          acc = Math.min(acc + 0.1, 1);
          break;
        }
      }
      this._localEnemySpawnAcc.set(name, Math.min(acc, 1));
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
    const tetherRadius = Math.max(80, Number(spawnCfg.guardianLeashRadius) || 360);
    const persistMs = Number.isFinite(Number(spawnCfg.guardianPersistMs))
      ? Math.max(0, Number(spawnCfg.guardianPersistMs))
      : 600000;
    const active = new Map();
    for (const site of this._ruinSiteCache.sites) {
      const dist = Math.hypot(site.x - player.x, site.y - player.y);
      active.set(site.id, { site, near: dist <= detectRange });
    }
    // Oyuncu uzaklaştı diye bekçiler hemen silinmez: harabede nöbette kalırlar.
    // Yalnızca uzun süre (guardianPersistMs) kimse yaklaşmayan harabe temizlenir.
    for (const [siteId, state] of Array.from(this._ruinState.entries())) {
      if (active.has(siteId)) continue;
      const lastNearAt = Number(state.lastNearAt) || 0;
      if (lastNearAt > 0 && now - lastNearAt <= persistMs) continue;
      this.localEnemies = this.localEnemies.filter((e) => e.ruinId !== siteId);
      this._ruinState.delete(siteId);
    }
    for (const [siteId, entry] of active.entries()) {
      const { site, near } = entry;
      const alive = this.localEnemies.filter((e) => e.ruinId === siteId);
      let state = this._ruinState.get(siteId);
      if (!state) {
        state = { nextAt: 0, hadAlive: false, lastNearAt: 0 };
        this._ruinState.set(siteId, state);
      }
      if (near) state.lastNearAt = now;
      if (!near) continue;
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
          spawned.homeX = site.x;
          spawned.homeY = site.y;
          spawned.tetherRadius = tetherRadius;
        }
      }
      state.hadAlive = count > 0;
    }
  }

  // Çevrimdışı oyuncu hasarı: canı düşürür ve sunucu yolundaki
  // NetworkManager geri bildirimiyle aynı hasar sayısı + darbe sesini
  // (260 ms kısıtlı) tetikler. Ölümcül vuruşta sayı/ses yoktur; ölüm ekranı
  // onLocalHealthChanged üzerinden açılır.
  _damageLocalPlayer(amount, cause = null) {
    const player = this.scene && this.scene.player;
    if (!player) return null;
    const loss = Math.max(0, Number(amount) || 0);
    const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
    const previous = Number(player.health) || 0;
    const next = Math.max(0, previous - loss);
    if (player.setHealth) player.setHealth(next, max, cause);
    else player.health = next;
    const lost = previous - next;
    if (lost > 0 && next > 0) {
      if (this.scene.spawnDamageText) {
        this.scene.spawnDamageText(player.x, player.y - 44, lost, 'player');
      }
      const now = Date.now();
      if (now - (this._lastHurtFeedbackAt || 0) > 260) {
        this._lastHurtFeedbackAt = now;
        if (this.scene.sfx && this.scene.sfx.hurt) this.scene.sfx.hurt();
      }
    }
    return next;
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
    const nowMs = Date.now();
    // Hava durumu fark etme menzilini etkiler (sunucudaki weatherDetectionMult
    // ile aynı kural): yağmurda/karda yaratıklar oyuncuyu daha zor fark eder.
    const weatherType = (this._timeState().weather && this._timeState().weather.type) || 'clear';
    const weatherEffects = (getWeatherDefs() || {}).effects || {};
    const weatherEffect = weatherEffects[weatherType] || {};
    const detectionMult = Number(weatherEffect.enemyDetectionMultiplier) > 0
      ? Number(weatherEffect.enemyDetectionMultiplier) : 1;
    // Yerleştirilmiş aura nesneleri: Kırağı Totemi yavaşlatır, Kor Totemi
    // menzildeki düşmanlara periyodik hasar verir (sunucu EnemySystem paritesi).
    const auras = [];
    const damageAuras = [];
    const activeDamageKeys = new Set();
    for (const entry of this.placed || []) {
      if (!entry || !entry.itemId) continue;
      const placedDef = getObjectDef(entry.itemId);
      const aura = placedDef && placedDef.placeable && placedDef.placeable.aura;
      if (!aura) continue;
      const radius = Math.max(16, Number(aura.radius) || 160);
      if (aura.kind === 'slowEnemies') {
        const slowMul = Number(aura.slow && aura.slow.multiplier);
        const slowMs = Number(aura.slow && aura.slow.durationMs);
        if (!(slowMul > 0 && slowMul < 1) || !(slowMs > 0)) continue;
        auras.push({ x: Number(entry.x) || 0, y: Number(entry.y) || 0, radius, slowMul, slowMs });
      } else if (aura.kind === 'damageEnemies') {
        const damagePerSecond = Number(aura.damagePerSecond);
        if (!(damagePerSecond > 0)) continue;
        const tickMs = Math.max(100, Math.min(5000, Math.floor(Number(aura.tickMs) || 500)));
        const key = entry.id || `${Math.round(Number(entry.x) || 0)}:${Math.round(Number(entry.y) || 0)}:${entry.itemId}`;
        activeDamageKeys.add(key);
        damageAuras.push({
          key,
          x: Number(entry.x) || 0,
          y: Number(entry.y) || 0,
          radius,
          tickMs,
          damage: Math.max(1, damagePerSecond * tickMs / 1000)
        });
      }
    }
    for (const key of Array.from(this._localAuraTicks.keys())) {
      if (!activeDamageKeys.has(key)) this._localAuraTicks.delete(key);
    }
    let changed = false;
    let killedByAura = false;
    if (damageAuras.length) {
      for (const aura of damageAuras) {
        const last = this._localAuraTicks.get(aura.key);
        if (last === undefined) {
          this._localAuraTicks.set(aura.key, nowMs);
          continue;
        }
        if (nowMs - last < aura.tickMs) continue;
        this._localAuraTicks.set(aura.key, nowMs);
        for (let i = this.localEnemies.length - 1; i >= 0; i--) {
          const enemy = this.localEnemies[i];
          if (!enemy || (Number(enemy.health) || 0) <= 0) continue;
          if (Math.hypot(enemy.x - aura.x, enemy.y - aura.y) > aura.radius) continue;
          enemy.health = Math.max(0, (Number(enemy.health) || 0) - aura.damage);
          changed = true;
          if (enemy.health <= 0) {
            this.localEnemies.splice(i, 1);
            this._recordEnemyKill(enemy, 'ember_totem');
            this._grantXp('killEnemy');
            killedByAura = true;
          }
        }
      }
    }
    for (const enemy of this.localEnemies) {
      let moved = false;
      for (const aura of auras) {
        if (Math.hypot(enemy.x - aura.x, enemy.y - aura.y) > aura.radius) continue;
        const active = Number(enemy.slowUntil) > nowMs;
        enemy.slowUntil = Math.max(active ? Number(enemy.slowUntil) : nowMs, nowMs + aura.slowMs);
        enemy.slowMultiplier = active
          ? Math.min(Number(enemy.slowMultiplier) || 1, aura.slowMul)
          : aura.slowMul;
        break;
      }
      const def = defs[enemy.name] || {};
      const ai = def.ai || {};
      const dx = player.x - enemy.x;
      const dy = player.y - enemy.y;
      const dist = Math.hypot(dx, dy) || 1;
      const detect = (Number(ai.detectionRange) || 500) * detectionMult;
      // Harabe bekçisi yuva bağlama: harabeden tetherRadius'tan fazla
      // uzaklaşmak isterse yönü yuvaya döner; oyuncu da çemberin uzağındaysa
      // onu kovalamaz.
      const tetherRadius = enemy.ruinId
        ? (Number(enemy.tetherRadius) || Math.max(80, Number(def.spawn && def.spawn.guardianLeashRadius) || 360))
        : 0;
      let moveDx = dx;
      let moveDy = dy;
      let moveDist = dist;
      let movingHome = false;
      let chasing = dist <= detect;
      if (tetherRadius > 0 && Number.isFinite(Number(enemy.homeX))) {
        const homeDx = enemy.x - enemy.homeX;
        const homeDy = enemy.y - enemy.homeY;
        const fromHome = Math.hypot(homeDx, homeDy);
        if (fromHome >= tetherRadius) {
          // Sınır aşıldı: oyuncu ne kadar yakın olursa olsun yuvaya dön.
          moveDx = -homeDx;
          moveDy = -homeDy;
          moveDist = Math.max(1, fromHome);
          movingHome = true;
          chasing = true;
        } else if (Math.hypot(player.x - enemy.homeX, player.y - enemy.homeY) > tetherRadius + 100) {
          // Oyuncu dairenin dışında: bekçi yerinde kalır.
          chasing = false;
        }
      }
      // Zaman penceresi kapanan düşman saldırmaz, oyuncudan uzaklaşarak ayrılır.
      let leaveFactor = 1;
      if (enemy.leaving) {
        movingHome = true;
        moveDx = -dx;
        moveDy = -dy;
        moveDist = dist;
        chasing = true;
        leaveFactor = Number(((getEnemiesGlobal() || {}).despawn || {}).leaveSpeedFactor) || 1.15;
      }
      if (!chasing) continue;
      const philosophy = philosophyOf(def);
      if (!enemy.philosophy) enemy.philosophy = philosophy.id;
      const blockedAtLocal = (px, py) => Boolean(this.scene && this.scene.terrain
        && typeof this.scene.terrain.isWaterAt === 'function' && this.scene.terrain.isWaterAt(px, py));
      // Kırağı Cadısı: çok yaklaşan oyuncudan ışınlanarak kaçar.
      if (!enemy.leaving && philosophy.id === 'frostWeaver') {
        const triggerRange = Number(philosophy.blinkTriggerRange) || 100;
        const cd = Math.max(800, Number(philosophy.blinkCooldownMs) || 4200);
        if (enemy.nextBlinkAt === undefined) enemy.nextBlinkAt = nowMs + cd;
        if (dist < triggerRange && nowMs >= enemy.nextBlinkAt) {
          const distOut = Math.max(60, Number(philosophy.blinkDistance) || 130);
          const maxOut = Math.max(distOut, Number(philosophy.blinkMaxRange) || 320);
          const baseAngle = Math.atan2(enemy.y - player.y, enemy.x - player.x);
          for (let i = 0; i < 10; i++) {
            const offset = (i === 0 ? 0 : (i % 2 === 1 ? 1 : -1) * Math.ceil(i / 2) * 0.5);
            const angle = baseAngle + offset;
            const nx = enemy.x + Math.cos(angle) * distOut;
            const ny = enemy.y + Math.sin(angle) * distOut;
            const playerDist = Math.hypot(nx - player.x, ny - player.y);
            if (playerDist > maxOut || playerDist < triggerRange * 0.7) continue;
            if (blockedAtLocal(nx, ny)) continue;
            enemy.x = nx;
            enemy.y = ny;
            enemy.nextBlinkAt = nowMs + cd;
            changed = true;
            break;
          }
        }
      }
      // Kum Hayaleti: kumda kaybolup oyuncunun yanında yeniden belirir.
      if (!enemy.leaving && philosophy.id === 'sandMirage') {
        const cd = Math.max(1200, Number(philosophy.dashCooldownMs) || 4800);
        if (enemy.nextMirageAt === undefined) enemy.nextMirageAt = nowMs + cd;
        const dashRange = Math.max(80, Number(philosophy.dashRange) || 330);
        const dashMin = Math.max(1, Number(philosophy.dashMinRange) || 90);
        if (nowMs >= enemy.nextMirageAt && dist <= dashRange && dist >= dashMin && !enemy.leaving) {
          const offset = Math.max(24, Number(philosophy.dashOffset) || 70);
          const baseAngle = Math.atan2(enemy.y - player.y, enemy.x - player.x);
          for (let i = 0; i < 8; i++) {
            const angle = baseAngle + (i % 2 === 0 ? 1 : -1) * (Math.PI / 2 + Math.floor(i / 2) * 0.35);
            const nx = player.x + Math.cos(angle) * offset;
            const ny = player.y + Math.sin(angle) * offset;
            if (blockedAtLocal(nx, ny)) continue;
            if (Math.hypot(nx - enemy.x, ny - enemy.y) > dashRange + 40) continue;
            enemy.x = nx;
            enemy.y = ny;
            enemy.nextMirageAt = nowMs + cd;
            changed = true;
            break;
          }
        }
      }
      const slowActive = Number(enemy.slowUntil) > nowMs;
      const slowMul = slowActive ? Number(enemy.slowMultiplier) : 1;
      const slowFactor = Number.isFinite(slowMul) && slowMul > 0 && slowMul < 1 ? slowMul : 1;
      const speed = (Number(def.stats && def.stats.speed) || 70) * slowFactor * leaveFactor;
      const attackCfg = def.attack || {};
      const ranged = attackCfg.type === 'ranged';
      const attackRange = Number(attackCfg.range) || 60;
      const minRange = ranged ? Math.max(0, Number(attackCfg.minRange) || 0) : 0;
      const terrain = this.scene.terrain;
      const moveEnemy = (mx, my, len) => {
        const nextX = enemy.x + (mx / Math.max(1, len)) * speed * dt;
        const nextY = enemy.y + (my / Math.max(1, len)) * speed * dt;
        if (!terrain || typeof terrain.isWaterAt !== 'function' || !terrain.isWaterAt(nextX, nextY)) {
          enemy.x = nextX;
          enemy.y = nextY;
          enemy.facingLeft = mx < 0;
          enemy.anim = 'walk';
          moved = true;
          changed = true;
        }
      };
      if (movingHome || dist > attackRange) {
        moveEnemy(moveDx, moveDy, moveDist);
      } else if (ranged && dist < minRange) {
        // Kiter: çok yaklaşan oyuncudan uzaklaşarak mesafe korur.
        moveEnemy(-dx, -dy, dist);
      }
      const retreatUntil = Number(enemy.retreatUntil) || 0;
      const retreating = !enemy.leaving && retreatUntil > Date.now();
      if (retreating) {
        // Gece Avcısı vuruştan sonra kısa süre geri çekilir.
        moveEnemy(-dx, -dy, dist);
      }
      const shouldAttack = !movingHome
        && !retreating
        && dist <= attackRange
        && (!ranged || dist >= minRange * 0.75);
      if (shouldAttack && Date.now() - (enemy.lastAttackAt || 0) >= (Number(attackCfg.cooldownMs) || 1200)) {
        const attackNow = Date.now();
        const duration = Number(attackCfg.animationDurationMs) || 400;
        enemy.lastAttackAt = attackNow;
        // Sunucudaki startEnemyAttack ile aynı animasyon alanları: istemci
        // attackSeq değişiminde saldırı animasyonunu oynatır.
        enemy.attackUntil = attackNow + duration;
        enemy.attackSeq = (Number(enemy.attackSeq) || 0) + 1;
        enemy.anim = attackCfg.animation || (ranged ? 'throw' : 'punch');
        enemy.facingLeft = player.x < enemy.x;
        changed = true;
        if (ranged) {
          // Kor Topçusu uzaktayken yelpaze atışı yapar.
          const salvoMin = Number(philosophy.salvoMinDistance) || 200;
          const count = philosophy.id === 'emberArtillery'
            ? Math.max(1, Math.min(5, Math.floor(Number(philosophy.salvoCount) || 1)))
            : 1;
          const spread = philosophy.id === 'emberArtillery'
            ? Math.max(0, Math.min(0.6, Number(philosophy.salvoSpreadRad) || 0)) : 0;
          const damageScale = count > 1
            ? Math.max(0.35, Number(philosophy.salvoDamageMult) || 0.7) : 1;
          const shots = (count > 1 && dist >= salvoMin) ? count : 1;
          for (let shot = 0; shot < shots; shot++) {
            const offset = shots > 1 ? spread * (shot - (shots - 1) / 2) : 0;
            if (this._shootLocalEnemyProjectile(enemy, def, player, { angleOffset: offset, damageScale })) changed = true;
          }
        } else {
          let damage = Math.max(0, Number(def.stats && def.stats.damage) || 0);
          const homeWithin = tetherRadius > 0 && Number.isFinite(Number(enemy.homeX))
            && Math.hypot(enemy.x - enemy.homeX, enemy.y - enemy.homeY) <= tetherRadius;
          const pack = packCountOf(this.localEnemies, enemy, def);
          damage *= meleeDamageMultiplier(def, enemy, { target: player, packCount: pack, withinHome: homeWithin });
          if (philosophy.id === 'nightStalker') {
            // Yalnızca arkadan vuruşta (oyuncu ters yöne bakarken) geri çekilir.
            const playerLook = player.facingLeft;
            const behind = (playerLook === true && enemy.x > player.x + 8)
              || (playerLook === false && enemy.x < player.x - 8);
            const retreatMs = Math.max(0, Number(philosophy.retreatMs) || 0);
            if (behind && retreatMs > 0) enemy.retreatUntil = attackNow + retreatMs;
          }
          if (damage > 0) {
            this._damageLocalPlayer(damage, { kind: 'enemy', name: enemy.name || null });
          }
        }
      }
      const attackCooldownMs = Number(attackCfg.cooldownMs) || 1200;
      const attackingNow = Number(enemy.attackUntil) > Date.now();
      if (!attackingNow && !moved && enemy.anim !== 'idle') {
        enemy.anim = 'idle';
        changed = true;
      }
      // Sunucudaki EnemySystem.update ile aynı AI durum etiketleri (/ai debug).
      let nextAi;
      if (enemy.leaving) nextAi = 'LEAVING';
      else if (attackingNow) nextAi = 'ATTACK';
      else if (Date.now() - (enemy.lastAttackAt || 0) < attackCooldownMs) nextAi = 'COOLDOWN';
      else nextAi = 'CHASE';
      const nextTargetId = !enemy.leaving ? 'local' : null;
      const nextTargetName = nextTargetId ? this._playerName() : null;
      if (enemy.aiState !== nextAi
        || (enemy.targetId || null) !== nextTargetId
        || (enemy.targetName || null) !== nextTargetName) {
        enemy.aiState = nextAi;
        enemy.targetId = nextTargetId;
        enemy.targetName = nextTargetName;
        changed = true;
      }
    }
    const now = Date.now();
    if (changed && (killedByAura || now - this._lastLocalEnemyBroadcastAt > 150)) {
      this._lastLocalEnemyBroadcastAt = now;
      this._fire('enemiesUpdate', {
        t: now,
        enemies: this.localEnemies.map((entry) => ({ ...entry })),
        projectiles: this._serializeLocalProjectiles()
      });
    }
  }

  _serializeLocalProjectiles() {
    return this.localProjectiles.map((p) => {
      const out = {
        id: p.id,
        kind: p.kind || 'arrow',
        x: Math.round(p.x * 100) / 100,
        y: Math.round(p.y * 100) / 100,
        vx: Math.round(p.vx * 100) / 100,
        vy: Math.round(p.vy * 100) / 100,
        radius: p.radius,
        texture: p.texture || null,
        scale: p.scale || null
      };
      if (p.kind === 'enemy') {
        if (Number.isFinite(Number(p.color))) out.color = Number(p.color);
        if (Number.isFinite(Number(p.outlineColor))) out.outlineColor = Number(p.outlineColor);
      }
      return out;
    });
  }

  // Offline menzilli düşman atışı (ör. Kırağı Cadısı buz mermisi): sunucudaki
  // EnemySystem'in mermi alanlarını aynı adlarla üretir; yavaşlatma etkisi de
  // mermiyle taşınır.
  _shootLocalEnemyProjectile(enemy, def, player, options = {}) {
    if (!enemy || !def || !player) return null;
    const attackCfg = def.attack || {};
    const projCfg = attackCfg.projectile || {};
    const angleOffset = Number(options.angleOffset) || 0;
    const damageScale = Number(options.damageScale) > 0 ? Number(options.damageScale) : 1;
    const speed = Math.max(1, Number(projCfg.speed) || 240);
    const originOffset = Number(projCfg.originOffset) || 20;
    const dx = (Number(player.x) || 0) - enemy.x;
    const dy = (Number(player.y) || 0) - enemy.y;
    const len = Math.hypot(dx, dy);
    const rawX = len > 1e-3 ? dx / len : (enemy.facingLeft ? -1 : 1);
    const rawY = len > 1e-3 ? dy / len : 0;
    const baseAngle = Math.atan2(rawY, rawX) + angleOffset;
    const dirX = Math.cos(baseAngle);
    const dirY = Math.sin(baseAngle);
    const now = Date.now();
    const proj = {
      id: `le${++this.localProjectileSeq}`,
      kind: 'enemy',
      ownerId: enemy.id,
      enemyName: enemy.name,
      startX: enemy.x + dirX * originOffset,
      startY: enemy.y + dirY * originOffset,
      x: enemy.x + dirX * originOffset,
      y: enemy.y + dirY * originOffset,
      vx: dirX * speed,
      vy: dirY * speed,
      radius: Number(projCfg.radius) || 8,
      color: Number(projCfg.color) || 0x7fdcf2,
      outlineColor: Number(projCfg.outlineColor) || 0xd6f6ff,
      damage: (Number(def.stats && def.stats.damage) || Number(attackCfg.damage) || 10) * damageScale,
      slow: projCfg.slow || null,
      texture: projCfg.texture || null,
      scale: projCfg.scale || null,
      expiresAt: now + (Number(projCfg.lifespanMs) || 2500)
    };
    this.localProjectiles.push(proj);
    return proj;
  }

  _shootArrow(data) {
    if (this.dead) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    const heldId = player.heldItemId;
    const heldDef = heldId ? getObjectDef(heldId) : null;
    if (!isRangedWeapon(heldDef)) return;
    if (heldDef.durability && !this._toolUsable(heldId)) {
      this._fire('bowError', { code: 'broken' });
      return;
    }
    const weapon = heldDef.weapon || {};
    const ammoItem = weapon.ammoItem || 'arrow';
    const hasAmmo = this.inventory.some((slot) => slot && slot.itemId === ammoItem && slot.count > 0);
    if (!hasAmmo) {
      this._fire('bowError', { code: 'no_arrows', ammoItem });
      return;
    }
    const now = Date.now();
    const cooldown = Math.max(80, Number(weapon.cooldownMs) || 320);
    if (now - (this._lastAttackAt || 0) < cooldown) return;

    const px = Number(player.x) || 0;
    const py = Number(player.y) || 0;
    const targetX = Number.isFinite(Number(data && data.targetX)) ? Number(data.targetX) : (px + (player.facingLeft ? -100 : 100));
    const targetY = Number.isFinite(Number(data && data.targetY)) ? Number(data.targetY) : py;
    const dx = targetX - px;
    const dy = targetY - py;
    const len = Math.hypot(dx, dy);
    const dirX = len > 1e-3 ? dx / len : (player.facingLeft ? -1 : 1);
    const dirY = len > 1e-3 ? dy / len : 0;

    const charge = Math.max(0, Math.min(1, Number(data && data.charge) || 0));
    const ammoDef = getObjectDef(ammoItem);
    const rangeLimit = data && data.rangeLimit !== undefined ? data.rangeLimit : null;
    const params = arrowFlightParams(heldDef, ammoDef, charge, rangeLimit);

    this._lastAttackAt = now;
    this._remove(ammoItem, 1);
    if (heldDef.durability) this._wearTool(heldId, 1);
    this._fire('inventoryState', this._snapshot());

    const proj = {
      id: `la${++this.localProjectileSeq}`,
      kind: 'arrow',
      weaponId: heldId || 'bow',
      startX: px,
      startY: py,
      x: px + dirX * params.originOffset,
      y: py + 6 + dirY * params.originOffset,
      vx: dirX * params.speed,
      vy: dirY * params.speed,
      radius: params.radius,
      hitRadius: params.hitRadius,
      baseDamage: params.baseDamage,
      distanceDamage: params.distanceDamage,
      maxRange: params.maxRange,
      texture: params.texture,
      scale: params.scale,
      charge: params.charge,
      expiresAt: now + params.lifespanMs
    };
    this.localProjectiles.push(proj);
    this._fire('arrowShot', {
      id: proj.id,
      shooterId: 'local',
      x: proj.x,
      y: proj.y,
      angle: Math.atan2(proj.vy, proj.vx),
      charge: proj.charge
    });
    this._fire('enemiesUpdate', {
      t: now,
      enemies: this.localEnemies.map((entry) => ({ ...entry })),
      projectiles: this._serializeLocalProjectiles()
    });
  }

  _segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  _updateLocalProjectiles(deltaMs) {
    if (!this.localProjectiles.length) return;
    const dt = Math.max(0, Math.min(120, Number(deltaMs) || 16.7)) / 1000;
    const now = Date.now();
    let animalsChanged = false;
    for (let i = this.localProjectiles.length - 1; i >= 0; i--) {
      const p = this.localProjectiles[i];
      const prevX = p.x;
      const prevY = p.y;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      // Düşman mermisi (buz topu vb.): oyuncuya çarpınca hasar + yavaşlatma.
      if (p.kind === 'enemy') {
        if (now >= p.expiresAt) {
          this.localProjectiles.splice(i, 1);
          continue;
        }
        const player = this.scene && this.scene.player;
        if (player && !this.dead) {
          const hitRadius = Math.max(16, (Number(p.radius) || 8) + 24);
          const px = Number(player.x) || 0;
          const py = Number(player.y) || 0;
          if (Math.hypot(px - p.x, py - p.y) <= hitRadius) {
            const current = Number(player.health);
            if (!(current > 0)) {
              this.localProjectiles.splice(i, 1);
              continue;
            }
            let damage = Math.max(0, Number(p.damage) || 0);
            if (player.armorUntil && Number(player.armorUntil) > now) {
              const mult = Number(player.armorMultiplier);
              if (Number.isFinite(mult) && mult > 0 && mult < 1) damage *= mult;
            }
            if (p.slow && player.applySlow) {
              player.applySlow(p.slow.multiplier, p.slow.durationMs);
            }
            this._damageLocalPlayer(damage, { kind: 'enemy', name: p.enemyName || null });
            this.localProjectiles.splice(i, 1);
            continue;
          }
        }
        continue;
      }
      const traveled = Math.hypot(p.x - p.startX, p.y - p.startY);
      if (traveled >= p.maxRange || now >= p.expiresAt) {
        this.localProjectiles.splice(i, 1);
        continue;
      }
      const hitPad = Math.max(10, Number(p.hitRadius) || 20);
      let hit = false;

      // Düşman isabeti
      for (let ei = this.localEnemies.length - 1; ei >= 0; ei--) {
        const enemy = this.localEnemies[ei];
        if (!enemy || (Number(enemy.health) || 0) <= 0) continue;
        if (this._segDist(enemy.x, enemy.y, prevX, prevY, p.x, p.y) > hitPad + 24) continue;
        const hitDist = Math.hypot(enemy.x - p.startX, enemy.y - p.startY);
        const damage = arrowDamageAtDistance(p.baseDamage, hitDist, p.distanceDamage);
        const mult = distanceMultiplierAt(hitDist, p.distanceDamage);
        enemy.health = Math.max(0, (Number(enemy.health) || 0) - damage);
        this._fire('arrowHit', {
          x: enemy.x,
          y: enemy.y,
          damage,
          distance: Math.round(hitDist),
          sweetSpot: mult >= 1.15,
          kind: 'enemy',
          targetId: enemy.id,
          shooterId: 'local'
        });
        if (enemy.health <= 0) {
          this.localEnemies.splice(ei, 1);
          this._recordEnemyKill(enemy, p.weaponId || 'bow');
          this._grantXp('killEnemy');
        }
        hit = true;
        break;
      }
      if (hit) {
        this.localProjectiles.splice(i, 1);
        continue;
      }

      // Hayvan isabeti
      for (const animal of this.localAnimals) {
        if (!animal || animal.dead || animal.health <= 0) continue;
        if (this._segDist(animal.x, animal.y - 4, prevX, prevY, p.x, p.y) > hitPad + 22) continue;
        const hitDist = Math.hypot(animal.x - p.startX, animal.y - p.startY);
        const damage = arrowDamageAtDistance(p.baseDamage, hitDist, p.distanceDamage);
        const mult = distanceMultiplierAt(hitDist, p.distanceDamage);
        animal.health = Math.max(0, animal.health - damage);
        animal.panicUntil = now + 3000;
        let killed = false;
        if (animal.health <= 0) {
          animal.dead = true;
          animal.anim = 'death';
          animal.deadUntil = now + 2200;
          killed = true;
          this._recordAnimalKill(animal);
        }
        animalsChanged = true;
        this._fire('animalHit', {
          targetId: animal.id,
          name: animal.name || null,
          kind: 'animal',
          damage,
          health: animal.health,
          killed
        });
        this._fire('arrowHit', {
          x: animal.x,
          y: animal.y,
          damage,
          distance: Math.round(hitDist),
          sweetSpot: mult >= 1.15,
          kind: 'animal',
          targetId: animal.id,
          shooterId: 'local'
        });
        hit = true;
        break;
      }
      if (hit) {
        this.localProjectiles.splice(i, 1);
      }
    }

    if (animalsChanged) {
      this._fire('animalsState', { t: now, animals: this._animalSnapshot() });
    }
    this._fire('enemiesUpdate', {
      t: now,
      enemies: this.localEnemies.map((entry) => ({ ...entry })),
      projectiles: this._serializeLocalProjectiles()
    });
  }

  // --- Vahşi hayat (offline) ----------------------------------------------
  // Sunucudaki AnimalSystem'in yerel eşdeğeri: aynı JSON tanımları, indirgenmiş
  // davranış (otlanma + kaçma + domuz kovalaması). Tek oyuncuda da canlı dünya.
  _wildlifeGlobal() {
    return getWildlifeGlobal() || {};
  }

  _gameMinutes() {
    const now = this._localNowMs();
    const dayLength = this._dayLength();
    if (!(dayLength > 0)) return 12 * 60;
    return ((now % dayLength) / dayLength) * 24 * 60;
  }

  _animalWindowActive(name) {
    const spawn = (getWildlifeDefs()[name] || {}).spawn || {};
    const toMinutes = (value) => {
      if (typeof value !== 'string' || !value.includes(':')) return null;
      const [h, m] = value.split(':').map((part) => Number(part));
      if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
      return h * 60 + m;
    };
    const start = toMinutes(spawn.startTime);
    const end = toMinutes(spawn.endTime);
    if (start === null || end === null || start === end) return true;
    const minutes = this._gameMinutes();
    if (start < end) return minutes >= start && minutes < end;
    return minutes >= start || minutes < end;
  }

  _blockedForAnimal(x, y) {
    const terrain = this.scene && this.scene.terrain;
    const wx = Number(x) || 0;
    const wy = Number(y) || 0;
    // Su kontrolü oyuncuyla aynı ayak noktasından (+30px) yapılır.
    if (terrain && typeof terrain.isWaterAt === 'function'
      && (terrain.isWaterAt(wx, wy) || terrain.isWaterAt(wx, wy + 30))) return true;
    const layer = this.scene && this.scene.layer;
    if (layer && layer.colliders && typeof layer.colliders.values === 'function') {
      const feetY = wy + 34;
      const radius = 12;
      for (const rect of layer.colliders.values()) {
        if (!rect) continue;
        if (rect.angle) {
          const cos = Math.cos(rect.angle);
          const sin = Math.sin(rect.angle);
          const dx = wx - rect.cx;
          const dy = feetY - rect.cy;
          const lx = dx * cos + dy * sin;
          const ly = -dx * sin + dy * cos;
          if (Math.abs(lx) <= rect.w / 2 + radius && Math.abs(ly) <= rect.h / 2 + radius) return true;
        } else if (
          wx >= rect.x - radius && wx <= rect.x + rect.w + radius &&
          feetY >= rect.y - radius && feetY <= rect.y + rect.h + radius
        ) {
          return true;
        }
      }
    }
    return false;
  }

  // Offline engelden kaçınma: düz yol kapalıysa (su/nesne) açıyı kademeli
  // açarak açık yön arar. Sunucudaki AnimalSystem.avoidObstacles ile aynı kural.
  _steerLocalAnimal(animal, dirX, dirY, cfg = {}) {
    const steered = steerDirection(
      animal.x,
      animal.y,
      dirX,
      dirY,
      cfg,
      (x, y) => this._blockedForAnimal(x, y),
      { seed: animal.seed, sidePref: animal.avoidSide }
    );
    return steered ? { x: steered.x, y: steered.y } : null;
  }

  _biomeAtWorld(x, y) {
    const terrain = this.scene && this.scene.terrain;
    if (!terrain || typeof terrain.biomeAt !== 'function') return null;
    const data = getGameData() || {};
    const worldSize = (Number(data.chunkSize) || 16) * (Number(data.tileSize) || 32);
    return terrain.biomeAt(Math.floor((Number(x) || 0) / worldSize), Math.floor((Number(y) || 0) / worldSize));
  }

  _spawnLocalAnimals(dtSec) {
    const cfg = this._wildlifeGlobal();
    const spawnCfg = cfg.spawn || {};
    const maxAlive = Math.max(0, Number(spawnCfg.maxAlive) || 0);
    const player = this.scene && this.scene.player;
    if (!maxAlive || !player || this.dead) return;
    this._animalSpawnAcc = (this._animalSpawnAcc || 0) + dtSec;
    if (this._animalSpawnAcc < 1) return;
    this._animalSpawnAcc = 0;
    if (this.localAnimals.filter((animal) => !animal.dead).length >= maxAlive) return;

    const defs = getWildlifeDefs() || {};
    const activeNames = Object.keys(defs).filter(
      (name) => this._animalWindowActive(name)
    );
    if (!activeNames.length) return;
    const names = activeNames.filter((name) => {
      const perType = Math.max(1, Number(defs[name].spawn?.maxAlive) || 6);
      return this.localAnimals.filter((animal) => animal.name === name && !animal.dead).length < perType;
    });
    if (!names.length) return;
    const weights = names.map((name) => Math.max(0, Number(defs[name].spawn?.weight) || 1));
    const minDistance = Number(spawnCfg.minDistanceFromPlayer) || 420;
    const maxDistance = Math.max(minDistance + 40, Number(spawnCfg.maxDistanceFromPlayer) || 1100);
    const vp = (player && player.viewport) || {};
    const halfW = (Number(vp.width) > 0 ? Number(vp.width) : 960) / 2 + 110;
    const halfH = (Number(vp.height) > 0 ? Number(vp.height) : 540) / 2 + 110;
    for (let attempt = 0; attempt < Math.max(1, Number(spawnCfg.attemptsPerTick) || 6); attempt++) {
      let roll = Math.random() * weights.reduce((sum, w) => sum + w, 0);
      let name = names[names.length - 1];
      for (let i = 0; i < names.length; i++) {
        roll -= weights[i];
        if (roll <= 0) { name = names[i]; break; }
      }
      const biomes = Array.isArray(defs[name].spawn?.biomes) ? defs[name].spawn.biomes : null;
      let placed = null;
      for (let tryPoint = 0; tryPoint < 8 && !placed; tryPoint++) {
        const side = Math.floor(Math.random() * 4);
        const along = (span) => (Math.random() * 2 - 1) * span;
        let x = Number(player.x) || 0;
        let y = Number(player.y) || 0;
        if (side === 0) x -= halfW;
        else if (side === 1) x += halfW;
        else if (side === 2) y -= halfH;
        else y += halfH;
        if (side <= 1) y += along(halfH);
        else x += along(halfW);
        const distance = Math.hypot(x - (Number(player.x) || 0), y - (Number(player.y) || 0));
        if (distance < minDistance || distance > maxDistance) continue;
        if (!spawnAllowed(this.localAnimals, x, y, spawnCfg)) continue;
        if (this._blockedForAnimal(x, y)) continue;
        if (biomes && !biomes.includes(this._biomeAtWorld(x, y))) continue;
        placed = { x, y };
      }
      if (!placed) continue;
      const stats = defs[name].stats || {};
      const health = Math.max(1, Math.round(Number(stats.health) || 40));
      const animal = {
        id: `a${++this.localAnimalSeq}`,
        name,
        x: placed.x,
        y: placed.y,
        homeX: placed.x,
        homeY: placed.y,
        targetX: placed.x,
        targetY: placed.y,
        vx: 0,
        vy: 0,
        speed: Math.max(12, Number(stats.speed) || 60) * (0.92 + Math.random() * 0.16),
        facingLeft: Math.random() < 0.5,
        health,
        maxHealth: health,
        anim: 'idle',
        dead: false,
        state: 'idle',
        nextStateAt: Date.now() + Math.random() * 1500,
        panicUntil: 0,
        angryUntil: 0,
        stuckMs: 0,
        detourUntil: 0,
        detourAngle: 0,
        lastAttackAt: 0,
        seed: Math.random()
      };
      animal.avoidSide = animal.seed < 0.5 ? 1 : -1;
      this.localAnimals.push(animal);
      return;
    }
  }

  _assignLocalWander(animal, behavior) {
    const target = pickWanderTarget(
      animal,
      behavior,
      (x, y) => this._blockedForAnimal(x, y),
      Math.random
    );
    animal.targetX = target ? target.x : animal.homeX;
    animal.targetY = target ? target.y : animal.homeY;
  }

  _findLocalWaterEdge(animal, scanRadius) {
    const terrain = this.scene && this.scene.terrain;
    if (!terrain || typeof terrain.isWaterAt !== 'function') return null;
    return findWaterEdge(
      animal.x,
      animal.y,
      animal.seed || 0,
      scanRadius,
      (x, y) => this._blockedForAnimal(x, y),
      (x, y) => Boolean(terrain.isWaterAt(x, y))
    );
  }

  // offline hayvan davranışı: otçul kaçar, domuz kovalar; diğerleri otlar,
  // su içer ve sürü halinde dolaşır. Sunucudaki AnimalSystem ile aynı kurallar.
  _updateLocalAnimals(deltaMs) {
    const dt = Math.max(0, Math.min(250, Number(deltaMs) || 0)) / 1000;
    if (dt <= 0) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    this._spawnLocalAnimals(dt);
    if (!this.localAnimals.length) return;

    const defs = getWildlifeDefs() || {};
    const globalCfg = this._wildlifeGlobal();
    const steeringCfg = globalCfg.steering || {};
    // Doğuş menzilinin epey dışına çıkan hayvan unutulur (kaynak korunur).
    const despawnDistance = (Number(globalCfg.spawn?.maxDistanceFromPlayer) || 1100) * 1.6;
    const now = Date.now();
    const bloodMoon = this._timeState().bloodMoon;
    let changed = false;
    for (let i = this.localAnimals.length - 1; i >= 0; i--) {
      const animal = this.localAnimals[i];
      const def = defs[animal.name] || {};
      if (animal.dead) {
        if (now >= animal.deadUntil) { this.localAnimals.splice(i, 1); changed = true; }
        continue;
      }
      const playerDistance = Math.hypot(animal.x - player.x, animal.y - player.y);
      if (playerDistance > despawnDistance) { this.localAnimals.splice(i, 1); changed = true; continue; }

      const flee = def.flee || {};
      const attack = def.attack || {};
      const behavior = def.behavior || {};
      const aggressive = def.temperament === 'aggressive';
      let dirX = 0;
      let dirY = 0;
      let speedFactor = 1;

      const detection = (Number(attack.detectionRange) || 200) * (bloodMoon ? 1.4 : 1);
      const territoryRadius = Number(def.territoryRadius) > 0
        ? Number(def.territoryRadius)
        : detection;
      const playerFromHome = Math.hypot(player.x - animal.homeX, player.y - animal.homeY);
      const hunting = aggressive && (playerFromHome <= territoryRadius || now < (animal.angryUntil || 0))
        && playerDistance <= detection;
      let panicking = now < (animal.panicUntil || 0);
      if (!aggressive && playerDistance <= (Number(flee.radius) || 0) * (bloodMoon ? 1.25 : 1)) {
        animal.panicUntil = now + (Number(flee.panicMs) || 3000);
        const away = Math.atan2(animal.y - player.y, animal.x - player.x);
        const escape = chooseFleeTarget(
          animal.x,
          animal.y,
          away,
          steeringCfg,
          (x, y) => this._blockedForAnimal(x, y),
          { seed: animal.seed || 0, sidePref: animal.avoidSide, distance: 260 }
        );
        if (escape) {
          animal.targetX = escape.x;
          animal.targetY = escape.y;
          if (Number.isFinite(escape.angle)) animal.fleeAngle = escape.angle;
        } else {
          animal.targetX = animal.x;
          animal.targetY = animal.y;
        }
        animal.state = 'flee';
        panicking = true;
      } else if (hunting) {
        animal.angryUntil = now + 4000;
        animal.targetX = player.x;
        animal.targetY = player.y;
        animal.state = 'hunt';
        if (
          playerDistance <= (Number(attack.hitRange) || 66) &&
          now - animal.lastAttackAt >= (Number(attack.cooldownMs) || 1900)
        ) {
          animal.lastAttackAt = now;
          animal.anim = 'attack';
          const damage = Math.max(0, Number(def.stats && def.stats.damage) || 0);
          if (damage > 0 && !this.dead) {
            this._damageLocalPlayer(damage, { kind: 'animal', name: animal.name || null });
          }
        }
      } else {
        if (aggressive && animal.state === 'hunt') {
          animal.state = 'wander';
          animal.targetX = animal.homeX;
          animal.targetY = animal.homeY;
          animal.nextStateAt = now + 700;
        }
        if (now >= animal.nextStateAt) {
          if (panicking) {
            animal.state = 'flee';
            animal.nextStateAt = now + 700;
          } else if (Math.random() < (Number(behavior.grazeChance) || 0)) {
            animal.state = 'graze';
            const rowMin = Number(behavior.grazeMsMin) || 1400;
            const rowMax = Math.max(rowMin, Number(behavior.grazeMsMax) || 3000);
            animal.nextStateAt = now + rowMin + Math.random() * (rowMax - rowMin);
          } else if (Math.random() < (Number(behavior.drinkChance) || 0)) {
            const drink = this._findLocalWaterEdge(animal, Number(behavior.drinkScanRadius) || 260);
            if (drink) {
              animal.state = 'drink';
              animal.targetX = drink.x;
              animal.targetY = drink.y;
              animal.nextStateAt = now + (Number(behavior.drinkMs) || 2000);
            } else {
              animal.state = 'wander';
              this._assignLocalWander(animal, behavior);
              animal.nextStateAt = now + 2600 + Math.random() * 2800;
            }
          } else {
            animal.state = 'wander';
            this._assignLocalWander(animal, behavior);
            animal.nextStateAt = now + 2600 + Math.random() * 2800;
          }
        }
      }

      if (animal.state === 'graze' && now < animal.nextStateAt) {
        animal.vx = 0;
        animal.vy = 0;
        animal.anim = 'idle';
        continue;
      }

      // Sürü: aynı türden yakın hayvanlarla ayrışma + hafif toplanma.
      const herd = def.herd || {};
      const separation = Number(herd.separationRadius) || 0;
      const cohesionRadius = Number(herd.cohesionRadius) || 0;
      const cohesionWeight = Number(herd.cohesionWeight) || 0;
      let sepX = 0;
      let sepY = 0;
      let herdX = 0;
      let herdY = 0;
      let herdCount = 0;
      for (const other of this.localAnimals) {
        if (other === animal || other.name !== animal.name || other.dead) continue;
        const dx = animal.x - other.x;
        const dy = animal.y - other.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.001) continue;
        if (separation && dist < separation) {
          sepX += (dx / dist) * (1 - dist / separation);
          sepY += (dy / dist) * (1 - dist / separation);
        }
        if (cohesionRadius && dist < cohesionRadius) {
          herdX += other.x;
          herdY += other.y;
          herdCount++;
        }
      }

      // Hedef bu turda değişmiş olabilir (kaçış/kovalama): yönü şimdi hesapla.
      const targetDx = animal.targetX - animal.x;
      const targetDy = animal.targetY - animal.y;
      const distance = Math.hypot(targetDx, targetDy);
      if (distance > 6) {
        dirX = targetDx / distance;
        dirY = targetDy / distance;
      }
      if (herdCount >= 1 && cohesionWeight > 0) {
        const cx = herdX / herdCount - animal.x;
        const cy = herdY / herdCount - animal.y;
        const cd = Math.hypot(cx, cy);
        if (cd > 6) {
          dirX += (cx / cd) * cohesionWeight;
          dirY += (cy / cd) * cohesionWeight;
        }
      }
      dirX += sepX * 1.4;
      dirY += sepY * 1.4;
      const steerLen = Math.hypot(dirX, dirY);
      if (steerLen > 0.001) {
        dirX /= steerLen;
        dirY /= steerLen;
      } else {
        dirX = 0;
        dirY = 0;
      }

      speedFactor = animal.state === 'flee' || animal.state === 'hunt'
        ? Number(flee.speedFactor) || 2.2
        : 1;
      if (panicking) speedFactor = Number(flee.speedFactor) || 2.2;
      if (animal.state === 'drink' && now < animal.nextStateAt) speedFactor = 0.5;
      if (animal.state === 'graze') speedFactor = 0;
      if (dirX || dirY) {
        if (animal.detourUntil && now < animal.detourUntil) {
          dirX = Math.cos(animal.detourAngle || 0);
          dirY = Math.sin(animal.detourAngle || 0);
        }
        const steered = this._steerLocalAnimal(animal, dirX, dirY, steeringCfg);
        if (steered) {
          dirX = steered.x;
          dirY = steered.y;
        } else {
          const detour = chooseDetour(
            animal.x,
            animal.y,
            dirX,
            dirY,
            animal.avoidSide || ((animal.seed || 0) < 0.5 ? 1 : -1),
            steeringCfg,
            (x, y) => this._blockedForAnimal(x, y)
          );
          if (detour) {
            dirX = detour.x;
            dirY = detour.y;
            animal.detourAngle = detour.angle;
          } else {
            dirX = 0;
            dirY = 0;
          }
        }
      }
      const prevX = animal.x;
      const prevY = animal.y;
      const vx = dirX * animal.speed * speedFactor;
      const vy = dirY * animal.speed * speedFactor;
      let nextX = animal.x + vx * dt;
      let nextY = animal.y + vy * dt;
      if (dirX || dirY) {
        if (this._blockedForAnimal(nextX, nextY)) {
          // Eksen bazlı kayma: engelin kenarına sürtünerek ilerleyebilir.
          if (!this._blockedForAnimal(nextX, animal.y)) nextY = animal.y;
          else if (!this._blockedForAnimal(animal.x, nextY)) nextX = animal.x;
          else { nextX = animal.x; nextY = animal.y; }
        }
        if (nextX === animal.x && nextY === animal.y) {
          animal.vx = 0;
          animal.vy = 0;
          animal.stuckMs = (animal.stuckMs || 0) + dt * 1000;
          const unstuckMs = Math.max(120, Number(steeringCfg.unstuckMs) || 420);
          if (animal.stuckMs >= unstuckMs) {
            animal.stuckMs = 0;
            animal.avoidSide = -(animal.avoidSide || ((animal.seed || 0) < 0.5 ? 1 : -1));
            const detour = chooseDetour(
              prevX,
              prevY,
              dirX,
              dirY,
              animal.avoidSide,
              steeringCfg,
              (x, y) => this._blockedForAnimal(x, y)
            );
            animal.detourAngle = detour
              ? detour.angle
              : Math.atan2(dirY, dirX) + animal.avoidSide * (Math.PI / 2);
            animal.detourUntil = now + (Number(steeringCfg.detourMs) || 750);
            if (!hunting && !panicking) {
              animal.state = 'wander';
              this._assignLocalWander(animal, behavior);
              animal.nextStateAt = now + 1200;
            }
          }
          animal.nextStateAt = Math.min(animal.nextStateAt, now + 400);
          if (Math.abs(animal.vx) > 3) animal.facingLeft = animal.vx < 0;
          else if (hunting) animal.facingLeft = player.x < animal.x;
          else if (panicking) animal.facingLeft = player.x > animal.x;
          animal.anim = panicking || hunting ? (nextX === prevX && nextY === prevY ? 'idle' : animal.anim) : 'idle';
        } else {
          const movedDx = nextX - prevX;
          const movedDy = nextY - prevY;
          animal.x = nextX;
          animal.y = nextY;
          animal.vx = dt > 0 ? movedDx / dt : 0;
          animal.vy = dt > 0 ? movedDy / dt : 0;
          if (Math.abs(animal.vx) > 3) animal.facingLeft = animal.vx < 0;
          else if (Math.abs(animal.vy) > 3) {
            if (hunting) animal.facingLeft = player.x < animal.x;
            else if (panicking) animal.facingLeft = player.x > animal.x;
          }
          animal.anim = panicking || hunting ? 'run' : 'walk';
          if (animal.state === 'drink') animal.anim = 'walk';
          animal.stuckMs = Math.max(0, (animal.stuckMs || 0) - dt * 1200);
          changed = true;
          const remaining = Math.hypot(animal.targetX - animal.x, animal.targetY - animal.y);
          if (remaining < 14) animal.nextStateAt = Math.min(animal.nextStateAt, now + 400);
        }
      } else {
        animal.vx = 0;
        animal.vy = 0;
        animal.anim = 'idle';
      }
    }

    if (now - this._lastAnimalBroadcastAt > 150) {
      this._lastAnimalBroadcastAt = now;
      this._fire('animalsState', { t: now, animals: this._animalSnapshot() });
    }
  }

  _animalSnapshot() {
    return this.localAnimals.map((animal) => ({
      id: animal.id,
      name: animal.name,
      x: Math.round(animal.x),
      y: Math.round(animal.y),
      vx: Math.round(animal.vx),
      vy: Math.round(animal.vy),
      facingLeft: Boolean(animal.facingLeft),
      health: Math.round(animal.health),
      maxHealth: Math.round(animal.maxHealth),
      anim: animal.anim,
      dead: Boolean(animal.dead)
    }));
  }

  // Av vuruşu (offline): mesafe/bekleme/hasar yerelde doğrulanır.
  _animalAttack(data) {
    const player = this.scene && this.scene.player;
    if (!player || this.dead || !data) return;
    const animal = this.localAnimals.find((entry) => entry.id === (data.targetId || data.id));
    if (!animal || animal.dead) return;
    const combat = getCombatDefs() || {};
    const attack = (combat.player && combat.player.attack) || {};
    const energyCfg = (combat.player && combat.player.energy) || {};
    const heldDef = player.heldItemId ? getObjectDef(player.heldItemId) : null;
    const usable = heldDef ? this._toolUsable(player.heldItemId) : false;
    const profile = meleeAttackProfile(attack, usable ? heldDef : null, energyCfg);
    const cooldown = profile.cooldownMs;
    const now = Date.now();
    if (now - (this._lastAnimalAttackAt || 0) < cooldown) return;
    if (Math.hypot(animal.x - player.x, animal.y - player.y) > profile.range + 40) return;
    this._lastAnimalAttackAt = now;
    const damage = applyDamageBoost(profile.damage, player, now);
    if (heldDef && heldDef.weapon && usable) {
      this._wearTool(player.heldItemId, 1);
      this._fire('inventoryState', this._snapshot());
    }
    animal.health = Math.max(0, animal.health - damage);
    animal.panicUntil = now + 3000;
    let killed = false;
    if (animal.health <= 0) {
      animal.dead = true;
      animal.anim = 'death';
      animal.deadUntil = now + 2200;
      killed = true;
      this._recordAnimalKill(animal);
    }
    this._fire('animalHit', {
      targetId: animal.id,
      name: animal.name || null,
      kind: 'animal',
      damage,
      health: animal.health,
      killed
    });
    this._fire('animalsState', { t: now, animals: this._animalSnapshot() });
  }

  // Av ödülü: ganimet yere serilir, XP verilir, başarım sayaçları güncellenir.
  _recordAnimalKill(animal) {
    if (!animal || !animal.name) return;
    const def = (getWildlifeDefs() || {})[animal.name] || {};
    const loot = Array.isArray(def.loot) ? def.loot : [];
    const drops = [];
    for (const entry of loot) {
      if (!entry || !getObjectDef(entry.itemId)) continue;
      if (entry.chance !== undefined && Math.random() > Math.max(0, Math.min(1, Number(entry.chance)))) continue;
      const min = Math.max(1, Math.floor(Number(entry.count) || 1));
      const max = Math.max(min, Math.floor(Number(entry.countMax) || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) {
        drops.push({ id: `d${++this.dropSeq}`, itemId: entry.itemId, x: animal.x, y: animal.y, at: Date.now() });
      }
    }
    if (drops.length) this._pushDrops(drops);
    this.animalKillsByName[animal.name] = (this.animalKillsByName[animal.name] || 0) + 1;
    this._grantXp('killAnimal', Number(def.xp) || 0);
    this._unlockByTrigger('kill_animal');
    this._unlockByTrigger('kill_animal_type');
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
    const placed = { id: `pl${++this.placedSeq}`, itemId: data.itemId, x, y, at: Date.now(), ownerId: 'local' };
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

  // Sunucudaki AchievementSystem.progressOf ile aynı çıktıyı üretir.
  _achievementProgress() {
    const state = {
      unlocked: this.achievements,
      trees: this.treesChopped,
      killsByName: this.killsByName,
      killsByWeapon: this.killsByWeapon,
      animalKillsByName: this.animalKillsByName,
      crafts: this.craftsMade,
      craftedItems: this.craftedItems,
      days: this.surviveDays,
      bloodMoonKills: this.bloodMoonKills,
      maxDistance: this.maxDistance,
      pack: this.pack
    };
    const context = { enemyNames: Object.keys(getEnemyDefs() || {}) };
    const entries = [];
    for (const def of getAchievementsDefs()) {
      const entry = achievementProgress(def, state, context);
      if (entry) entries.push(entry);
    }
    return entries;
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
  _grantXp(reasonKey, amountOverride) {
    const session = this.scene && this.scene.session;
    if (!session || typeof session.addXp !== 'function') return;
    const progression = getProgressionDefs();
    const amount = Number.isFinite(Number(amountOverride)) && Number(amountOverride) > 0
      ? Number(amountOverride)
      : Number(progression.xp[reasonKey]);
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
      } else if (trigger === 'kill_animal') {
        value = Object.values(this.animalKillsByName).reduce((a, b) => a + b, 0);
        if (value < needed) continue;
      } else if (trigger === 'kill_animal_type') {
        const name = def.animal;
        if (!name || (this.animalKillsByName[name] || 0) < needed) continue;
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

  _recordEnemyKill(enemy, weaponId = null) {
    if (!enemy || !enemy.name) return;
    const name = enemy.name;
    // Sunucudaki EnemySystem.killEnemy ile aynı genel bildirim: istemci
    // yenilme sesi ve dağılma efektini bu olayla tetikler.
    this._fire('enemyKilled', {
      id: enemy.id || null,
      name,
      x: Number(enemy.x) || 0,
      y: Number(enemy.y) || 0,
      by: 'local'
    });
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
      if (drops.length) this._pushDrops(drops);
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
    if (weaponId) {
      const pairKey = `${weaponId}|${name}`;
      const anyKey = `${weaponId}|*`;
      this.killsByWeapon[pairKey] = (this.killsByWeapon[pairKey] || 0) + 1;
      this.killsByWeapon[anyKey] = (this.killsByWeapon[anyKey] || 0) + 1;
      for (const def of getAchievementsDefs()) {
        if (!def || def.trigger !== 'kill_enemy_with_weapon' || this.achievements.has(def.id)) continue;
        if (def.weapon && def.weapon !== weaponId) continue;
        if (def.enemy && def.enemy !== name) continue;
        const key = `${weaponId}|${def.enemy || '*'}`;
        if ((this.killsByWeapon[key] || 0) >= (Number(def.count) || 1)) {
          this._unlockAchievement(def);
        }
      }
    }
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
        const drop = { id: `d${++this.dropSeq}`, itemId: slot.itemId, x: px, y: py, at: Date.now() };
        if (slot.durability !== undefined) drop.durability = slot.durability;
        drops.push(drop);
      }
    }
    this._fire('inventoryState', this._snapshot());
    this._pushDrops(drops);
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
    const anchors = (this.placed || []).filter((placed) => {
      if (!placed) return false;
      const def = getObjectDef(placed.itemId);
      return Boolean(def && def.placeable && def.placeable.respawnAnchor);
    });
    const from = scene && scene.player
      ? { x: scene.player.x, y: scene.player.y }
      : null;
    return pickRespawnPoint({ isBlocked, anchors, from });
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
    const philosophy = philosophyOf(config);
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
        philosophy: philosophy.id,
        philosophyLabel: philosophy.label || null,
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
      projectiles: this._serializeLocalProjectiles()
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
    const energyCfg = (combat.player && combat.player.energy) || {};
    const heldDef = player.heldItemId ? getObjectDef(player.heldItemId) : null;
    const usable = heldDef ? this._toolUsable(player.heldItemId) : false;
    const profile = meleeAttackProfile(attack, usable ? heldDef : null, energyCfg);
    const now = Date.now();
    const damage = applyDamageBoost(profile.damage, player, now);
    if (now - (this._lastAttackAt || 0) < profile.cooldownMs) return;
    const distance = Math.hypot(enemy.x - player.x, enemy.y - player.y);
    if (distance > profile.range) return;
    this._lastAttackAt = now;
    enemy.health = Math.max(0, (Number(enemy.health) || 0) - damage);
    // Taş Balyoz gibi ağır silahlar: sunucudaki EnemySystem.knockback ile
    // aynı kural (su/engel varsa geri itme durur).
    if (enemy.health > 0 && heldDef && heldDef.weapon && usable
      && Number(heldDef.weapon.knockback) > 0) {
      applyKnockback(
        enemy,
        player.x,
        player.y,
        Number(heldDef.weapon.knockback),
        (x, y) => this._blockedForAnimal(x, y)
      );
    }
    // Buz Hançeri gibi yavaşlatan silahlar: sunucu EnemySystem ile aynı kural.
    if (enemy.health > 0 && heldDef && heldDef.weapon && usable && heldDef.weapon.slow) {
      const slowMul = Number(heldDef.weapon.slow.multiplier);
      const slowMs = Number(heldDef.weapon.slow.durationMs);
      if (slowMul > 0 && slowMul < 1 && slowMs > 0) {
        const active = Number(enemy.slowUntil) > now;
        enemy.slowUntil = Math.max(active ? Number(enemy.slowUntil) : now, now + slowMs);
        enemy.slowMultiplier = active ? Math.min(Number(enemy.slowMultiplier) || 1, slowMul) : slowMul;
      }
    }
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
      projectiles: this._serializeLocalProjectiles()
    });
  }

  // Kesme tamamlandı: tanımdaki drop eşyası 1..countMax arası rastgele adet
  // yere serilir (sunucudaki davranışın yerel eşdeğeri).
  _harvest(data) {
    if (!data || typeof data.id !== 'string') return;
    const def = getObjectDef(data.kind);
    if (!def || !def.harvest) return;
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
        if (entry.chance !== undefined && entry.chance !== null) {
          const chance = Number(entry.chance);
          if (Number.isFinite(chance) && Math.random() > Math.max(0, Math.min(1, chance))) continue;
        }
        const min = Math.max(1, Math.floor(Number(entry.count) || 1));
        const max = Math.max(min, Math.floor(Number(entry.countMax) || min));
        const count = min + Math.floor(Math.random() * (max - min + 1));
        for (let i = 0; i < count; i++) {
          drops.push({ id: `d${++this.dropSeq}`, itemId: entry.itemId, x: data.x, y: data.y, at: Date.now() });
        }
      }
    }
    // Sayaç: ağaç ve kütük ayrı sayılır (JSON'daki "source" alanı).
    this._creditSource(data.kind, 1);
    const heldId = this.scene && this.scene.player && this.scene.player.heldItemId;
    if (heldId) {
      const heldDef = getObjectDef(heldId);
      if (heldDef && heldDef.tool && heldDef.tool.action === 'chop') this._wearTool(heldId, 1);
    }
    this._fire('inventoryState', this._snapshot());
    this._pushDrops(drops);
    if (data.kind === 'tree') {
      this.treesChopped += 1;
      this._unlockByTrigger('chop', (def) => (def.source || 'tree') === 'tree');
      this._grantXp('chopTree');
    } else {
      this._grantXp('chopLog');
    }
  }

  _breakdown(data) {
    if (!data) return;
    const requested = Math.max(0, Math.min(99, Math.floor(Number(data.n) || 0)));
    if (requested <= 0) return;
    const itemDef = getObjectDef(data.itemId);
    const durDef = itemDef && itemDef.durability && Number(itemDef.durability.max) > 0 ? itemDef.durability : null;
    const drops = [];
    let removed = 0;
    if (durDef) {
      // Dayanıklı eşyalar her biri kendi dayanıklılığıyla düşer.
      for (let pass = 0; pass < requested * 2 && removed < requested; pass++) {
        let pick = -1;
        let pickValue = Infinity;
        for (let i = 0; i < this.inventory.length; i++) {
          const slot = this.inventory[i];
          if (!slot || slot.itemId !== data.itemId || !(slot.count > 0)) continue;
          const value = slot.durability === undefined ? Number(durDef.max) : Number(slot.durability);
          if (value < pickValue) { pickValue = value; pick = i; }
        }
        if (pick < 0) break;
        const slot = this.inventory[pick];
        const drop = { id: `d${++this.dropSeq}`, itemId: data.itemId, x: data.x, y: data.y, at: Date.now(), durability: pickValue };
        drops.push(drop);
        slot.count -= 1;
        removed += 1;
        if (slot.count <= 0) this.inventory[pick] = null;
      }
    } else {
      removed = this._remove(data.itemId, requested);
      for (let i = 0; i < removed; i++) {
        drops.push({ id: `d${++this.dropSeq}`, itemId: data.itemId, x: data.x, y: data.y, at: Date.now() });
      }
    }
    this._fire('inventoryState', this._snapshot());
    this._pushDrops(drops);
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
    const targetDef = getObjectDef(target.itemId);
    const targetDur = targetDef && targetDef.durability && Number(targetDef.durability.max) > 0 ? targetDef.durability : null;
    let added = 0;
    if (targetDur) {
      let placedCount = 0;
      for (const drop of candidates) {
        const stack = { itemId: drop.itemId, count: 1, durability: drop.durability === undefined ? Number(targetDur.max) : Number(drop.durability) };
        const got = this._addStackToSlots(preview, stack);
        if (got < 1) break;
        placedCount += got;
      }
      added = placedCount;
    } else {
      added = this._addToSlotArray(preview, target.itemId, total);
    }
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
    const fail = (reason, extra) => {
      this._fire('craftFailed', { recipeId: data.recipeId, reason, ...(extra || {}) });
    };
    const recipe = getRecipe(data.recipeId);
    if (!recipe) {
      fail('recipe');
      return;
    }
    if (recipe.station) {
      const player = this.scene && this.scene.player;
      if (!player || !craftingStationNearby(recipe, this.placed || [], player.x, player.y)) {
        fail('station', { station: recipe.station });
        return;
      }
    }
    const norm = (data.slots || []).map((slot) =>
      slot && slot.itemId ? { itemId: slot.itemId, count: Math.floor(slot.count) || 0 } : null
    );
    while (norm.length < 4) norm.push(null);
    for (let i = 0; i < 4; i++) {
      const want = recipe.inputs[i] || null;
      const got = norm[i];
      if (!want && !got) continue;
      if (!want || !got) {
        fail('failed');
        return;
      }
      if (want.itemId !== got.itemId || got.count < want.count) {
        fail('failed');
        return;
      }
    }
    for (const input of recipe.inputs) {
      let total = 0;
      for (const slot of this.inventory) {
        if (slot && slot.itemId === input.itemId) total += slot.count;
      }
      if (total < input.count) {
        fail('failed');
        return;
      }
    }
    if (recipe.repair) {
      const toolId = recipe.output.itemId;
      const def = getObjectDef(toolId);
      const dur = def && def.durability;
      if (!dur || !(Number(dur.max) > 0)) {
        fail('failed');
        return;
      }
      const max = Number(dur.max);
      const target = this.inventory.find((slot) => slot && slot.itemId === toolId
        && Number(slot.durability === undefined ? max : slot.durability) < max);
      if (!target) {
        fail('failed');
        return;
      }
      const materials = recipe.inputs.filter((input) => input.itemId !== toolId);
      for (const input of materials) {
        let total = 0;
        for (const slot of this.inventory) if (slot && slot.itemId === input.itemId) total += slot.count;
        if (total < input.count) {
          fail('failed');
          return;
        }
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
        fail('failed');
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
      fail('failed');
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