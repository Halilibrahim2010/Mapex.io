// Veri odaklı nesne tanımları — tek kaynak: shared/objectDefs.json
// Sunucu da aynı dosyayı okur (server/game/GameData.js), böylece bir nesne
// eklemek için tek yer yeterlidir: JSON'a entry ekle, istemci+sunucu hazır.
//
// Alanlar:
//  kind        : resource | obstacle | harvestable | decor
//  interaction : pickup | hold | none
//  shape       : kaç karo kapladığı (w, h)
//  sprite      : atlas {n} veya {variants} ile seçilir; depth/scale/origin
//  variants    : isteğe bağlı varyant overrides (aynı nesnenin farklı PNG'leri
//                farklı collider/shape taşıyabilir) — resolveVariant ile okunur.
//  spawn       : deterministik üretim (chance, cells, salt, bigOnly, tex aralığı)
//  harvest     : hold süresi ve vuruş alanı | pickup: alma menzili
//  drop        : kırılınca düşen eşya | stump: kırıldıktan sonra kalan görsel

function substitute(path, value) {
  return path.replace('{n}', String(value));
}

// Sprite çözümleme: sprite artık açık "textures" listesi taşır (atlas şablonu
// yok). stump/shadow/terrain için substitute hâlâ kullanılır (onlar ayrı,
// tek/çok görsel üreten alt-yapılar). textures listesi doğrudan okunur.
function resolveSprites(def) {
  const atlas = def.sprite && def.sprite.textures ? def.sprite.textures : [];
  const survivor = def.stump ? substitute(def.stump.atlas, def.stump.n) : null;
  const shadow = def.shadow ? substitute(def.shadow.atlas, def.shadow.n) : null;
  // Kütük kalıntısının kendi gölgesi olabilir; atlas'ı yoksa nesnenin gölge
  // atlası kullanılır (JSON'da yalnızca {n} verilmesi yeterli olsun).
  const stumpShadow = def.stump && def.stump.shadow
    ? substitute((def.stump.shadow.atlas || def.shadow.atlas), def.stump.shadow.n)
    : null;
  return { atlas, survivor, shadow, stumpShadow };
}

function readFootprint(raw) {
  return raw && (raw.footprint || raw.shape) ? (raw.footprint || raw.shape) : { w: 1, h: 1 };
}

// Varyant çözümleyici: texture yoluna göre def.variants[] listesinden eşleşen
// varyantı bulur. Yoksa null döner (tüketici root'a fallback yapar).
// Varyant alanı hem footprint hem sprite.collider gibi alanları override edebilir —
// böylece log1–log4 gibi aynı nesnenin farklı PNG'leri farklı box collider /
// footprint taşıyabilir.
export function resolveVariant(def, texture) {
  if (!def || !def.variants || !def.variants.length || !texture) return null;
  for (const variant of def.variants) {
    if (variant.texture === texture) return variant;
  }
  return null;
}

// Nesnenin efektif footprint'ı: varyantta tanımlıysa onu, yoksa root'u döndürür.
export function resolveFootprint(def, texture) {
  const v = resolveVariant(def, texture);
  if (v && (v.footprint || v.shape)) return v.footprint || v.shape;
  return def ? (def.footprint || def.shape || { w: 1, h: 1 }) : { w: 1, h: 1 };
}

// Back-compat: eski kodlar hâlâ resolveShape çağırabiliyor.
export const resolveShape = resolveFootprint;

// Nesnenin efektif collider'ı: varyantta tanımlıysa onu, yoksa def.sprite'ı
// döndürür. Tüketici artık "box" (w,h,angle,offsetY) okur; box yoksa çarpışma yok.
export function resolveCollider(def, texture) {
  const v = resolveVariant(def, texture);
  if (v && v.sprite && v.sprite.box) return v.sprite;
  return def && def.sprite ? def.sprite : null;
}

