const GameData = require('./GameData');
const { EnemySystem } = require('./EnemySystem');

class GameWorld {
  constructor() {
    this.removed = new Map();
    this.removableKinds = GameData.removableIds();
    this.drops = [];
    this.enemySystem = new EnemySystem();
    this.lastUpdate = 0;
    this._disabledBroadcast = false;
  }

  isRemovable(kind) {
    return this.removableKinds.indexOf(kind) !== -1;
  }

  remove(kind, id) {
    if (!this.isRemovable(kind)) return false;
    let set = this.removed.get(kind);
    if (!set) {
      set = new Set();
      this.removed.set(kind, set);
    }
    if (set.has(id)) return false;
    set.add(id);
    return true;
  }

  // Oyun döngüsü her tick çağırır. Zaman farkı gerçek saatten hesaplanır.
  update(io, clock, players, settings) {
    const now = Date.now();
    const defaultTick = Number(GameData.enemiesGlobal().tickRateMs) || 50;
    const dt = this.lastUpdate ? now - this.lastUpdate : defaultTick;
    this.lastUpdate = now;

    const enabled = !settings || settings.enableEnemies !== false;
    if (!enabled) {
      if (!this._disabledBroadcast) {
        this.enemySystem.clear();
        this.enemySystem.emitState(io, now);
        this._disabledBroadcast = true;
      }
      return;
    }
    this._disabledBroadcast = false;
    this.enemySystem.update(io, clock, players, dt, now, settings || {});
  }

  // İstemciden gelen oyuncu saldırısı: sunucu mesafe/bekleme süresini doğrular.
  playerAttack(io, players, socketId, data) {
    return this.enemySystem.handlePlayerAttack(io, players, socketId, data);
  }

  snapshot() {
    const removed = [];
    for (const [kind, ids] of this.removed) {
      for (const id of ids) removed.push({ kind, id });
    }
    const enemySnapshot = this.enemySystem.snapshot();
    return {
      removed,
      drops: this.drops,
      enemies: enemySnapshot.enemies,
      projectiles: enemySnapshot.projectiles,
      serverTime: Date.now()
    };
  }
}

module.exports = { GameWorld };
