// Düşük can uyarısı: ekran kenarlarında kalp atışıyla senkron nabız gibi
// kırmızı bir vinyet gösterir. Can %30'un altına indikçe yoğunluk artar.
// Saf hesaplama fonksiyonları test edilebilir; çizim Phaser Graphics ile.
import { UI_DEPTH } from './uiDepth.js';

export const LOW_HEALTH_THRESHOLD = 0.3;

// 0..1 arası tehlike düzeyi: eşik altında yükselir, ölünce 0.
export function lowHealthLevel(health, maxHealth, threshold = LOW_HEALTH_THRESHOLD) {
  const max = Number(maxHealth) > 0 ? Number(maxHealth) : 100;
  const current = Number(health);
  if (!Number.isFinite(current) || current <= 0) return 0;
  const ratio = Math.min(1, current / max);
  if (ratio >= threshold || !(threshold > 0)) return 0;
  return Math.max(0, Math.min(1, (threshold - ratio) / threshold));
}

// Nabız periyodu (ms): tehlike arttıkça kalp daha hızlı atar.
export function lowHealthPeriodMs(level) {
  const clamped = Math.max(0, Math.min(1, Number(level) || 0));
  return 1100 - 320 * clamped;
}

// Vinyetin anlık opaklığı: seviye 0 ise 0, değilse yumuşak sinüs nabzı.
export function lowHealthPulseAlpha(level, timeMs) {
  const clamped = Math.max(0, Math.min(1, Number(level) || 0));
  if (clamped <= 0) return 0;
  const period = lowHealthPeriodMs(clamped);
  const phase = ((Number(timeMs) || 0) % period) / period;
  // Kalp atışı gibi çift tepe: ana vuruş + hafif ikinci vuruş.
  const beat = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2 - Math.PI / 2);
  const second = phase > 0.28 && phase < 0.5
    ? Math.sin(((phase - 0.28) / 0.22) * Math.PI) * 0.35 : 0;
  const pulse = Math.max(beat, second);
  const base = 0.16 + 0.32 * clamped;
  return Math.max(0, Math.min(0.46, base * (0.55 + 0.45 * pulse)));
}

export class LowHealthOverlay {
  constructor(scene) {
    this.scene = scene;
    this.gfx = null;
    this.width = 0;
    this.height = 0;
    this._lastAlpha = -1;
    this._lastVisible = false;
  }

  create() {
    this.gfx = this.scene.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(UI_DEPTH - 10)
      .setVisible(false);
    const w = (this.scene.scale && this.scene.scale.width) || 960;
    const h = (this.scene.scale && this.scene.scale.height) || 540;
    this.layout(w, h);
    return this;
  }

  // Ekran boyutuna göre kenar bantlarını üç kademeli geçişle yeniden çizer.
  layout(width, height) {
    this.width = Math.max(1, Number(width) || 960);
    this.height = Math.max(1, Number(height) || 540);
    if (!this.gfx) return;
    const g = this.gfx;
    g.clear();
    const maxBand = Math.max(18, Math.min(this.width, this.height) * 0.085);
    const bands = [
      { thickness: maxBand, alpha: 0.22 },
      { thickness: maxBand * 0.62, alpha: 0.26 },
      { thickness: maxBand * 0.3, alpha: 0.32 }
    ];
    for (const band of bands) {
      const t = Math.max(2, Math.round(band.thickness));
      g.fillStyle(0xb01414, band.alpha);
      g.fillRect(0, 0, this.width, t);
      g.fillRect(0, this.height - t, this.width, t);
      g.fillRect(0, t, t, this.height - t * 2);
      g.fillRect(this.width - t, t, t, this.height - t * 2);
    }
  }

  // health/maxHealth ve zaman verilir; started/dead dışarıdan belirlenir.
  update(health, maxHealth, timeMs, active = true) {
    if (!this.gfx) return 0;
    const level = active ? lowHealthLevel(health, maxHealth) : 0;
    const alpha = lowHealthPulseAlpha(level, timeMs);
    const visible = alpha > 0.005;
    if (visible !== this._lastVisible) {
      this._lastVisible = visible;
      this.gfx.setVisible(visible);
    }
    if (Math.abs(alpha - this._lastAlpha) >= 0.005) {
      this._lastAlpha = alpha;
      this.gfx.setAlpha(alpha);
    }
    return alpha;
  }

  destroy() {
    if (this.gfx && this.gfx.destroy) this.gfx.destroy();
    this.gfx = null;
  }
}