// Nesnenin efektif groundOffset'i (sprite merkezi ile yer çizgisi arası mesafe):
// varyantta tanımlıysa onu, yoksa root sprite'ı, o da yoksa 0 döndürür.
// Böylece Log1–Log4 gibi aynı nesnenin farklı PNG'leri farklı yer çizgisine
// oturabilir.
export function resolveGroundOffset(def, texture) {
  const v = resolveVariant(def, texture);
  if (v && v.sprite && v.sprite.groundOffset !== undefined) return v.sprite.groundOffset;
  return def && def.sprite && def.sprite.groundOffset !== undefined
    ? def.sprite.groundOffset : 0;
}

function normalizeVariant(variant) {
  if (!variant || typeof variant !== 'object') return variant;
  const footprint = variant.footprint || variant.shape || { w: 1, h: 1 };
  return { ...variant, footprint, shape: footprint };
}

function buildEntry(id, raw) {
  const sprite = resolveSprites(raw);
  const { shape, footprint: rawFootprint, variants, ...rest } = raw;
  const footprint = readFootprint(raw);
  return {
    ...rest,
    id,
    footprint,
    shape: footprint,
    variants: Array.isArray(variants) ? variants.map(normalizeVariant) : [],
    tileW: footprint.w,
    tileH: footprint.h,
    pickable: raw.interaction === 'pickup',
    choppable: raw.interaction === 'hold',
    syncable: raw.kind !== 'decor' || Boolean(raw.drop),
    textures: sprite ? sprite.atlas : [],
    stumpTexture: sprite ? sprite.survivor : null,
    shadowTexture: sprite ? sprite.shadow : null,
    stumpShadowTexture: sprite ? sprite.stumpShadow : null
  };
}

export function defineObjectDefs(source) {
  const defs = {};
  for (const [id, raw] of Object.entries(source.objects)) {
    defs[id] = buildEntry(id, raw);
  }
  return defs;
}

// Tek kaynaklı oyun verisi: hem istemci hem sunucu bunu kullanır.
let gameData = null;
let animationsData = null;
let combatData = null;
let enemiesData = null;
let heldItemSettings = null;
let adminSettingsData = null;
let eventsData = null;
let achievementsData = null;
let audioData = null;
let weatherData = null;
let progressionData = null;
let helpData = null;
let fishingData = null;
let shopData = null;

function buildGameData(source) {
  const stats = source.stats || [];
  return {
    source,
    tileSize: source.tileSize,
    chunkSize: source.chunkSize,
    inventorySlots: source.inventorySlots,
    inventoryMaxStack: source.inventoryMaxStack,
    render: source.render,
    terrain: source.terrain,
    stats,
    characters: source.characters,
    ui: source.ui,
    defs: defineObjectDefs(source)
  };
}

// Preload sahnesi JSON'u Phaser cache'ine indirdiği için veri buradan verilir;
// başka bir çağrı yeri eksikse dosya yolu üzerinden çekilir.
// Not: `source` verildiğinde senkron çalışır (Phaser create içinden çağrılır).
export function loadGameData(source) {
  if (gameData) return gameData;
  if (source) {
    gameData = buildGameData(source);
    return gameData;
  }
  throw new Error('loadGameData(): veri kaynağı yok (objectDefs.json yüklenmeli)');
}

async function fetchSharedJson(file) {
  const response = await fetch('shared/' + file);
  if (!response.ok) throw new Error(file + ' yüklenemedi: ' + response.status);
  return response.json();
}

