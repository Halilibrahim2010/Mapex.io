// İstemci (offline LocalServer) ve sunucunun (AnimalSystem) paylaştığı
// yaratık zekâsı yardımcıları: engel/su yoklama, güvenli kaçış yönü, ulaşılabilir
// gezinme hedefi, su kenarı bulma ve sürü doğum aralığı. Tek dosya hem
// CommonJS hem tarayıcı ESM (globalThis.MapexCreatureRules) tarafından kullanılır.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MapexCreatureRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_AVOID_ANGLES = [25, 50, 75, 105, 140, 175];

  function number(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function avoidAngles(cfg) {
    const raw = cfg && Array.isArray(cfg.avoidAngles) ? cfg.avoidAngles : null;
    const list = raw
      ? raw.map(Number).filter((v) => Number.isFinite(v) && v > 0)
      : [];
    return list.length ? list : DEFAULT_AVOID_ANGLES.slice();
  }

  // Işın boyunca birkaç mesafede (yakın, orta, uzak + istenirse hedefe kadar)
  // engel/su var mı? Hayvanlar tek noktaya değil yola bakar.
  function rayClear(x, y, angle, cfg, isBlocked, extraDistance) {
    if (typeof isBlocked !== 'function') return true;
    const near = Math.max(8, number(cfg && cfg.probeNear, 34));
    const far = Math.max(near + 8, number(cfg && cfg.probeFar, 76));
    const distances = [near * 0.55, near, near + (far - near) * 0.5, far];
    if (Number.isFinite(extraDistance) && extraDistance > far) {
      distances.push(far + (extraDistance - far) * 0.5, extraDistance);
    }
    const cx = Math.cos(angle);
    const cy = Math.sin(angle);
    for (const d of distances) {
      if (isBlocked(x + cx * d, y + cy * d)) return false;
    }
    return true;
  }

  // Verilen yöne giden açık bir yön seçer: düz yol kapalıysa açıyı kademeli
  // açar ve türün tohumuna bağlı sabit yan tercihini korur.
  function steerDirection(x, y, dirX, dirY, cfg = {}, isBlocked, options = {}) {
    const len = Math.hypot(dirX, dirY);
    if (len < 0.001) return null;
    const nx = dirX / len;
    const ny = dirY / len;
    const baseAngle = Math.atan2(ny, nx);
    const extra = Number.isFinite(Number(options.maxDistance))
      ? Number(options.maxDistance) : undefined;
    if (rayClear(x, y, baseAngle, cfg, isBlocked, extra)) {
      return { x: nx, y: ny, angle: baseAngle, detoured: false };
    }
    const sidePref = Number.isFinite(Number(options.sidePref)) && Number(options.sidePref) !== 0
      ? Math.sign(Number(options.sidePref))
      : ((number(options.seed, 0) < 0.5) ? 1 : -1);
    for (const deg of avoidAngles(cfg)) {
      const rad = (deg * Math.PI) / 180;
      for (const side of [sidePref, -sidePref]) {
        const angle = baseAngle + rad * side;
        if (rayClear(x, y, angle, cfg, isBlocked, extra)) {
          return {
            x: Math.cos(angle),
            y: Math.sin(angle),
            angle,
            detoured: true,
            side,
            offset: deg
          };
        }
      }
    }
    return null;
  }

  // Kaçarken oyuncudan uzağa giden, önü açık bir hedef seçer. Doğrudan kaçış
  // yönü su/engelle kapalıysa yelpaze biçiminde açık yön arar; böylece hayvan
  // gölün içine ya da duvara doğru koşup köşeye sıkışmaz.
  function chooseFleeTarget(x, y, awayAngle, cfg, isBlocked, options = {}) {
    const distance = Math.max(40, number(options.distance, 260));
    const seed = number(options.seed, 0);
    const pref = Number.isFinite(Number(options.sidePref)) && Number(options.sidePref) !== 0
      ? Math.sign(Number(options.sidePref))
      : (seed < 0.5 ? 1 : -1);
    const offsets = [0].concat(avoidAngles(cfg));
    const ranges = [distance, distance * 0.65, distance * 0.4];
    for (const reach of ranges) {
      for (const deg of offsets) {
        const rad = (deg * Math.PI) / 180;
        const sides = deg === 0 ? [1] : [pref, -pref];
        for (const side of sides) {
          const angle = awayAngle + rad * side;
          if (!rayClear(x, y, angle, cfg, isBlocked, reach)) continue;
          const tx = x + Math.cos(angle) * reach;
          const ty = y + Math.sin(angle) * reach;
          if (typeof isBlocked === 'function' && isBlocked(tx, ty)) continue;
          return { x: tx, y: ty, angle, distance: reach };
        }
      }
    }
    return null;
  }

  // Ev çevresinde hem hedefi hem de hedefe giden yolu açık bir gezinme noktası
  // seçer. Bulunamazsa null döner (çağıran evine döner).
  function pickWanderTarget(animal, behavior, isBlocked, random = Math.random) {
    const radius = Math.max(40, number(behavior && behavior.wanderRadius, 160));
    const homeX = number(animal && animal.homeX, number(animal && animal.x, 0));
    const homeY = number(animal && animal.homeY, number(animal && animal.y, 0));
    const startX = number(animal && animal.x, homeX);
    const startY = number(animal && animal.y, homeY);
    for (let attempt = 0; attempt < 14; attempt++) {
      const angle = random() * Math.PI * 2;
      const dist = radius * (0.3 + random() * 0.7);
      const tx = homeX + Math.cos(angle) * dist;
      const ty = homeY + Math.sin(angle) * dist;
      if (typeof isBlocked === 'function' && isBlocked(tx, ty)) continue;
      let clear = true;
      for (const f of [0.25, 0.5, 0.75, 1]) {
        const px = startX + (tx - startX) * f;
        const py = startY + (ty - startY) * f;
        if (typeof isBlocked === 'function' && isBlocked(px, py)) {
          clear = false;
          break;
        }
      }
      if (clear) return { x: tx, y: ty };
    }
    return null;
  }

  // Su kenarına içmek için giderken yolu açık, suya en yakın kara noktasını
  // bulur; su yoksa veya ulaşılamıyorsa null.
  function findWaterEdge(x, y, seed, scanRadius, isBlocked, isWaterAt) {
    if (typeof isWaterAt !== 'function') return null;
    const radius = Math.max(40, number(scanRadius, 260));
    const steps = 8;
    const directions = 12;
    let best = null;
    let bestDist = Infinity;
    for (let dir = 0; dir < directions; dir++) {
      const angle = (dir / directions) * Math.PI * 2 + number(seed, 0) * Math.PI;
      const cx = Math.cos(angle);
      const cy = Math.sin(angle);
      let lastX = x;
      let lastY = y;
      let blocked = false;
      for (let step = 1; step <= steps; step++) {
        const distance = (radius * step) / steps;
        const px = x + cx * distance;
        const py = y + cy * distance;
        if (isWaterAt(px, py)) {
          if (blocked) break;
          if (typeof isBlocked === 'function' && isBlocked(lastX, lastY)) break;
          const d = Math.hypot(lastX - x, lastY - y);
          if (d < bestDist) {
            bestDist = d;
            best = { x: lastX, y: lastY };
          }
          break;
        }
        if (typeof isBlocked === 'function' && isBlocked(px, py)) {
          blocked = true;
          break;
        }
        lastX = px;
        lastY = py;
      }
    }
    return best;
  }

  // Sıkışınca yana kırılmak için açık bir teğet yön seçer.
  function chooseDetour(x, y, dirX, dirY, sidePref, cfg, isBlocked) {
    const len = Math.hypot(dirX, dirY);
    if (len < 0.001) return null;
    const baseAngle = Math.atan2(dirY / len, dirX / len);
    const pref = sidePref < 0 ? -1 : 1;
    for (const deg of [90, 135, 45, 180]) {
      const rad = (deg * Math.PI) / 180;
      for (const side of [pref, -pref]) {
        const angle = baseAngle + rad * side;
        if (rayClear(x, y, angle, cfg, isBlocked)) {
          return { angle, x: Math.cos(angle), y: Math.sin(angle) };
        }
      }
    }
    return null;
  }

  // Hücre başına canlı sayısı + hayvanlar arası en küçük mesafe kuralı.
  // Aynı bölgede yığılmayı önler; tür seçimi ayrı yapılır.
  function spawnAllowed(animals, x, y, cfg = {}) {
    const cellSize = Math.max(100, number(cfg.cellSize, 900));
    const maxPerCell = Math.max(1, Math.floor(number(cfg.maxPerCell, 3)));
    const minSpacing = Math.max(0, number(cfg.minSpacing, 0));
    const cellX = Math.floor(x / cellSize);
    const cellY = Math.floor(y / cellSize);
    let cellCount = 0;
    for (const other of animals) {
      if (!other || other.dead || other.state === 'dead') continue;
      const ox = number(other.x, NaN);
      const oy = number(other.y, NaN);
      if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;
      if (Math.floor(ox / cellSize) === cellX && Math.floor(oy / cellSize) === cellY) {
        cellCount++;
        if (cellCount >= maxPerCell) return false;
      }
      if (minSpacing > 0) {
        const dx = ox - x;
        const dy = oy - y;
        if (dx * dx + dy * dy < minSpacing * minSpacing) return false;
      }
    }
    return true;
  }

  return {
    DEFAULT_AVOID_ANGLES,
    avoidAngles,
    rayClear,
    steerDirection,
    chooseFleeTarget,
    pickWanderTarget,
    findWaterEdge,
    chooseDetour,
    spawnAllowed
  };
});
