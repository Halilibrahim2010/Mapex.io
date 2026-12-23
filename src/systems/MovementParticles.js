// Oyuncu hareket tozu: yürürken çok az ve küçük, koşarken belirgin biçimde
// daha fazla parçacık üretir. Tüm değerler shared/creatures.json (combat) içinden gelir.
import { getParticleSettings } from "../core/ObjectDefs.js";

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function randRange(min, max) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  if (max <= min) return min;
  return min + Math.random() * (max - min);
}

export class MovementParticles {
  constructor(scene, player) {
    this.scene = scene;
    this.player = player;
    this.config = getParticleSettings();
    this.graphics = null;
    if (scene && scene.add && typeof scene.add.graphics === "function") {
      this.graphics = scene.add.graphics();
      if (this.graphics && this.graphics.setDepth) this.graphics.setDepth(7);
    }
    this.particles = [];
    this._emitTimer = 0;
    this._mode = null;
    this._drawn = false;
  }

  reset() {
    this.particles.length = 0;
    this._emitTimer = 0;
    this._mode = null;
    this._drawn = false;
    if (this.graphics && this.graphics.clear) this.graphics.clear();
  }

  update(deltaMs, moving, sprinting) {
    const dt = clamp(Number(deltaMs) || 16.7, 0, 100);
    if (!this.graphics) return;
    if (this.config.enabled !== false) {
      const mode = sprinting ? "sprint" : (moving ? "walk" : null);
      if (mode !== this._mode) {
        this._mode = mode;
        this._emitTimer = 0;
      }
      const modeConfig = mode ? this.config[mode] : null;
      if (modeConfig && modeConfig.enabled && modeConfig.count > 0) {
        this._emitTimer -= dt;
        while (this._emitTimer <= 0) {
          this._spawn(modeConfig, sprinting);
          this._emitTimer += modeConfig.intervalMs;
        }
      } else {
        this._emitTimer = 0;
      }
    }
    this._updateParticles(dt);
  }

  // Bulunulan biyoma özel toz rengi (ör. çölde kum tonu); tanımlı değilse
  // modun varsayılan rengi kullanılır.
  _tintForBiome(baseTint) {
    const tints = this.config && this.config.biomeTints;
    if (!tints || !Object.keys(tints).length) return baseTint;
    const terrain = this.scene && this.scene.terrain;
    const player = this.player;
    if (!terrain || typeof terrain.biomeAt !== 'function' || !player) return baseTint;
    const configured = Number(terrain.gen && terrain.gen.worldSize);
    const worldSize = configured > 0 ? configured : 512;
    const biome = terrain.biomeAt(
      Math.floor((Number(player.x) || 0) / worldSize),
      Math.floor((Number(player.y) || 0) / worldSize)
    );
    const override = biome ? Number(tints[biome]) : NaN;
    return Number.isFinite(override) && override >= 0 ? override : baseTint;
  }

  _spawn(modeConfig, sprinting) {
    const player = this.player;
    if (!player) return;
    const lifeMs = modeConfig.lifeMs;
    const direction = player.facingLeft ? 1 : -1;
    const tint = this._tintForBiome(modeConfig.tint);
    for (let i = 0; i < modeConfig.count; i++) {
      const scale = randRange(modeConfig.scaleMin, modeConfig.scaleMax);
      const speed = randRange(Math.abs(modeConfig.speedMin), Math.abs(modeConfig.speedMax));
      const sideDrift = randRange(-speed * 0.35, speed * 0.35);
      this.particles.push({
        x: player.x + randRange(-5, 5) + direction * 4,
        y: player.y + 26 + randRange(-2, 2),
        // Toz hareketin tersine savrulur; koşarken daha hızlı dağılır.
        vx: direction * speed * (sprinting ? 0.8 : 0.35) + sideDrift,
        vy: -randRange(speed * 0.15, speed * 0.45),
        life: lifeMs,
        maxLife: lifeMs,
        scale,
        alpha: modeConfig.alpha,
        tint
      });
    }
  }

  _updateParticles(dt) {
    const g = this.graphics;
    const seconds = dt / 1000;
    // Boş grafik nesnesini her karede temizlemek gereksiz GPU/komut yüküdür.
    if (!this.particles.length && !this._drawn) return;
    g.clear();
    this._drawn = false;
    if (this.player && Number.isFinite(this.player.depth)) {
      g.setDepth(this.player.depth - 1);
    }
    if (!this.particles.length) return;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * seconds;
      p.y += p.vy * seconds;
      p.vx *= Math.max(0, 1 - 3.2 * seconds);
      p.vy *= Math.max(0, 1 - 1.5 * seconds);
      const ratio = p.life / p.maxLife;
      g.fillStyle(p.tint, p.alpha * ratio);
      g.fillCircle(Math.round(p.x), Math.round(p.y), p.scale);
    }
    this._drawn = true;
  }
}
