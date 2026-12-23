// Deterministik oyun saati: tüm istemciler aynı saati görür (server authority).
const GameData = require('./GameData');
const { dayInfoAt, WeatherTimeline } = require('../../shared/timeRules.js');

const DAY_LENGTH_MS = 15 * 60 * 1000;
const START_HOUR = 10;
const SYNC_INTERVAL_MS = 5000;
const MAX_SKIP_MS = 30000;

class GameClock {
  constructor(io) {
    this.io = io;
    this.startedAt = Date.now();
    this.skipMs = 0;
    this.timer = null;
    const weather = typeof GameData.weatherDefs === 'function' ? GameData.weatherDefs() : null;
    this.weatherTimeline = new WeatherTimeline((weather && weather.cycle) || {}, { seed: 7919 });
    this._timeOffsetMs = (START_HOUR / 24) * DAY_LENGTH_MS;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.broadcast(), SYNC_INTERVAL_MS);
  }

  now() {
    return (Date.now() - this.startedAt) + (START_HOUR / 24) * DAY_LENGTH_MS + this.skipMs;
  }

  // Oyun içi saati HH:MM formatında döndürür.
  getTimeString() {
    const dayProgress = (this.now() % DAY_LENGTH_MS) / DAY_LENGTH_MS;
    const totalMinutes = Math.floor(dayProgress * 24 * 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  }

  weatherState() {
    const weather = typeof GameData.weatherDefs === 'function' ? GameData.weatherDefs() : null;
    if (weather && weather.enabled === false) {
      return { type: 'clear', since: 0, until: 0 };
    }
    return this.weatherTimeline.stateAt(Math.max(0, this.now() - this._timeOffsetMs));
  }

  state() {
    const now = this.now();
    const info = dayInfoAt(now, DAY_LENGTH_MS);
    return {
      serverNow: Math.floor(now),
      dayLength: DAY_LENGTH_MS,
      dayNumber: info.dayNumber,
      bloodMoon: info.bloodMoon,
      weather: this.weatherState()
    };
  }

  broadcast() {
    this.io.emit('timeState', this.state());
  }

  // Shift ile hızlandırma: sunucu saati herkes için ilerler.
  skip(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return;
    this.skipMs += Math.min(value, MAX_SKIP_MS);
    this.broadcast();
  }

  // Komutla mutlak saat ayari: gun icindeki hedefe ileri dogru gider,
  // Shift hizlandirma siniri burada uygulanmaz.
  setTime(hour, minute) {
    const h = Math.max(0, Math.min(23, Math.floor(Number(hour) || 0)));
    const m = Math.max(0, Math.min(59, Math.floor(Number(minute) || 0)));
    const current = this.now();
    const inDay = ((current % DAY_LENGTH_MS) + DAY_LENGTH_MS) % DAY_LENGTH_MS;
    const target = ((h * 60 + m) / (24 * 60)) * DAY_LENGTH_MS;
    let delta = target - inDay;
    if (delta < 0) delta += DAY_LENGTH_MS;
    this.skipMs += delta;
    this.broadcast();
    return this.getTimeString();
  }
}

const enemyGlobal = GameData.enemiesGlobal() || {};
const combat = GameData.combatDefs() || {};
const energyGlobal = (combat.player && combat.player.energy) || {};
const MAX_ENERGY = Number(energyGlobal.max) > 0 ? Number(energyGlobal.max) : 100;
const PLAYER_DEFAULTS = {
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  facingLeft: false,
  name: 'Oyuncu',
  char: 1,
  anim: 0,
  hold: null,
  heldItem: null,
  bow: null,
  health: 100,
  maxHealth: 100,
  invincible: false,
  energy: MAX_ENERGY,
  maxEnergy: MAX_ENERGY,
  damageBoostUntil: 0,
  damageBoostMultiplier: 1,
  lastEnergyUseAt: 0,
  lastAttackAt: 0,
  viewport: {
    width: Number(enemyGlobal.defaultViewportWidth) || 960,
    height: Number(enemyGlobal.defaultViewportHeight) || 540
  }
};
const characterDefs = (GameData.data && GameData.data.characters) || {};
const MAX_CHAR_ID = Math.max(1, Math.min(
  Array.isArray(characterDefs.files) && characterDefs.files.length ? characterDefs.files.length : 99,
  Number.isInteger(Number(characterDefs.count)) && Number(characterDefs.count) > 0
    ? Number(characterDefs.count)
    : (Array.isArray(characterDefs.names) && characterDefs.names.length) || 14
));

class PlayerRegistry {
  constructor() {
    this.players = {};
  }

  create(socketId) {
    this.players[socketId] = {
      id: socketId,
      ...PLAYER_DEFAULTS,
      viewport: { ...PLAYER_DEFAULTS.viewport }
    };
    return this.players[socketId];
  }

