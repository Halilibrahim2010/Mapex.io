// Hava durumu: açık havadan yağmura yumuşak geçiş, eğik yağmur çizgileri,
// ara sıra şimşek ve prosedürel yağmur sesi. Yağmur/açık durumu sunucu
// yetkilidir (timeState.weather); istemci yalnızca görsel geçişi yumuşatır.
// Ayarlar shared/environment.json (weather)'dan gelir; ses dosyası gerektirmez.
import { NIGHT_OVERLAY_DEPTH } from '../world/DayNightCycle.js';
import { getWeatherDefs } from '../core/ObjectDefs.js';
import { getSettings } from '../core/GameSettings.js';

const RAIN_DEPTH = NIGHT_OVERLAY_DEPTH + 0.5;
const FLASH_DEPTH = NIGHT_OVERLAY_DEPTH + 0.6;

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function range(min, max) {
  const lo = num(min, 0);
  const hi = Math.max(lo, num(max, lo));
  return lo + Math.random() * (hi - lo);
}

export class WeatherSystem {
  constructor(scene) {
    this.scene = scene;
    this.enabled = false;
    this.state = 'clear';
    this.intensity = 0;
    this.targetIntensity = 0;
    this.timer = 0;
    this.thunderTimer = 0;
    this.flashAlpha = 0;
    this.graphics = null;
    this.flash = null;
    this.drops = [];
    this._sound = null;
    this._soundGain = null;
    this._rainStarted = false;
    this._pendingState = null;
    this._lastType = 'clear';
    this._drawAccum = 0;
    this._rainVisible = false;
  }

  create() {
    const cfg = getWeatherDefs() || {};
    if (cfg.enabled === false) return;
    this.enabled = true;
    const scene = this.scene;
    const w = scene.scale.width;
    const h = scene.scale.height;
    this.graphics = scene.add.graphics()
      .setScrollFactor(0)
      .setDepth(RAIN_DEPTH);
    this.flash = scene.add.rectangle(0, 0, w, h, 0xdfe9ff, 0)
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(FLASH_DEPTH);
    if (this.flash.setVisible) this.flash.setVisible(false);
    this._applyState(this._pendingState || { type: 'clear' });
    this._pendingState = null;
  }

  // Sunucudan gelen yetkili hava durumunu uygular: { type: 'clear'|'rain'|'snow' }.
  // Aynı tür tekrar gelirse görsel geçiş sıfırlanmaz.
  syncState(state) {
    if (!state || (state.type !== 'clear' && state.type !== 'rain' && state.type !== 'snow')) return;
    if (!this.enabled) {
      this._pendingState = state;
      return;
    }
    this._applyState(state);
  }

  _applyState(state) {
    const rawType = state && state.type;
    const type = rawType === 'rain' || rawType === 'snow' ? rawType : 'clear';
    const prevType = this._lastType;
    this.state = type;
    this._lastType = type;
    if (type === 'rain' || type === 'snow') {
      this.targetIntensity = 1;
      if (prevType !== type || !this.drops.length) this._prepareDrops(type);
      this._ensureSound();
      if (type === 'rain') {
        const thunder = this._thunderCfg();
        if (thunder.enabled !== false && !(this.thunderTimer > 0)) {
          this.thunderTimer = range(thunder.minMs ?? 9000, thunder.maxMs ?? 24000);
        }
      } else {
        this.thunderTimer = 0;
      }
    } else {
      this.targetIntensity = 0;
      this.thunderTimer = 0;
    }
  }

  get isRaining() {
    return this.state === 'rain';
  }

  get isSnowing() {
    return this.state === 'snow';
  }

  _cycle() {
    return (getWeatherDefs() || {}).cycle || {};
  }

  _rainCfg() {
    return (getWeatherDefs() || {}).rain || {};
  }

  _snowCfg() {
    return (getWeatherDefs() || {}).snow || {};
  }

  _thunderCfg() {
    return (getWeatherDefs() || {}).thunder || {};
  }

