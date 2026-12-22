// İstemci ve sunucunun paylaştığı zaman / kanlı ay / hava durumu kuralları.
// Kanlı ay sunucu saatinden türetilir (her 5. gece); hava durumu zaman
// çizelgesi sunucu saatinin geçen süresine göre deterministik ilerler.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MapexTimeRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_DAY_LENGTH_MS = 15 * 60 * 1000;
  const BLOOD_MOON_EVERY_DAYS = 5;
  const BLOOD_MOON_NIGHT_START_HOUR = 19;
  const BLOOD_MOON_NIGHT_END_HOUR = 5;

  function safeDayLength(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAY_LENGTH_MS;
  }

  // Mutlak sunucu zamanından gün/saat/gece/kanlı ay bilgisi üretir.
  // Günler 1'den başlar; gece 19:00-05:00 arasıdır. Kanlı ay her 5. günün
  // gecesinde (5, 10, 15, ...) etkindir.
  function dayInfoAt(absoluteMs, dayLengthMs) {
    const dayLength = safeDayLength(dayLengthMs);
    const absolute = Math.max(0, Number(absoluteMs) || 0);
    const dayNumber = Math.floor(absolute / dayLength) + 1;
    const inDayMs = absolute % dayLength;
    const hour = (inDayMs / dayLength) * 24;
    const night = hour >= BLOOD_MOON_NIGHT_START_HOUR || hour < BLOOD_MOON_NIGHT_END_HOUR;
    const bloodMoon = night && dayNumber % BLOOD_MOON_EVERY_DAYS === 0;
    return { dayNumber, inDayMs, hour, night, bloodMoon };
  }

  function isBloodMoonAt(absoluteMs, dayLengthMs) {
    return dayInfoAt(absoluteMs, dayLengthMs).bloodMoon;
  }

  // Kanlı ay gecesi ilerledikçe artan baskı (0..1). Gece 19:00'da başlar,
  // 05:00'te biter; gece dışında veya kanlı ay olmayan günlerde 0 döner.
  function bloodMoonPressure(absoluteMs, dayLengthMs) {
    const info = dayInfoAt(absoluteMs, dayLengthMs);
    if (!info.bloodMoon) return 0;
    const elapsedHours = info.hour >= BLOOD_MOON_NIGHT_START_HOUR
      ? info.hour - BLOOD_MOON_NIGHT_START_HOUR
      : (24 - BLOOD_MOON_NIGHT_START_HOUR) + info.hour;
    const span = (24 - BLOOD_MOON_NIGHT_START_HOUR) + BLOOD_MOON_NIGHT_END_HOUR;
    return Math.max(0, Math.min(1, elapsedHours / Math.max(0.001, span)));
  }

  function hash01(index, salt, seed) {
    let h = (Math.imul(index | 0, 374761393) + Math.imul(salt | 0, 668265263)
      + Math.imul(seed | 0, 2246822519)) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // Sunucu yetkili hava durumu çizelgesi: clear yağmura döner, yağmur biter,
  // her geçişte deterministik hash ile karar verilir. Sunucu ve yerel sunucu
  // aynı sınıfı kullanır; istemci yalnızca gelen durumu uygular.
  function WeatherTimeline(cycleConfig, options = {}) {
    this.cycle = cycleConfig || {};
    this.seed = Number.isFinite(Number(options.seed)) ? Number(options.seed) : 0x51ed270b;
    this.current = null;
  }

  WeatherTimeline.prototype._duration = function (type, index) {
    const cycle = this.cycle;
    const isRain = type === 'rain';
    const isSnow = type === 'snow';
    const lo = Math.max(0, num(
      isRain ? cycle.minRainMs : (isSnow ? cycle.minSnowMs : cycle.minClearMs),
      isRain ? 18000 : (isSnow ? 22000 : 45000)
    ));
    const hi = Math.max(lo, num(
      isRain ? cycle.maxRainMs : (isSnow ? cycle.maxSnowMs : cycle.maxClearMs),
      isRain ? 42000 : (isSnow ? 50000 : 120000)
    ));
    const salt = isRain ? 41 : (isSnow ? 67 : 17);
    const roll = hash01(index, salt, this.seed);
    return Math.round(lo + roll * (hi - lo));
  };

  WeatherTimeline.prototype._nextType = function (prev, nextIndex) {
    if (!prev || prev.type !== 'clear') return 'clear';
    const roll = hash01(nextIndex, 97, this.seed);
    const chanceRain = num(this.cycle.chanceRain, 0.45);
    if (roll < chanceRain) return 'rain';
    const chanceSnow = num(this.cycle.chanceSnow, 0.18);
    if (roll < chanceRain + chanceSnow) return 'snow';
    return 'clear';
  };

  WeatherTimeline.prototype.stateAt = function (elapsedMs) {
    const now = Math.max(0, Number(elapsedMs) || 0);
    if (!this.current) {
      this.current = {
        type: 'clear',
        since: 0,
        until: this._duration('clear', 0),
        index: 0
      };
    }
    let guard = 0;
    while (now >= this.current.until && guard++ < 10000) {
      const prev = this.current;
      const nextIndex = prev.index + 1;
      const type = this._nextType(prev, nextIndex);
      const since = prev.until;
      const until = since + this._duration(type, nextIndex);
      this.current = { type, since, until, index: nextIndex };
    }
    return {
      type: this.current.type,
      since: this.current.since,
      until: this.current.until
    };
  };

  return {
    DEFAULT_DAY_LENGTH_MS,
    BLOOD_MOON_EVERY_DAYS,
    dayInfoAt,
    isBloodMoonAt,
    bloodMoonPressure,
    WeatherTimeline
  };
});
