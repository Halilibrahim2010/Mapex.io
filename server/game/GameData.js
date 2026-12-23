// Sunucunun veri katmanı: tek kaynak shared/*.json (gruplanmış alan dosyaları).
// İstemci ObjectDefs.js'i, sunucu ise GameData.js kullanır → tanım iki yerde tutulmaz.
const fs = require('fs');
const path = require('path');

const jsonPath = path.join(__dirname, '..', '..', 'shared', 'world.json');
const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

function readSharedJson(file, fallback) {
  const filePath = path.join(__dirname, '..', '..', 'shared', file);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    console.warn(`[GameData] ${file} okunamadı:`, error.message);
    return fallback;
  }
}

const creatures = readSharedJson('creatures.json', { animations: {}, combat: {}, enemies: {} });
const economy = readSharedJson('economy.json', { achievements: [], progression: {}, shop: {} });
const gameplay = readSharedJson('gameplay.json', { crafting: {}, fishing: {}, events: {}, help: {} });
const environment = readSharedJson('environment.json', { audio: {}, weather: {} });
const wildlife = readSharedJson('wildlife.json', { global: {}, animals: {} });

const enemies = creatures.enemies || { global: {}, enemies: {} };
const combat = creatures.combat || {
  player: { attack: {}, holdItem: {} },
  effects: {}
};
const animations = creatures.animations || {};
const events = (gameplay.events) || {
  firstJoin: {
    id: 'controls',
    kind: 'notice',
    text: 'W A S D ile hareket et, shift ile koş',
    delayMs: 500,
    durationMs: 8000
  },
  firstChopHint: {
    id: 'firstChopHint',
    kind: 'goal',
    text: 'Ağaç kırarak bi başlangıç yapabilirsin!',
    delayMs: 15000
  },
  achievementNotice: { kind: 'notice', durationMs: 7500 }
};
const achievements = { achievements: Array.isArray(economy.achievements) ? economy.achievements : [] };
const progression = economy.progression || {
  xpPerLevel: 100,
  xp: { chopTree: 4, chopLog: 2, pick: 1, craft: 6, killEnemy: 12, killPlayer: 20, achievement: 25, fish: 3 }
};
const fishing = (gameplay.fishing) || {
  cooldownMs: 3500,
  range: 96,
  requiresItem: 'fishing_rod',
  pool: [
    { itemId: 'fish', weight: 70, count: 1 },
    { itemId: 'rare_fish', weight: 20, count: 1 }
  ]
};
const ping = gameplay.ping || { enabled: true, range: 1200, cooldownMs: 800, durationMs: 4500, color: 0xffe066 };
const shop = economy.shop || { items: [] };
const audio = environment.audio || {};
const weather = environment.weather || {};

const objects = data.objects || {};
const stats = data.stats || [];

function def(id) {
  return Object.prototype.hasOwnProperty.call(objects, id) ? objects[id] : null;
}

function weatherDefs() {
  return weather;
}

function enemiesGlobal() {
  return enemies.global || {};
}

function enemyDef(name) {
  return (enemies.enemies || {})[name] || null;
}

function enemyNames() {
  return Object.keys(enemies.enemies || {});
}

// Vahşi hayat (shared/wildlife.json): tür tanımları ve genel ayarlar.
function wildlifeGlobal() {
  return wildlife.global || {};
}

function animalDef(name) {
  return (wildlife.animals || {})[name] || null;
}

function animalNames() {
  return Object.keys(wildlife.animals || {});
}

function combatDefs() {
  return combat;
}

function animationsDefs() {
  return animations;
}

function eventsDefs() {
  return events;
}

function achievementsDefs() {
  return achievements;
}

function progressionDefs() {
  return progression;
}

function fishingDefs() {
  return fishing;
}

function pingDefs() {
  const cfg = ping || {};
  return {
    enabled: cfg.enabled !== false,
    range: Math.max(80, Number(cfg.range) || 1200),
    cooldownMs: Math.max(0, Number(cfg.cooldownMs) || 800),
    durationMs: Math.max(800, Number(cfg.durationMs) || 4500),
    color: Number.isFinite(Number(cfg.color)) ? Number(cfg.color) : 0xffe066
  };
}

function shopDefs() {
  const items = Array.isArray(shop.items) ? shop.items : [];
  return items
    .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.itemId === 'string'
      && objects[entry.itemId] && Number(entry.price) > 0)
    .map((entry) => ({
      id: entry.id,
      itemId: entry.itemId,
      count: Math.max(1, Math.floor(Number(entry.count) || 1)),
      price: Math.max(1, Math.floor(Number(entry.price) || 1))
    }));
}

function shopSellDefs() {
  const items = Array.isArray(shop.sell) ? shop.sell : [];
  return items
    .filter((entry) => entry && typeof entry.itemId === 'string'
      && objects[entry.itemId] && Number(entry.price) > 0)
    .map((entry) => ({
      itemId: entry.itemId,
      price: Math.max(1, Math.floor(Number(entry.price) || 1))
    }));
}

// Sayaç tanımları JSON'dan gelir: hangi kaynak hangi sayacı artırır?
// Örn. { id: 'chopped', label: 'Kesilen Ağaç', resource: 'wood' }
function emptyStats() {
  const result = {};
  for (const stat of stats) result[stat.id] = 0;
  return result;
}