  _prepareDrops(type = this.state) {
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;
    this.drops = [];
    if (type === 'snow') {
      const snow = this._snowCfg();
      const count = Math.max(0, Math.min(600, Math.floor(num(snow.dropCount, 120))));
      const wind = num(snow.wind, 26);
      const speedMin = num(snow.speedMin, 70);
      const speedMax = Math.max(speedMin, num(snow.speedMax, 160));
      const radiusMin = num(snow.radiusMin, 1.2);
      const radiusMax = Math.max(radiusMin, num(snow.radiusMax, 2.8));
      for (let i = 0; i < count; i++) {
        this.drops.push({
          x: Math.random() * (w + wind * 2),
          y: Math.random() * h,
          speed: speedMin + Math.random() * (speedMax - speedMin),
          radius: radiusMin + Math.random() * (radiusMax - radiusMin),
          drift: wind * (0.6 + Math.random() * 0.8),
          phase: Math.random() * Math.PI * 2
        });
      }
      return;
    }
    const rain = this._rainCfg();
    const count = Math.max(0, Math.min(600, Math.floor(num(rain.dropCount, 150))));
    const slant = num(rain.slant, 80);
    const speedMin = num(rain.speedMin, 620);
    const speedMax = Math.max(speedMin, num(rain.speedMax, 980));
    for (let i = 0; i < count; i++) {
      this.drops.push({
        x: Math.random() * (w + slant * 2),
        y: Math.random() * h,
        speed: speedMin + Math.random() * (speedMax - speedMin),
        length: num(rain.length, 13) * (0.75 + Math.random() * 0.5)
      });
    }
  }

  _resize(w, h) {
    if (this.flash) {
      if (this.flash.setSize) this.flash.setSize(w, h);
      if (this.flash.setDisplaySize) this.flash.setDisplaySize(w, h);
    }
    this.drops = [];
    this._drawAccum = 0;
  }

  update(deltaMs) {
    if (!this.enabled) return;
    const dt = Math.max(0, Math.min(1000, Number(deltaMs) || 0));
    if (dt <= 0) return;
    const scene = this.scene;
    if (scene.scale && (scene.scale.width !== this._lastW || scene.scale.height !== this._lastH)) {
      this._lastW = scene.scale.width;
      this._lastH = scene.scale.height;
      this._resize(this._lastW, this._lastH);
      if (this.state === 'rain' || this.state === 'snow') this._prepareDrops(this.state);
    }

    // Durum geçişleri yalnızca sunucudan gelen timeState.weather ile olur;
    // burada yalnızca yoğunluk görsel olarak hedeflenene yaklaşır.
    this._applyPendingIfNeeded();
    const cycle = this._cycle();
    const transition = Math.max(1, num(cycle.transitionMs, 3500));
    const step = dt / transition;
    if (this.intensity < this.targetIntensity) {
      this.intensity = Math.min(this.targetIntensity, this.intensity + step);
    } else if (this.intensity > this.targetIntensity) {
      this.intensity = Math.max(this.targetIntensity, this.intensity - step);
    }

    this._updateThunder(dt);
    this._updateSound();
    this._draw(dt);
  }

  _applyPendingIfNeeded() {
    if (this._pendingState) {
      const state = this._pendingState;
      this._pendingState = null;
      this._applyState(state);
    }
  }

  _updateThunder(dt) {
    const thunder = this._thunderCfg();
    if (thunder.enabled === false) return;
    if (this.state === 'rain' && this.intensity > 0.6) {
      this.thunderTimer -= dt;
      if (this.thunderTimer <= 0) {
        this.thunderTimer = range(thunder.minMs ?? 9000, thunder.maxMs ?? 24000);
        this.flashAlpha = num(thunder.flashAlpha, 0.34);
        this._playThunder();
      }
    }
    if (this.flashAlpha > 0) {
      const flashMs = Math.max(20, num(thunder.flashMs, 90));
      this.flashAlpha = Math.max(0, this.flashAlpha - (dt / flashMs) * this.flashAlpha);
      if (this.flash) {
        if (this.flashAlpha > 0.01) {
          if (this.flash.setAlpha) this.flash.setAlpha(this.flashAlpha);
          if (this.flash.setVisible) this.flash.setVisible(true);
        } else {
          this.flashAlpha = 0;
          if (this.flash.setVisible) this.flash.setVisible(false);
        }
      }
    }
  }