  setViewport(socketId, value) {
    const player = this.get(socketId);
    if (!player || !value) return null;
    const width = Number(value.width);
    const height = Number(value.height);
    if (Number.isFinite(width) && width > 0) player.viewport.width = Math.min(8000, Math.max(320, width));
    if (Number.isFinite(height) && height > 0) player.viewport.height = Math.min(8000, Math.max(240, height));
    return player;
  }

  get(socketId) {
    return this.players[socketId] || null;
  }

  all() {
    return this.players;
  }

  setName(socketId, value) {
    const player = this.get(socketId);
    if (!player) return null;
    const name = typeof value === 'string' ? value : (value && value.name);
    if (typeof name !== 'string') return player;
    // Kontrol karakterlerini temizle, boşlukları toparla, uzunluğu sınırla.
    const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (clean) player.name = clean;
    return player;
  }

  setChar(socketId, value) {
    const player = this.get(socketId);
    if (!player) return null;
    const char = Number.isInteger(value) ? value : null;
    if (char !== null && char >= 1 && char <= MAX_CHAR_ID) player.char = char;
    return player;
  }

  setHealth(socketId, health, maxHealth) {
    const player = this.get(socketId);
    if (!player) return null;
    if (Number.isFinite(maxHealth) && maxHealth > 0) player.maxHealth = Number(maxHealth);
    if (Number.isFinite(health)) player.health = Math.max(0, Math.min(player.maxHealth, Number(health)));
    return player;
  }

  setInvincible(socketId, value) {
    const player = this.get(socketId);
    if (!player) return null;
    player.invincible = Boolean(value);
    return player;
  }

  teleport(socketId, x, y) {
    const player = this.get(socketId);
    if (!player) return null;
    const nextX = Number(x);
    const nextY = Number(y);
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return null;
    player.x = nextX;
    player.y = nextY;
    player.vx = 0;
    player.vy = 0;
    // Isinlama/baslangic: hareket butcesi sifirlanir; dogru konumdan devam.
    player.moveBudget = 600;
    player.lastMoveAt = 0;
    return player;
  }

  move(socketId, data) {
    const player = this.get(socketId);
    if (!player || !data) return null;
    const now = Date.now();
    const nextX = Number(data.x) || 0;
    const nextY = Number(data.y) || 0;
    // İstemci hareketinden kaba hız tahmini (mermi nişanı / yumuşatma için).
    const elapsed = Math.max(0.016, Math.min(0.25, (now - (player.lastMoveAt || now)) / 1000));
    if (player.lastMoveAt) {
      player.vx = (nextX - player.x) / elapsed;
      player.vy = (nextY - player.y) / elapsed;
    }
    player.lastMoveAt = now;
    player.x = nextX;
    player.y = nextY;
    player.facingLeft = Boolean(data.facingLeft);
    // Animasyon durumu (0 idle, 1 walk, 2 chop/punch, 3 throw,
    // 4 death, 5 respawn): karşı istemci aynı animasyonu oynatsın diye taşınır.
    const anim = Number(data.anim);
    if (Number.isInteger(anim) && anim >= 0 && anim <= 5) player.anim = anim;
    // Kesme barı bilgisi: { id, progress, x, y }. Uzak tarafta sarı bar çizilir.
    if (data.hold) player.hold = this.sanitizeHold(data.hold);
    // Elde tutulan eşya (hotbar seçimi).
    if (data.heldItem !== undefined) {
      player.heldItem = data.heldItem ? String(data.heldItem).slice(0, 64) : null;
    }
    // Yay germe durumu (uzak oyuncular yay germe animasyonunu görsün).
    if (data.bow !== undefined) {
      player.bow = this.sanitizeBow(data.bow);
    }
    // İstemci enerji değerini bildirir (koşma/yumruk sonrası güncel değer).
    // Yalnızca düşüşler kabul edilir; istemci enerjiyi anında yükseltemez,
    // yenilenme sunucu tarafındaki saldırı/ok kontrolünde zamanla uygulanır.
    if (data.energy !== undefined && Number.isFinite(Number(data.energy))) {
      const energy = Math.max(0, Math.min(player.maxEnergy, Number(data.energy)));
      if (energy <= player.energy) player.energy = energy;
    }
    return player;
  }

  // Kesme bilgisini güvenli aralıklara sıkıştırır (istemci verisi doğrulanır).
  sanitizeHold(hold) {
    const progress = Number(hold.progress);
    return {
      id: hold.id === null || hold.id === undefined ? null : String(hold.id).slice(0, 64),
      progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0,
      x: Number(hold.x) || 0,
      y: Number(hold.y) || 0
    };
  }

  // Yay germe bilgisini güvenli aralıklara sıkıştırır.
  sanitizeBow(bow) {
    if (!bow || !bow.drawing) return null;
    const charge = Number(bow.charge);
    const angle = Number(bow.angle);
    return {
      drawing: true,
      charge: Number.isFinite(charge) ? Math.max(0, Math.min(1, charge)) : 0,
      angle: Number.isFinite(angle) ? angle : 0
    };
  }

  remove(socketId) {
    delete this.players[socketId];
  }
}

module.exports = { GameClock, PlayerRegistry, GameData };