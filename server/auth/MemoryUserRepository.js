// Bellek içi kullanıcı deposu: PostgreSQL/Prisma olmadan da tüm auth
// akışının çalışmasını sağlar (geliştirme, demo ve testler).
//
// ATOMİK DAVRANIŞ BURADA DA KORUNUR: trySpend/take tek bir senkron blok
// içinde "kontrol et ve düş" yapar. Node tek iş parçacıklı olduğundan ve bu
// bloklar arasında await yoktur, dolayısıyla araya başka istek giremez —
// yani koşullu UPDATE ile aynı garantiyi verir.
const crypto = require('crypto');
const ROLE_DEFAULT = 'player';

class MemoryUserRepository {
  constructor() {
    this.usersById = new Map();
    this.idByEmail = new Map();
    this.idByUsername = new Map();
    this.inventory = new Map(); // userId -> Map(itemId -> { itemId, itemType, count })
    this.sessions = new Map();
    this.transactions = [];
    // Kayitli oyuncunun son konum/can durumu (sunucuya ozel, misafirler haric).
    this.playerStates = new Map();
    // Kalici dunya durumu (kesilen nesneler + yerdeki esyalar + konan nesneler).
    this.worldState = { removed: [], drops: [], placed: [], dropSeq: 0, placedSeq: 0 };
    this.achievements = new Map(); // userId -> string[]
  }

  _public(user) { return user ? { ...user } : null; }

  async findByEmail(email) {
    const id = this.idByEmail.get(String(email || '').toLowerCase());
    return id ? this._public(this.usersById.get(id)) : null;
  }

  async findByUsername(username) {
    const id = this.idByUsername.get(String(username || '').toLowerCase());
    return id ? this._public(this.usersById.get(id)) : null;
  }

  async findById(id) {
    return this._public(this.usersById.get(String(id || '')));
  }

  async createUser({ email, username, passwordHash, createdIp }) {
    const key = String(email).toLowerCase();
    const nameKey = String(username).toLowerCase();
    if (this.idByEmail.has(key)) throw new Error('unique email');
    if (this.idByUsername.has(nameKey)) throw new Error('unique username');

    const user = {
      id: crypto.randomUUID(),
      email: String(email),
      username: String(username),
      passwordHash,
      role: ROLE_DEFAULT,
      isVerified: false,
      createdIp: createdIp || null,
      createdAt: new Date(),
      lastLogin: null,
      gold: 0,
      gems: 0,
      level: 1,
      xp: 0
    };
    this.usersById.set(user.id, user);
    this.idByEmail.set(key, user.id);
    this.idByUsername.set(nameKey, user.id);
    this.inventory.set(user.id, new Map());
    return this._public(user);
  }

  async updatePassword(id, passwordHash) {
    const user = this.usersById.get(String(id));
    if (!user) return false;
    user.passwordHash = passwordHash;
    return true;
  }

  async touchLogin(id, at) {
    const user = this.usersById.get(String(id));
    if (!user) return false;
    user.lastLogin = at;
    return true;
  }

  async setVerified(id, verified = true) {
    const user = this.usersById.get(String(id));
    if (!user) return false;
    user.isVerified = Boolean(verified);
    return true;
  }

  async setRole(id, role) {
    const user = this.usersById.get(String(id));
    if (!user) return false;
    user.role = role;
    return true;
  }

