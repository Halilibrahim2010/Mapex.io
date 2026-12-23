// İstemci ve sunucunun paylaştığı yaratık kuralları: zaman pencereleri,
// "felsefe" (saldırı stili) tanımları ve hasar çarpanları. Tüm sayısal
// değerler shared/creatures.json -> enemies.*.spawn / philosophy alanından
// okunur; burada yalnızca saf hesaplama kuralları yaşar.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MapexEnemyRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_PHILOSOPHY = { id: 'brawler', label: 'Kaba Kuvvet' };

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  // "05:30" -> 330. Geçersiz/eksik değer null döner (sessizce 00:00'a
  // düşüp gece yarısı penceresi uydurmaz).
  function parseClockMinutes(value) {
    if (typeof value !== 'string' || !value.includes(':')) return null;
    const parts = value.split(':');
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return ((((h % 24) + 24) % 24) * 60) + Math.max(0, Math.min(59, Math.floor(m)));
  }

  // Zaman penceresi aktif mi?
  //  - Harabe bekçileri saate bağlı değildir, her zaman etkindir.
  //  - Kanlı ay tüm doğal yaratıkları uyandırır.
  //  - Başlangıç == bitiş "pencere yok" demektir (eskiden tüm gün aktif
  //    sayılıyordu ve gece yarısı yaratıkları gündüz de doğuyordu).
  //  - Başlangıç > bitiş gece yarısını aşan aralıktır (18:30 -> 04:00).
  function isWindowActive(spawn, minutes, options) {
    if (!spawn) return false;
    if (spawn.ruinGuardian) return true;
    if (options && options.bloodMoon) return true;
    const current = Number(minutes);
    if (!Number.isFinite(current)) return false;
    const start = parseClockMinutes(spawn.startTime);
    const end = parseClockMinutes(spawn.endTime);
    if (start === null || end === null || start === end) return false;
    if (start < end) return current >= start && current < end;
    return current >= start || current < end;
  }

  function windowText(spawn) {
    if (!spawn) return 'kapalı';
    if (spawn.ruinGuardian) return 'yuva';
    const start = parseClockMinutes(spawn.startTime);
    const end = parseClockMinutes(spawn.endTime);
    if (start === null || end === null || start === end) return 'kapalı';
    return `${spawn.startTime}-${spawn.endTime}`;
  }

  // Yaratığın felsefesi: JSON'daki philosophy nesnesi (yoksa config'ten
  // türetilen makul bir varsayılan).
  function philosophyOf(config) {
    const raw = config && config.philosophy;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return { ...DEFAULT_PHILOSOPHY, ...raw };
    }
    if (typeof raw === 'string' && raw) return { ...DEFAULT_PHILOSOPHY, id: raw };
    const spawn = (config && config.spawn) || {};
    const attack = (config && config.attack) || {};
    if (spawn.ruinGuardian) return { ...DEFAULT_PHILOSOPHY, id: 'ruinGuardian' };
    if (spawn.biomes && spawn.biomes.length) return { ...DEFAULT_PHILOSOPHY, id: 'sandMirage' };
    if (attack.type === 'ranged') return { ...DEFAULT_PHILOSOPHY, id: 'emberArtillery' };
    if (spawn.group && spawn.group.enabled) return { ...DEFAULT_PHILOSOPHY, id: 'dawnPack' };
    return { ...DEFAULT_PHILOSOPHY, id: 'nightStalker' };
  }

  // Arka arkaya saldırı (backstab): hedefin baktığı yönün tersinden vuruş.
  // Hedefin "facingLeft" bilgisi istemci tarafından gönderilen görsel bir
  // alandır; burada yalnızca PvE yaratık hasarı için kullanılır.
  function isBehindTarget(enemy, target) {
    if (!enemy || !target) return false;
    const dx = Number(enemy.x) - Number(target.x);
    if (!Number.isFinite(dx)) return false;
    if (target.facingLeft === true) return dx > 8;
    if (target.facingLeft === false) return dx < -8;
    return false;
  }

  // Melee hasar çarpanı: felsefeye göre (sürü, gece avcısı, yuva bekçisi).
  function meleeDamageMultiplier(config, enemy, context) {
    const philosophy = philosophyOf(config);
    const ctx = context || {};
    let mult = 1;
    if (philosophy.id === 'dawnPack') {
      const pack = Number(ctx.packCount) || 1;
      if (pack >= 2) mult *= Math.max(1, Number(philosophy.packDamageMult) || 1);
    } else if (philosophy.id === 'nightStalker') {
      if (isBehindTarget(enemy, ctx.target)) {
        mult *= Math.max(1, Number(philosophy.backstabMult) || 1);
      }
    } else if (philosophy.id === 'ruinGuardian') {
      if (ctx.withinHome) mult *= Math.max(1, Number(philosophy.homeDamageMult) || 1);
    }
    return mult;
  }

  // Yakındaki aynı tür sürü üyesi sayısı (kendisi dahil).
  function packCountOf(enemies, enemy, configInput) {
    if (!enemies || !enemy) return 1;
    const config = configInput || enemy.config || enemy.def || null;
    const philosophy = philosophyOf(config);
    const radius = Math.max(40, Number(philosophy.packRadius) || 180);
    let count = 0;
    const list = enemies.values ? Array.from(enemies.values()) : (Array.isArray(enemies) ? enemies : []);
    for (const other of list) {
      if (!other || other.id === enemy.id) continue;
      if (other.name !== enemy.name) continue;
      if (Math.hypot((Number(other.x) || 0) - (Number(enemy.x) || 0),
        (Number(other.y) || 0) - (Number(enemy.y) || 0)) <= radius) count++;
    }
    return count + 1;
  }

  return {
    DEFAULT_PHILOSOPHY,
    parseClockMinutes,
    isWindowActive,
    windowText,
    philosophyOf,
    isBehindTarget,
    meleeDamageMultiplier,
    packCountOf,
    clamp
  };
});
