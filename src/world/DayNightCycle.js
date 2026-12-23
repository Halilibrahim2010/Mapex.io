// Simple day/night cycle: a dark overlay above the world, below the UI.
export const NIGHT_OVERLAY_DEPTH = 5000; // world window is ~3000+, UI_DEPTH = 10000
export const NIGHT_MAX_ALPHA = 0.975; // gece neredeyse kapkara: fenerler gerçekten işe yarar
export const DAY_LENGTH_MS = 15 * 60 * 1000; // one full in-game day = 15 real minutes
export const START_HOUR = 10;
export const TIME_SKIP_FACTOR = 40;   // Zaman hızlandırma tuşu (") basılıyken zaman kaç kat hızlı akar
// Fener ışığının sıcak turuncu parıltısı (karanlık delmenin üstüne eklenir).
export const LAMP_GLOW_COLOR = 'rgba(255, 170, 80, 0.14)';
// Gece katmanı canvas'ı ekran çözünürlüğünden bağımsız sınırlı boyutta çizilir;
// büyük ekranlarda her karede tam çözünürlük doku güncellemesini önler.
const MAX_NIGHT_CANVAS_DIM = 960;
const NIGHT_DRAW_INTERVAL_MS = 33; // en fazla ~30 fps yeniden çizim

import { getSettings, onSettingsChange, keyCodeName } from '../core/GameSettings.js';
import { getLightingSettings } from '../core/ObjectDefs.js';
import { dayInfoAt } from '../core/SharedRules.js';

// Hours where darkness transitions happen.
const SUNRISE_START = 5, SUNRISE_END = 7;
const SUNSET_START = 17, SUNSET_END = 19;

export class DayNightCycle {
  constructor(scene) {
    this.scene = scene;
    this.elapsedMs = (START_HOUR / 24) * DAY_LENGTH_MS;
    this.dayNumber = 1;
    this.overlay = null;
    this.clockText = null;
    // Sunucu saat senkronizasyonu: { serverNow, dayLength, recvAt }
    this.syncedTime = null;
    this.bloodMoon = false;
    this.bloodMoonEdge = null;
    this._bloodMoonBannerDay = null;
    // Zaman hızlandırma (") yalnızca yönetici (op) yetkisiyle açıktır.
    this.isAdmin = false;
    this._skipAccumulator = 0;
    this._skipSendTimer = 0;
    this._unbindSettings = null;
    this._lastDrawKey = null;
    this._lastDrawAt = -Infinity;
    this._lastClockText = '';
    this._lastClockAt = -Infinity;
    this._bloodMoonCheckedAt = -Infinity;
  }

  // Zaman hızlandırma tuşu Ayarlar'dan gelir; atama değişince yeniden bağlanır.
  _bindTimeSkipKey() {
    const name = getSettings().keys.timeSkip;
    if (this._boundTimeSkipName === name && this.fastForwardKey) return;
    this._boundTimeSkipName = name;
    if (this.fastForwardKey) this.scene.input.keyboard.removeKey(this.fastForwardKey);
    const keyCodes = Phaser.Input.Keyboard.KeyCodes;
    const isQuote = name === '"' || name === "'" || name === 'QUOTES' || name === 'QUOTE';
    const code = isQuote
      ? (keyCodes.QUOTES || 222)
      : (keyCodes[name] || keyCodes.QUOTES || 222);
    this.fastForwardKey = this.scene.input.keyboard.addKey(code);
  }

  // Sunucudan gelen saat: herkeste aynı (deterministik).
  syncTime(state) {
    if (!state || !Number.isFinite(state.serverNow)) return;
    this.syncedTime = {
      serverNow: state.serverNow,
      dayLength: state.dayLength || DAY_LENGTH_MS,
      dayNumber: Number.isFinite(Number(state.dayNumber)) ? Number(state.dayNumber) : null,
      bloodMoon: state.bloodMoon === undefined ? undefined : Boolean(state.bloodMoon),
      recvAt: performance.now()
    };
    // Yeni sunucu saati geldi: kanlı ay durumu bir sonraki karede hemen hesaplansın.
    this._bloodMoonCheckedAt = -Infinity;
  }

