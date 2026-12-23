const GameData = require('./GameData');
const { EnemySystem } = require('./EnemySystem');
const { AnimalSystem } = require('./AnimalSystem');

class GameWorld {
  constructor() {
    this.removed = new Map();
    this.removableKinds = GameData.removableIds();
    this.drops = [];
    // Oyuncuların yere koyduğu nesneler (ör. kamp ateşi): kalıcı dünyanın parçası.
    this.placed = [];
    this.placedSeq = 0;
    this.enemySystem = new EnemySystem();
    // Vahşi hayat: aynı çarpışma katmanını paylaşır (su/engel kuralları tek).
    this.animalSystem = new AnimalSystem(this.enemySystem.worldCollision);
    // Okçuluk: oyuncu okları hem düşmanlara hem hayvanlara çarpabilir.
    this.enemySystem.animalSystem = this.animalSystem;
    this.lastUpdate = 0;
    this._disabledBroadcast = false;
    this._wildlifeOffBroadcast = false;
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

  // Sunucu yeniden basladiginda veritabanindan gelen dunya durumunu uygular.
  restorePersisted(state) {
    if (!state) return;
    this.reset();
    for (const item of state.removed || []) {
      if (item && item.kind && item.id) {
        let set = this.removed.get(item.kind);
        if (!set) {
          set = new Set();
          this.removed.set(item.kind, set);
        }
        set.add(item.id);
      }
    }
    this.drops = (state.drops || [])
      .filter((drop) => drop && drop.id && drop.itemId)
      .map((drop) => ({ ...drop }));
    this.placed = (state.placed || [])
      .filter((item) => item && item.id && item.itemId)
      .map((item) => ({ ...item }));
    this.placedSeq = Math.max(0, Math.floor(Number(state.placedSeq) || 0), this.placed.length);
  }

  // Oyuncunun yere koyduğu nesneyi ekler (kalıcı dünyanın parçası).
  // ownerId, zarar veren totem gibi auraların avı kime yazacağını belirler.
  addPlaced(itemId, x, y, ownerId = null) {
    const placed = {
      id: `pl${++this.placedSeq}`,
      itemId,
      x: Number(x) || 0,
      y: Number(y) || 0,
      at: Date.now()
    };
    if (ownerId) placed.ownerId = String(ownerId);
    this.placed.push(placed);
    return placed;
  }

  removePlaced(id) {
    const index = this.placed.findIndex((item) => item.id === id);
    if (index === -1) return null;
    return this.placed.splice(index, 1)[0];
  }

  // Dunya sifirlama (/reset-server): kesilen nesneler, yerdeki esyalar ve
  // aktif dusmanlar temizlenir.
  reset() {
    this.removed.clear();
    this.drops = [];
    this.placed = [];
    this.placedSeq = 0;
    if (this.enemySystem && typeof this.enemySystem.clear === 'function') {
      this.enemySystem.clear();
    }
  }

  // Kalicilik icin sade gorunum: { removed: [{kind,id}], drops, placed }.
  persistenceState() {
    const removed = [];
    for (const [kind, ids] of this.removed) {
      for (const id of ids) removed.push({ kind, id });
    }
    return {
      removed,
      drops: this.drops.map((drop) => ({ ...drop })),
      placed: this.placed.map((item) => ({ ...item })),
      placedSeq: this.placedSeq
    };
  }

  // Oyun döngüsü her tick çağırır. Zaman farkı gerçek saatten hesaplanır.
  update(io, clock, players, settings) {
    const now = Date.now();
    const defaultTick = Number(GameData.enemiesGlobal().tickRateMs) || 50;
    const dt = this.lastUpdate ? now - this.lastUpdate : defaultTick;
    this.lastUpdate = now;

    // Yerleştirilmiş aura nesneleri (ör. Kırağı/Kor Totemi) düşmanları etkiler.
    this.enemySystem.placed = this.placed;
    const enabled = !settings || settings.enableEnemies !== false;
    if (!enabled) {
      if (!this._disabledBroadcast) {
        this.enemySystem.clear();
        this.enemySystem.emitState(io, now);
        this._disabledBroadcast = true;
      } else {
        this.enemySystem.updatePlayerProjectilesOnly(io, players, dt, now);
      }
    } else {
      this._disabledBroadcast = false;
      this.enemySystem.update(io, clock, players, dt, now, settings || {});
    }
    this.updateWildlife(io, clock, players, dt, now, settings);
  }

  // Vahşi hayat ayrı bir anahtarla kapatılabilir (admin ayarı), varsayılan açık.
  updateWildlife(io, clock, players, dt, now, settings) {
    if (settings && settings.enableWildlife === false) {
      if (!this._wildlifeOffBroadcast) {
        this.animalSystem.clear();
        this.animalSystem.emitState(io, now);
        this._wildlifeOffBroadcast = true;
      }
      return;
    }
    this._wildlifeOffBroadcast = false;
    const clockState = clock && typeof clock.state === 'function' ? clock.state() : null;
    this.animalSystem.bloodMoon = Boolean(clockState && clockState.bloodMoon);
    const playersArr = players && players.all ? Object.values(players.all()) : [];
    this.animalSystem.update(io, playersArr, dt, now, clock);
  }

  // İstemciden gelen av vuruşu: mesafe/bekleme/hasar sunucuda doğrulanır.
  playerAttackAnimal(players, socketId, data) {
    return this.animalSystem.handlePlayerAttack(players, socketId, data);
  }

  // İstemciden gelen oyuncu saldırısı: sunucu mesafe/bekleme süresini doğrular.
  playerAttack(io, players, socketId, data) {
    return this.enemySystem.handlePlayerAttack(io, players, socketId, data);
  }

  // İstemciden gelen ok atışı: enerji/bekleme doğrulanır ve ok mermisi oluşturulur.
  shootArrow(players, socketId, weaponDef, ammoDef, data) {
    return this.enemySystem.spawnPlayerArrow(players, socketId, weaponDef, ammoDef, data);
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
      placed: this.placed,
      enemies: enemySnapshot.enemies,
      projectiles: enemySnapshot.projectiles,
      serverTime: Date.now()
    };
  }
}

module.exports = { GameWorld };
