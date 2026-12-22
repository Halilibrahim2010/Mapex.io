// Başarım takibi: tanımlar shared/economy.json'dan (achievements) gelir. Sunucu
// yetkilidir; hangi başarımın açıldığını burada izlenir ve onUnlock kancasıyla
// altın ödenir + istemciye duyurulur.
const GameData = require('./GameData');
const { isBloodMoonAt } = require('../../shared/timeRules.js');
const { achievementProgress } = require('../../shared/worldRules.js');

const DAY_LENGTH_MS = 15 * 60 * 1000;

function currentDay(clock) {
  const now = clock && typeof clock.now === 'function' ? clock.now() : Date.now();
  const start = (10 / 24) * DAY_LENGTH_MS; // GameClock START_HOUR = 10
  return Math.floor((now - start) / DAY_LENGTH_MS);
}

function bloodMoonNow(clock) {
  if (!clock) return false;
  if (typeof clock.state === 'function') {
    const state = clock.state();
    if (state && typeof state.bloodMoon === 'boolean') return state.bloodMoon;
  }
  if (typeof clock.now === 'function') {
    return isBloodMoonAt(clock.now(), DAY_LENGTH_MS);
  }
  return false;
}

class AchievementSystem {
  constructor() {
    const raw = GameData.achievementsDefs() || {};
    this.defs = Array.isArray(raw.achievements) ? raw.achievements : [];
    this.byId = new Map(this.defs.map((def) => [def.id, def]));
    this.players = new Map(); // socketId -> state
    this.onUnlock = null;
  }

  register(socketId, clock, unlockedIds = []) {
    if (!socketId) return null;
    if (this.players.has(socketId)) return this.players.get(socketId);
    const state = {
      unlocked: new Set(Array.isArray(unlockedIds) ? unlockedIds : []),
      killsByName: {},
      killsByWeapon: {},
      animalKillsByName: {},
      trees: 0,
      crafts: 0,
      days: 0,
      dayMarker: currentDay(clock),
      alive: true,
      pack: null,
      bloodMoonSeen: false,
      bloodMoonKills: 0,
      maxDistance: 0,
      craftedItems: {}
    };
    this.players.set(socketId, state);
    return state;
  }

  unregister(socketId) {
    this.players.delete(socketId);
  }

  _state(socketId) {
    return socketId ? this.players.get(socketId) || null : null;
  }

  _unlock(socketId, state, def) {
    if (!def || !state || state.unlocked.has(def.id)) return null;
    state.unlocked.add(def.id);
    if (typeof this.onUnlock === 'function') {
      try { this.onUnlock(socketId, def); } catch (error) { /* oyunu durdurmasın */ }
    }
    return def;
  }

  _unlockByTrigger(socketId, state, trigger, predicate, counterValue) {
    for (const def of this.defs) {
      if (def.trigger !== trigger || state.unlocked.has(def.id)) continue;
      if (predicate && !predicate(def)) continue;
      const needed = Number(def.count ?? def.days ?? 1) || 1;
      if ((Number(counterValue) || 0) >= needed) this._unlock(socketId, state, def);
    }
  }

  recordChop(socketId, kind, clock) {
    const state = this._state(socketId);
    if (!state) return null;
    if (kind === 'tree') state.trees += 1;
    for (const def of this.defs) {
      if (def.trigger !== 'chop' || state.unlocked.has(def.id)) continue;
      const wanted = def.source || 'tree';
      if (wanted !== kind) continue;
      if (state.trees >= (Number(def.count) || 1)) this._unlock(socketId, state, def);
    }
    return null;
  }