// Veri henüz yüklenmediyse dosyadan çeker (menü gibi Phaser dışı yerler için).
// Oyun verisiyle birlikte animasyon, savaş ve düşman tanımları da yüklenir;
// böylece tüm ayarlar JSON dosyalarından düzenlenebilir.
export async function ensureGameData() {
  if (gameData) return gameData;
  const [objectSource, animations, combat, enemies, held, admin, events, achievements, audio, weather, progression, help, fishing, shop] = await Promise.all([
    fetchSharedJson('objectDefs.json'),
    fetchSharedJson('animationsDefs.json').catch(() => ({})),
    fetchSharedJson('combatDefs.json').catch(() => ({ player: { attack: {}, holdItem: {} }, effects: {} })),
    fetchSharedJson('enemiesDefs.json').catch(() => ({ global: {}, enemies: {} })),
    fetchSharedJson('heldItemSettings.json').catch(() => ({})),
    fetchSharedJson('adminSettings.json').catch(() => ({ admins: [], blocked: [] })),
    fetchSharedJson('eventsDefs.json').catch(() => ({})),
    fetchSharedJson('achievements.json').catch(() => ({ achievements: [] })),
    fetchSharedJson('audioDefs.json').catch(() => ({})),
    fetchSharedJson('weatherDefs.json').catch(() => ({})),
    fetchSharedJson('progression.json').catch(() => ({})),
    fetchSharedJson('helpDefs.json').catch(() => ({})),
    fetchSharedJson('fishingDefs.json').catch(() => ({})),
    fetchSharedJson('shopDefs.json').catch(() => ({ items: [] }))
  ]);
  gameData = buildGameData(objectSource);
  animationsData = animations || {};
  combatData = combat || { player: { attack: {}, holdItem: {} }, effects: {} };
  enemiesData = enemies || { global: {}, enemies: {} };
  heldItemSettings = held || {};
  adminSettingsData = admin || { admins: [], blocked: [] };
  eventsData = events || {};
  achievementsData = achievements || { achievements: [] };
  audioData = audio || {};
  weatherData = weather || {};
  progressionData = progression || {};
  helpData = help || {};
  fishingData = fishing || {};
  shopData = shop || { items: [] };
  return gameData;
}

export function getAnimationsDefs() {
  if (!animationsData) throw new Error('animationsDefs.json yüklenmedi (ensureGameData)');
  return animationsData;
}

export function getCombatDefs() {
  if (!combatData) throw new Error('combatDefs.json yüklenmedi (ensureGameData)');
  return combatData;
}

// Gece/gündüz aydınlatma ayarları (objectDefs.json -> lighting).
// Oyuncunun kendi ışık dairesinin yarıçapı ve dışa doğru sönümleme çarpanı.
export function getLightingSettings() {
  try {
    const source = getGameData().source || {};
    const lighting = source.lighting || {};
    const radius = Number(lighting.playerLightRadius);
    const falloff = Number(lighting.playerLightFalloff);
    return {
      playerLightRadius: Number.isFinite(radius) && radius > 0 ? radius : 56,
      playerLightFalloff: Number.isFinite(falloff) && falloff > 0 ? falloff : 2
    };
  } catch (error) {
    return { playerLightRadius: 56, playerLightFalloff: 2 };
  }
}

function configNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

// Oyuncu hareket hızları (combatDefs.json -> player.movement).
export function getMovementSettings() {
  const player = (combatData && combatData.player) || {};
  const movement = player.movement || {};
  return {
    walkSpeed: configNumber(movement.walkSpeed ?? player.walkSpeed, 120),
    sprintSpeed: configNumber(movement.sprintSpeed ?? player.sprintSpeed, 190)
  };
}

// Enerji kuralları (combatDefs.json -> player.energy).
export function getEnergySettings() {
  const player = (combatData && combatData.player) || {};
  const energy = player.energy || {};
  return {
    max: configNumber(energy.max ?? energy.maxEnergy, 100),
    sprintDrainPerSecond: configNumber(
      energy.sprintDrainPerSecond ?? energy.sprintDrain,
      2
    ),
    regenDelayMs: configNumber(
      energy.regenDelayMs ?? energy.regenDelay,
      4000
    ),
    walkRegenPerSecond: configNumber(
      energy.walkRegenPerSecond ?? energy.walkRegen,
      2
    ),
    idleRegenPerSecond: configNumber(
      energy.idleRegenPerSecond ?? energy.idleRegen,
      4
    ),
    punchCost: configNumber(
      energy.punchCost ?? energy.punchEnergyCost,
      5
    )
  };
}

