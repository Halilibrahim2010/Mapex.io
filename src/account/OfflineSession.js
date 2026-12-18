// Çevrimdışı (tek oyunculu) oturum: sunucu yokken istemcinin kullandığı adapter.
//
// Sunucu kapalıysa oyun çalışmaya devam eder (mevcut LocalServer davranışı).
// Bu oturum tamamen istemcide yaşar; veritabanı yok, ağ yok, ama arayüz aynı:
// oyun kodu "sunucu yok" durumunu bilmek zorunda kalmaz.
import { UserSession } from './UserSession.js';

export class OfflineSession extends UserSession {
  constructor(props = {}) {
    super({
      kind: 'offline',
      id: props.id || 'offline:local',
      displayName: props.displayName || 'Oyuncu',
      storageKey: 'offline:local',
      // Tek oyunculu: sohbet yok (kimse dinlemiyor), kalıcılık yok (sunucu yok).
      capabilities: { chat: false, trade: false, ranked: false, persist: false, inventory: true }
    });
    this._economy = { gold: Number(props.gold || 0), gems: 0, level: 1, xp: 0 };
    this._items = [];
    this.achievements = [];
  }

  get isOffline() { return true; }
  get economy() { return this._economy; }

  // Sunucudan gelen oturum durumuyla aynı arayüz: offline modda da güvenli.
  applyState(data) {
    if (!data) return this;
    if (data.displayName) this.displayName = data.displayName;
    if (data.storageKey) this.storageKey = data.storageKey;
    if (data.capabilities) this.capabilities = data.capabilities;
    if (data.economy) this._economy = { ...this._economy, ...data.economy };
    if (Array.isArray(data.achievements)) this.achievements = data.achievements.slice();
    return this;
  }

  addGold(amount) {
    this._economy.gold = Math.max(0, this._economy.gold + Math.floor(Number(amount) || 0));
    return this._economy.gold;
  }

  async spendGold(amount, reason) {
    const cost = Math.floor(Number(amount) || 0);
    if (cost <= 0) return { ok: false, error: 'Geçersiz tutar.' };
    if (Number(this._economy.gold || 0) < cost) return { ok: false, error: 'Yetersiz bakiye.' };
    this._economy.gold = Number(this._economy.gold || 0) - cost;
    return { ok: true, balance: this._economy.gold, reason: reason || 'spend' };
  }

  async syncAchievements(ids) {
    this.achievements = Array.isArray(ids) ? Array.from(new Set(ids)) : [];
    return true;
  }

  async addXp(amount, reason, xpPerLevel = 100) {
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (gain <= 0) return { ok: false };
    const perLevel = Number(xpPerLevel) > 0 ? Math.floor(Number(xpPerLevel)) : 100;
    const previousLevel = Number(this._economy.level || 1);
    this._economy.xp = Number(this._economy.xp || 0) + gain;
    this._economy.level = Math.max(1, Math.floor(this._economy.xp / perLevel) + 1);
    return {
      ok: true,
      xp: this._economy.xp,
      level: this._economy.level,
      leveledUp: this._economy.level > previousLevel,
      reason: reason || 'xp'
    };
  }

  snapshot() {
    return { ...this._economy, items: [...this._items] };
  }

  denyReason(action) {
    if (action === 'chat') return 'Sohbet için sunucuya bağlanmalısın.';
    return 'Bu eylem çevrimdışı modda kullanılamaz.';
  }

  addItem(itemId, itemType, count = 1) {
    const found = this._items.find((item) => item.itemId === itemId);
    if (found) found.count += count;
    else this._items.push({ itemId, itemType: itemType || 'misc', count });
    return found || this._items[this._items.length - 1];
  }

  addGold(amount) {
    this._economy.gold = Math.max(0, this._economy.gold + Math.floor(amount || 0));
    return this._economy.gold;
  }

  toJSON() {
    return this.describe();
  }
}