  // Aktif gün uzunluğu: sunucuya bağlıysa sunucudan, değilse yerel sabit.
  dayLength() {
    return this.syncedTime ? this.syncedTime.dayLength : DAY_LENGTH_MS;
  }

  // Oyun başlayınca saat yazısını görünür yapar (menüde sadece harita görünür).
  setClockVisible(visible) {
    if (this.clockText) this.clockText.setVisible(Boolean(visible));
  }

  // Sunucudan gelen yönetici (op) durumu. Yetki kalkınca birikmiş
  // hızlandırma istekleri de sıfırlanır.
  setAdmin(isAdmin) {
    this.isAdmin = Boolean(isAdmin);
    if (!this.isAdmin) {
      this._skipAccumulator = 0;
      this._skipSendTimer = 0;
    }
  }

  // 0 = full day, 1 = full night.
  create() {
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;
    // Karartma, canvas texture üzerine çizilir: karanlık doldurulup karakterin
    // etrafındaki daire "destination-out" ile delinir (fener efekti).
    // RenderTexture yerine canvas kullanılır çünkü Phaser 4'te güvenilir çalışır.
    this._createNightCanvas(w, h);
    this.overlay = this.scene.add.image(0, 0, 'night_canvas')
      .setOrigin(0, 0).setScrollFactor(0).setDepth(NIGHT_OVERLAY_DEPTH);
        this.clockText = this.scene.add.text(w - 12, 12, '', {
      fontFamily: 'Monocraft', fontSize: '16px', fontStyle: 'bold',
      color: '#ffe9b0', stroke: '#000000', strokeThickness: 3
    }).setOrigin(1, 0).setScrollFactor(0).setDepth(NIGHT_OVERLAY_DEPTH + 1);
    // Ana menüde arka planda sadece harita görünsün: saat yazısı oyun başlayana dek gizli.
    this.clockText.setVisible(false);
    this._createBloodMoonEdge(w, h);
    this._bindTimeSkipKey();
    this._unbindSettings = onSettingsChange(() => this._bindTimeSkipKey());
    this.refreshSize();
  }
  _canvasSize(w, h) {
    const safeW = Math.max(2, Number(w) || 2);
    const safeH = Math.max(2, Number(h) || 2);
    const factor = Math.min(1, MAX_NIGHT_CANVAS_DIM / Math.max(safeW, safeH));
    return {
      width: Math.max(2, Math.round(safeW * factor)),
      height: Math.max(2, Math.round(safeH * factor))
    };
  }

  _createNightCanvas(w, h) {
    if (this.scene.textures.exists('night_canvas')) this.scene.textures.remove('night_canvas');
    const size = this._canvasSize(w, h);
    this._canvasW = size.width;
    this._canvasH = size.height;
    this.nightTex = this.scene.textures.createCanvas('night_canvas', size.width, size.height);
  }