// Kaynak eşyasına göre sayaçlar (toplama sırasında: taş/odun…).
// "source" alanı olan sayaçlar yalnızca o nesne kırıldığında artar; böylece
// "Kesilen Ağaç" ve "Kesilen Kütük" aynı eşyayı (wood) verse de ayrı sayılır.
function statsForResource(itemId) {
  return stats.filter((stat) => stat.resource === itemId && !stat.source);
}

// Belirli bir nesne türü kırıldığında artacak sayaçlar (ör. kind='log').
function statsForSource(kind) {
  return stats.filter((stat) => stat.source === kind);
}

// Elenebilir (dünyadan kaldırılabilir) nesneler ve id şeması:
//   <itemId>:<chunkX>,<chunkY>:<index>
function removableIds() {
  return Object.keys(objects).filter((id) => {
    const d = objects[id];
    return d.interaction === 'pickup' || d.interaction === 'hold' || Boolean(d.drop);
  });
}

function isKnownItem(id) {
  return Boolean(def(id) && def(id).kind === 'resource');
}

function isDefinedItem(id) {
  return Boolean(def(id));
}

// Envanter kaydındaki item_type alanı için: tanımdaki "kind" (resource,
// harvestable...) yoksa 'misc'. Veritabanına yazılan tek resmi tür kaynağı.
function typeOfItem(id) {
  const d = def(id);
  return (d && d.kind) || 'misc';
}

function stackLimit(id) {
  const d = def(id);
  return d && d.maxStack ? d.maxStack : 0;
}

// Envanter slotları saf veri: kıyafet, eşya, kaynak… hepsi aynı şekilde taşınır.
function emptyInventory() {
  return {
    slots: new Array(data.inventorySlots || 15).fill(null),
    stats: emptyStats()
  };
}

function durabilityOf(itemId) {
  const d = def(itemId);
  return d && d.durability && Number(d.durability.max) > 0 ? d.durability : null;
}

// Yeni bir yığın üretir; dayanıklılığı olan aletler dolu dayanıklılıkla gelir.
function makeSlotStack(itemId, count) {
  const stack = { itemId, count: Math.max(1, Math.floor(Number(count) || 1)) };
  const dur = durabilityOf(itemId);
  if (dur) stack.durability = Math.max(1, Math.floor(Number(dur.max) || 1));
  return stack;
}

// Var olan bir yığını (ör. imleçteki eşyayı) meta verisiyle birlikte geri koyar.
// Dayanıklılık taşıyan eşyalar birleştirilmez; ilk boş slota aynen yerleşir.
function addStackToInventory(inv, stack) {
  if (!stack || !stack.itemId || !isDefinedItem(stack.itemId)) return { added: 0, remaining: 0 };
  const count = Math.max(0, Math.floor(Number(stack.count) || 0));
  if (count <= 0) return { added: 0, remaining: 0 };
  const dur = durabilityOf(stack.itemId);
  if (dur && stack.durability !== undefined) {
    for (let i = 0; i < inv.slots.length; i++) {
      if (inv.slots[i] === null) {
        const entry = { itemId: stack.itemId, count, durability: Math.max(0, Number(stack.durability) || 0) };
        inv.slots[i] = entry;
        return { added: count, remaining: 0 };
      }
    }
    return { added: 0, remaining: count };
  }
  return addToInventory(inv, stack.itemId, count);
}

function addToInventory(inv, itemId, count) {
  const limit = stackLimit(itemId) || (data.inventoryMaxStack || 99);
  let remaining = Math.max(0, Math.floor(count));
  let added = 0;

  if (!isDefinedItem(itemId)) return { added: 0, remaining };
  const dur = durabilityOf(itemId);

  if (!dur) {
    for (const slot of inv.slots) {
      if (remaining <= 0) break;
      if (slot && slot.itemId === itemId && slot.count < limit) {
        const take = Math.min(remaining, limit - slot.count);
        slot.count += take;
        remaining -= take;
        added += take;
      }
    }
  }
  for (let i = 0; i < inv.slots.length && remaining > 0; i++) {
    if (inv.slots[i] === null) {
      const take = Math.min(remaining, limit);
      inv.slots[i] = makeSlotStack(itemId, take);
      remaining -= take;
      added += take;
    }
  }
  return { added, remaining };
}

function removeFromInventory(inv, itemId, count) {
  let remaining = Math.max(0, Math.floor(count));
  for (let i = inv.slots.length - 1; i >= 0 && remaining > 0; i--) {
    const slot = inv.slots[i];
    if (!slot || slot.itemId !== itemId) continue;
    const take = Math.min(remaining, slot.count);
    slot.count -= take;
    remaining -= take;
    if (slot.count <= 0) inv.slots[i] = null;
  }
  return { removed: Math.floor(count) - remaining };
}

module.exports = {
  data,
  objects,
  def,
  weatherDefs,
  enemiesGlobal,
  enemyDef,
  enemyNames,
  wildlifeGlobal,
  animalDef,
  animalNames,
  combatDefs,
  animationsDefs,
  eventsDefs,
  achievementsDefs,
  progressionDefs,
  fishingDefs,
  pingDefs,
  shopDefs,
  shopSellDefs,
  typeOfItem,
  removableIds,
  isKnownItem,
  isDefinedItem,
  stackLimit,
  durabilityOf,
  makeSlotStack,
  addStackToInventory,
  emptyStats,
  statsForResource,
  statsForSource,
  emptyInventory,
  addToInventory,
  removeFromInventory
};