// Hareket tozu parçacıkları (combatDefs.json -> player.particles).
export function getParticleSettings() {
  const player = (combatData && combatData.player) || {};
  const particles = player.particles || {};
  const normalizeMode = (raw, fallback) => {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      enabled: source.enabled !== false,
      intervalMs: Math.max(16, configNumber(source.intervalMs, fallback.intervalMs)),
      count: Math.max(0, Math.floor(configNumber(source.count, fallback.count))),
      scaleMin: Math.max(0.05, configNumber(source.scaleMin, fallback.scaleMin)),
      scaleMax: Math.max(0.05, configNumber(source.scaleMax, fallback.scaleMax)),
      alpha: Math.max(0, Math.min(1, configNumber(source.alpha, fallback.alpha))),
      lifeMs: Math.max(16, configNumber(source.lifeMs, fallback.lifeMs)),
      speedMin: configNumber(source.speedMin, fallback.speedMin),
      speedMax: configNumber(source.speedMax, fallback.speedMax),
      tint: configNumber(source.tint, fallback.tint)
    };
  };
  const walkFallback = {
    intervalMs: 420,
    count: 1,
    scaleMin: 0.45,
    scaleMax: 0.7,
    alpha: 0.14,
    lifeMs: 320,
    speedMin: 2,
    speedMax: 7,
    tint: 11707274
  };
  const sprintFallback = {
    intervalMs: 95,
    count: 2,
    scaleMin: 0.9,
    scaleMax: 1.45,
    alpha: 0.36,
    lifeMs: 440,
    speedMin: 12,
    speedMax: 30,
    tint: 11707274
  };
  return {
    enabled: particles.enabled !== false,
    walk: normalizeMode(particles.walk, walkFallback),
    sprint: normalizeMode(particles.sprint, sprintFallback)
  };
}

// Elde tutulan esya gorseli: tum esyalar ayni sabit olcekle cizilir.
export function getHeldItemSettings() {
  const fallback = (combatData && combatData.player && combatData.player.holdItem) || {};
  return { ...fallback, ...(heldItemSettings || {}) };
}

// Yonetici (op) ve engelli kullanici adlari: shared/adminSettings.json.
// Sunucu terminalindeki /op listesini gunceller; istemci ayni dosyayi okur.
export function getAdminSettings() {
  const source = adminSettingsData || {};
  return {
    admins: Array.isArray(source.admins) ? source.admins : [],
    blocked: Array.isArray(source.blocked) ? source.blocked : []
  };
}

// Etkinlik / görev / bildirim metinleri (shared/eventsDefs.json).
export function getEventsDefs() {
  return eventsData || {};
}

// Başarım tanımları (shared/achievements.json) — offline mod ve arayüz için.
export function getAchievementsDefs() {
  const source = achievementsData || {};
  return Array.isArray(source.achievements) ? source.achievements : [];
}

// Müzik/ambiyans ayarları (shared/audioDefs.json).
export function getAudioDefs() {
  return audioData || {};
}

// Hava durumu tanımları (shared/weatherDefs.json).
export function getWeatherDefs() {
  return weatherData || {};
}

// Yardım / nasıl oynanır paneli metinleri (shared/helpDefs.json).
export function getHelpDefs() {
  return helpData || {};
}

// Dükkan ürünleri (shared/shopDefs.json).
export function getShopDefs() {
  const source = shopData || {};
  return Array.isArray(source.items) ? source.items : [];
}

// Dükkana satılabilecek eşyalar ve altın karşılıkları.
export function getShopSellDefs() {
  const source = shopData || {};
  const list = Array.isArray(source.sell) ? source.sell : [];
  return list
    .filter((entry) => entry && entry.itemId && getObjectDef(entry.itemId) && Number(entry.price) > 0)
    .map((entry) => ({
      itemId: entry.itemId,
      price: Math.max(1, Math.floor(Number(entry.price) || 1))
    }));
}