  recordKillEnemy(socketId, enemy, clock) {
    const state = this._state(socketId);
    if (!state || !enemy) return null;
    const name = enemy.name;
    if (!name) return null;
    state.killsByName[name] = (state.killsByName[name] || 0) + 1;
    const weaponId = enemy.weaponId || null;
    if (weaponId) {
      if (!state.killsByWeapon) state.killsByWeapon = {};
      const pairKey = `${weaponId}|${name}`;
      const anyKey = `${weaponId}|*`;
      state.killsByWeapon[pairKey] = (state.killsByWeapon[pairKey] || 0) + 1;
      state.killsByWeapon[anyKey] = (state.killsByWeapon[anyKey] || 0) + 1;
    }
    let unlocked = null;

    // Kanlı ay avı: aynı gece içinde öldürülen yaratıklar sayılır.
    if (bloodMoonNow(clock)) {
      state.bloodMoonKills += 1;
      for (const def of this.defs) {
        if (def.trigger !== 'kill_blood_moon' || state.unlocked.has(def.id)) continue;
        if (state.bloodMoonKills >= (Number(def.count) || 1)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      }
    }

    // Tek canavar avı (ve genel sayaç).
    const totalKills = Object.values(state.killsByName).reduce((a, b) => a + b, 0);
    for (const def of this.defs) {
      if (state.unlocked.has(def.id)) continue;
      if (def.trigger === 'kill_enemy') {
        const needed = Number(def.count) || 1;
        if (totalKills >= needed) unlocked = this._unlock(socketId, state, def) || unlocked;
      } else if (def.trigger === 'kill_each_enemy') {
        const names = GameData.enemyNames();
        const perType = Number(def.countPerType) || 3;
        if (names.length && names.every((n) => (state.killsByName[n] || 0) >= perType)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      } else if (def.trigger === 'kill_pack') {
        if (def.enemy && def.enemy !== name) continue;
        const groupId = enemy.groupId || null;
        const groupSize = Number(enemy.groupSize) || 0;
        if (!groupId || groupSize < 2) continue;
        if (!state.pack || state.pack.groupId !== groupId || state.pack.enemy !== name) {
          state.pack = { groupId, enemy: name, count: 0, target: groupSize };
        }
        state.pack.count += 1;
        state.pack.target = Math.max(state.pack.target, groupSize);
        if (state.pack.count >= state.pack.target) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      } else if (def.trigger === 'kill_enemy_with_weapon') {
        if (!weaponId) continue;
        if (def.weapon && def.weapon !== weaponId) continue;
        if (def.enemy && def.enemy !== name) continue;
        const key = `${weaponId}|${def.enemy || '*'}`;
        const count = (state.killsByWeapon && state.killsByWeapon[key]) || 0;
        if (count >= (Number(def.count) || 1)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      }
    }
    return unlocked;
  }

  // Vahşi hayvan avı: toplam sayaç (kill_animal) ve tür bazlı sayaç
  // (kill_animal_type + "animal") başarımları için kullanılır.
  recordKillAnimal(socketId, animal, clock) {
    const state = this._state(socketId);
    if (!state || !animal || !animal.name) return null;
    if (!state.animalKillsByName) state.animalKillsByName = {};
    const name = animal.name;
    state.animalKillsByName[name] = (state.animalKillsByName[name] || 0) + 1;
    const total = Object.values(state.animalKillsByName).reduce((a, b) => a + b, 0);
    let unlocked = null;
    for (const def of this.defs) {
      if (state.unlocked.has(def.id)) continue;
      if (def.trigger === 'kill_animal') {
        if (total >= (Number(def.count) || 1)) unlocked = this._unlock(socketId, state, def) || unlocked;
      } else if (def.trigger === 'kill_animal_type') {
        if (def.animal && def.animal !== name) continue;
        if ((state.animalKillsByName[name] || 0) >= (Number(def.count) || 1)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      }
    }
    void clock;
    return unlocked;
  }

  recordCraft(socketId, itemId) {
    const state = this._state(socketId);
    if (!state) return null;
    state.crafts += 1;
    if (itemId) {
      state.craftedItems[itemId] = (state.craftedItems[itemId] || 0) + 1;
    }
    let unlocked = null;
    for (const def of this.defs) {
      if (state.unlocked.has(def.id)) continue;
      if (def.trigger === 'craft') {
        if (state.crafts >= (Number(def.count) || 1)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      } else if (def.trigger === 'craft_item') {
        if (!itemId || def.itemId !== itemId) continue;
        if ((state.craftedItems[itemId] || 0) >= (Number(def.count) || 1)) {
          unlocked = this._unlock(socketId, state, def) || unlocked;
        }
      }
    }
    return unlocked;
  }

  // Şansa bağlı balık avı: tür + hava durumu eşleşirse başarım açılır.
  recordFish(socketId, itemId, weatherType) {
    const state = this._state(socketId);
    if (!state || !itemId) return null;
    let unlocked = null;
    for (const def of this.defs) {
      if (def.trigger !== 'fish_catch' || state.unlocked.has(def.id)) continue;
      if (def.itemId && def.itemId !== itemId) continue;
      if (def.weather && def.weather !== weatherType) continue;
      unlocked = this._unlock(socketId, state, def) || unlocked;
    }
    return unlocked;
  }

  // Keşif: başlangıç noktasından uzaklaşma mesafesi.
  recordPosition(socketId, x, y) {
    const state = this._state(socketId);
    if (!state) return null;
    const distance = Math.hypot(Number(x) || 0, Number(y) || 0);
    if (distance <= state.maxDistance) return null;
    state.maxDistance = distance;
    let unlocked = null;
    for (const def of this.defs) {
      if (def.trigger !== 'explore_distance' || state.unlocked.has(def.id)) continue;
      if (distance >= (Number(def.distance) || 2400)) {
        unlocked = this._unlock(socketId, state, def) || unlocked;
      }
    }
    return unlocked;
  }

  recordPlayerKill(socketId) {
    const state = this._state(socketId);
    if (!state) return null;
    let unlocked = null;
    for (const def of this.defs) {
      if (def.trigger !== 'kill_player' || state.unlocked.has(def.id)) continue;
      unlocked = this._unlock(socketId, state, def) || unlocked;
    }
    return unlocked;
  }

  // Ölüm: hayatta kalma günleri ve sürü avı ilerlemesi sıfırlanır.
  recordDeath(socketId, clock) {
    const state = this._state(socketId);
    if (!state) return;
    state.alive = false;
    state.days = 0;
    state.dayMarker = currentDay(clock);
    state.pack = null;
    state.bloodMoonSeen = false;
    state.bloodMoonKills = 0;
  }

  recordRespawn(socketId, clock) {
    const state = this._state(socketId);
    if (!state) return;
    state.alive = true;
    state.days = 0;
    state.dayMarker = currentDay(clock);
    state.pack = null;
    state.bloodMoonSeen = false;
    state.bloodMoonKills = 0;
  }

  // Her tick'te çağrılır: gün dönümlerini sayar, 5 gün ve kanlı ay
  // başarımlarını açar.
  tick(clock) {
    const day = currentDay(clock);
    const bloodMoon = bloodMoonNow(clock);
    for (const [socketId, state] of this.players) {
      if (!state.alive) {
        state.dayMarker = day;
        state.bloodMoonSeen = false;
        continue;
      }
      if (bloodMoon) {
        state.bloodMoonSeen = true;
      } else if (state.bloodMoonSeen) {
        state.bloodMoonSeen = false;
        for (const def of this.defs) {
          if (def.trigger === 'survive_blood_moon' && !state.unlocked.has(def.id)) {
            this._unlock(socketId, state, def);
          }
        }
      }
      if (day > state.dayMarker) {
        state.days += day - state.dayMarker;
        state.dayMarker = day;
        for (const def of this.defs) {
          if (def.trigger !== 'survive_days' || state.unlocked.has(def.id)) continue;
          if (state.days >= (Number(def.days) || 5)) this._unlock(socketId, state, def);
        }
      } else if (day < state.dayMarker) {
        // Saat geri alındı (/time): referansı hizala, hileyle gün sayma.
        state.dayMarker = day;
      }
    }
  }

  unlockedOf(socketId) {
    const state = this._state(socketId);
    return state ? Array.from(state.unlocked) : [];
  }

  // İstemci başarımlar panelinde ilerleme çubukları için tüm sayaçların
  // anlık özetini döndürür: [{ id, current, target, done }].
  progressOf(socketId) {
    const state = this._state(socketId);
    if (!state) return [];
    const context = { enemyNames: GameData.enemyNames() };
    const entries = [];
    for (const def of this.defs) {
      const entry = achievementProgress(def, state, context);
      if (entry) entries.push(entry);
    }
    return entries;
  }
}

module.exports = { AchievementSystem, currentDay };
