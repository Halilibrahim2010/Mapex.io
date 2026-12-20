// İstemci ve sunucunun paylaştığı okçuluk (yay & ok) kuralları.
// Tüm sayısal değerler shared/world.json içindeki silah (weapon) ve mühimmat
// (ammo) tanımlarından okunur; burada yalnızca saf hesaplama kuralları yaşar.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MapexArcheryRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function lerp(a, b, t) {
    return a + (b - a) * clamp(t, 0, 1);
  }

  function isRangedWeapon(def) {
    return Boolean(def && def.weapon && def.weapon.type === 'ranged');
  }

  // Çekme süresinden 0..1 arası germe oranı (charge) hesaplar.
  function chargeFromDrawMs(drawMs, weaponCfg) {
    const cfg = (weaponCfg && weaponCfg.weapon) ? weaponCfg.weapon : (weaponCfg || {});
    const drawTimeMs = Math.max(100, Number(cfg.drawTimeMs) || 750);
    return clamp((Number(drawMs) || 0) / drawTimeMs, 0, 1);
  }

  // Germe durumuna göre yayın göstereceği sprite anahtarı (world.json -> weapon.drawTextures).
  // [0]: dinlenme, [1..n-1]: kademeli germe kareleri.
  function drawStageTexture(def, charge, drawing) {
    if (!def) return null;
    const base = (def.textures && def.textures[0])
      || (def.sprite && def.sprite.textures && def.sprite.textures[0])
      || null;
    const weapon = def.weapon || {};
    const stages = Array.isArray(weapon.drawTextures) ? weapon.drawTextures : [];
    if (!stages.length) return base;
    if (!drawing) return stages[0] || base;
    if (stages.length === 1) return stages[0];
    const ratio = clamp(charge, 0, 1);
    // Germe başladığında hemen 1. germe karesine geçer (ok takılı görünür),
    // charge arttıkça son germe karesine ilerler.
    const drawFrames = stages.length - 1;
    const step = Math.min(drawFrames, 1 + Math.floor(ratio * drawFrames * 0.999));
    return stages[step] || base;
  }

  // Scroll ile ayarlanabilen ateş uzunluğu sınırları (world.json -> weapon.projectile).
  function bowRangeBounds(weaponDef) {
    const proj = (weaponDef && weaponDef.weapon && weaponDef.weapon.projectile) || {};
    const max = Math.max(80, Number(proj.rangeMax) || 580);
    const min = clamp(Number(proj.scrollRangeMin) || 120, 60, max);
    const defaultRange = clamp(
      Number.isFinite(Number(proj.scrollRangeDefault)) ? Number(proj.scrollRangeDefault) : Math.min(220, max),
      min,
      max
    );
    const step = Math.max(10, Number(proj.scrollRangeStep) || 45);
    return { min, defaultRange, max, step };
  }

  // Okun uçuş parametreleri: germe oranı hızı, menzili ve taban hasarı belirler.
  // İsteğe bağlı rangeLimit (scroll ile seçilen ateş uzunluğu) menzili [scrollRangeMin, rangeMax] aralığında sınırlar.
  function arrowFlightParams(weaponDef, ammoDef, rawCharge, rangeLimit = null) {
    const weapon = (weaponDef && weaponDef.weapon) || {};
    const proj = weapon.projectile || {};
    const ammo = (ammoDef && ammoDef.ammo) || {};
    const charge = clamp(rawCharge, 0, 1);

    const speedMin = Math.max(60, Number(proj.speedMin) || 340);
    const speedMax = Math.max(speedMin, Number(proj.speedMax) || 700);
    const speedMult = Number(ammo.speedMultiplier) > 0 ? Number(ammo.speedMultiplier) : 1;
    const speed = lerp(speedMin, speedMax, charge) * speedMult;

    const bounds = bowRangeBounds(weaponDef);
    const rangeMin = Math.max(60, Number(proj.rangeMin) || 180);
    const rangeMax = bounds.max;
    const hasLimit = rangeLimit !== null && rangeLimit !== undefined && Number.isFinite(Number(rangeLimit)) && Number(rangeLimit) > 0;
    const cappedMax = hasLimit ? clamp(Number(rangeLimit), bounds.min, rangeMax) : rangeMax;
    const effectiveMin = Math.min(rangeMin, cappedMax * 0.65);
    const maxRange = lerp(effectiveMin, cappedMax, charge);

    const baseMin = Math.max(1, Number(proj.baseDamageMin) || 16);
    const baseMax = Math.max(baseMin, Number(proj.baseDamageMax) || 42);
    const ammoBonus = Number(ammo.damageBonus) || 0;
    const baseDamage = lerp(baseMin, baseMax, charge) + ammoBonus;

    const lifespanMs = Math.max(200, Math.round((maxRange / Math.max(1, speed)) * 1000) + 80);
    const texture = ammo.projectileTexture
      || proj.texture
      || (ammoDef && ((ammoDef.textures && ammoDef.textures[0]) || (ammoDef.sprite && ammoDef.sprite.textures && ammoDef.sprite.textures[0])))
      || 'assets/weapons/105.png';
    const scale = Number(ammo.projectileScale) > 0
      ? Number(ammo.projectileScale)
      : (Number(proj.scale) > 0 ? Number(proj.scale) : 2.2);

    return {
      charge,
      speed,
      maxRange,
      lifespanMs,
      baseDamage,
      radius: Math.max(4, Number(proj.radius) || 10),
      hitRadius: Math.max(8, Number(proj.hitRadius) || 20),
      originOffset: Math.max(0, Number(proj.originOffset) || 28),
      texture,
      scale,
      distanceDamage: proj.distanceDamage || null
    };
  }

  // Mesafeye bağlı hasar çarpanı:
  //   0 .. minDistance       → nearMultiplier (yakın mesafede zayıf)
  //   minDistance .. optimal → nearMultiplier'dan optimalMultiplier'a yükselir
  //   optimal .. maxDistance → optimalMultiplier'dan farMultiplier'a süzülür
  //   > maxDistance          → farMultiplier
  function distanceMultiplierAt(distancePx, distanceConfig) {
    const cfg = distanceConfig || {};
    const dist = Math.max(0, Number(distancePx) || 0);
    const minDist = Math.max(0, Number.isFinite(Number(cfg.minDistance)) ? Number(cfg.minDistance) : 60);
    const optDist = Math.max(minDist + 1, Number.isFinite(Number(cfg.optimalDistance)) ? Number(cfg.optimalDistance) : 320);
    const maxDist = Math.max(optDist + 1, Number.isFinite(Number(cfg.maxDistance)) ? Number(cfg.maxDistance) : 580);
    const nearMult = Number.isFinite(Number(cfg.nearMultiplier)) ? Math.max(0.1, Number(cfg.nearMultiplier)) : 0.65;
    const optMult = Number.isFinite(Number(cfg.optimalMultiplier)) ? Math.max(0.1, Number(cfg.optimalMultiplier)) : 1.35;
    const farMult = Number.isFinite(Number(cfg.farMultiplier)) ? Math.max(0.1, Number(cfg.farMultiplier)) : 0.85;

    if (dist <= minDist) return nearMult;
    if (dist <= optDist) {
      const t = (dist - minDist) / (optDist - minDist);
      return lerp(nearMult, optMult, t);
    }
    if (dist <= maxDist) {
      const t = (dist - optDist) / (maxDist - optDist);
      return lerp(optMult, farMult, t);
    }
    return farMult;
  }

  // Kat edilen mesafeye göre nihai ok hasarı (en az 1).
  function arrowDamageAtDistance(baseDamage, distancePx, distanceConfig) {
    const base = Math.max(1, Number(baseDamage) || 1);
    const mult = distanceMultiplierAt(distancePx, distanceConfig);
    return Math.max(1, Math.round(base * mult));
  }

  return {
    isRangedWeapon,
    chargeFromDrawMs,
    drawStageTexture,
    bowRangeBounds,
    arrowFlightParams,
    distanceMultiplierAt,
    arrowDamageAtDistance
  };
});