// Balık tutma tanımları (shared/fishingDefs.json).
export function getFishingDefs() {
  const data = fishingData || {};
  return {
    cooldownMs: Number(data.cooldownMs) > 0 ? Number(data.cooldownMs) : 3500,
    range: Number(data.range) > 0 ? Number(data.range) : 96,
    requiresItem: data.requiresItem || 'fishing_rod',
    pool: Array.isArray(data.pool) ? data.pool : []
  };
}

// Seviye / XP tanımları (shared/progression.json).
export function getProgressionDefs() {
  const data = progressionData || {};
  const xp = data.xp || {};
  const per = data.perLevel || {};
  return {
    xpPerLevel: Number(data.xpPerLevel) > 0 ? Number(data.xpPerLevel) : 100,
    perLevel: {
      maxHealth: Number(per.maxHealth) || 0,
      maxEnergy: Number(per.maxEnergy) || 0
    },
    ranks: Array.isArray(data.ranks) ? data.ranks : [],
    xp: {
      chopTree: Number(xp.chopTree ?? 4),
      chopLog: Number(xp.chopLog ?? 2),
      pick: Number(xp.pick ?? 1),
      craft: Number(xp.craft ?? 6),
      killEnemy: Number(xp.killEnemy ?? 12),
      killPlayer: Number(xp.killPlayer ?? 20),
      achievement: Number(xp.achievement ?? 25),
      fish: Number(xp.fish ?? 3)
    }
  };
}

// Seviyeye göre oyuncu unvanı (progression.json "ranks" listesinden).
export function rankForLevel(level) {
  const lvl = Math.max(1, Math.floor(Number(level) || 1));
  const ranks = getProgressionDefs().ranks
    .filter((rank) => rank && Number(rank.minLevel) <= lvl)
    .sort((a, b) => Number(b.minLevel) - Number(a.minLevel));
  if (ranks.length) return ranks[0].name;
  return '';
}

export function getEnemiesDefs() {
  if (!enemiesData) throw new Error('enemiesDefs.json yüklenmedi (ensureGameData)');
  return enemiesData;
}

export function getEnemiesGlobal() {
  return getEnemiesDefs().global || {};
}

export function getEnemyDefs() {
  return getEnemiesDefs().enemies || {};
}

export function getGameData() {
  if (!gameData) throw new Error('loadGameData()/ensureGameData() önce çağrılmalı');
  return gameData;
}

export function getObjectDef(id) {
  return getGameData().defs[id] || null;
}

export function objectDefs() {
  return getGameData().defs;
}

// Sprite atlasını önceden yüklemek için gereken dosya listesi.
export function spriteFileList() {
  const data = getGameData();
  const files = new Set([substitute(data.terrain.ground.atlas, data.terrain.ground.n)]);
  const grass = data.terrain.grass;
  for (let i = 1; i <= (grass.variants || 1); i++) files.add(substitute(grass.atlas, i));
  for (const def of Object.values(data.defs)) {
    for (const file of def.textures) files.add(file);
    if (def.stumpTexture) files.add(def.stumpTexture);
    if (def.shadowTexture) files.add(def.shadowTexture);
    if (def.stumpShadowTexture) files.add(def.stumpShadowTexture);
  }
  return Array.from(files);
}

// Sayaç tanımları JSON'dan gelir; kodda sabit sayaç adı geçmez.
export function emptyStats() {
  const result = {};
  for (const stat of getGameData().stats) result[stat.id] = 0;
  return result;
}

export function statsList() {
  return getGameData().stats;
}

// Karakter ve arayüz asset tanımları JSON'dan gelir.
export function getCharacters() {
  return getGameData().characters;
}

export function getInterface() {
  return getGameData().ui;
}

// Bir nesne için deterministik doku seçimi (rnd: 0..1 üreten fonksiyon).
export function pickTexture(def, rnd) {
  if (!def.textures.length) return def.id;
  return def.textures[Math.min(def.textures.length - 1, Math.floor(rnd() * def.textures.length))];
}