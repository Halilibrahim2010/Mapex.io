// Web Audio ile prosedürel ses efektleri (ses dosyası gerekmez).
// Tarayıcı politikası gereği AudioContext ilk kullanıcı etkileşiminde oluşturulur.
// Tüm sesler master gain düğümünden geçer (Ayarlar'daki ana ses seviyesi).
import { getSettings } from './GameSettings.js';

export class SoundFX {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
  }

  _ctx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  // Tüm seslerin bağlandığı çıkış: master gain (ana ses seviyesi).
  _output() {
    const ctx = this._ctx();
    if (!ctx) return null;
    if (!this.masterGain) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = getSettings().masterVolume;
      this.masterGain.connect(ctx.destination);
    }
    return this.masterGain;
  }

  // Kısa beyaz gürültü tamponu
  _noiseBuffer(ctx, dur) {
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  // Balta ağaca vurma sesi: düşük "tok" gövde + kısa tokmalık gürültü
  chop() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Gövde vuruşu (düşük tok ses)
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(170, t);
    osc.frequency.exponentialRampToValueAtTime(55, t + 0.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.17);

    // Tokmalık kısa gürültü
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.06);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 750;
    bp.Q.value = 0.9;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.28, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    src.connect(bp).connect(ng).connect(this._output());
    src.start(t);
  }

  // Toplama sesi: kısa parlak "çink"
  pickup() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(1320, t + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.15);
  }

  // Olta atma: kısa su şıpırtısı + misina vınlaması.
  fishCast() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.12);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(700, t);
    bp.frequency.exponentialRampToValueAtTime(1600, t + 0.12);
    bp.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    src.connect(bp).connect(g).connect(this._output());
    src.start(t);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.16);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.09, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(og).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.22);
  }

  // Balık yakalandı: parlak iki notalı "çıktı!" sesi.
  fishCatch() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    [660, 990].forEach((freq, i) => {
      const start = t + i * 0.1;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.18, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.26);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.28);
    });
  }

  // Efsanevi Altın Sazan: yükselen dört notalı parlak fanfar.
  rareFishCatch() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    [523, 659, 784, 1047].forEach((freq, i) => {
      const start = t + i * 0.085;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.19, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.38);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.4);
    });
    const shimmer = ctx.createOscillator();
    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(1568, t + 0.34);
    shimmer.frequency.exponentialRampToValueAtTime(2093, t + 0.62);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, t + 0.34);
    sg.gain.linearRampToValueAtTime(0.1, t + 0.37);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.68);
    shimmer.connect(sg).connect(this._output());
    shimmer.start(t + 0.34);
    shimmer.stop(t + 0.7);
  }

  // Yeme/içme sesi: iki kısa çıtırtı + yukarı süzülen yumuşak ton.
  consume() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const start = t + i * 0.09;
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer(ctx, 0.05);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100 + i * 250;
      bp.Q.value = 1.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.06);
      src.connect(bp).connect(g).connect(this._output());
      src.start(start);
    }
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(330, t + 0.12);
    osc.frequency.exponentialRampToValueAtTime(520, t + 0.28);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + 0.12);
    g.gain.linearRampToValueAtTime(0.16, t + 0.14);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    osc.connect(g).connect(this._output());
    osc.start(t + 0.12);
    osc.stop(t + 0.34);
  }

  // Koşamama geri bildirimi: kısa, alçak, hafif "tık" + boğuk vızıltı.
  sprintDenied() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const start = t + i * 0.07;
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(150, start);
      osc.frequency.exponentialRampToValueAtTime(90, start + 0.06);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.16, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.07);
      osc.connect(filter).connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.08);
    }
  }

  // Başarım açıldı: kısa parlak üçlemeli arpej.
  achievement() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const start = t + i * 0.09;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.16, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.3);
    });
  }

  // Düşük can uyarısı: iki yumuşak kalp atışı.
  heartbeat() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const start = t + i * 0.24;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(70, start);
      osc.frequency.exponentialRampToValueAtTime(48, start + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(i === 0 ? 0.26 : 0.18, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.18);
    }
  }

  // Hasar alma: kısa alçak darbe + boğuk gürültü.
  hurt() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(70, t + 0.16);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(lp).connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.22);
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.09);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.2, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    src.connect(ng).connect(this._output());
    src.start(t);
  }

  // Seviye atlama: yükselen beş notalı parlak arpej.
  levelUp() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const notes = [392, 523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const start = t + i * 0.075;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.18, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.34);
    });
  }

  // Üretim: iki kısa çekiç vuruşu + parlak onay tonu.
  craft() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const start = t + i * 0.11;
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer(ctx, 0.05);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 900;
      bp.Q.value = 1.1;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.24, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.07);
      src.connect(bp).connect(g).connect(this._output());
      src.start(start);
    }
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, t + 0.22);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.34);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + 0.22);
    g.gain.linearRampToValueAtTime(0.14, t + 0.24);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    osc.connect(g).connect(this._output());
    osc.start(t + 0.22);
    osc.stop(t + 0.42);
  }

  // Yere nesne koyma: yumuşak tok bir oturma sesi.
  place() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(75, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.26, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.17);
  }

  // Yay germe sesi: kısa ahşap gıcırtısı / kiriş gerilmesi.
  bowDraw() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(220, t + 0.14);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 480;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    osc.connect(lp).connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.18);
  }

  // Ok atma sesi: kiriş tınlaması + havayı yaran vınlama (germe oranına bağlı).
  bowShoot(charge = 0.7) {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const c = Math.max(0, Math.min(1, Number(charge) || 0));

    // Kiriş tınlaması
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240 + c * 150, t);
    osc.frequency.exponentialRampToValueAtTime(110 + c * 40, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.2 + c * 0.1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.17);

    // Okun havayı yarma vınlaması
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.14);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1200 + c * 900, t);
    bp.frequency.exponentialRampToValueAtTime(520, t + 0.13);
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16 + c * 0.1, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    src.connect(bp).connect(ng).connect(this._output());
    src.start(t);
  }

  // Ok isabeti: tok saplanma + uzun menzil tam isabette parlak tını.
  arrowHit(sweetSpot = false) {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(78, t + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.13);

    if (sweetSpot) {
      const ping = ctx.createOscillator();
      ping.type = 'sine';
      ping.frequency.setValueAtTime(880, t);
      ping.frequency.exponentialRampToValueAtTime(1320, t + 0.11);
      const pg = ctx.createGain();
      pg.gain.setValueAtTime(0.14, t);
      pg.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      ping.connect(pg).connect(this._output());
      ping.start(t);
      ping.stop(t + 0.16);
    }
  }

  // Yakın dövüş savurma sesi: kısa, yumuşak, yukarı süzülen "vuş" gürültüsü.
  swing() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.09);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520, t);
    bp.frequency.exponentialRampToValueAtTime(1500, t + 0.09);
    bp.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    src.connect(bp).connect(g).connect(this._output());
    src.start(t);
  }

  // Düşman yenildi: kısa alçak gövde + dağılan parlak iki notalı çınlama.
  enemyDown() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const thump = ctx.createOscillator();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(160, t);
    thump.frequency.exponentialRampToValueAtTime(55, t + 0.18);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.32, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    thump.connect(tg).connect(this._output());
    thump.start(t);
    thump.stop(t + 0.28);
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.12);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1200, t);
    bp.frequency.exponentialRampToValueAtTime(400, t + 0.14);
    bp.Q.value = 0.9;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    src.connect(bp).connect(ng).connect(this._output());
    src.start(t);
    [784, 1046].forEach((freq, i) => {
      const start = t + 0.05 + i * 0.07;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.2);
      osc.connect(g).connect(this._output());
      osc.start(start);
      osc.stop(start + 0.22);
    });
  }

  // Ağaç kırılma sesi: daha derin çatlama + uzun düşen gürültü
  treeBreak() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Derin çatlama
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.3);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    osc.connect(g).connect(this._output());
    osc.start(t);
    osc.stop(t + 0.42);

    // Uzayan düşen gürültü (ağaç yığılması)
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer(ctx, 0.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, t);
    lp.frequency.exponentialRampToValueAtTime(200, t + 0.5);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.35, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    src.connect(lp).connect(ng).connect(this._output());
    src.start(t);
  }
}