  // Kanlı ay kenar efekti: ekranın kenarlarına doğru kızaran yumuşak halka.
  _createBloodMoonEdge(w, h) {
    const scene = this.scene;
    if (!scene || !scene.textures || typeof scene.textures.createCanvas !== 'function') return;
    if (!scene.add || typeof scene.add.image !== 'function') return;
    const key = 'blood_moon_edge';
    if (scene.textures.exists(key)) scene.textures.remove(key);
    const cw = Math.max(2, Math.min(480, Math.round(w)));
    const ch = Math.max(2, Math.min(270, Math.round(h)));
    const tex = scene.textures.createCanvas(key, cw, ch);
    const ctx = tex && tex.context;
    if (!ctx || typeof ctx.createRadialGradient !== 'function') return;
    const grad = ctx.createRadialGradient(
      cw / 2, ch / 2, Math.min(cw, ch) * 0.26,
      cw / 2, ch / 2, Math.hypot(cw, ch) * 0.52
    );
    grad.addColorStop(0, 'rgba(170,0,0,0)');
    grad.addColorStop(0.6, 'rgba(170,0,0,0.16)');
    grad.addColorStop(1, 'rgba(210,0,0,0.7)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cw, ch);
    if (typeof tex.refresh === 'function') tex.refresh();
    this.bloodMoonEdge = scene.add.image(0, 0, key)
      .setOrigin(0, 0).setScrollFactor(0)
      .setDepth(NIGHT_OVERLAY_DEPTH + 0.8)
      .setDisplaySize(w, h).setVisible(false);
  }

  _updateBloodMoon() {
    const edge = this.bloodMoonEdge;
    // Kenar parlaması her karede yumuşak kalsın; pahalı gün hesabı ise
    // saniyede dört kez yeterli (kanlı ay geçişleri anlık değildir).
    if (edge && this.bloodMoon && typeof edge.setAlpha === 'function') {
      edge.setAlpha(0.55 + 0.25 * Math.sin(performance.now() / 420));
    }
    const nowPerf = performance.now();
    if (nowPerf - this._bloodMoonCheckedAt < 250) return;
    this._bloodMoonCheckedAt = nowPerf;

    let active = false;
    let dayNumber = 0;
    if (this.syncedTime) {
      const s = this.syncedTime;
      const absolute = s.serverNow + (nowPerf - s.recvAt);
      const info = dayInfoAt(absolute, s.dayLength);
      // Sunucu durumu kanlı ay bayrağını açıkça taşıyorsa ona da güven;
      // aksi halde sunucu saatinden türet (istemci saati kullanılmaz).
      active = info.bloodMoon || Boolean(s.bloodMoon);
      dayNumber = s.dayNumber || info.dayNumber;
    }
    const was = this.bloodMoon;
    this.bloodMoon = active;
    if (edge) {
      if (typeof edge.setVisible === 'function') edge.setVisible(active);
      if (active && typeof edge.setAlpha === 'function') {
        edge.setAlpha(0.55 + 0.25 * Math.sin(nowPerf / 420));
      }
    }
    if (active) {
      if (!was && this._bloodMoonBannerDay !== dayNumber) {
        this._bloodMoonBannerDay = dayNumber;
        const banner = this.scene && this.scene.eventBanner;
        if (banner && typeof banner.push === 'function') {
          banner.push({
            id: `bloodMoon:${dayNumber}`,
            kind: 'bloodMoon',
            title: 'KANLI AY',
            text: 'Tüm yaratıklar uyanıyor ve güçlendi!',
            durationMs: 9000
          });
        }
      }
    } else if (this._bloodMoonBannerDay !== null) {
      this._bloodMoonBannerDay = null;
    }
  }

  // Keep the overlay covering the screen on resize.
  refreshSize(width, height) {
    if (!this.overlay) return;
    const w = width !== undefined ? width : this.scene.scale.width;
    const h = height !== undefined ? height : this.scene.scale.height;
    this._createNightCanvas(w, h);
    this.overlay.setTexture('night_canvas');
    this.overlay.setDisplaySize(w, h);
    if (this.bloodMoonEdge && typeof this.bloodMoonEdge.setDisplaySize === 'function') {
      this.bloodMoonEdge.setDisplaySize(w, h);
    }
    this._lastDrawKey = null;
    if (this.clockText) this.clockText.setPosition(w - 12, 12);
  }

  _setClockText() {
    // Saat metni en fazla 5 kez/sn yenilenir; oyun içi dakika bundan yavaştır.
    const now = performance.now();
    if (now - this._lastClockAt < 200) return;
    this._lastClockAt = now;
    const text = `Gün ${Math.max(1, Number(this.dayNumber) || 1)} • ${this.formatClock()}`;
    if (text === this._lastClockText) return;
    this._lastClockText = text;
    if (this.clockText) this.clockText.setText(text);
  }

  // 0 = full day, 1 = full night.
  get nightness() {
    const hour = (this.elapsedMs / this.dayLength()) * 24;
    if (hour >= SUNRISE_END && hour < SUNSET_START) return 0;
    if (hour >= SUNSET_END || hour < SUNRISE_START) return 1;
    if (hour < SUNRISE_END) return 1 - (hour - SUNRISE_START) / (SUNRISE_END - SUNRISE_START);
    return (hour - SUNSET_START) / (SUNSET_END - SUNSET_START);
  }

  update(deltaMs) {
    const previousElapsed = this.elapsedMs;
    if (this.syncedTime) {
      // Sunucu saati: bağlandığı andan beri geçen süreyi ekleyerek ilerlet.
      const s = this.syncedTime;
      const absolute = s.serverNow + (performance.now() - s.recvAt);
      this.dayNumber = Math.floor(absolute / s.dayLength) + 1;
      this.elapsedMs = absolute % s.dayLength;
    }

    // Tırnak tuşu: zamanı hızlandır (yalnızca yönetici/op; sunucuya bağlıyken
    // HERKES için ilerler).
    const skipStep = this.isAdmin && this.fastForwardKey && this.fastForwardKey.isDown
      ? deltaMs * TIME_SKIP_FACTOR - deltaMs
      : 0;
    if (skipStep > 0) {
      this.elapsedMs = (this.elapsedMs + skipStep) % this.dayLength();
      this._skipAccumulator += skipStep;
      this._skipSendTimer += deltaMs;
      if (this.scene.network && this._skipSendTimer >= 400) {
        this.scene.network.sendTimeSkip(Math.floor(this._skipAccumulator));
        this._skipAccumulator = 0;
        this._skipSendTimer = 0;
      }
    } else if (!this.syncedTime) {
      // Sunucu yoksa (offline test) yerel saatle ilerle.
      this.elapsedMs = (this.elapsedMs + deltaMs) % this.dayLength();
      if (this.elapsedMs < previousElapsed && (previousElapsed - this.elapsedMs) > this.dayLength() * 0.5) {
        this.dayNumber = Math.max(1, Number(this.dayNumber) || 1) + 1;
      }
    }

    this._updateBloodMoon();

    const nightness = this.nightness;
    if (nightness <= 0.01) {
      if (this.overlay && typeof this.overlay.setVisible === 'function') {
        this.overlay.setVisible(false);
      }
      this._lastDrawKey = null;
      this._setClockText();
      return;
    }
    if (this.overlay && typeof this.overlay.setVisible === 'function') {
      this.overlay.setVisible(true);
    }

    // Canvas'ı yeniden çiz: karanlık katman + karakter etrafında ışık dairesi.
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;
    const cam = this.scene.cameras.main;
    const player = this.scene.player;
    // Canvas ekrandan küçük olabilir: tüm koordinatlar bu oranla ölçeklenir.
    const canvasW = Math.max(2, this._canvasW || 2);
    const canvasH = Math.max(2, this._canvasH || 2);
    const scaleX = canvasW / Math.max(2, w);
    const scaleY = canvasH / Math.max(2, h);
    const scale = (scaleX + scaleY) * 0.5;

    // Aynı görüntü için gereksiz yeniden çizimi atla ve ~30 fps'e sınırla.
    const playerScreenX = player ? Math.round(player.x - cam.scrollX) : 0;
    const playerScreenY = player ? Math.round(player.y - cam.scrollY) : 0;
    const nowPerf = performance.now();
    // Önce zaman aralığını kontrol et: 180 FPS'te gereksiz anahtar üretme.
    if (nowPerf - this._lastDrawAt < NIGHT_DRAW_INTERVAL_MS) {
      this._setClockText();
      return;
    }
    const drawKey = [
      Math.round(nightness * 500),
      Math.round(cam.scrollX),
      Math.round(cam.scrollY),
      playerScreenX,
      playerScreenY
    ].join('|');
    if (drawKey === this._lastDrawKey) {
      // Görüntü değişmedi: bir sonraki kontrolü 33 ms sonraya taşı.
      this._lastDrawAt = nowPerf;
      this._setClockText();
      return;
    }
    this._lastDrawKey = drawKey;
    this._lastDrawAt = nowPerf;

    const ctx = this.nightTex.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvasW, canvasH);
    // Nötr koyu renk: sarı/turuncu bir ton yok.
    ctx.globalAlpha = nightness * NIGHT_MAX_ALPHA;
    ctx.fillStyle = 'rgb(2, 3, 10)';
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (player) {
      const sx = playerScreenX * scaleX;
      const sy = playerScreenY * scaleY;
      const lighting = getLightingSettings();
      const R = lighting.playerLightRadius;
      const R_OUTER = R * lighting.playerLightFalloff;
      const R_OUTER_PX = R_OUTER * scale;
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'destination-out';
      // Fenerle aynı çizim ailesi: iç yarıçap çok küçük (R*0.15), duraklar
      // fenerin delme gradientiyle aynı oranda. Böylece oyuncu fenerin
      // içine girince iki ışığın sınırı sert halka gibi görünmez.
      const grad = ctx.createRadialGradient(
        sx, sy, R * 0.15 * scale, sx, sy, R_OUTER_PX
      );
      grad.addColorStop(0, 'rgba(0,0,0,0.9)');
      grad.addColorStop(0.55, 'rgba(0,0,0,0.5)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, R_OUTER_PX, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      // Delik açıldıktan sonra hafif sıcak parıltı: fenerin tonu, çok daha
      // zayıf; küçük ışık büyük ışığın içine pürüzsüz erisin diye.
      const glow = ctx.createRadialGradient(
        sx, sy, 2, sx, sy, R_OUTER_PX * 0.7
      );
      glow.addColorStop(0, 'rgba(255,170,80,0.06)');
      glow.addColorStop(1, 'rgba(255,170,80,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, R_OUTER_PX * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fenerler: karanlığı belirgin biçimde delen güçlü bir ışık +
    // sıcak turuncu bir parıltı (gerçek sokak lambası hissi).
    const lights = this.scene.layer ? this.scene.layer.lights : null;
    if (lights) {
      for (const light of lights.values()) {
        const sx = (light.x - cam.scrollX) * scaleX;
        const sy = (light.y - cam.scrollY) * scaleY;
        const radius = light.radius * scale;
        if (
          sx < -radius * 2 || sy < -radius * 2 ||
          sx > canvasW + radius * 2 || sy > canvasH + radius * 2
        ) continue;
        // 1) Karanlığı delme (şeffaflaştırma).
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        const grad = ctx.createRadialGradient(
          sx, sy, radius * 0.15, sx, sy, radius
        );
        grad.addColorStop(0, `rgba(0,0,0,${light.strength})`);
        grad.addColorStop(0.55, `rgba(0,0,0,${light.strength * 0.55})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, Math.PI * 2);
        ctx.fill();
        // 2) Sıcak ışıma: karanlığın üstüne çok hafif turuncu katman.
        ctx.globalCompositeOperation = 'source-over';
        const glow = ctx.createRadialGradient(sx, sy, 2, sx, sy, radius * 0.7);
        glow.addColorStop(0, LAMP_GLOW_COLOR);
        glow.addColorStop(1, 'rgba(255,170,80,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy, radius * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = nightness * NIGHT_MAX_ALPHA;
    }
    this.nightTex.refresh();
    this._setClockText();
  }

  formatClock() {
    const hour = Math.floor((this.elapsedMs / this.dayLength()) * 24);
    const minute = Math.floor((((this.elapsedMs / this.dayLength()) * 24) % 1) * 60);
    return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  }

  // Gün içi dakika (0-1439): canavar zaman pencereleriyle karşılaştırmak için.
  currentMinutes() {
    const total = (this.elapsedMs / this.dayLength()) * 24 * 60;
    const wrapped = ((total % 1440) + 1440) % 1440;
    return Math.floor(wrapped);
  }
}