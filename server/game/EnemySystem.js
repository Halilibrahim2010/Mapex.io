// Sunucu tarafı düşman simülasyonu:
//  - JSON tanımlarından zaman aralığına göre, oyuncunun viewport'u DIŞINDA
//    rastgele doğma (sürü halinde doğabilen Kırmızı Beyin dahil)
//  - Context Steering (yön ilgi/tehlike haritası) ile akıcı hareket
//  - Sürü koordinasyonu (cohesion / alignment / separation)
//  - Hafif evrimsel sinir ağı politikası (TinyNet + gen havuzu)
//  - Melee / menzilli saldırılar ve görünür mermi (alev topu) simülasyonu
//  - Viewport dışında kalınca / ömür dolunca doğal despawn
const GameData = require('./GameData');
const { WorldCollision } = require('./WorldCollision');
const { bloodMoonPressure, DEFAULT_DAY_LENGTH_MS } = require('../../shared/timeRules.js');
const ArcheryRules = require('../../shared/archeryRules.js');
const Rules = require('../../shared/worldRules.js');
const EnemyRules = require('../../shared/enemyRules.js');

const TWO_PI = Math.PI * 2;
const BLOOD_MOON_RATE_MULT = 1.5;
const BLOOD_MOON_MAX_ALIVE_MULT = 1.4;
const BLOOD_MOON_STAT_MULT = 1.15;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function randInt(min, max) {
  return Math.floor(randRange(min, max + 1));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function normalize(x, y) {
  const len = Math.hypot(x, y);
  if (len < 1e-6) return { x: 0, y: 0, len: 0 };
  return { x: x / len, y: y / len, len };
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function timeToMinutes(value) {
  return EnemyRules.parseClockMinutes(value);
}

// Zaman penceresi kuralları paylaşılan shared/enemyRules.js'ten gelir
// (sunucu, çevrimdışı LocalServer ve istemci aynı sonucu üretir).
function isInTimeRange(current, start, end) {
  return EnemyRules.isWindowActive({ startTime: start === null ? null : `${Math.floor(start / 60)}:${start % 60}`,
    endTime: end === null ? null : `${Math.floor(end / 60)}:${end % 60}` }, current, null);
}

// Küçük, bağımlılıksız ileri beslemeli sinir ağı.
// Girdiler -> tanh gizli katman -> sigmoid çıktılar (davranış ağırlık modülasyonu).
class TinyNet {
  constructor(inputSize, hiddenSize, outputSize, initScale = 0.45) {
    this.inputSize = inputSize;
    this.hiddenSize = hiddenSize;
    this.outputSize = outputSize;
    const rng = () => (Math.random() * 2 - 1) * initScale;
    this.w1 = Array.from({ length: hiddenSize }, () =>
      Array.from({ length: inputSize }, rng)
    );
    this.b1 = Array.from({ length: hiddenSize }, () => rng() * 0.5);
    this.w2 = Array.from({ length: outputSize }, () =>
      Array.from({ length: hiddenSize }, rng)
    );
    this.b2 = Array.from({ length: outputSize }, () => rng() * 0.5);
  }

  clone() {
    const copy = new TinyNet(this.inputSize, this.hiddenSize, this.outputSize, 0);
    copy.w1 = this.w1.map((row) => row.slice());
    copy.b1 = this.b1.slice();
    copy.w2 = this.w2.map((row) => row.slice());
    copy.b2 = this.b2.slice();
    return copy;
  }

  mutate(scale) {
    const jitter = () => (Math.random() * 2 - 1) * scale;
    for (let h = 0; h < this.hiddenSize; h++) {
      for (let i = 0; i < this.inputSize; i++) {
        this.w1[h][i] = clamp(this.w1[h][i] + jitter(), -4, 4);
      }
      this.b1[h] = clamp(this.b1[h] + jitter() * 0.5, -4, 4);
    }
    for (let o = 0; o < this.outputSize; o++) {
      for (let h = 0; h < this.hiddenSize; h++) {
        this.w2[o][h] = clamp(this.w2[o][h] + jitter(), -4, 4);
      }
      this.b2[o] = clamp(this.b2[o] + jitter() * 0.5, -4, 4);
    }
    return this;
  }

  forward(inputs) {
    const hidden = new Array(this.hiddenSize);
    for (let h = 0; h < this.hiddenSize; h++) {
      let sum = this.b1[h];
      const row = this.w1[h];
      for (let i = 0; i < this.inputSize; i++) {
        sum += row[i] * (inputs[i] || 0);
      }
      hidden[h] = Math.tanh(sum);
    }
    const out = new Array(this.outputSize);
    for (let o = 0; o < this.outputSize; o++) {
      let sum = this.b2[o];
      const row = this.w2[o];
      for (let h = 0; h < this.hiddenSize; h++) {
        sum += row[h] * hidden[h];
      }
      out[o] = 1 / (1 + Math.exp(-clamp(sum, -12, 12)));
    }
    return { hidden, out };
  }

  // Başarılı hasar veren aktif çıktıları çok küçük bir adımla pekiştirir.
  reinforce(hidden, out, reward, lr) {
    if (!hidden || !out || !Number.isFinite(lr) || lr <= 0 || reward <= 0) return;
    const step = lr * clamp(reward, 0, 30) * 0.05;
    for (let o = 0; o < this.outputSize; o++) {
      const dir = (out[o] - 0.5) * 2;
      const row = this.w2[o];
      for (let h = 0; h < this.hiddenSize; h++) {
        row[h] = clamp(row[h] + step * dir * hidden[h], -4, 4);
      }
      this.b2[o] = clamp(this.b2[o] + step * dir * 0.5, -4, 4);
    }
  }
}

class EnemySystem {
  constructor() {
    this.enemies = new Map();
    this.projectiles = new Map();
    this.packs = new Map();
    this.spawnAcc = new Map();
    this.genePools = new Map();
    this.windowActive = new Map();
    this.enemySeq = 0;
    this.projectileSeq = 0;
    this.groupSeq = 0;
    this.lastServerTime = 0;
    this.bloodMoon = false;
    this.bloodMoonPressure = 0;
    this.bloodMoonRateMult = BLOOD_MOON_RATE_MULT;
    this.bloodMoonMaxAliveMult = BLOOD_MOON_MAX_ALIVE_MULT;
    this.dirCache = { rays: 0, dirs: [] };
    // Harabe bekçileri: harabe noktası başına durum + yakındaki nokta önbelleği.
    this.ruinState = new Map();
    this.ruinSiteCache = new Map();
    // Oyuncu konum geçmişi: gecikmeli nişan (ateş canavarı vb.) için.
    this.playerHistory = new Map();
    // Dusmanlar suyu ve tum nesne hitbox'larini oyuncuyla ayni sekilde engel gorur.
    this.worldCollision = new WorldCollision();
    // Hasar sonrasi konum/can kaliciligi icin dis kanca (SocketHandlers baglar).
    this.onPlayerHealthChanged = null;
    // Oyuncu ölümü ve düşman ölümü kancaları (başarım / envanter düşürme).
    this.onPlayerDied = null;
    this.onEnemyKilled = null;
    // Okçuluk entegrasyon kancaları (hayvanlar ve PvP oyuncu isabeti).
    this.animalSystem = null;
    this.onPlayerArrowHitPlayer = null;
    this.onAnimalArrowHit = null;
    // Yerleştirilmiş zarar veren auraların son vuruş zamanı (id → ms).
    this._auraTicks = new Map();
  }

  globalConfig() {
    return GameData.enemiesGlobal() || {};
  }

  // --- Zaman penceresi ----------------------------------------------------
  updateWindowState(minutes, bloodMoon = false) {
    const next = new Map();
    for (const name of GameData.enemyNames()) {
      const config = GameData.enemyDef(name);
      const spawn = config && config.spawn;
      if (!spawn) {
        next.set(name, false);
        continue;
      }
      // Kanlı ay: tüm yaratıklar zaman penceresinden bağımsız etkindir.
      // Harabe bekçileri saate bağlı değildir; yuvalarında her zaman etkindir.
      next.set(name, EnemyRules.isWindowActive(spawn, minutes, { bloodMoon }));
    }
    this.windowActive = next;
  }

  isWindowActive(name) {
    return Boolean(this.windowActive.get(name));
  }

  // --- Doğma --------------------------------------------------------------
  viewportOf(player) {
    const g = this.globalConfig();
    const fallbackW = Number(g.defaultViewportWidth) || 960;
    const fallbackH = Number(g.defaultViewportHeight) || 540;
    const vp = (player && player.viewport) || {};
    return {
      width: Number(vp.width) > 0 ? Number(vp.width) : fallbackW,
      height: Number(vp.height) > 0 ? Number(vp.height) : fallbackH
    };
  }

  countAlive(name) {
    let count = 0;
    for (const enemy of this.enemies.values()) {
      if (enemy.name === name) count++;
    }
    return count;
  }

  isInsideViewport(x, y, player, margin = 0) {
    const vp = this.viewportOf(player);
    return (
      Math.abs(x - player.x) <= vp.width / 2 + margin &&
      Math.abs(y - player.y) <= vp.height / 2 + margin
    );
  }

  // Oyuncunun görüş alanının dışında, kenarlardan birinin hemen ötesinde
  // rastgele bir nokta seçer. JSON'da spawn.biomes verilmişse nokta yalnızca
  // o biyomlarda seçilir (ör. çöle özel Kum Hayaleti).
  pickSpawnPoint(player, config) {
    const g = this.globalConfig();
    const vp = this.viewportOf(player);
    const buffer = g.spawnBuffer || {};
    const margin = Number(buffer.margin) >= 0 ? Number(buffer.margin) : 80;
    const extraRange = Number(buffer.extraRange) >= 0 ? Number(buffer.extraRange) : 140;
    const minDistance = Number(buffer.minDistance) || 240;
    const maxDistance = Number(buffer.maxDistance) || 0;
    const halfW = vp.width / 2;
    const halfH = vp.height / 2;
    const biomes = config && config.spawn && Array.isArray(config.spawn.biomes)
      && config.spawn.biomes.length ? config.spawn.biomes : null;
    const collision = this.worldCollision;
    // Biyom kısıtlı türler (ör. Kum Hayaleti yalnızca çöl): oyuncunun
    // çevresindeki chunk halkalarında uygun biyomu ara; yakında yoksa doğma.
    if (biomes) {
      if (!collision || typeof collision.biomeAt !== 'function') return null;
      const spawnBuffer = { margin, minDistance, maxDistance };
      const point = Rules.pickBiomeSpawnPoint({
        player,
        viewport: vp,
        buffer: spawnBuffer,
        worldSize: collision.worldSize,
        biomes,
        biomeAt: (cx, cy) => collision.biomeAt(cx, cy),
        random: Math.random
      });
      if (!point) return null;
      const edgeAngle = Math.atan2(point.y - player.y, point.x - player.x);
      return { x: point.x, y: point.y, player, angle: edgeAngle, margin };
    }

    const candidate = () => {
      const side = Math.floor(Math.random() * 4);
      const out = margin + Math.random() * extraRange;
      let x;
      let y;
      if (side === 0) {
        x = player.x + halfW + out;
        y = player.y + randRange(-halfH, halfH);
      } else if (side === 1) {
        x = player.x - halfW - out;
        y = player.y + randRange(-halfH, halfH);
      } else if (side === 2) {
        x = player.x + randRange(-halfW, halfW);
        y = player.y + halfH + out;
      } else {
        x = player.x + randRange(-halfW, halfW);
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
      // Üst sınır yalnızca görüş alanının dışında kalıyorsa uygulanır; aksi
      // halde büyük ekranlarda düşman viewport içine çekilebilirdi.
      if (maxDistance > 0 && dist > maxDistance) {
        const scale = maxDistance / dist;
        const cappedX = player.x + dx * scale;
        const cappedY = player.y + dy * scale;
        if (!this.isInsideViewport(cappedX, cappedY, player, margin * 0.25)) {
          x = cappedX;
          y = cappedY;
        }
      }
      return { x, y };
    };

    const point = candidate();
    const edgeAngle = Math.atan2(point.y - player.y, point.x - player.x);
    return { x: point.x, y: point.y, player, angle: edgeAngle, margin };
  }

  pushOutsideViewport(x, y, player, margin) {
    const vp = this.viewportOf(player);
    const halfW = vp.width / 2 + margin;
    const halfH = vp.height / 2 + margin;
    const dx = x - player.x;
    const dy = y - player.y;
    if (Math.abs(dx) > halfW || Math.abs(dy) > halfH) return { x, y };
    const angle = Math.atan2(dy, dx);
    const c = Math.abs(Math.cos(angle));
    const s = Math.abs(Math.sin(angle));
    const tx = c > 1e-4 ? halfW / c : Infinity;
    const ty = s > 1e-4 ? halfH / s : Infinity;
    const dist = Math.min(tx, ty) + 4;
    return {
      x: player.x + Math.cos(angle) * dist,
      y: player.y + Math.sin(angle) * dist
    };
  }

  // Harabeleri koruyan ekstra yaratıklar: oyuncu bir harabeye yaklaşınca
  // (diğer doğal doğumlardan bağımsız, gündüz/gece) harabenin çevresinde
  // bekçiler belirir. Oyuncu uzaklaşınca hemen silinmezler: harabenin
  // başında nöbette kalırlar (yapay zekâları yuvalarına bağlıdır) ve ancak
  // uzun bir süre kimse yaklaşmazsa kaldırılırlar. Öldürülürlerse aynı
  // harabede kısa bir yeniden doğuş bekleme süresi uygulanır.
  updateRuinGuardians(playersArr, now) {
    const collision = this.worldCollision;
    if (!collision || typeof collision.ruinsNear !== 'function') return;
    const guardianName = GameData.enemyNames().find((name) => {
      const def = GameData.enemyDef(name);
      return def && def.spawn && def.spawn.ruinGuardian;
    });
    if (!guardianName) return;
    const config = GameData.enemyDef(guardianName);
    const spawnCfg = config.spawn || {};
    const guardianCount = Math.max(1, Math.floor(Number(spawnCfg.guardianCount) || 2));
    const detectRange = Math.max(300, Number(spawnCfg.guardianDetectRange) || 680);
    const tetherRadius = Math.max(80, Number(spawnCfg.guardianLeashRadius) || 360);
    const persistMs = Number.isFinite(Number(spawnCfg.guardianPersistMs))
      ? Math.max(0, Number(spawnCfg.guardianPersistMs))
      : 600000;
    const worldSize = collision.worldSize || 512;
    const activeSites = new Map();
    for (const player of playersArr) {
      if (player.health !== undefined && player.health <= 0) continue;
      const px = Number(player.x) || 0;
      const py = Number(player.y) || 0;
      const key = `${Math.floor(px / worldSize)},${Math.floor(py / worldSize)}`;
      let cached = this.ruinSiteCache.get(key);
      if (!cached || now - cached.at > 4000) {
        cached = { at: now, sites: collision.ruinsNear(px, py, 2) };
        this.ruinSiteCache.set(key, cached);
        if (this.ruinSiteCache.size > 48) {
          const oldest = this.ruinSiteCache.keys().next().value;
          this.ruinSiteCache.delete(oldest);
        }
      }
      for (const site of cached.sites) {
        if (activeSites.has(site.id)) continue;
        const dist = Math.hypot(site.x - px, site.y - py);
        activeSites.set(site.id, { site, near: dist <= detectRange });
      }
    }

    // Oyuncu uzaklaştı diye bekçiler hemen silinmez; sadece uzun süre
    // (guardianPersistMs) kimse yaklaşmayan harabelerin bekçileri kaldırılır.
    for (const [siteId, state] of Array.from(this.ruinState.entries())) {
      if (activeSites.has(siteId)) continue;
      const lastNearAt = Number(state.lastNearAt) || Number(state.lastSeenAt) || 0;
      if (lastNearAt > 0 && now - lastNearAt <= persistMs) continue;
      const alive = Array.from(this.enemies.values()).filter((e) => e.ruinId === siteId);
      for (const enemy of alive) this.enemies.delete(enemy.id);
      this.ruinState.delete(siteId);
    }

    for (const [siteId, entry] of activeSites.entries()) {
      const { site, near } = entry;
      const alive = Array.from(this.enemies.values()).filter((e) => e.ruinId === siteId);
      let state = this.ruinState.get(siteId);
      if (!state) {
        state = { nextAt: 0, hadAlive: false, lastNearAt: 0 };
        this.ruinState.set(siteId, state);
      }
      if (near) state.lastNearAt = now;
      // Oyuncu çevrede değilken bekçi korunur (nöbette kalır); yeni bekçi
      // yalnızca oyuncu yakınken doğar.
      if (!near) continue;
      if (alive.length) {
        state.hadAlive = true;
        continue;
      }
      // Önceki bekçiler öldürüldüyse yeniden doğuş bekleme süresi uygula.
      if (state.hadAlive && state.nextAt <= now) {
        state.nextAt = now + 90000;
        state.hadAlive = false;
        continue;
      }
      if (now < state.nextAt) continue;
      for (let i = 0; i < guardianCount; i++) {
        const angle = (i / guardianCount) * TWO_PI + 0.55;
        let gx = site.x + Math.cos(angle) * (84 + i * 20);
        let gy = site.y + Math.sin(angle) * (72 + i * 16);
        if (collision.isWaterAt(gx, gy)) {
          gx = site.x;
          gy = site.y + 70;
        }
        const enemy = this.createEnemy(guardianName, config, gx, gy, now, {
          manual: true,
          ruinId: siteId
        });
        enemy.ruinId = siteId;
        enemy.homeX = site.x;
        enemy.homeY = site.y;
        // Yuva bağlama: takip sırasında bile harabeden bu yarıçaptan fazla
        // uzaklaşamaz, boşta da ev çevresinde dolanır.
        enemy.tetherRadius = tetherRadius;
        this.enemies.set(enemy.id, enemy);
        alive.push(enemy);
      }
      state.hadAlive = alive.length > 0;
    }
  }

  naturalAliveCount() {
    let count = 0;
    for (const enemy of this.enemies.values()) {
      if (enemy.manual) continue;
      const spawn = enemy.config && enemy.config.spawn;
      if (spawn && spawn.ruinGuardian) continue;
      count++;
    }
    return count;
  }

  updateSpawning(playersArr, dtSec, now) {
    const alivePlayers = playersArr.filter(
      (p) => p.health === undefined || p.health > 0
    );
    if (!alivePlayers.length) return;
    const globalCap = Math.max(0, Number(this.globalConfig().maxNaturalAlive) || 0);

    for (const name of GameData.enemyNames()) {
      const config = GameData.enemyDef(name);
      if (!config || !config.spawn) continue;
      if (config.spawn.ruinGuardian) {
        this.spawnAcc.set(name, 0);
        continue;
      }
      if (!this.isWindowActive(name)) {
        this.spawnAcc.set(name, 0);
        continue;
      }
      const spawn = config.spawn;
      const bloodMoon = Boolean(this.bloodMoon);
      const rate = Math.max(0, Number(spawn.ratePerSecond) || 0)
        * (bloodMoon ? (this.bloodMoonRateMult || BLOOD_MOON_RATE_MULT) : 1);
      if (rate <= 0) continue;

      const baseMaxAlive = Math.max(1, Number(spawn.maxAlive) || 1);
      const maxAlive = bloodMoon
        ? Math.max(baseMaxAlive, Math.ceil(baseMaxAlive * (this.bloodMoonMaxAliveMult || BLOOD_MOON_MAX_ALIVE_MULT)))
        : baseMaxAlive;
      let acc = (this.spawnAcc.get(name) || 0) + rate * dtSec;
      if (this.countAlive(name) >= maxAlive) {
        this.spawnAcc.set(name, Math.min(acc, 1));
        continue;
      }
      while (acc >= 1) {
        if (this.countAlive(name) >= maxAlive) break;
        // Toplam doğal yaratık tavanı: aynı anda haritayı canavar doldurmasın.
        if (globalCap > 0 && this.naturalAliveCount() >= globalCap) {
          acc = Math.min(acc, 0.5);
          break;
        }
        acc -= 1;
        const spawned = this.spawnForConfig(name, config, alivePlayers, now);
        if (spawned <= 0) {
          acc = Math.min(acc + 0.1, 1);
          break;
        }
      }
      this.spawnAcc.set(name, Math.min(acc, 1));
    }
  }

  // Kanlı aya geçişte tüm yaratık türlerini hemen doğur (zaman penceresi
  // beklemeden), tür başına yükseltilmiş canlı sınırına kadar doldur.
  triggerBloodMoonBurst(playersArr, now) {
    if (!playersArr.length) return;
    const globalCap = Math.max(0, Number(this.globalConfig().maxNaturalAlive) || 0);
    const naturalTypes = GameData.enemyNames().filter((name) => {
      const config = GameData.enemyDef(name);
      return config && config.spawn && !config.spawn.ruinGuardian;
    });
    // Önce her türden en az bir tane: tavan dolsa bile tüm türler görünür.
    for (const name of naturalTypes) {
      const config = GameData.enemyDef(name);
      if (this.countAlive(name) > 0) continue;
      this.spawnForConfig(name, config, playersArr, now);
      this.spawnAcc.set(name, 0);
    }
    for (const name of naturalTypes) {
      const config = GameData.enemyDef(name);
      const baseMaxAlive = Math.max(1, Number(config.spawn.maxAlive) || 1);
      const target = Math.max(1, Math.ceil(baseMaxAlive * (this.bloodMoonMaxAliveMult || BLOOD_MOON_MAX_ALIVE_MULT)));
      let guard = 0;
      while (this.countAlive(name) < target && guard++ < target + 6) {
        if (globalCap > 0 && this.naturalAliveCount() >= globalCap) break;
        const spawned = this.spawnForConfig(name, config, playersArr, now);
        if (spawned <= 0) break;
      }
      this.spawnAcc.set(name, 0);
    }
  }

  spawnForConfig(name, config, playersArr, now) {
    const group = (config.spawn && config.spawn.group) || {};
    if (group.enabled) return this.spawnGroup(name, config, playersArr, now);
    const base = this.pickSpawnPoint(
      playersArr[Math.floor(Math.random() * playersArr.length)],
      config
    );
    if (!base) return 0;
    const enemy = this.createEnemy(name, config, base.x, base.y, now);
    this.enemies.set(enemy.id, enemy);
    return 1;
  }

  // /spawn komutu icin elle dogurma: zaman penceresinden ve dogal dogum
  // hizindan bagimsizdir; manuel isaretlenir ve despawn zamanlamasiyla
  // pencere disi sayilmaz.
  spawnManual(name, count, x, y, now) {
    const config = GameData.enemyDef(name);
    if (!config) return [];
    const total = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
    const baseX = Number.isFinite(Number(x)) ? Number(x) : 0;
    const baseY = Number.isFinite(Number(y)) ? Number(y) : 0;
    const group = (config.spawn && config.spawn.group) || {};
    const manualGroupId = total > 1 && group.enabled ? `g${++this.groupSeq}` : null;
    const created = [];
    for (let i = 0; i < total; i++) {
      let px = baseX;
      let py = baseY;
      if (total > 1) {
        const angle = (i / total) * TWO_PI;
        const radius = Math.min(96, 28 + total * 4);
        px += Math.cos(angle) * radius;
        py += Math.sin(angle) * radius;
      }
      const enemy = this.createEnemy(name, config, px, py, now, {
        manual: true,
        groupId: manualGroupId,
        groupIndex: i,
        groupSize: manualGroupId ? total : 1
      });
      this.enemies.set(enemy.id, enemy);
      created.push(enemy);
    }
    return created;
  }

  spawnGroup(name, config, playersArr, now) {
    const group = config.spawn.group || {};
    const minSize = Math.max(1, Number(group.minSize) || 2);
    const maxSize = Math.max(minSize, Number(group.maxSize) || minSize);
    const alive = this.countAlive(name);
    const baseMaxAlive = Math.max(1, Number(config.spawn.maxAlive) || 1);
    const maxAlive = this.bloodMoon
      ? Math.max(baseMaxAlive, Math.ceil(baseMaxAlive * (this.bloodMoonMaxAliveMult || BLOOD_MOON_MAX_ALIVE_MULT)))
      : baseMaxAlive;
    const capacity = Math.max(0, maxAlive - alive);
    // Sürü küçük parçalara bölünmesin: kalan yer en küçük sürü boyundan azsa
    // tek başına düşman doğurma, bir sonraki uygun anda tam sürü doğur.
    if (capacity < minSize) return 0;

    const size = Math.min(randInt(minSize, maxSize), capacity);
    if (size <= 0) return 0;

    const player = playersArr[Math.floor(Math.random() * playersArr.length)];
    const base = this.pickSpawnPoint(player, config);
    if (!base) return 0;
    const spread = Number(group.spread) || 70;
    const groupId = `g${++this.groupSeq}`;
    const pack = {
      id: groupId,
      name,
      anchorX: base.x,
      anchorY: base.y,
      targetX: base.x,
      targetY: base.y,
      nextWanderAt: 0,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      phase: Math.random() * TWO_PI
    };
    this.packs.set(groupId, pack);
    this.assignPackWander(pack, config, now);

    const cos = Math.cos(base.angle);
    const sin = Math.sin(base.angle);
    const tangentX = -sin;
    const tangentY = cos;
    for (let i = 0; i < size; i++) {
      const lateral =
        (i - (size - 1) / 2) * spread * 0.75 + randRange(-spread * 0.15, spread * 0.15);
      const radial = randRange(0, spread * 0.35);
      let x = base.x + tangentX * lateral + cos * radial;
      let y = base.y + tangentY * lateral + sin * radial;
      const outside = this.pushOutsideViewport(x, y, player, base.margin * 0.6);
      x = outside.x;
      y = outside.y;
      const enemy = this.createEnemy(name, config, x, y, now, {
        groupId,
        groupIndex: i,
        groupSize: size
      });
      this.enemies.set(enemy.id, enemy);
    }
    return size;
  }

  createEnemy(name, config, x, y, now, opts = {}) {
    const g = this.globalConfig();
    const aiGlobal = g.ai || {};
    const ai = config.ai || {};
    const personality = ai.personality || {};
    const steering = ai.steering || {};
    const stats = config.stats || {};
    const bloodMoon = Boolean(this.bloodMoon);
    const statMult = bloodMoon ? BLOOD_MOON_STAT_MULT : 1;
    const speedJitter = Number(personality.speedJitter) || 0;
    const speedMul = 1 + (Math.random() * 2 - 1) * speedJitter;
    const health = Math.max(1, Math.round((Number(stats.health) || 100) * statMult));
    const speed = (Number(stats.speed) || 80) * speedMul * statMult;
    const sepRadius =
      Number(steering.separationRadius) ||
      Number(aiGlobal.separationRadius) ||
      64;

    const enemy = {
      id: `e${++this.enemySeq}_${Math.random().toString(36).slice(2, 8)}`,
      name,
      config,
      charKey: config.charKey || 'char1',
      x,
      y,
      homeX: x,
      homeY: y,
      vx: 0,
      vy: 0,
      speed,
      facingLeft: Math.random() < 0.5,
      health,
      maxHealth: health,
      damage: Math.max(0, Math.round((Number(stats.damage) || 0) * statMult)),
      bloodMoon,
      sepRadius,
      groupId: opts.groupId || null,
      groupIndex: opts.groupIndex || 0,
      groupSize: opts.groupSize || 1,
      seed: Math.random(),
      noisePhase: Math.random() * TWO_PI,
      orbitDir: Math.random() < 0.5 ? 1 : -1,
      wanderTargetX: x,
      wanderTargetY: y,
      nextWanderAt: 0,
      steerX: 0,
      steerY: 0,
      hasSteer: false,
      anim: 'idle',
      attackSeq: 0,
      attackUntil: 0,
      pendingAttack: null,
      nextAttackAt: 0,
      aggro: false,
      leashCooldownUntil: 0,
      createdAt: now,
      outsideSince: null,
      seenInside: false,
      leaving: false,
      manual: Boolean(opts.manual),
      aiState: 'IDLE',
      targetId: null,
      targetName: null,
      fitness: 0,
      genome: this.createGenome(name),
      lastInputs: null,
      lastHidden: null,
      lastOutputs: null
    };

    if (!enemy.groupId) this.assignOwnWander(enemy, now);
    else {
      const pack = this.packs.get(enemy.groupId);
      if (pack) {
        enemy.wanderTargetX = pack.targetX;
        enemy.wanderTargetY = pack.targetY;
      }
    }
    return enemy;
  }

  assignOwnWander(enemy, now) {
    const ai = enemy.config.ai || {};
    const radius = Math.max(1, Number(ai.wanderRadius) || 200);
    const interval = Math.max(200, Number(ai.wanderIntervalMs) || 3000);
    const angle = Math.random() * TWO_PI;
    const r = Math.random() * radius;
    enemy.wanderTargetX = enemy.homeX + Math.cos(angle) * r;
    enemy.wanderTargetY = enemy.homeY + Math.sin(angle) * r;
    enemy.nextWanderAt = now + interval * randRange(0.7, 1.3);
  }

  assignPackWander(pack, config, now) {
    if (!config) return;
    const ai = config.ai || {};
    const radius = Math.max(1, Number(ai.wanderRadius) || 300);
    const interval = Math.max(200, Number(ai.wanderIntervalMs) || 3200);
    const angle = Math.random() * TWO_PI;
    const r = Math.random() * radius;
    pack.targetX = pack.anchorX + Math.cos(angle) * r;
    pack.targetY = pack.anchorY + Math.sin(angle) * r;
    pack.nextWanderAt = now + interval * randRange(0.7, 1.3);
  }

  // --- Sinir ağı gen havuzu ------------------------------------------------
  createGenome(name) {
    const neural = ((this.globalConfig().ai || {}).neural) || {};
    if (!neural.enabled) return null;
    const inputSize = Math.max(1, Number(neural.inputSize) || 5);
    const hiddenSize = Math.max(1, Number(neural.hiddenSize) || 6);
    const outputSize = Math.max(1, Number(neural.outputSize) || 4);
    const pool = this.genePools.get(name) || [];

    const cloneChance = Number(neural.cloneChance) || 0;
    if (pool.length > 0 && Math.random() < cloneChance) {
      const parent = pool[Math.floor(Math.random() * pool.length)];
      const genome = parent.genome.clone();
      const mutationChance =
        neural.mutationChance === undefined ? 0.7 : Number(neural.mutationChance);
      if (Math.random() < mutationChance) {
        const jitter = 0.5 + Math.random();
        const scale = (Number(neural.mutationScale) || 0.12) * jitter * (Number(neural.weightJitter) || 1);
        genome.mutate(scale);
      }
      return genome;
    }
    return new TinyNet(
      inputSize,
      hiddenSize,
      outputSize,
      Number(neural.weightInitScale) || 0.45
    );
  }

  recordGenome(enemy) {
    if (!enemy || !enemy.genome) return;
    const neural = ((this.globalConfig().ai || {}).neural) || {};
    if (!neural.enabled) return;
    const key = enemy.name;
    const pool = this.genePools.get(key) || [];
    pool.push({ genome: enemy.genome.clone(), fitness: enemy.fitness || 0 });
    pool.sort((a, b) => b.fitness - a.fitness);
    const maxElite = Math.max(1, Number(neural.eliteCount) || 5);
    if (pool.length > maxElite) pool.length = maxElite;
    this.genePools.set(key, pool);
  }

  // --- Ana güncelleme ------------------------------------------------------
  update(io, clock, players, dtMs, now, settings) {
    const dt = Math.max(0, Math.min(Number(dtMs) || 0, 250)) / 1000;
    const playersArr = players && players.all ? Object.values(players.all()) : [];
    this.lastServerTime = now;
    this.recordPlayerHistory(playersArr, now);

    if (playersArr.length === 0) {
      // Dogal dusmanlar oyuncu yokken temizlenir; /spawn ile olusturulan
      // manuel dusmanlar terminalden doguruldugunda bir sonraki tickte
      // silinmesin diye korunur.
      for (const [id, enemy] of Array.from(this.enemies)) {
        if (!enemy.manual) this.enemies.delete(id);
      }
      this.projectiles.clear();
      this.packs.clear();
      this.emitState(io, now);
      return;
    }

    const minutes = timeToMinutes(clock.getTimeString());
    const clockState = clock && typeof clock.state === 'function' ? clock.state() : null;
    const bloodMoon = Boolean(clockState && clockState.bloodMoon);
    const wasBloodMoon = this.bloodMoon;
    this.bloodMoon = bloodMoon;
    const weatherType = (clockState && clockState.weather && clockState.weather.type) || 'clear';
    const weatherEffects = (GameData.weatherDefs() && GameData.weatherDefs().effects) || {};
    const weatherEffect = weatherEffects[weatherType] || {};
    this.weatherDetectionMult = Number(weatherEffect.enemyDetectionMultiplier) > 0
      ? Number(weatherEffect.enemyDetectionMultiplier) : 1;
    // Kanlı ay gecesi ilerledikçe baskı artar: doğum hızı ve canlı sınırı
    // kademeli yükselir (uçurum değil, gece boyunca tırmanan bir gerilim).
    const pressure = bloodMoon
      ? bloodMoonPressure(
        Number.isFinite(Number(clockState && clockState.serverNow))
          ? Number(clockState.serverNow) : now,
        Number(clockState && clockState.dayLength) > 0
          ? Number(clockState.dayLength) : DEFAULT_DAY_LENGTH_MS
      )
      : 0;
    this.bloodMoonPressure = pressure;
    this.bloodMoonRateMult = BLOOD_MOON_RATE_MULT + pressure * 0.9;
    this.bloodMoonMaxAliveMult = BLOOD_MOON_MAX_ALIVE_MULT + pressure * 0.6;
    this.updateWindowState(minutes, bloodMoon);
    if (dt > 0) {
      if (bloodMoon && !wasBloodMoon) this.triggerBloodMoonBurst(playersArr, now);
      this.updateRuinGuardians(playersArr, now);
      this.updateSpawning(playersArr, dt, now);
      this.updatePackTargets(now);
      this.applyPlacedAuras(now, io);
      this.updateEnemies(io, playersArr, dt, now);
      this.updateProjectiles(io, playersArr, dt, now);
      const beforeSep = new Map();
      for (const enemy of this.enemies.values()) beforeSep.set(enemy.id, { x: enemy.x, y: enemy.y });
      this.resolveEnemySeparation();
      for (const enemy of this.enemies.values()) {
        const prev = beforeSep.get(enemy.id);
        if (prev) this.worldCollision.resolveEntity(enemy, prev.x, prev.y);
      }
      this.cleanupPacks();
    }
    this.emitState(io, now);
  }

  // Kırağı Bombası gibi alan etkili tüketilebilirler: (x, y) çevresindeki
  // radius içindeki düşmanlara paylaşılan yavaşlatma kuralını uygular.
  // Etkilenen düşman sayısını döndürür.
  applyAreaSlow(x, y, cfg, now) {
    if (!cfg || !this.enemies || typeof this.enemies.values !== 'function') return 0;
    const radius = Math.max(16, Number(cfg.radius) || 0);
    const mult = Number(cfg.multiplier);
    const durationMs = Number(cfg.durationMs);
    if (!(radius > 0) || !(mult > 0 && mult < 1) || !(durationMs > 0)) return 0;
    const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    let count = 0;
    for (const enemy of this.enemies.values()) {
      if (!enemy || Number(enemy.health) <= 0) continue;
      if (Math.hypot(Number(enemy.x) - Number(x), Number(enemy.y) - Number(y)) > radius) continue;
      if (Rules.applySlowEffect({ multiplier: mult, durationMs }, t, enemy)) count += 1;
    }
    return count;
  }

  // Yere konan aura nesneleri (world.json -> placeable.aura):
  //  - slowEnemies: Kırağı Totemi menzildeki düşmanı yavaşlatır; süre her
  //    tick tazelenir, düşman menzilden çıkınca kısa sürede normale döner.
  //  - damageEnemies: Kor Totemi belirli aralıklarla menzildeki düşmanlara
  //    hasar verir; öldürülen av totemi kuran oyuncuya yazılır.
  applyPlacedAuras(now, io) {
    const placed = this.placed;
    const slowAuras = [];
    const damageAuras = [];
    const activeDamageKeys = new Set();
    if (Array.isArray(placed) && placed.length) {
      for (const entry of placed) {
        if (!entry || !entry.itemId) continue;
        const def = GameData.def(entry.itemId);
        const aura = def && def.placeable && def.placeable.aura;
        if (!aura) continue;
        const radius = Math.max(16, Number(aura.radius) || 160);
        if (aura.kind === 'slowEnemies') {
          slowAuras.push({ x: Number(entry.x) || 0, y: Number(entry.y) || 0, radius, slow: aura.slow });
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
            damage: Math.max(1, damagePerSecond * tickMs / 1000),
            ownerId: entry.ownerId || null
          });
        }
      }
    }
    // Kaldırılan / geri alınan totemlerin zaman kaydı birikmesin.
    for (const key of Array.from(this._auraTicks.keys())) {
      if (!activeDamageKeys.has(key)) this._auraTicks.delete(key);
    }
    if (slowAuras.length) {
      for (const enemy of this.enemies.values()) {
        for (const aura of slowAuras) {
          if (Math.hypot(enemy.x - aura.x, enemy.y - aura.y) <= aura.radius) {
            Rules.applySlowEffect(aura.slow, now, enemy);
            break;
          }
        }
      }
    }
    if (!damageAuras.length) return;
    const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const kills = [];
    for (const aura of damageAuras) {
      const last = this._auraTicks.get(aura.key);
      if (last === undefined) {
        // İlk görülme: hasar vermeden önce bir tick aralığı bekle.
        this._auraTicks.set(aura.key, t);
        continue;
      }
      if (t - last < aura.tickMs) continue;
      this._auraTicks.set(aura.key, t);
      for (const enemy of this.enemies.values()) {
        if (!enemy || Number(enemy.health) <= 0) continue;
        if (Math.hypot(Number(enemy.x) - aura.x, Number(enemy.y) - aura.y) > aura.radius) continue;
        enemy.health = Math.max(0, Number(enemy.health) - aura.damage);
        enemy.fitness = (enemy.fitness || 0) + 0.01;
        if (enemy.health <= 0) kills.push({ enemy, ownerId: aura.ownerId });
      }
    }
    for (const { enemy, ownerId } of kills) {
      if (!this.enemies.has(enemy.id) || Number(enemy.health) > 0) continue;
      this.killEnemy(io, enemy, ownerId, { weaponId: 'ember_totem' });
    }
  }

  // Her tick'te oyuncuların son konumlarını saklar (en fazla ~1.2 sn).
  recordPlayerHistory(playersArr, now) {
    const seen = new Set();
    for (const player of playersArr) {
      if (!player || !player.id) continue;
      seen.add(player.id);
      let history = this.playerHistory.get(player.id);
      if (!history) {
        history = [];
        this.playerHistory.set(player.id, history);
      }
      const x = Number(player.x) || 0;
      const y = Number(player.y) || 0;
      const last = history[history.length - 1];
      if (!last || last.x !== x || last.y !== y || now - last.at >= 50) {
        history.push({ x, y, at: now });
      }
      while (history.length > 1 && now - history[0].at > 1200) history.shift();
    }
    for (const id of Array.from(this.playerHistory.keys())) {
      if (!seen.has(id)) this.playerHistory.delete(id);
    }
  }

  // Oyuncunun `atTime` anındaki (gecikmeli) konumunu döndürür.
  playerPositionAt(player, atTime) {
    const fallback = { x: Number(player && player.x) || 0, y: Number(player && player.y) || 0 };
    const history = player && this.playerHistory.get(player.id);
    if (!history || !history.length) return fallback;
    if (atTime <= history[0].at) return { x: history[0].x, y: history[0].y };
    const last = history[history.length - 1];
    if (atTime >= last.at) return { x: last.x, y: last.y };
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1];
      const next = history[i];
      if (next.at >= atTime) {
        const span = next.at - prev.at;
        const t = span > 0 ? (atTime - prev.at) / span : 1;
        return {
          x: prev.x + (next.x - prev.x) * t,
          y: prev.y + (next.y - prev.y) * t
        };
      }
    }
    return { x: last.x, y: last.y };
  }

  emitState(io, now) {
    if (!io || typeof io.emit !== 'function') return;
    const snapshot = this.snapshot();
    io.emit('enemiesUpdate', {
      t: now,
      enemies: snapshot.enemies,
      projectiles: snapshot.projectiles
    });
  }

  updatePackTargets(now) {
    for (const pack of this.packs.values()) {
      if (now >= pack.nextWanderAt) {
        this.assignPackWander(pack, GameData.enemyDef(pack.name), now);
      }
    }
  }

  getDirections(rays) {
    if (this.dirCache.rays === rays) return this.dirCache.dirs;
    const dirs = [];
    for (let i = 0; i < rays; i++) {
      const angle = (i / rays) * TWO_PI;
      dirs.push({ x: Math.cos(angle), y: Math.sin(angle), angle });
    }
    this.dirCache = { rays, dirs };
    return dirs;
  }

  addInterest(interest, dirs, vx, vy, weight) {
    if (!Number.isFinite(weight) || weight <= 0) return;
    const n = normalize(vx, vy);
    if (n.len === 0) return;
    for (let i = 0; i < dirs.length; i++) {
      const dot = dirs[i].x * n.x + dirs[i].y * n.y;
      if (dot > 0) interest[i] += dot * dot * weight * Math.min(1, n.len);
    }
  }

  updateEnemies(io, playersArr, dt, now) {
    const g = this.globalConfig();
    const aiGlobal = g.ai || {};
    const steeringGlobal = aiGlobal.steering || {};
    const neuralCfg = aiGlobal.neural || {};
    const rays = Math.max(4, Math.floor(Number(steeringGlobal.rays) || 16));
    const dirs = this.getDirections(rays);
    // Engel farkındalığı: ışınlar boyunca su/nesne yoklanır; kapalı yönler
    // ceza alır, böylece düşmanlar göl/taş/ağaç etrafından dolaşır.
    const obstacleNear = Math.max(8, Number(steeringGlobal.obstacleProbeNear) || 44);
    const obstacleFar = Math.max(obstacleNear + 8, Number(steeringGlobal.obstacleProbeFar) || 104);
    const obstaclePenaltyNear = clamp(
      Number.isFinite(Number(steeringGlobal.obstaclePenaltyNear))
        ? Number(steeringGlobal.obstaclePenaltyNear) : 0.92, 0, 1);
    const obstaclePenaltyFar = clamp(
      Number.isFinite(Number(steeringGlobal.obstaclePenaltyFar))
        ? Number(steeringGlobal.obstaclePenaltyFar) : 0.45, 0, 1);
    const unstuckMs = Math.max(120, Number(steeringGlobal.unstuckMs) || 420);
    const detourMs = Math.max(150, Number(steeringGlobal.detourMs) || 950);
    const pickClearDir = (x, y, baseAngle) => {
      const offsets = [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.4, -2.4, Math.PI];
      for (const off of offsets) {
        const angle = baseAngle + off;
        const cx = Math.cos(angle);
        const cy = Math.sin(angle);
        if (
          !this.worldCollision.isBlockedAt(x + cx * obstacleNear, y + cy * obstacleNear) &&
          !this.worldCollision.isBlockedAt(x + cx * obstacleFar, y + cy * obstacleFar)
        ) {
          return { x: cx, y: cy };
        }
      }
      return { x: Math.cos(baseAngle), y: Math.sin(baseAngle) };
    };
    const alivePlayers = playersArr.filter(
      (p) => p.health === undefined || p.health > 0
    );
    const nowSec = now / 1000;
    const despawnGlobal = g.despawn || {};

    for (const enemy of Array.from(this.enemies.values())) {
      if (!this.enemies.has(enemy.id)) continue;
      const config = enemy.config;
      const ai = config.ai || {};
      const personality = ai.personality || {};
      const steering = ai.steering || {};
      const attackCfg = config.attack || {};
      const style = ai.style || 'stalker';
      const detection = (Number(ai.detectionRange) || 500) * (this.weatherDetectionMult || 1);

      enemy.leaving = !enemy.manual && !this.isWindowActive(enemy.name);

      // En yakın canlı oyuncu.
      let nearest = null;
      let minDist = Infinity;
      for (const player of alivePlayers) {
        const d = Math.hypot(player.x - enemy.x, player.y - enemy.y);
        if (d < minDist) {
          minDist = d;
          nearest = player;
        }
      }
      // Leash / pes etme: hedefe kilitlenmek için engageRange, takibi
      // bırakmak için breakRange kullanılır. breakRange dışına çıkınca düşman
      // kovalamayı bırakır, bekleyen saldırısını iptal eder ve bir süre
      // yeniden kilitlenmez.
      const leash = ai.leash || {};
      const engageRange =
        Number(leash.engageRange) > 0 ? Number(leash.engageRange) : detection;
      const breakRangeRaw = Number(leash.breakRange);
      const breakRange =
        breakRangeRaw > 0 ? Math.max(engageRange, breakRangeRaw) : detection;
      const leashCooldownMs = Math.max(0, Number(leash.cooldownMs) || 0);
      if (enemy.leaving) {
        enemy.aggro = false;
      } else if (nearest) {
        if (enemy.aggro) {
          if (minDist > breakRange) {
            enemy.aggro = false;
            enemy.leashCooldownUntil = now + leashCooldownMs;
            enemy.pendingAttack = null;
            enemy.attackUntil = 0;
          }
        } else if (minDist <= engageRange && now >= (enemy.leashCooldownUntil || 0)) {
          enemy.aggro = true;
        }
      } else {
        enemy.aggro = false;
      }
      const inCombat = Boolean(
        enemy.aggro && nearest && minDist <= breakRange && !enemy.leaving
      );

      // Felsefeye özel konumlanma:
      //  - Kırağı Cadısı (frostWeaver): çok yaklaşan oyuncudan ışınlanarak kaçar.
      //  - Kum Hayaleti (sandMirage): kumun içinde kaybolup oyuncunun yanına
      //    yeniden belirir (kısa menzilli sıçrama).
      if (inCombat && nearest) {
        const philosophy = EnemyRules.philosophyOf(config);
        const blockedAt = (px, py) => {
          const col = this.worldCollision;
          if (!col) return false;
          return Boolean((typeof col.isBlockedAt === 'function' && col.isBlockedAt(px, py))
            || (typeof col.isWaterAt === 'function' && col.isWaterAt(px, py)));
        };
        if (philosophy.id === 'frostWeaver') {
          const triggerRange = Number(philosophy.blinkTriggerRange) || 100;
          const cd = Math.max(800, Number(philosophy.blinkCooldownMs) || 4200);
          if (enemy.nextBlinkAt === undefined) enemy.nextBlinkAt = now + cd;
          if (minDist < triggerRange && now >= enemy.nextBlinkAt) {
            const distOut = Math.max(60, Number(philosophy.blinkDistance) || 130);
            const maxOut = Math.max(distOut, Number(philosophy.blinkMaxRange) || 320);
            const baseAngle = Math.atan2(enemy.y - nearest.y, enemy.x - nearest.x);
            for (let i = 0; i < 10; i++) {
              const offset = (i === 0 ? 0 : (i % 2 === 1 ? 1 : -1) * Math.ceil(i / 2) * 0.5);
              const angle = baseAngle + offset;
              const nx = enemy.x + Math.cos(angle) * distOut;
              const ny = enemy.y + Math.sin(angle) * distOut;
              const playerDist = Math.hypot(nx - nearest.x, ny - nearest.y);
              if (playerDist > maxOut || playerDist < triggerRange * 0.7) continue;
              if (blockedAt(nx, ny)) continue;
              enemy.x = nx;
              enemy.y = ny;
              enemy.pendingAttack = null;
              enemy.attackUntil = 0;
              enemy.nextBlinkAt = now + cd;
              enemy.hasSteer = false;
              break;
            }
          }
        } else if (philosophy.id === 'sandMirage') {
          const cd = Math.max(1200, Number(philosophy.dashCooldownMs) || 4800);
          if (enemy.nextMirageAt === undefined) enemy.nextMirageAt = now + cd;
          const dashRange = Math.max(80, Number(philosophy.dashRange) || 330);
          const dashMin = Math.max(1, Number(philosophy.dashMinRange) || 90);
          if (now >= enemy.nextMirageAt && minDist <= dashRange && minDist >= dashMin) {
            const offset = Math.max(24, Number(philosophy.dashOffset) || 70);
            const baseAngle = Math.atan2(enemy.y - nearest.y, enemy.x - nearest.x);
            for (let i = 0; i < 8; i++) {
              const angle = baseAngle + (i % 2 === 0 ? 1 : -1) * (Math.PI / 2 + Math.floor(i / 2) * 0.35);
              const nx = nearest.x + Math.cos(angle) * offset;
              const ny = nearest.y + Math.sin(angle) * offset;
              if (blockedAt(nx, ny)) continue;
              if (Math.hypot(nx - enemy.x, ny - enemy.y) > dashRange + 40) continue;
              enemy.x = nx;
              enemy.y = ny;
              enemy.nextMirageAt = now + cd;
              enemy.hasSteer = false;
              break;
            }
          }
        }
      }

      // Bekleyen saldırıyı vurma/zamanı gelince çöz.
      if (enemy.pendingAttack && now >= enemy.pendingAttack.deliverAt) {
        this.resolveEnemyAttack(io, enemy, playersArr, now);
      }

      // Gezinme hedefleri.
      if (!enemy.groupId && now >= enemy.nextWanderAt) {
        this.assignOwnWander(enemy, now);
      }

      const targetWeightBase = Number(steering.targetWeight) || 1;
      const orbitWeightBase = Number(steering.orbitWeight) || 0;
      const wanderWeightBase = Number(steering.wanderWeight) || 0.4;
      const cohesionWeightBase = Number(steering.cohesionWeight) || 0;
      const alignmentWeightBase = Number(steering.alignmentWeight) || 0;
      const sepRadius = enemy.sepRadius;

      // Komşular: tehlike (danger) haritası, ayrışma vektörü, sürü istatistikleri.
      let sepVecX = 0;
      let sepVecY = 0;
      let neighborDensity = 0;
      let groupX = 0;
      let groupY = 0;
      let groupVX = 0;
      let groupVY = 0;
      let groupCount = 0;
      const danger = new Array(rays).fill(0);

      for (const other of this.enemies.values()) {
        if (other === enemy) continue;
        const dx = other.x - enemy.x;
        const dy = other.y - enemy.y;
        const d = Math.hypot(dx, dy) || 0.001;
        if (d < sepRadius) {
          const nx = dx / d;
          const ny = dy / d;
          const strength = 1 - d / sepRadius;
          for (let i = 0; i < rays; i++) {
            const dot = dirs[i].x * nx + dirs[i].y * ny;
            if (dot > 0.2) {
              const val = strength * dot;
              if (val > danger[i]) danger[i] = val;
            }
          }
          sepVecX -= nx * strength;
          sepVecY -= ny * strength;
          neighborDensity += strength;
        }
        if (enemy.groupId && other.groupId === enemy.groupId) {
          groupX += other.x;
          groupY += other.y;
          groupVX += other.vx || 0;
          groupVY += other.vy || 0;
          groupCount++;
        }
      }

      // İlgi vektörleri ve ağırlıkları.
      let targetVecX = 0;
      let targetVecY = 0;
      let targetWeight = 0;
      let orbitVecX = 0;
      let orbitVecY = 0;
      let orbitWeight = 0;
      let wanderVecX = 0;
      let wanderVecY = 0;
      let wanderWeight = 0;
      let cohesionWeight = 0;
      let alignmentWeight = 0;

      const retreating = !enemy.leaving && now < (Number(enemy.retreatUntil) || 0) && Boolean(nearest);
      if (retreating) {
        // Gece avcısı vuruş sonrası kısa süre geri çekilir.
        const away = normalize(enemy.x - nearest.x, enemy.y - nearest.y);
        if (away.len > 0) {
          targetVecX = away.x;
          targetVecY = away.y;
        } else {
          targetVecX = Math.cos(enemy.seed * TWO_PI);
          targetVecY = Math.sin(enemy.seed * TWO_PI);
        }
        targetWeight = 1.45;
      } else if (enemy.leaving) {
        if (nearest) {
          const away = normalize(enemy.x - nearest.x, enemy.y - nearest.y);
          if (away.len > 0) {
            targetVecX = away.x;
            targetVecY = away.y;
          } else {
            targetVecX = Math.cos(enemy.seed * TWO_PI);
            targetVecY = Math.sin(enemy.seed * TWO_PI);
          }
          targetWeight = 1.5;
        } else {
          wanderVecX = Math.cos(enemy.noisePhase);
          wanderVecY = Math.sin(enemy.noisePhase);
          wanderWeight = 1;
        }
      } else if (inCombat && nearest) {
        const toPlayer = normalize(nearest.x - enemy.x, nearest.y - enemy.y);
        if (style === 'pack-hunter') {
          const pack = enemy.groupId ? this.packs.get(enemy.groupId) : null;
          const surround = Number(ai.surroundRadius) || 60;
          const orbitSpeed = Number(ai.orbitSpeed) || 0.3;
          const dir = pack ? pack.orbitDir : enemy.orbitDir;
          const phase = pack
            ? pack.phase + nowSec * orbitSpeed * pack.orbitDir
            : enemy.seed * TWO_PI + nowSec * orbitSpeed * dir;
          const slot = phase + (enemy.groupIndex / Math.max(1, enemy.groupSize)) * TWO_PI;
          const pointX = nearest.x + Math.cos(slot) * surround;
          const pointY = nearest.y + Math.sin(slot) * surround;
          const toPoint = normalize(pointX - enemy.x, pointY - enemy.y);
          const distToPoint = Math.hypot(pointX - enemy.x, pointY - enemy.y);
          const approach = clamp(distToPoint / 70, 0.25, 1);
          targetVecX = toPoint.x * approach;
          targetVecY = toPoint.y * approach;
          targetWeight = targetWeightBase;
          if (toPlayer.len > 0) {
            orbitVecX = -toPlayer.y * dir;
            orbitVecY = toPlayer.x * dir;
          }
          orbitWeight =
            orbitWeightBase * (0.5 + (Number(personality.orbitBias) || 0) + (Number(personality.aggression) || 0.5) * 0.3);
          if (groupCount > 0) {
            cohesionWeight = cohesionWeightBase * 0.25;
            alignmentWeight = alignmentWeightBase * 0.15;
          }
        } else if (style === 'kiter') {
          const range = Number(attackCfg.range) || 280;
          const minRange = Number(attackCfg.minRange) || 120;
          const mid = (minRange + range) / 2;
          const tangentX = -toPlayer.y * enemy.orbitDir;
          const tangentY = toPlayer.x * enemy.orbitDir;
          if (minDist > range * 0.92) {
            targetVecX = toPlayer.x;
            targetVecY = toPlayer.y;
            targetWeight = targetWeightBase;
          } else if (minDist < minRange) {
            targetVecX = -toPlayer.x;
            targetVecY = -toPlayer.y;
            targetWeight = targetWeightBase * 1.15;
            orbitVecX = tangentX;
            orbitVecY = tangentY;
            orbitWeight = orbitWeightBase * 0.45;
          } else {
            const radial = clamp(
              (minDist - mid) / Math.max(1, (range - minRange) / 2),
              -1,
              1
            );
            targetVecX = toPlayer.x * radial * 0.8;
            targetVecY = toPlayer.y * radial * 0.8;
            targetWeight = targetWeightBase;
            orbitVecX = tangentX;
            orbitVecY = tangentY;
            orbitWeight =
              orbitWeightBase *
              (0.6 + (Number(personality.orbitBias) || 0) * 0.8);
          }
        } else {
          // stalker: yaklaş, etrafında dön, menzile girince vur
          const tangentX = -toPlayer.y * enemy.orbitDir;
          const tangentY = toPlayer.x * enemy.orbitDir;
          const orbitBand = Number(ai.surroundRadius) || 54;
          const aggression = Number(personality.aggression) || 0.5;
          if (minDist > orbitBand * 1.5) {
            targetVecX = toPlayer.x;
            targetVecY = toPlayer.y;
            targetWeight = targetWeightBase * (0.6 + aggression * 0.6);
            orbitVecX = tangentX * 0.45;
            orbitVecY = tangentY * 0.45;
            orbitWeight = orbitWeightBase * 0.5;
          } else if (minDist > (Number(attackCfg.range) || 56) * 0.85) {
            targetVecX = toPlayer.x * 0.65;
            targetVecY = toPlayer.y * 0.65;
            targetWeight = targetWeightBase;
            orbitVecX = tangentX;
            orbitVecY = tangentY;
            orbitWeight =
              orbitWeightBase *
              (0.8 + (Number(personality.orbitBias) || 0) * 1.2);
          } else {
            targetVecX = toPlayer.x * 0.18;
            targetVecY = toPlayer.y * 0.18;
            targetWeight = targetWeightBase * 0.35;
            orbitVecX = tangentX;
            orbitVecY = tangentY;
            orbitWeight =
              orbitWeightBase *
              (0.5 + (Number(personality.orbitBias) || 0));
          }
        }
      } else {
        // Savaş yok: sürü/kişisel gezinme
        let wtx = enemy.wanderTargetX;
        let wty = enemy.wanderTargetY;
        if (enemy.groupId) {
          const pack = this.packs.get(enemy.groupId);
          if (pack) {
            wtx = pack.targetX;
            wty = pack.targetY;
          }
        }
        const toWander = normalize(wtx - enemy.x, wty - enemy.y);
        if (toWander.len < 26) {
          if (enemy.groupId) {
            const pack = this.packs.get(enemy.groupId);
            if (pack) pack.nextWanderAt = 0;
          } else {
            enemy.nextWanderAt = 0;
          }
        }
        const speedScale = clamp(toWander.len / 60, 0.3, 1);
        wanderVecX = toWander.x * speedScale;
        wanderVecY = toWander.y * speedScale;
        wanderWeight = wanderWeightBase;
        if (enemy.groupId && groupCount > 0) {
          cohesionWeight = cohesionWeightBase;
          alignmentWeight = alignmentWeightBase;
        }
      }

      // Hafif sinir ağı politikası: davranış ağırlıklarını kişiselleştirir.
      let pursueMod = 1;
      let orbitMod = 1;
      let separationMod = 1;
      let wanderMod = 1;
      if (neuralCfg.enabled && enemy.genome) {
        const detectionSafe = detection || 1;
        const attackRange = Number(attackCfg.range) || 60;
        const attackReady =
          nearest && minDist <= attackRange && now >= enemy.nextAttackAt ? 1 : 0;
        const rawInputs = [
          nearest ? clamp(minDist / detectionSafe, 0, 1.5) / 1.5 : 1,
          inCombat ? 1 : 0,
          Math.sin(
            nowSec * (Number(personality.noiseSpeed) || 1) +
              enemy.seed * TWO_PI
          ),
          clamp(neighborDensity / 3, 0, 1),
          attackReady
        ];
        const inputs = new Array(enemy.genome.inputSize).fill(0);
        for (let i = 0; i < inputs.length; i++) {
          inputs[i] = rawInputs[i] === undefined ? 0 : rawInputs[i];
        }
        const result = enemy.genome.forward(inputs);
        enemy.lastInputs = inputs;
        enemy.lastHidden = result.hidden;
        enemy.lastOutputs = result.out;
        const out = result.out;
        pursueMod = 0.65 + (out[0] === undefined ? 0.5 : out[0]) * 0.7;
        orbitMod = 0.5 + (out[1] === undefined ? 0.5 : out[1]) * 1.0;
        separationMod = 0.7 + (out[2] === undefined ? 0.5 : out[2]) * 0.6;
        wanderMod = 0.5 + (out[3] === undefined ? 0.5 : out[3]) * 1.0;
      }

      // Context steering ilgi haritası.
      const interest = new Array(rays).fill(0);
      const interestWeight = Number(steeringGlobal.interestWeight) || 1;
      const sepInterestWeight = Number(steeringGlobal.separationInterestWeight) || 1.2;
      this.addInterest(interest, dirs, targetVecX, targetVecY, targetWeight * pursueMod * interestWeight);
      this.addInterest(interest, dirs, orbitVecX, orbitVecY, orbitWeight * orbitMod * interestWeight);
      this.addInterest(interest, dirs, wanderVecX, wanderVecY, wanderWeight * wanderMod * interestWeight);
      this.addInterest(
        interest,
        dirs,
        sepVecX,
        sepVecY,
        sepInterestWeight * separationMod * interestWeight
      );

      if (groupCount > 0) {
        const centerX = groupX / groupCount;
        const centerY = groupY / groupCount;
        if (cohesionWeight > 0) {
          const toCenter = normalize(centerX - enemy.x, centerY - enemy.y);
          if (toCenter.len > 0) {
            const pull = clamp(toCenter.len / 100, 0, 1);
            this.addInterest(
              interest,
              dirs,
              toCenter.x,
              toCenter.y,
              cohesionWeight * pull * wanderMod * interestWeight
            );
          }
        }
        if (alignmentWeight > 0) {
          const avg = normalize(groupVX / groupCount, groupVY / groupCount);
          if (avg.len > 0) {
            this.addInterest(
              interest,
              dirs,
              avg.x,
              avg.y,
              alignmentWeight * 0.8 * wanderMod * interestWeight
            );
          }
        }
      }

      // Tehlike maskeleme ve en iyi yön. Duvar/su engeli de bir tehlike
      // kaynağıdır: yakın engel yönü neredeyse tamamen elenir, uzak engel
      // yumuşak ceza alır; komşu ışınlar doğal bir sıyırma rotası oluşturur.
      const dangerWeight = Number(steeringGlobal.dangerWeight) || 1;
      let bestScore = -Infinity;
      let bestIndex = 0;
      for (let i = 0; i < rays; i++) {
        const ray = dirs[i];
        const nearBlocked = this.worldCollision.isBlockedAt(
          enemy.x + ray.x * obstacleNear,
          enemy.y + ray.y * obstacleNear
        );
        const farBlocked = !nearBlocked && this.worldCollision.isBlockedAt(
          enemy.x + ray.x * obstacleFar,
          enemy.y + ray.y * obstacleFar
        );
        const wallPenalty = nearBlocked
          ? obstaclePenaltyNear
          : farBlocked ? obstaclePenaltyFar : 0;
        const mask =
          Math.max(0, 1 - danger[i] * dangerWeight) *
          Math.max(0, 1 - wallPenalty);
        const score = interest[i] * mask;
        if (score > bestScore) {
          bestScore = score;
          bestIndex = i;
        }
      }
      let chosenX = dirs[bestIndex].x;
      let chosenY = dirs[bestIndex].y;
      if (bestScore <= 1e-5) {
        if (enemy.hasSteer) {
          chosenX = enemy.steerX;
          chosenY = enemy.steerY;
        } else {
          const a = enemy.seed * TWO_PI + nowSec * 0.4 * enemy.orbitDir;
          chosenX = Math.cos(a);
          chosenY = Math.sin(a);
        }
      }

      // Doğal, robotik olmayan küçük yön gürültüsü.
      const noiseAmt =
        (Number(steeringGlobal.noise) || 0) +
        (Number(personality.noise) || 0) * 0.45;
      if (noiseAmt > 0) {
        const noiseSpeed = Number(personality.noiseSpeed) || 1;
        const angle =
          Math.sin(nowSec * noiseSpeed + enemy.seed * TWO_PI) * noiseAmt;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const nx = chosenX * cos - chosenY * sin;
        const ny = chosenX * sin + chosenY * cos;
        chosenX = nx;
        chosenY = ny;
      }

      // Yön yumuşatma (smoothing).
      const smooth = clamp(Number(steeringGlobal.smoothing ?? 0.3), 0, 0.95);
      if (enemy.hasSteer) {
        const blend = normalize(
          enemy.steerX * smooth + chosenX * (1 - smooth),
          enemy.steerY * smooth + chosenY * (1 - smooth)
        );
        if (blend.len > 0) {
          enemy.steerX = blend.x;
          enemy.steerY = blend.y;
        } else {
          enemy.steerX = chosenX;
          enemy.steerY = chosenY;
        }
      } else {
        enemy.steerX = chosenX;
        enemy.steerY = chosenY;
        enemy.hasSteer = true;
      }

      // Yuva bağlama (harabe bekçileri): bir tetherRadius varsa yuvadan bu
      // yarıçaptan daha uzağa gidilemez. Sınır aşılınca yön yuvaya çevrilir;
      // oyuncu dairenin dışına çıktıysa kovalama bırakılır.
      const tetherRadius = Number(enemy.tetherRadius) || 0;
      if (tetherRadius > 0) {
        const fromHomeX = enemy.x - enemy.homeX;
        const fromHomeY = enemy.y - enemy.homeY;
        const fromHome = Math.hypot(fromHomeX, fromHomeY);
        if (fromHome >= tetherRadius) {
          const backX = fromHome > 0.001 ? -fromHomeX / fromHome : 0;
          const backY = fromHome > 0.001 ? -fromHomeY / fromHome : 0;
          enemy.steerX = backX;
          enemy.steerY = backY;
          enemy.hasSteer = true;
          if (nearest) {
            const playerFromHome = Math.hypot(
              nearest.x - enemy.homeX,
              nearest.y - enemy.homeY
            );
            if (playerFromHome > tetherRadius + 100) {
              enemy.aggro = false;
              enemy.pendingAttack = null;
              enemy.attackUntil = 0;
              enemy.leashCooldownUntil = now + leashCooldownMs;
            }
          }
        }
      }

      // Takılma kurtarma: engelin dibinde sıkışan düşman yana kırılır;
      // yön yumuşatması hâlâ doğrudan engele bakıyorsa açık bir yön seçilir.
      if (enemy.detourUntil && now < enemy.detourUntil) {
        const detour = pickClearDir(enemy.x, enemy.y, Number(enemy.detourAngle) || 0);
        enemy.steerX = detour.x;
        enemy.steerY = detour.y;
        enemy.hasSteer = true;
      } else if (this.worldCollision.isBlockedAt(
        enemy.x + enemy.steerX * obstacleNear,
        enemy.y + enemy.steerY * obstacleNear
      )) {
        const picked = pickClearDir(enemy.x, enemy.y, Math.atan2(enemy.steerY, enemy.steerX));
        enemy.steerX = picked.x;
        enemy.steerY = picked.y;
        enemy.hasSteer = true;
      }

      // Hız çarpanı.
      let speedFactor = 1;
      if (enemy.leaving) {
        speedFactor = Number(despawnGlobal.leaveSpeedFactor) || 1.15;
      } else if (retreating) {
        speedFactor = 1.25;
      } else if (!inCombat) {
        speedFactor = Number(ai.wanderSpeedFactor) || 0.4;
      } else {
        speedFactor = Number(ai.combatSpeedFactor) || 1;
      }
      if (now < enemy.attackUntil) {
        const factor =
          attackCfg.moveSpeedFactorDuringAttack === undefined
            ? 0
            : Number(attackCfg.moveSpeedFactorDuringAttack);
        speedFactor *= Number.isFinite(factor) ? factor : 0;
      }
      // Buz Hançeri gibi yavaşlatan silah vuruşları düşmanın hızını kısar.
      if (Number(enemy.slowUntil) > now) {
        const slowMul = Number(enemy.slowMultiplier);
        if (Number.isFinite(slowMul) && slowMul > 0 && slowMul < 1) speedFactor *= slowMul;
      }

      const prevX = enemy.x;
      const prevY = enemy.y;
      enemy.vx = enemy.steerX * enemy.speed * speedFactor;
      enemy.vy = enemy.steerY * enemy.speed * speedFactor;
      enemy.x += enemy.vx * dt;
      enemy.y += enemy.vy * dt;
      this.worldCollision.resolveEntity(enemy, prevX, prevY);

      // Takılma tespiti: gitmek isteyip yerinde sayıyorsa yan yön seç.
      const intended = Math.hypot(enemy.vx, enemy.vy) * dt;
      const moved = Math.hypot(enemy.x - prevX, enemy.y - prevY);
      if (intended > 0.5 && moved < intended * 0.3) {
        enemy.stuckMs = (enemy.stuckMs || 0) + dt * 1000;
        if (enemy.stuckMs >= unstuckMs) {
          enemy.stuckMs = 0;
          const base = Math.atan2(enemy.steerY, enemy.steerX);
          enemy.detourAngle =
            base + (enemy.seed < 0.5 ? 1 : -1) * (Math.PI / 2);
          enemy.detourUntil = now + detourMs;
          if (!inCombat && !enemy.groupId) enemy.nextWanderAt = 0;
        }
      } else {
        enemy.stuckMs = Math.max(0, (enemy.stuckMs || 0) - dt * 1200);
      }

      if (Math.abs(enemy.vx) > 4) {
        enemy.facingLeft = enemy.vx < 0;
      } else if (inCombat && nearest) {
        enemy.facingLeft = nearest.x < enemy.x;
      }

      // Saldırı başlatma.
      if (
        !enemy.leaving &&
        !retreating &&
        inCombat &&
        enemy.aggro &&
        nearest &&
        now >= enemy.nextAttackAt &&
        !enemy.pendingAttack &&
        now >= enemy.attackUntil
      ) {
        const range = Number(attackCfg.range) || 48;
        if (minDist <= range) {
          this.startEnemyAttack(enemy, nearest, now);
        }
      }

      // Animasyon durumu (istemci aynı anahtarı oynatır).
      if (now < enemy.attackUntil) {
        enemy.anim = attackCfg.animation || 'punch';
      } else if (Math.hypot(enemy.vx, enemy.vy) > 8) {
        enemy.anim = 'walk';
      } else {
        enemy.anim = 'idle';
      }

      // Debug overlay (/ai) icin durum ve hedef bilgisi.
      if (enemy.leaving) {
        enemy.aiState = 'LEAVING';
      } else if (!inCombat) {
        enemy.aiState = 'IDLE';
      } else if (enemy.pendingAttack) {
        enemy.aiState = 'WINDUP';
      } else if (now < enemy.attackUntil) {
        enemy.aiState = 'ATTACK';
      } else if (now < enemy.nextAttackAt) {
        enemy.aiState = 'COOLDOWN';
      } else {
        enemy.aiState = 'CHASE';
      }
      enemy.targetId = inCombat && nearest ? nearest.id : null;
      enemy.targetName = inCombat && nearest ? nearest.name : null;

      // Despawn: önce görüş alanına girmiş ve sonra dışarıda kalmışsa ya da
      // ömrü dolmuşsa kaybol. Doğma zamanı bitmesi anında SİLİNMEZ.
      const despawn = { ...despawnGlobal, ...(config.despawn || {}) };
      const outsideMs =
        Number(despawn.outsideViewportMs) >= 0
          ? Number(despawn.outsideViewportMs)
          : 3500;
      const maxLifetime = Number(despawn.maxLifetimeMs) || 0;
      const unseenGraceMs = Number(despawn.unseenGraceMs) || 12000;
      const inside = this.isInsideAnyViewport(enemy, playersArr, 0);
      if (inside) {
        enemy.seenInside = true;
        enemy.outsideSince = null;
      } else {
        const graceExpired = enemy.seenInside || now - enemy.createdAt >= unseenGraceMs;
        if (graceExpired) {
          if (enemy.outsideSince === null) enemy.outsideSince = now;
          if (now - enemy.outsideSince >= outsideMs) {
            this.removeEnemy(enemy);
            continue;
          }
        }
      }
      if (maxLifetime > 0 && now - enemy.createdAt >= maxLifetime) {
        this.removeEnemy(enemy);
      }
    }
  }

  startEnemyAttack(enemy, target, now) {
    const cfg = enemy.config.attack || {};
    const duration = Number(cfg.animationDurationMs) || 400;
    const hitDelay = Math.max(0, Number(cfg.hitDelayMs) || 0);
    const cooldown = Number(cfg.cooldownMs) || 1000;
    enemy.attackUntil = now + duration;
    enemy.nextAttackAt = now + cooldown;
    enemy.attackSeq = (enemy.attackSeq || 0) + 1;
    enemy.anim = cfg.animation || (cfg.type === 'ranged' ? 'throw' : 'punch');
    enemy.facingLeft = target.x < enemy.x;
    enemy.pendingAttack = {
      deliverAt: now + hitDelay,
      targetId: target.id,
      type: cfg.type || 'melee'
    };
  }

  resolveEnemyAttack(io, enemy, playersArr, now) {
    const pending = enemy.pendingAttack;
    enemy.pendingAttack = null;
    if (!pending) return;
    const cfg = enemy.config.attack || {};
    const target = playersArr.find((p) => p.id === pending.targetId);
    if (!target || (target.health !== undefined && target.health <= 0)) return;

    if (pending.type === 'ranged') {
      const projCfg = cfg.projectile || {};
      const philosophy = EnemyRules.philosophyOf(enemy.config);
      const speed = Math.max(1, Number(projCfg.speed) || 240);
      // Gecikmeli nişan: mermi oyuncunun şu anki değil, birkaç yüz ms
      // önceki konumuna nişan alır. Böylece yön değiştirmek kaçmayı kolaylaştırır
      // ama canavarın hasarı/hızı/atış sıklığı değişmez.
      const aimLagMs = Math.max(0, Number(projCfg.aimLagMs) || 0);
      const aimPoint = aimLagMs > 0
        ? this.playerPositionAt(target, now - aimLagMs)
        : { x: Number(target.x) || 0, y: Number(target.y) || 0 };
      const dx = aimPoint.x - enemy.x;
      const dy = aimPoint.y - enemy.y;
      const dist = Math.hypot(dx, dy) || 1;
      const travel = dist / speed;
      const leadFactor =
        projCfg.leadFactor === undefined ? 0.5 : Number(projCfg.leadFactor);
      const aimX = aimPoint.x + (Number(target.vx) || 0) * travel * leadFactor;
      const aimY = aimPoint.y + (Number(target.vy) || 0) * travel * leadFactor;
      const dir = normalize(aimX - enemy.x, aimY - enemy.y);
      if (dir.len === 0) return;
      const originOffset = Number(projCfg.originOffset) || 20;
      // Kor Topçusu (Ateş Canavarı) uzaktayken taraftan yelpaze atışı yapar;
      // her mermi biraz daha zayıftır ki toplam hasar bozulmasın.
      let count = 1;
      let spread = 0;
      let damageScale = 1;
      if (philosophy.id === 'emberArtillery') {
        const salvoMin = Number(philosophy.salvoMinDistance) || 200;
        if (dist >= salvoMin) {
          count = Math.max(1, Math.min(5, Math.floor(Number(philosophy.salvoCount) || 1)));
          spread = Math.max(0, Math.min(0.6, Number(philosophy.salvoSpreadRad) || 0));
          damageScale = count > 1 ? Math.max(0.35, Number(philosophy.salvoDamageMult) || 0.7) : 1;
        }
      }
      const baseAngle = Math.atan2(dir.y, dir.x);
      const baseDamage = Number(enemy.damage) || Number(cfg.damage) || 10;
      for (let shot = 0; shot < count; shot++) {
        const angle = baseAngle + (count > 1 ? spread * (shot - (count - 1) / 2) : 0);
        const sx = Math.cos(angle);
        const sy = Math.sin(angle);
        const id = `p${++this.projectileSeq}`;
        const projectile = {
          id,
          ownerId: enemy.id,
          enemyName: enemy.name,
          x: enemy.x + sx * originOffset,
          y: enemy.y + sy * originOffset,
          vx: sx * speed,
          vy: sy * speed,
          radius: Number(projCfg.radius) || 8,
          color: Number(projCfg.color) || 0xff5a1f,
          outlineColor: Number(projCfg.outlineColor) || 0xffd166,
          hitRadius: Number(projCfg.hitRadius) || 16,
          damage: baseDamage * damageScale,
          slow: projCfg.slow || null,
          texture: projCfg.texture || null,
          scale: projCfg.scale || null,
          createdAt: now,
          expiresAt: now + (Number(projCfg.lifespanMs) || 2500)
        };
        this.projectiles.set(id, projectile);
      }
      return;
    }

    // Melee: vuruş anında hedef hâlâ erişimde mi?
    const hitRange =
      Number(cfg.hitRange) || (Number(cfg.range) || 48) * 1.4;
    const dist = Math.hypot(target.x - enemy.x, target.y - enemy.y);
    if (dist <= hitRange) {
      const philosophy = EnemyRules.philosophyOf(enemy.config);
      const packCount = EnemyRules.packCountOf(this.enemies, enemy);
      const tetherRadius = Number(enemy.tetherRadius) || 0;
      const withinHome = tetherRadius > 0 && Number.isFinite(Number(enemy.homeX))
        ? Math.hypot(enemy.x - enemy.homeX, enemy.y - enemy.homeY) <= tetherRadius
        : false;
      const mult = EnemyRules.meleeDamageMultiplier(enemy.config, enemy, { target, packCount, withinHome });
      let damage = enemy.damage * mult;
      this.damagePlayer(io, target, damage, enemy, now);
      // Gece Avcısı yalnızca arka arkaya (backstab) vurduktan sonra kısa
      // süre geri çekilir; önden gelen dövüşte tempoyu bozmaz.
      if (philosophy.id === 'nightStalker' && EnemyRules.isBehindTarget(enemy, target)) {
        const retreatMs = Math.max(0, Number(philosophy.retreatMs) || 0);
        if (retreatMs > 0) enemy.retreatUntil = now + retreatMs;
      }
    }
  }

  damagePlayer(io, player, amount, sourceEnemy, now, cause = null, slow = null) {
    if (!player) return;
    if (player.invincible) return;
    let damage = Math.max(0, Number(amount) || 0);
    if (damage <= 0) return;
    // Taş Deri İksiri gibi geçici zırh etkileri gelen hasarı azaltır.
    if (player.armorUntil && Number(player.armorUntil) > Date.now()) {
      const mult = Number(player.armorMultiplier);
      if (Number.isFinite(mult) && mult > 0 && mult < 1) {
        damage = damage * mult;
      }
    }
    const current = Number.isFinite(Number(player.health)) ? Number(player.health) : 100;
    if (current <= 0) return;
    player.health = Math.max(0, current - damage);
    // Buz mermisi gibi yavaşlatıcı mermiler: etki canlı hedefe uygulanır ve
    // istemciye aynı hasar paketiyle bildirilir (Player.applySlow).
    const slowInfo = player.health > 0 ? Rules.applySlowEffect(slow, now, player) : null;

    if (sourceEnemy) {
      const neural = ((this.globalConfig().ai || {}).neural) || {};
      sourceEnemy.fitness =
        (sourceEnemy.fitness || 0) +
        damage * (Number(neural.rewardPerDamage) || 0.25);
      if (
        sourceEnemy.genome &&
        sourceEnemy.lastHidden &&
        sourceEnemy.lastOutputs
      ) {
        sourceEnemy.genome.reinforce(
          sourceEnemy.lastHidden,
          sourceEnemy.lastOutputs,
          damage,
          Number(neural.learningRate) || 0
        );
      }
    }
    const deathCause = cause || (sourceEnemy
      ? { kind: 'enemy', name: sourceEnemy.name || null }
      : { kind: 'unknown' });
    if (io && typeof io.emit === 'function') {
      io.emit('playerHealthUpdate', {
        id: player.id,
        health: player.health,
        maxHealth: player.maxHealth,
        cause: player.health <= 0 ? deathCause : undefined,
        slow: slowInfo || undefined
      });
    }
    if (typeof this.onPlayerHealthChanged === 'function') {
      try { this.onPlayerHealthChanged(player); } catch (error) { /* kalicilik oyunu durdurmasin */ }
    }
    if (player.health <= 0 && typeof this.onPlayerDied === 'function') {
      try { this.onPlayerDied(player, sourceEnemy, deathCause); } catch (error) { /* oyunu durdurmasin */ }
    }
  }

  // Mermi oyuncunun gövdesine (merkez noktasına değil) değdiğinde hasar verir.
  // Gövde kutusu shared/creatures.json (enemies) -> global.playerHurtbox'tan gelir.
  projectileHitsPlayer(projectile, player) {
    const hurtbox = this.globalConfig().playerHurtbox || {};
    const halfWidth = Number(hurtbox.halfWidth);
    const halfHeight = Number(hurtbox.halfHeight);
    const offsetY = Number(hurtbox.offsetY) || 0;
    const projectileRadius = Math.max(0, Number(projectile.radius) || 0);
    // Temas hasasiyeti: tam kenar degmesi yerine ~2px ic ice girmeyi ister.
    const contactInset = Math.max(0, Number(hurtbox.contactInset) || 0);
    if (halfWidth > 0 && halfHeight > 0) {
      const rx = Math.max(0, halfWidth + projectileRadius - contactInset);
      const ry = Math.max(0, halfHeight + projectileRadius - contactInset);
      const dx = (projectile.x - player.x) / rx;
      const dy = (projectile.y - (player.y + offsetY)) / ry;
      return dx * dx + dy * dy <= 1;
    }
    const hitRadius = Math.max(0, (Number(projectile.hitRadius) || 16) - contactInset);
    const dist = Math.hypot(player.x - projectile.x, player.y - projectile.y);
    return dist <= hitRadius;
  }

  // Oyuncu ok atışı: enerji/bekleme doğrulanır, mermi sunucu dünyasına eklenir.
  spawnPlayerArrow(players, socketId, weaponDef, ammoDef, data, now = Date.now()) {
    if (!players || !weaponDef || !ArcheryRules.isRangedWeapon(weaponDef)) return null;
    const player = players.get ? players.get(socketId) : null;
    if (!player) return null;
    if (player.health !== undefined && player.health <= 0) return null;

    const weapon = weaponDef.weapon || {};
    const combat = GameData.combatDefs() || {};
    const energyCfg = (combat.player && combat.player.energy) || {};
    const cooldown = Math.max(80, Number(weapon.cooldownMs) || 320);
    if (now - (Number(player.lastAttackAt) || 0) < cooldown) return null;

    const energyCost = Number.isFinite(Number(weapon.energyCost))
      ? Math.max(0, Number(weapon.energyCost))
      : 8;
    const maxEnergy = Number(player.maxEnergy) > 0
      ? Number(player.maxEnergy)
      : (Number(energyCfg.max) > 0 ? Number(energyCfg.max) : 100);
    if (!Number.isFinite(Number(player.energy))) player.energy = maxEnergy;
    const regenDelay = Number(energyCfg.regenDelayMs ?? energyCfg.regenDelay);
    const delayMs = Number.isFinite(regenDelay) && regenDelay >= 0 ? regenDelay : 4000;
    const lastUse = Number(player.lastEnergyUseAt) || 0;
    if (lastUse > 0 && player.energy < maxEnergy && now - lastUse >= delayMs) {
      const regen = Number(energyCfg.idleRegenPerSecond ?? energyCfg.idleRegen);
      const regenPerSecond = Number.isFinite(regen) ? regen : 4;
      player.energy = Math.min(
        maxEnergy,
        player.energy + regenPerSecond * ((now - lastUse - delayMs) / 1000)
      );
    }
    if (player.energy < energyCost) return null;

    const px = Number(player.x) || 0;
    const py = Number(player.y) || 0;
    const targetX = Number.isFinite(Number(data && data.targetX)) ? Number(data.targetX) : (px + (player.facingLeft ? -100 : 100));
    const targetY = Number.isFinite(Number(data && data.targetY)) ? Number(data.targetY) : py;
    let dir = normalize(targetX - px, targetY - py);
    if (dir.len < 1e-3) {
      dir = { x: player.facingLeft ? -1 : 1, y: 0, len: 1 };
    }

    const charge = clamp(Number(data && data.charge), 0, 1);
    const rangeLimit = data && data.rangeLimit !== undefined ? data.rangeLimit : null;
    const params = ArcheryRules.arrowFlightParams(weaponDef, ammoDef, charge, rangeLimit);

    player.energy = Math.max(0, player.energy - energyCost);
    player.lastEnergyUseAt = now;
    player.lastAttackAt = now;

    const startX = px + dir.x * params.originOffset;
    const startY = py + 6 + dir.y * params.originOffset;
    const id = `a${++this.projectileSeq}`;
    const projectile = {
      id,
      kind: 'arrow',
      ownerType: 'player',
      ownerId: socketId,
      ownerName: player.name || null,
      weaponId: player.heldItem || 'bow',
      startX: px,
      startY: py,
      x: startX,
      y: startY,
      vx: dir.x * params.speed,
      vy: dir.y * params.speed,
      radius: params.radius,
      hitRadius: params.hitRadius,
      baseDamage: params.baseDamage,
      distanceDamage: params.distanceDamage,
      maxRange: params.maxRange,
      texture: params.texture,
      scale: params.scale,
      charge: params.charge,
      createdAt: now,
      expiresAt: now + params.lifespanMs
    };
    this.projectiles.set(id, projectile);
    return projectile;
  }

  // Düşmanlar kapalıyken bile oyuncu oklarını ilerletir.
  updatePlayerProjectilesOnly(io, players, dtMs, now) {
    let hasPlayerProj = false;
    for (const proj of this.projectiles.values()) {
      if (proj.ownerType === 'player') { hasPlayerProj = true; break; }
    }
    if (!hasPlayerProj) return;
    const dt = Math.max(0, Math.min(Number(dtMs) || 0, 250)) / 1000;
    const playersArr = players && players.all ? Object.values(players.all()) : [];
    if (dt > 0) this.updateProjectiles(io, playersArr, dt, now);
    this.emitState(io, now);
  }

  _updatePlayerArrow(io, id, projectile, playersArr, dt, now) {
    const prevX = projectile.x;
    const prevY = projectile.y;
    projectile.x += projectile.vx * dt;
    projectile.y += projectile.vy * dt;
    const traveled = Math.hypot(projectile.x - projectile.startX, projectile.y - projectile.startY);
    if (traveled >= projectile.maxRange || now >= projectile.expiresAt) {
      this.projectiles.delete(id);
      return;
    }

    const hitPad = Math.max(10, Number(projectile.hitRadius) || 20);

    // 1. Düşman isabeti
    for (const enemy of Array.from(this.enemies.values())) {
      if (!enemy || enemy.health <= 0) continue;
      const d = pointToSegmentDist(enemy.x, enemy.y, prevX, prevY, projectile.x, projectile.y);
      if (d > hitPad + 24) continue;
      const hitDist = Math.hypot(enemy.x - projectile.startX, enemy.y - projectile.startY);
      const damage = ArcheryRules.arrowDamageAtDistance(
        projectile.baseDamage,
        hitDist,
        projectile.distanceDamage
      );
      const mult = ArcheryRules.distanceMultiplierAt(hitDist, projectile.distanceDamage);
      enemy.health -= damage;
      enemy.aggro = true;
      enemy.fitness = (enemy.fitness || 0) + 0.05;
      if (io && typeof io.emit === 'function') {
        io.emit('arrowHit', {
          x: round2(enemy.x),
          y: round2(enemy.y),
          damage,
          distance: Math.round(hitDist),
          sweetSpot: mult >= 1.15,
          kind: 'enemy',
          targetId: enemy.id,
          shooterId: projectile.ownerId
        });
      }
      if (enemy.health <= 0) {
        this.killEnemy(io, enemy, projectile.ownerId, { weaponId: projectile.weaponId || 'bow' });
      }
      this.projectiles.delete(id);
      return;
    }

    // 2. Hayvan isabeti (avcılık)
    if (this.animalSystem && this.animalSystem.animals) {
      for (const animal of Array.from(this.animalSystem.animals.values())) {
        if (!animal || animal.state === 'dead' || animal.health <= 0) continue;
        const d = pointToSegmentDist(animal.x, animal.y - 4, prevX, prevY, projectile.x, projectile.y);
        if (d > hitPad + 22) continue;
        const hitDist = Math.hypot(animal.x - projectile.startX, animal.y - projectile.startY);
        const damage = ArcheryRules.arrowDamageAtDistance(
          projectile.baseDamage,
          hitDist,
          projectile.distanceDamage
        );
        const mult = ArcheryRules.distanceMultiplierAt(hitDist, projectile.distanceDamage);
        const hitResult = this.animalSystem.applyDamage(animal, damage, projectile.ownerId, now);
        if (typeof this.onAnimalArrowHit === 'function') {
          try { this.onAnimalArrowHit(projectile.ownerId, hitResult); } catch (error) { /* yoksay */ }
        }
        if (io && typeof io.emit === 'function') {
          io.emit('arrowHit', {
            x: round2(animal.x),
            y: round2(animal.y),
            damage,
            distance: Math.round(hitDist),
            sweetSpot: mult >= 1.15,
            kind: 'animal',
            targetId: animal.id,
            shooterId: projectile.ownerId
          });
        }
        this.projectiles.delete(id);
        return;
      }
    }

    // 3. Başka oyuncu isabeti (PvP)
    for (const player of playersArr) {
      if (!player || player.id === projectile.ownerId) continue;
      if (player.health !== undefined && player.health <= 0) continue;
      if (player.invincible) continue;
      const segDist = pointToSegmentDist(player.x, player.y - 4, prevX, prevY, projectile.x, projectile.y);
      if (!this.projectileHitsPlayer(projectile, player) && segDist > hitPad + 16) continue;
      const hitDist = Math.hypot(player.x - projectile.startX, player.y - projectile.startY);
      const damage = ArcheryRules.arrowDamageAtDistance(
        projectile.baseDamage,
        hitDist,
        projectile.distanceDamage
      );
      const mult = ArcheryRules.distanceMultiplierAt(hitDist, projectile.distanceDamage);
      if (typeof this.onPlayerArrowHitPlayer === 'function') {
        try {
          this.onPlayerArrowHitPlayer(projectile, player, damage, hitDist, mult >= 1.15, now);
        } catch (error) { /* yoksay */ }
      }
      this.projectiles.delete(id);
      return;
    }
  }

  updateProjectiles(io, playersArr, dt, now) {
    for (const [id, projectile] of Array.from(this.projectiles)) {
      if (projectile.ownerType === 'player') {
        this._updatePlayerArrow(io, id, projectile, playersArr, dt, now);
        continue;
      }
      projectile.x += projectile.vx * dt;
      projectile.y += projectile.vy * dt;
      if (now >= projectile.expiresAt) {
        this.projectiles.delete(id);
        continue;
      }
      for (const player of playersArr) {
        if (player.health !== undefined && player.health <= 0) continue;
        if (!this.projectileHitsPlayer(projectile, player)) continue;
        const owner = projectile.ownerId
          ? this.enemies.get(projectile.ownerId)
          : null;
        this.damagePlayer(io, player, projectile.damage, owner, now, null, projectile.slow || null);
        this.projectiles.delete(id);
        break;
      }
    }
  }

  resolveEnemySeparation() {
    const g = this.globalConfig();
    const aiGlobal = g.ai || {};
    const hardFactor =
      Number(aiGlobal.hardSeparationFactor) > 0
        ? Number(aiGlobal.hardSeparationFactor)
        : 0.85;
    const arr = Array.from(this.enemies.values());
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      if (!this.enemies.has(a.id)) continue;
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j];
        if (!this.enemies.has(b.id)) continue;
        const minDist = ((a.sepRadius + b.sepRadius) * 0.5) * hardFactor;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= minDist) continue;
        if (d < 0.001) {
          const angle = (a.seed + b.seed) * Math.PI;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          d = 1;
        }
        const nx = dx / d;
        const ny = dy / d;
        const push = (minDist - d) * 0.5;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
      }
    }
  }

  isInsideAnyViewport(enemy, playersArr, margin = 0) {
    for (const player of playersArr) {
      const vp = this.viewportOf(player);
      const dx = Math.abs(enemy.x - player.x);
      const dy = Math.abs(enemy.y - player.y);
      if (dx <= vp.width / 2 + margin && dy <= vp.height / 2 + margin) {
        return true;
      }
    }
    return false;
  }

  cleanupPacks() {
    const active = new Set();
    for (const enemy of this.enemies.values()) {
      if (enemy.groupId) active.add(enemy.groupId);
    }
    for (const id of Array.from(this.packs.keys())) {
      if (!active.has(id)) this.packs.delete(id);
    }
  }

  removeEnemy(enemy) {
    this.recordGenome(enemy);
    this.enemies.delete(enemy.id);
  }

  killEnemy(io, enemy, byId, meta = null) {
    this.recordGenome(enemy);
    this.enemies.delete(enemy.id);
    if (typeof this.onEnemyKilled === 'function') {
      try { this.onEnemyKilled(enemy, byId, meta); } catch (error) { /* oyunu durdurmasin */ }
    }
    if (io && typeof io.emit === 'function') {
      io.emit('enemyKilled', {
        id: enemy.id,
        name: enemy.name,
        x: round2(enemy.x),
        y: round2(enemy.y),
        by: byId || null
      });
    }
  }

  // Oyuncunun tıklayarak düşmana vurması (sunucu yetkili doğrulama).
  handlePlayerAttack(io, players, socketId, data) {
    if (!players || !data) return false;
    const player = players.get(socketId);
    if (!player) return false;
    if (player.health !== undefined && player.health <= 0) return false;
    const enemyId = data.enemyId || data.id;
    const enemy = this.enemies.get(enemyId);
    if (!enemy) return false;

    const combat = GameData.combatDefs() || {};
    const attack = (combat.player && combat.player.attack) || {};
    const energyCfg = (combat.player && combat.player.energy) || {};
    // Elde tutulan silah (hotbar) menzil/bekleme/enerji/hasar profilini belirler
    // (world.json -> weapon); ortak kural istemciyle aynıdır.
    const heldDef = player.heldItem ? GameData.def(player.heldItem) : null;
    const usableWeapon = heldDef && !player.heldBroken ? heldDef : null;
    const profile = Rules.meleeAttackProfile(attack, usableWeapon, energyCfg);
    const range = profile.range;
    const cooldown = profile.cooldownMs;
    const energyCost = profile.energyCost;
    const now = Date.now();
    const damage = Rules.applyDamageBoost(profile.damage, player, now);
    if (now - (player.lastAttackAt || 0) < cooldown) return false;

    const dist = Math.hypot(enemy.x - player.x, enemy.y - player.y);
    if (dist > range) return false;

    // Sunucu enerjiyi de doğrular: yetersizse yumruk atılmaz.
    const maxEnergy = Number(player.maxEnergy) > 0
      ? Number(player.maxEnergy)
      : (Number(energyCfg.max) > 0 ? Number(energyCfg.max) : 100);
    if (!Number.isFinite(Number(player.energy))) player.energy = maxEnergy;
    const regenDelay = Number(energyCfg.regenDelayMs ?? energyCfg.regenDelay);
    const delayMs = Number.isFinite(regenDelay) && regenDelay >= 0 ? regenDelay : 4000;
    const lastUse = Number(player.lastEnergyUseAt) || 0;
    if (lastUse > 0 && player.energy < maxEnergy && now - lastUse >= delayMs) {
      const regen = Number(energyCfg.idleRegenPerSecond ?? energyCfg.idleRegen);
      const regenPerSecond = Number.isFinite(regen) ? regen : 4;
      player.energy = Math.min(
        maxEnergy,
        player.energy + regenPerSecond * ((now - lastUse - delayMs) / 1000)
      );
    }
    if (player.energy < energyCost) return false;

    player.energy = Math.max(0, player.energy - energyCost);
    player.lastEnergyUseAt = now;
    player.lastAttackAt = now;
    enemy.health -= damage;
    enemy.fitness = (enemy.fitness || 0) + 0.05;
    // Buz Hançeri gibi özel etkili silahlar vuruşta hedefi yavaşlatır.
    if (enemy.health > 0 && usableWeapon && usableWeapon.weapon && usableWeapon.weapon.slow) {
      Rules.applySlowEffect(usableWeapon.weapon.slow, now, enemy);
    }
    // Taş Balyoz gibi ağır silahlar hedefi geri iter (su/engel varsa durur).
    const knockback = Number(usableWeapon && usableWeapon.weapon && usableWeapon.weapon.knockback);
    if (enemy.health > 0 && knockback > 0) {
      const collision = this.worldCollision;
      Rules.applyKnockback(
        enemy,
        player.x,
        player.y,
        knockback,
        (x, y) => Boolean(collision && (collision.isBlockedAt(x, y) || collision.isWaterAt(x, y)))
      );
    }
    if (enemy.health <= 0) {
      this.killEnemy(io, enemy, socketId, { weaponId: player.heldItem || null });
    }
    return true;
  }

  serializeEnemies() {
    return Array.from(this.enemies.values()).map((enemy) => ({
      id: enemy.id,
      name: enemy.name,
      charKey: enemy.charKey,
      x: round2(enemy.x),
      y: round2(enemy.y),
      vx: round2(enemy.vx),
      vy: round2(enemy.vy),
      facingLeft: Boolean(enemy.facingLeft),
      anim: enemy.anim || 'idle',
      attackSeq: enemy.attackSeq || 0,
      health: Math.max(0, Math.ceil(enemy.health)),
      maxHealth: enemy.maxHealth,
      leaving: Boolean(enemy.leaving),
      aiState: enemy.aiState || 'IDLE',
      philosophy: EnemyRules.philosophyOf(enemy.config).id,
      philosophyLabel: EnemyRules.philosophyOf(enemy.config).label || null,
      targetId: enemy.targetId || null,
      targetName: enemy.targetName || null,
      slowed: Boolean(enemy.slowUntil
        && Number(enemy.slowUntil) > (this.lastServerTime || Date.now()))
    }));
  }

  serializeProjectiles() {
    return Array.from(this.projectiles.values()).map((projectile) => ({
      id: projectile.id,
      kind: projectile.kind || 'enemy',
      x: round2(projectile.x),
      y: round2(projectile.y),
      vx: round2(projectile.vx),
      vy: round2(projectile.vy),
      radius: projectile.radius,
      color: projectile.color,
      outlineColor: projectile.outlineColor,
      texture: projectile.texture || null,
      scale: projectile.scale || null
    }));
  }

  snapshot() {
    return {
      enemies: this.serializeEnemies(),
      projectiles: this.serializeProjectiles()
    };
  }

  clear() {
    this.enemies.clear();
    this.projectiles.clear();
    this.packs.clear();
    this.spawnAcc.clear();
  }
}

module.exports = { EnemySystem, TinyNet };