  _draw(dt) {
    const g = this.graphics;
    if (!g) return;
    if (this.intensity <= 0.01 || !this.drops.length) {
      // Phaser Graphics komut tamponu zaten bosssa clear cagirma; stub'larda
      // (commandBuffer yok) eski davranis birebir korunur.
      const alreadyEmpty = Array.isArray(g.commandBuffer) && g.commandBuffer.length === 0;
      if (!alreadyEmpty && g.clear) g.clear();
      this._rainVisible = false;
      this._drawAccum = 0;
      return;
    }
    // Yağmur çizgilerini ~30 fps'te bir yenile: 60/180 fps'te aynı görünen
    // çizgileri her karede yeniden kaydetmeye gerek yok.
    this._drawAccum += dt;
    if (this._drawAccum < 33) return;
    const stepDt = Math.min(100, this._drawAccum);
    this._drawAccum = 0;
    if (g.clear) g.clear();
    this._rainVisible = true;
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;
    const seconds = stepDt / 1000;
    if (this.state === 'snow') {
      const snow = this._snowCfg();
      const wind = num(snow.wind, 26);
      const color = num(snow.color, 0xf0f6ff);
      const alpha = Math.max(0, Math.min(1, num(snow.alpha, 0.78))) * this.intensity;
      if (g.fillStyle) g.fillStyle(color, alpha);
      for (const flake of this.drops) {
        flake.phase += seconds * 2.2;
        flake.y += flake.speed * seconds;
        flake.x += (flake.drift + Math.sin(flake.phase) * 18) * seconds;
        if (flake.y > h + flake.radius) {
          flake.y = -flake.radius;
          flake.x = Math.random() * (w + wind * 2);
        }
        if (flake.x > w + wind) flake.x = -wind;
        else if (flake.x < -wind) flake.x = w + wind;
        if (g.fillCircle) g.fillCircle(flake.x, flake.y, flake.radius);
      }
      return;
    }
    const rain = this._rainCfg();
    const slant = num(rain.slant, 80);
    const color = num(rain.color, 0xbfd8ff);
    const alpha = Math.max(0, Math.min(1, num(rain.alpha, 0.42))) * this.intensity;
    if (g.lineStyle) g.lineStyle(1.5, color, alpha);
    for (const drop of this.drops) {
      drop.y += drop.speed * seconds;
      drop.x -= slant * seconds;
      if (drop.y > h + drop.length) {
        drop.y = -drop.length;
        drop.x = Math.random() * (w + slant * 2);
      }
      if (drop.x < -slant) drop.x = w + slant;
      if (g.lineBetween) {
        g.lineBetween(drop.x, drop.y, drop.x - slant * 0.18, drop.y + drop.length);
      }
    }
  }

  // --- Prosedürel yağmur / şimşek sesi ------------------------------------
  _ctx() {
    const sfx = this.scene.sfx;
    if (!sfx) return null;
    const ctx = typeof sfx._ctx === 'function' ? sfx._ctx() : sfx.ctx;
    return ctx || null;
  }

  _ensureSound() {
    const ctx = this._ctx();
    if (!ctx || this._rainStarted) return;
    if (ctx.state && ctx.state !== 'running') return;
    if (typeof ctx.createBufferSource !== 'function') return;
    const sfx = this.scene.sfx;
    const output = typeof sfx._output === 'function' ? sfx._output() : null;
    if (!output || !sfx._noiseBuffer) return;
    const sound = (getWeatherDefs() || {}).sound || {};
    const src = ctx.createBufferSource();
    src.buffer = sfx._noiseBuffer(ctx, 2.0);
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = num(sound.lowpassHz, 1500);
    filter.Q.value = 0.4;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(output);
    src.start();
    this._sound = src;
    this._soundGain = gain;
    this._rainStarted = true;
  }

  _updateSound() {
    if (!this._rainStarted) return;
    const sound = (getWeatherDefs() || {}).sound || {};
    const gainValue = this.intensity * num(sound.gain, 0.14) * getSettings().ambienceVolume;
    if (this._soundGain && this._soundGain.gain) {
      this._soundGain.gain.value = gainValue;
    }
  }

  _playThunder() {
    const ctx = this._ctx();
    if (!ctx || typeof ctx.createOscillator !== 'function') return;
    if (ctx.state && ctx.state !== 'running') return;
    const sfx = this.scene.sfx;
    const output = sfx && typeof sfx._output === 'function' ? sfx._output() : null;
    if (!output) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(70, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.9);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(260, t);
    filter.frequency.exponentialRampToValueAtTime(70, t + 1.0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.35, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.1);
    osc.connect(filter).connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 1.15);
    if (sfx._noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = sfx._noiseBuffer(ctx, 0.4);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.22, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      src.connect(ng).connect(output);
      src.start(t);
    }
  }

  destroy() {
    if (this.graphics) this.graphics.destroy();
    if (this.flash) this.flash.destroy();
    this.graphics = null;
    this.flash = null;
    if (this._sound) {
      try { this._sound.stop(); } catch (error) { /* yoksay */ }
      this._sound = null;
    }
    this._soundGain = null;
    this._rainStarted = false;
  }
}