  // --- Ekonomi ------------------------------------------------------------
  async readAccount(id) {
    const user = this.usersById.get(String(id));
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      isVerified: user.isVerified,
      gold: user.gold,
      gems: user.gems,
      level: user.level,
      xp: user.xp
    };
  }

  // Atomik: koşul sağlanmazsa bakiye değişmez ve işlem kaydı yazılmaz.
  async trySpend(userId, currency, amount, reason) {
    const user = this.usersById.get(String(userId));
    const cost = Math.max(0, Math.floor(Number(amount) || 0));
    if (!user || !['gold', 'gems'].includes(currency) || cost === 0) return { ok: false, balance: 0 };
    if (user[currency] < cost) return { ok: false, balance: user[currency] };
    user[currency] -= cost;
    this.transactions.push({ userId: user.id, currency, delta: -cost, balance: user[currency], reason, at: new Date() });
    return { ok: true, balance: user[currency] };
  }

  async credit(userId, currency, amount, reason) {
    const user = this.usersById.get(String(userId));
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (!user || !['gold', 'gems'].includes(currency) || gain === 0) return { ok: false, balance: 0 };
    user[currency] += gain;
    this.transactions.push({ userId: user.id, currency, delta: gain, balance: user[currency], reason, at: new Date() });
    return { ok: true, balance: user[currency] };
  }

  async addXp(userId, amount, xpPerLevel = 100) {
    const user = this.usersById.get(String(userId));
    if (!user) return null;
    const perLevel = Number(xpPerLevel) > 0 ? Math.floor(Number(xpPerLevel)) : 100;
    user.xp += Math.max(0, Math.floor(Number(amount) || 0));
    user.level = Math.max(1, Math.floor(user.xp / perLevel) + 1);
    return { level: user.level, xp: user.xp };
  }

  // --- Oturumlar ----------------------------------------------------------
  async createSession({ id, userId, ip, userAgent, expiresAt }) {
    this.sessions.set(String(id), { id, userId, ip, userAgent, expiresAt, revokedAt: null });
    return true;
  }

  async revokeSession(id) {
    const session = this.sessions.get(String(id));
    if (!session) return false;
    session.revokedAt = new Date();
    return true;
  }

  async isSessionRevoked(id) {
    const session = this.sessions.get(String(id));
    return Boolean(session && session.revokedAt);
  }

  // --- Oyuncu durumu (konum / can) ---------------------------------------
  async readPlayerState(userId) {
    const state = this.playerStates.get(String(userId));
    return state ? { ...state } : null;
  }

  async savePlayerState(userId, state) {
    const user = this.usersById.get(String(userId));
    if (!user || !state) return false;
    this.playerStates.set(String(userId), {
      x: Number(state.x),
      y: Number(state.y),
      health: Number(state.health),
      maxHealth: Number(state.maxHealth),
      char: Number(state.char) || user.char || 1
    });
    return true;
  }

  // --- Başarımlar ---------------------------------------------------------
  async readAchievements(userId) {
    const list = this.achievements.get(String(userId));
    return Array.isArray(list) ? list.slice() : [];
  }

  async saveAchievements(userId, ids) {
    if (!this.usersById.get(String(userId))) return false;
    this.achievements.set(String(userId), Array.isArray(ids) ? ids.slice() : []);
    return true;
  }

  // --- Kalıcı dünya durumu ------------------------------------------------
  async loadWorldState() {
    return {
      removed: Array.isArray(this.worldState.removed)
        ? this.worldState.removed.map((item) => ({ ...item }))
        : [],
      drops: Array.isArray(this.worldState.drops)
        ? this.worldState.drops.map((item) => ({ ...item }))
        : [],
      placed: Array.isArray(this.worldState.placed)
        ? this.worldState.placed.map((item) => ({ ...item }))
        : [],
      dropSeq: Number(this.worldState.dropSeq) || 0,
      placedSeq: Number(this.worldState.placedSeq) || 0
    };
  }

  async saveWorldState(state) {
    if (!state) return false;
    this.worldState = {
      removed: Array.isArray(state.removed) ? state.removed.map((item) => ({ ...item })) : [],
      drops: Array.isArray(state.drops) ? state.drops.map((item) => ({ ...item })) : [],
      placed: Array.isArray(state.placed) ? state.placed.map((item) => ({ ...item })) : [],
      dropSeq: Math.max(0, Math.floor(Number(state.dropSeq) || 0)),
      placedSeq: Math.max(0, Math.floor(Number(state.placedSeq) || 0))
    };
    return true;
  }

  async resetWorldState() {
    this.worldState = { removed: [], drops: [], placed: [], dropSeq: 0, placedSeq: 0 };
    return true;
  }

  // --- Envanter -----------------------------------------------------------
  async list(userId) {
    const bag = this.inventory.get(String(userId));
    return bag ? Array.from(bag.values()).map((item) => ({ ...item })) : [];
  }

  async grant(userId, itemId, itemType, count = 1) {
    const key = String(userId);
    if (!this.inventory.has(key)) this.inventory.set(key, new Map());
    const bag = this.inventory.get(key);
    const amount = Math.max(1, Math.floor(Number(count) || 1));
    const entry = bag.get(itemId) || { itemId, itemType: itemType || 'misc', count: 0, acquiredAt: new Date() };
    entry.count += amount;
    bag.set(itemId, entry);
    return { ...entry };
  }

  // Bellekteki envanterin tamamini veritabani karsiligiyla esitler.
  async syncInventory(userId, items) {
    const user = this.usersById.get(String(userId));
    if (!user) return false;
    const bag = new Map();
    for (const item of items || []) {
      const itemId = item && (item.itemId || item.id);
      if (!itemId) continue;
      const count = Math.max(0, Math.floor(Number(item.count) || 0));
      if (count <= 0) continue;
      const existing = bag.get(itemId);
      if (existing) existing.count += count;
      else bag.set(itemId, {
        itemId,
        itemType: item.itemType || item.item_type || 'misc',
        count,
        acquiredAt: item.acquiredAt || new Date()
      });
    }
    this.inventory.set(String(userId), bag);
    return true;
  }

  async take(userId, itemId, count = 1) {
    const bag = this.inventory.get(String(userId));
    const amount = Math.max(1, Math.floor(Number(count) || 1));
    const entry = bag && bag.get(itemId);
    if (!entry || entry.count < amount) return { ok: false, remaining: entry ? entry.count : 0 };
    entry.count -= amount;
    if (entry.count <= 0) bag.delete(itemId);
    return { ok: true, remaining: entry.count };
  }

  // Testlerde durum doğrulamak için.
  transactionLog() { return [...this.transactions]; }
}

module.exports = { MemoryUserRepository };