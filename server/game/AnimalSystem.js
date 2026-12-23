// Vahşi hayat: sunucu yetkili hayvan sürüleri. Otçullar otlar, su içer ve
// oyuncudan kaçar; yaban domuzu saldırgandır. Hayvanlar oyuncu çevresinde doğar,
// görüş dışına çıkınca silinir. Konum/animasyon `animalsState` ile yayınlanır;
// vuruş, hasar ve ölüm burada doğrulanır.
const GameData = require('./GameData');
const { dayInfoAt, DEFAULT_DAY_LENGTH_MS } = require('../../shared/timeRules.js');
const CreatureRules = require('../../shared/creatureRules.js');
const Rules = require('../../shared/worldRules.js');

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function timeToMinutes(value) {
  if (typeof value !== 'string' || !value.includes(':')) return null;
  const [hour, minute] = value.split(':').map((part) => Number(part));
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return hour * 60 + minute;
}

// "05:30" → "21:00" gibi gündüz pencereleri; başlangıç sondan büyükse gece
// yarısını aşan pencere kabul edilir.
function inWindow(minutes, start, end) {
  if (start === null || end === null || start === end) return true;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

class AnimalSystem {
  constructor(worldCollision, options = {}) {
    this.worldCollision = worldCollision;
    this.clock = options.clock || null;
    this.animals = new Map();
    this.animalSeq = 0;
    this.spawnAcc = 0;
    this.lastStateAt = 0;
    this.attackCooldown = new Map(); // socketId -> sonraki vuruş zamanı
    this.bloodMoon = false;
    // Entegratör kancaları: avlama ödülleri (ganimet/başarım/XP) ve oyuncuya
    // verilen hasar dışarı aktarılır; AnimalSystem envanteri tanımaz.
    this.onKill = null;
    this.onAttackPlayer = null;
    this.windowActive = new Map();
  }

  config() {
    return GameData.wildlifeGlobal() || {};
  }

  animalNames() {
    return GameData.animalNames();
  }

  countAlive(name) {
    let count = 0;
    for (const animal of this.animals.values()) {
      if (animal.state === 'dead') continue;
      if (!name || animal.name === name) count++;
    }
    return count;
  }

  isNight() {
    return Boolean(this.night);
  }

  refreshWindows() {
    const timeString =
      this.clock && typeof this.clock.getTimeString === 'function'
        ? this.clock.getTimeString()
        : '12:00';
    const minutes = timeToMinutes(timeString);
    if (this.clock && typeof this.clock.now === 'function') {
      this.night = Boolean(dayInfoAt(this.clock.now(), DEFAULT_DAY_LENGTH_MS).night);
    }
    const next = new Map();
    for (const name of this.animalNames()) {
      const spawn = (GameData.animalDef(name) || {}).spawn || {};
      next.set(
        name,
        inWindow(minutes, timeToMinutes(spawn.startTime), timeToMinutes(spawn.endTime))
      );
    }
    this.windowActive = next;
  }

  isActive(name) {
    return this.windowActive.get(name) !== false;
  }

  // --- Ana döngü -----------------------------------------------------------
  update(io, playersArr, dtMs, now, clock) {
    if (clock) this.clock = clock;
    this.refreshWindows();
    const dt = clamp(Number(dtMs) || 0, 0, 250) / 1000;
    const players = (playersArr || []).filter(
      (p) => p && (p.health === undefined || p.health > 0)
    );
    if (!players.length) return;
    this.updateSpawning(players, dt, now);
    for (const animal of Array.from(this.animals.values())) {
      if (!this.animals.has(animal.id)) continue;
      this.updateAnimal(animal, players, dt, now);
    }
    this.emitState(io, now);
  }

  viewportOf(player) {
    const vp = (player && player.viewport) || {};
    return {
      width: Number(vp.width) > 0 ? Number(vp.width) : 960,
      height: Number(vp.height) > 0 ? Number(vp.height) : 540
    };
  }

  isSeen(animal, playersArr) {
    for (const player of playersArr) {
      const vp = this.viewportOf(player);
      if (
        Math.abs(animal.x - player.x) <= vp.width / 2 + 160 &&
        Math.abs(animal.y - player.y) <= vp.height / 2 + 160
      ) {
        return true;
      }
    }
    return false;
  }

  // --- Doğma ---------------------------------------------------------------
  updateSpawning(playersArr, dtSec, now) {
    const spawnCfg = this.config().spawn || {};
    const maxAlive = Math.max(0, Number(spawnCfg.maxAlive) || 0);
    if (maxAlive <= 0) return;
    this.spawnAcc += dtSec;
    if (this.spawnAcc < 1) return;
    this.spawnAcc = 0;
    if (this.countAlive() >= maxAlive) return;

    const attempts = Math.max(1, Math.floor(Number(spawnCfg.attemptsPerTick) || 6));
    for (let attempt = 0; attempt < attempts; attempt++) {
      const name = this.pickSpecies();
      if (!name) return;
      const player = playersArr[Math.floor(Math.random() * playersArr.length)];
      if (!player) return;
      if (this.spawnNearPlayer(name, player, now) !== null) return;
    }
  }

  // Tür seçimi: spawn.weight ile ağırlıklı seçim, zaman penceresi dışında elenir.
  pickSpecies() {
    const names = this.animalNames().filter(
      (name) => this.isActive(name) && this.countAlive(name) < this.maxFor(name)
    );
    if (!names.length) return null;
    const weights = names.map((name) => {
      const weight = Number((GameData.animalDef(name) || {}).spawn?.weight);
      return Number.isFinite(weight) && weight >= 0 ? weight : 1;
    });
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0) return null;
    let roll = Math.random() * total;
    for (let i = 0; i < names.length; i++) {
      roll -= weights[i];
      if (roll <= 0) return names[i];
    }
    return names[names.length - 1];
  }

  maxFor(name) {
    const spawn = (GameData.animalDef(name) || {}).spawn || {};
    return Math.max(1, Number(spawn.maxAlive) || 6);
  }

  spawnNearPlayer(name, player, now) {
    if (!GameData.animalDef(name)) return null;
    const spawnCfg = this.config().spawn || {};
    const minDistance = Number(spawnCfg.minDistanceFromPlayer) || 420;
    const maxDistance = Math.max(
      minDistance + 40,
      Number(spawnCfg.maxDistanceFromPlayer) || 1100
    );
    // Doğuş ekran kenarının hemen dışında olur: çok uzağa doğan hayvan zaten
    // görüş dışı sayılıp siliniyor, bu da doğuş hakkını boşa harcardı. Kenar
    // payı (110) görüş payasının (160) altında kaldığı için yeni doğan silinmez.
    const vp = this.viewportOf(player);
    const halfW = vp.width / 2 + 110;
    const halfH = vp.height / 2 + 110;
    for (let attempt = 0; attempt < 5; attempt++) {
      const side = Math.floor(Math.random() * 4);
      const along = (span) => (Math.random() * 2 - 1) * span;
      let x = Number(player.x);
      let y = Number(player.y);
      if (side === 0) x -= halfW;
      else if (side === 1) x += halfW;
      else if (side === 2) y -= halfH;
      else y += halfH;
      if (side <= 1) y += along(halfH);
      else x += along(halfW);
      const distance = Math.hypot(x - Number(player.x), y - Number(player.y));
      if (distance < minDistance || distance > maxDistance) continue;
      if (!CreatureRules.spawnAllowed(this.animals.values(), x, y, spawnCfg)) continue;
      if (this.isSpawnableAt(name, x, y)) return this.createAnimal(name, x, y, now);
    }
    return null;
  }

  isSpawnableAt(name, x, y) {
    if (this.blocksMove(x, y)) return false;
    const biomes = (GameData.animalDef(name) || {}).spawn?.biomes;
    if (Array.isArray(biomes) && biomes.length) {
      if (!biomes.includes(this.biomeAtWorld(x, y))) return false;
    }
    return true;
  }

  createAnimal(name, x, y, now) {
    const def = GameData.animalDef(name) || {};
    const stats = def.stats || {};
    const health = Math.max(1, Math.round(Number(stats.health) || 40));
    const animal = {
      id: `a${++this.animalSeq}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      x,
      y,
      homeX: x,
      homeY: y,
      vx: 0,
      vy: 0,
      speed: Math.max(12, Number(stats.speed) || 60) * (0.92 + Math.random() * 0.16),
      facingLeft: Math.random() < 0.5,
      health,
      maxHealth: health,
      state: 'idle',
      anim: 'idle',
      targetX: x,
      targetY: y,
      nextStateAt: now + Math.random() * 1500,
      panicUntil: 0,
      angryUntil: 0,
      attackUntil: 0,
      nextAttackAt: 0,
      pendingAttack: null,
      hurtUntil: 0,
      deadUntil: 0,
      outsideSince: 0,
      stuckMs: 0,
      detourUntil: 0,
      detourAngle: 0,
      avoidSide: 0,
      seed: Math.random()
    };
    animal.avoidSide = animal.seed < 0.5 ? 1 : -1;
    this.animals.set(animal.id, animal);
    return animal;
  }

  // --- Davranış ------------------------------------------------------------
  range(min, max, fallback) {
    const lo = Number(min) > 0 ? Number(min) : fallback * 0.6;
    const hi = Number(max) > 0 ? Number(max) : fallback;
    return lo + Math.random() * Math.max(200, hi - lo);
  }

  blocksMove(x, y) {
    // Hayvanlar suya girmez, engel nesnelerin içinden geçmez. Su kontrolü hem
    // ayak noktasından hem gövde noktasından yapılır; test stub'larında
    // isWaterAt olmayabilir.
    if (typeof this.worldCollision.isWaterAt === 'function' && this.worldCollision.isWaterAt(x, y)) {
      return true;
    }
    return this.worldCollision.isBlockedAt(x, y);
  }

  // Dünya noktasının biyomu (chunk bazlı, istemciyle aynı hesaplama).
  biomeAtWorld(x, y) {
    const worldSize = Number(this.worldCollision.worldSize) || 512;
    return this.worldCollision.biomeAt(
      Math.floor((Number(x) || 0) / worldSize),
      Math.floor((Number(y) || 0) / worldSize)
    );
  }

  assignWander(animal, behavior) {
    const target = CreatureRules.pickWanderTarget(
      animal,
      behavior,
      (x, y) => this.blocksMove(x, y),
      Math.random
    );
    if (target) {
      animal.targetX = target.x;
      animal.targetY = target.y;
    } else {
      animal.targetX = animal.homeX;
      animal.targetY = animal.homeY;
    }
  }

  // Engelden kaçınma: düz yol kapalıysa (su, ağaç, taş, yapı) açıyı kademeli
  // artırarak açık bir yön arar; böylece hayvan engelin etrafından dolaşır.
  avoidObstacles(animal, dirX, dirY, cfg = {}) {
    const steered = CreatureRules.steerDirection(
      animal.x,
      animal.y,
      dirX,
      dirY,
      cfg,
      (x, y) => this.blocksMove(x, y),
      { seed: animal.seed, sidePref: animal.avoidSide }
    );
    return steered ? { x: steered.x, y: steered.y } : null;
  }

  // Su kıyısına içmeye gider: yönlere örnekleyip suyun hemen önündeki,
  // yolu açık en yakın kara noktasını hedefler. Su yoksa null.
  findWaterEdge(animal, scanRadius) {
    if (typeof this.worldCollision.waterKindAt !== 'function') return null;
    return CreatureRules.findWaterEdge(
      animal.x,
      animal.y,
      animal.seed,
      scanRadius,
      (x, y) => this.blocksMove(x, y),
      (x, y) => Boolean(this.worldCollision.waterKindAt(x, y))
    );
  }

  pickNextState(animal, now) {
    const def = GameData.animalDef(animal.name) || {};
    const behavior = def.behavior || {};
    if (now < animal.panicUntil) {
      animal.state = 'flee';
      animal.nextStateAt = now + 700;
      return;
    }
    if (Math.random() < (Number(behavior.grazeChance) || 0)) {
      animal.state = 'graze';
      animal.nextStateAt =
        now + this.range(behavior.grazeMsMin, behavior.grazeMsMax, 2200);
      return;
    }
    if (Math.random() < (Number(behavior.drinkChance) || 0)) {
      const drink = this.findWaterEdge(animal, Number(behavior.drinkScanRadius) || 260);
      if (drink) {
        animal.state = 'drink';
        animal.targetX = drink.x;
        animal.targetY = drink.y;
        animal.nextStateAt = now + (Number(behavior.drinkMs) || 2000);
        return;
      }
    }
    animal.state = 'wander';
    this.assignWander(animal, behavior);
    animal.nextStateAt =
      now + this.range(behavior.wanderMsMin, behavior.wanderMsMax, 3400) + 1000;
  }

  nearestPlayer(animal, playersArr) {
    let nearest = null;
    let minDist = Infinity;
    for (const player of playersArr) {
      const dist = Math.hypot(animal.x - player.x, animal.y - player.y);
      if (dist < minDist) {
        minDist = dist;
        nearest = player;
      }
    }
    return { nearest, minDist };
  }

  updateAnimal(animal, playersArr, dt, now) {
    const def = GameData.animalDef(animal.name) || {};
    const behavior = def.behavior || {};
    const flee = def.flee || {};
    const attack = def.attack || {};
    const despawn = this.config().despawn || {};

    // Ölü beden: çözülme süresi dolunca kaldırılır.
    if (animal.state === 'dead') {
      if (now >= animal.deadUntil) this.animals.delete(animal.id);
      return;
    }

    // Görüş dışındaki hayvanlar bir süre sonra silinir (kaynak korunur).
    if (!this.isSeen(animal, playersArr)) {
      animal.outsideSince = animal.outsideSince || now;
      if (now - animal.outsideSince > (Number(despawn.outsideViewportMs) || 6000)) {
        this.animals.delete(animal.id);
      }
      return;
    }
    animal.outsideSince = 0;

    const { nearest, minDist } = this.nearestPlayer(animal, playersArr);
    const aggressive = def.temperament === 'aggressive';

    const steeringCfg = this.config().steering || {};
    // Otçullar yaklaşan oyuncudan kaçar; kanlı ayda daha tedirginlerdir.
    const panicRadius = (Number(flee.radius) || 0) * (this.bloodMoon ? 1.25 : 1);
    if (!aggressive && panicRadius > 0 && nearest && minDist <= panicRadius) {
      animal.panicUntil = now + (Number(flee.panicMs) || 3000);
      const away = Math.atan2(animal.y - nearest.y, animal.x - nearest.x);
      const escape = CreatureRules.chooseFleeTarget(
        animal.x,
        animal.y,
        away,
        steeringCfg,
        (x, y) => this.blocksMove(x, y),
        { seed: animal.seed, sidePref: animal.avoidSide, distance: 260 }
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
    }

    // Saldırgan türler (domuz, boğa, horoz) yalnızca kendi bölgesine girilince
    // ya da vurulunca saldırır; uzaktan geçen oyuncuyu kovalamaz.
    let hunting = false;
    if (aggressive && nearest) {
      const nightBonus = this.isNight() ? Number(attack.nightRangeBonus) || 1 : 1;
      const detection =
        (Number(attack.detectionRange) || 200) * nightBonus * (this.bloodMoon ? 1.4 : 1);
      const territoryRadius = Number(def.territoryRadius) > 0
        ? Number(def.territoryRadius)
        : detection;
      const playerFromHome = Math.hypot(
        nearest.x - animal.homeX,
        nearest.y - animal.homeY
      );
      const inTerritory = playerFromHome <= territoryRadius;
      const provoked = now < animal.angryUntil;
      if ((inTerritory || provoked) && minDist <= detection) {
        hunting = true;
        animal.angryUntil = now + 4000;
        animal.targetX = nearest.x;
        animal.targetY = nearest.y;
        if (
          minDist <= (Number(attack.hitRange) || 66) &&
          now >= animal.nextAttackAt &&
          now >= animal.attackUntil &&
          !animal.pendingAttack
        ) {
          this.startAttack(animal, now);
        }
      }
    }

    if (!hunting && aggressive && animal.state === 'hunt') {
      // Tehdit bitti: bölgesine geri dön, peşinden gitme.
      animal.state = 'wander';
      animal.targetX = animal.homeX;
      animal.targetY = animal.homeY;
      animal.nextStateAt = now + 700;
    }
    if (!hunting && now >= animal.nextStateAt) this.pickNextState(animal, now);

    // Bekleyen saldırıyı vuruş anında çöz.
    if (animal.pendingAttack && now >= animal.pendingAttack.deliverAt) {
      this.resolveAttack(animal, playersArr, now);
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
    for (const other of this.animals.values()) {
      if (other === animal || other.name !== animal.name || other.state === 'dead') continue;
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

    let dirX = animal.targetX - animal.x;
    let dirY = animal.targetY - animal.y;
    const toTarget = Math.hypot(dirX, dirY);
    if (toTarget > 8) {
      dirX /= toTarget;
      dirY /= toTarget;
    } else {
      dirX = 0;
      dirY = 0;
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
    const steer = Math.hypot(dirX, dirY);
    if (steer > 0.001) {
      dirX /= steer;
      dirY /= steer;
    }

    // Hız: panik/kovalama koşar, otlanırken durur, içerken yavaşlar.
    const panicking = now < animal.panicUntil;
    let speedFactor = panicking || hunting ? Number(flee.speedFactor) || 2.2 : 1;
    let moving = true;
    if (animal.state === 'graze') {
      speedFactor = 0;
      moving = false;
    } else if (animal.state === 'drink' && now < animal.nextStateAt) {
      speedFactor = 0.5;
    }
    if (now < animal.attackUntil) speedFactor = 0;

    // Engelden kaçınma ve takılma kurtarma: yön engel/su yüzünden kapalıysa
    // açı kademeli açılır; yine ilerleyemezse açık bir yana kırılıp dener.
    if (speedFactor > 0) {
      if (animal.detourUntil && now < animal.detourUntil) {
        dirX = Math.cos(animal.detourAngle || 0);
        dirY = Math.sin(animal.detourAngle || 0);
      }
      const steered = this.avoidObstacles(animal, dirX, dirY, steeringCfg);
      if (steered) {
        dirX = steered.x;
        dirY = steered.y;
      } else {
        const detour = CreatureRules.chooseDetour(
          animal.x,
          animal.y,
          dirX,
          dirY,
          animal.avoidSide || (animal.seed < 0.5 ? 1 : -1),
          steeringCfg,
          (x, y) => this.blocksMove(x, y)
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
    animal.vx = dirX * animal.speed * speedFactor;
    animal.vy = dirY * animal.speed * speedFactor;
    animal.x += animal.vx * dt;
    animal.y += animal.vy * dt;
    this.worldCollision.resolveEntity(animal, prevX, prevY);

    // Takılma tespiti: gitmek isteyip yerinde sayıyorsa yan yön seç.
    const intended = Math.hypot(animal.vx, animal.vy) * dt;
    const moved = Math.hypot(animal.x - prevX, animal.y - prevY);
    if (intended > 0.4 && moved < intended * 0.35) {
      animal.stuckMs = (animal.stuckMs || 0) + dt * 1000;
      const unstuckMs = Math.max(120, Number(steeringCfg.unstuckMs) || 420);
      if (animal.stuckMs >= unstuckMs) {
        animal.stuckMs = 0;
        animal.avoidSide = -(animal.avoidSide || (animal.seed < 0.5 ? 1 : -1));
        const detour = CreatureRules.chooseDetour(
          animal.x,
          animal.y,
          dirX,
          dirY,
          animal.avoidSide,
          steeringCfg,
          (x, y) => this.blocksMove(x, y)
        );
        animal.detourAngle = detour
          ? detour.angle
          : Math.atan2(dirY, dirX) + animal.avoidSide * (Math.PI / 2);
        animal.detourUntil = now + (Number(steeringCfg.detourMs) || 750);
        if (!hunting && !panicking) {
          this.assignWander(animal, behavior);
          animal.state = 'wander';
          animal.nextStateAt = now + 1200;
        }
      }
    } else {
      animal.stuckMs = Math.max(0, (animal.stuckMs || 0) - dt * 1200);
    }

    if (Math.abs(animal.vx) > 3) animal.facingLeft = animal.vx < 0;
    else if (hunting && nearest) animal.facingLeft = nearest.x < animal.x;
    else if (panicking && nearest) animal.facingLeft = nearest.x > animal.x;

    // Hedefe varınca durum makinesi yeniden seçsin.
    if (moving && toTarget > 8) {
      const remaining = Math.hypot(animal.targetX - animal.x, animal.targetY - animal.y);
      if (remaining < 14) animal.nextStateAt = Math.min(animal.nextStateAt, now + 400);
    }

    // Animasyon durumu (istemci aynı anahtarı oynatır).
    if (now < animal.attackUntil) animal.anim = 'attack';
    else if (now < animal.hurtUntil) animal.anim = 'hurt';
    else if (Math.hypot(animal.vx, animal.vy) > 6) {
      animal.anim = panicking || hunting ? 'run' : 'walk';
    } else {
      animal.anim = 'idle';
    }
  }

  startAttack(animal, now) {
    const def = GameData.animalDef(animal.name) || {};
    const attack = def.attack || {};
    animal.attackUntil = now + (Number(attack.animationDurationMs) || 480);
    animal.nextAttackAt = now + (Number(attack.cooldownMs) || 1800);
    animal.pendingAttack = {
      deliverAt: now + (Number(attack.hitDelayMs) || 200),
      damage: Math.max(1, Math.round(Number((def.stats || {}).damage) || 10))
    };
    animal.anim = 'attack';
  }

  resolveAttack(animal, playersArr, now) {
    const attack = (GameData.animalDef(animal.name) || {}).attack || {};
    const hitRange = Number(attack.hitRange) || 66;
    const pending = animal.pendingAttack;
    animal.pendingAttack = null;
    if (!pending || typeof this.onAttackPlayer !== 'function') return;
    for (const player of playersArr) {
      if (player.health !== undefined && player.health <= 0) continue;
      if (Math.hypot(animal.x - player.x, animal.y - player.y) > hitRange) continue;
      this.onAttackPlayer(player, pending.damage, now, animal);
      return;
    }
  }

  // --- Hasar ve av ---------------------------------------------------------
  // İstemciden gelen vuruş: mesafe/bekleme süresi/hasar sunucuda doğrulanır.
  handlePlayerAttack(players, socketId, data, now = Date.now()) {
    if (!players || !data) return null;
    const player = players.get ? players.get(socketId) : null;
    if (!player || (player.health !== undefined && player.health <= 0)) return null;
    const animal = this.animals.get(data.targetId || data.id);
    if (!animal || animal.state === 'dead') return null;

    const combat = GameData.combatDefs() || {};
    const playerAttack = (combat.player && combat.player.attack) || {};
    const energyCfg = (combat.player && combat.player.energy) || {};
    const heldDef = player.heldItem ? GameData.def(player.heldItem) : null;
    const usableWeapon = heldDef && !player.heldBroken ? heldDef : null;
    const profile = Rules.meleeAttackProfile(playerAttack, usableWeapon, energyCfg);
    // Avlarda sunucu tarafında ek +40px hoşgörü payı korunur.
    if (Math.hypot(animal.x - player.x, animal.y - player.y) > profile.range + 40) return null;
    const cooldown = profile.cooldownMs;
    const readyAt = this.attackCooldown.get(socketId) || 0;
    if (now < readyAt) return null;
    this.attackCooldown.set(socketId, now + cooldown);
    return this.applyDamage(animal, Rules.applyDamageBoost(profile.damage, player, now), socketId, now);
  }

  applyDamage(animal, damage, socketId, now) {
    const def = GameData.animalDef(animal.name) || {};
    animal.health = Math.max(0, animal.health - clamp(Number(damage) || 0, 0, 400));
    animal.hurtUntil = now + 260;
    if (def.temperament !== 'aggressive') {
      animal.panicUntil = now + Math.max(1600, Number((def.flee || {}).panicMs) || 2600);
    } else {
      animal.angryUntil = now + 5000;
    }
    const result = {
      targetId: animal.id,
      name: animal.name || null,
      kind: 'animal',
      damage: Math.round(damage),
      health: Math.round(animal.health),
      killed: animal.health <= 0
    };
    if (animal.health <= 0) {
      animal.state = 'dead';
      animal.anim = 'death';
      animal.vx = 0;
      animal.vy = 0;
      animal.deadUntil = now + 2200;
      if (typeof this.onKill === 'function') {
        try {
          this.onKill(animal, socketId);
        } catch (error) {
          /* ödül hatası oyunu durdurmasin */
        }
      }
    }
    return result;
  }

  // --- Yayın ---------------------------------------------------------------
  serialize(animal) {
    return {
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
      dead: animal.state === 'dead'
    };
  }

  emitState(io, now) {
    if (!io || typeof io.emit !== 'function') return;
    if (now - this.lastStateAt < (Number(this.config().tickRateMs) || 60)) return;
    this.lastStateAt = now;
    io.emit('animalsState', {
      t: Date.now(),
      animals: this.snapshot()
    });
  }

  snapshot() {
    return Array.from(this.animals.values()).map((animal) => this.serialize(animal));
  }

  clear() {
    this.animals.clear();
    this.spawnAcc = 0;
    this.attackCooldown.clear();
  }
}

module.exports = { AnimalSystem };
