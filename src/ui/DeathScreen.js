// Ölüm ekranı: kırmızı nabız gibi atan arka plan, "Vefat Ettin" başlığı ve
// "Tekrar Doğma" / "Ana Menü" seçenekleri. Sahne yalnızca geri çağrı sağlar.
import { UI_DEPTH } from './uiDepth.js';
import { getEventsDefs } from '../core/ObjectDefs.js';
import { attachPressFeedback } from './ButtonFeedback.js';

const DEATH_DEPTH = UI_DEPTH + 100;
// Ölüm nedenine göre alt başlık seçer. `cause` = { kind, name }.
// enemy/animal bölümleri tür adına, yoksa kendi `default` listesine düşer.
export function pickDeathMessage(cause = {}, messages = {}, rng = Math.random) {
  const source = messages && typeof messages === 'object' ? messages : {};
  const kind = cause && typeof cause === 'object' ? cause.kind : null;
  const name = cause && typeof cause === 'object' ? cause.name : null;
  let pool = null;
  if (kind === 'enemy' || kind === 'animal') {
    const section = source[kind];
    if (section && !Array.isArray(section) && typeof section === 'object') {
      if (name && Array.isArray(section[name]) && section[name].length > 0) {
        pool = section[name];
      } else if (Array.isArray(section.default) && section.default.length > 0) {
        pool = section.default;
      }
    } else if (Array.isArray(section) && section.length > 0) {
      pool = section;
    }
  } else if (kind && Array.isArray(source[kind]) && source[kind].length > 0) {
    pool = source[kind];
  }
  if (!pool) {
    if (Array.isArray(source.default) && source.default.length > 0) pool = source.default;
    else if (Array.isArray(source.unknown) && source.unknown.length > 0) pool = source.unknown;
    else pool = ['Karanlık seni yuttu…'];
  }
  const roll = typeof rng === 'function' ? Number(rng()) : Math.random();
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(roll * pool.length)));
  return pool[index];
}


export class DeathScreen {
  constructor(scene, callbacks = {}) {
    this.scene = scene;
    this.onRespawn = callbacks.onRespawn || null;
    this.onMainMenu = callbacks.onMainMenu || null;
    this.open = false;
    this.group = null;
    this.background = null;
    this._elapsed = 0;
    this.subtitle = null;
    this.cause = null;
  }

  get isOpen() {
    return this.open;
  }

  show(cause = null) {
    if (this.open) return;
    this.open = true;
    this._elapsed = 0;
    this.cause = cause && typeof cause === 'object' ? cause : { kind: 'unknown' };

    const scene = this.scene;
    const cam = scene.cameras.main;
    const cw = cam.width;
    const ch = cam.height;
    const group = scene.add.group();
    this.group = group;

    // Kırmızı arka plan efekti (update içinde nabız gibi parlar).
    const bg = scene.add
      .rectangle(cw / 2, ch / 2, cw, ch, 0x8f0b0b, 0.68)
      .setDepth(DEATH_DEPTH)
      .setScrollFactor(0)
      .setInteractive();
    this.background = bg;
    group.add(bg);

    // Kenarlara doğru koyulaşan ikinci kırmızı katman.
    const shade = scene.add
      .rectangle(cw / 2, ch / 2, cw, ch, 0x250000, 0.35)
      .setDepth(DEATH_DEPTH + 1)
      .setScrollFactor(0);
    group.add(shade);

    const title = scene.add
      .text(cw / 2, ch * 0.3, 'Vefat Ettin', {
        fontFamily: 'Monocraft',
        fontSize: '64px',
        fontStyle: 'bold',
        color: '#ffe9e9',
        stroke: '#3d0000',
        strokeThickness: 10
      })
      .setOrigin(0.5)
      .setDepth(DEATH_DEPTH + 3)
      .setScrollFactor(0)
      .setShadow(0, 4, 'rgba(0, 0, 0, 0.65)', 8);
    group.add(title);

    const deathMessages = (getEventsDefs() || {}).deathMessages || {};
    const subtitle = scene.add
      .text(cw / 2, ch * 0.3 + 70, pickDeathMessage(this.cause, deathMessages), {
        fontFamily: 'Monocraft',
        fontSize: '18px',
        color: '#ffc4c4',
        stroke: '#2a0000',
        strokeThickness: 3
      })
      .setOrigin(0.5)
      .setDepth(DEATH_DEPTH + 3)
      .setScrollFactor(0);
    group.add(subtitle);
    this.subtitle = subtitle;

    const bw = 300;
    const bh = 52;
    const gap = 70;
    const firstY = Math.round(ch * 0.54);
    this._addButton(group, cw / 2, firstY, bw, bh, 'Tekrar Doğma', () => {
      if (this.onRespawn) this.onRespawn();
    });
    this._addButton(group, cw / 2, firstY + gap, bw, bh, 'Ana Menü', () => {
      if (this.onMainMenu) this.onMainMenu();
    });
  }

  _addButton(group, x, y, w, h, label, onClick) {
    const scene = this.scene;
    const baseColor = 0x3a1010;
    const hoverColor = 0xa01f1f;
    const bg = scene.add
      .rectangle(x, y, w, h, baseColor)
      .setDepth(DEATH_DEPTH + 4)
      .setScrollFactor(0)
      .setInteractive()
      .setStrokeStyle(2, 0xffb3b3, 0.85);
    group.add(bg);

    const text = scene.add
      .text(x, y, label, {
        fontFamily: 'Monocraft',
        fontSize: '24px',
        fontStyle: 'bold',
        color: '#ffffff',
        stroke: '#000000',
        strokeThickness: 2
      })
      .setOrigin(0.5)
      .setDepth(DEATH_DEPTH + 5)
      .setScrollFactor(0);
    group.add(text);

    bg.on('pointerover', () => bg.setFillStyle(hoverColor));
    bg.on('pointerout', () => bg.setFillStyle(baseColor));
    bg.on('pointerup', () => {
      if (!this.open) return;
      onClick();
    });
    attachPressFeedback(scene, bg, { partners: [text] });
  }

  // Sunucudan ölüm nedeni sonradan gelirse açık ekranın metnini tazele.
  setCause(cause) {
    if (!cause || typeof cause !== 'object' || !cause.kind) return;
    this.cause = cause;
    if (this.open && this.subtitle && typeof this.subtitle.setText === 'function') {
      const deathMessages = (getEventsDefs() || {}).deathMessages || {};
      this.subtitle.setText(pickDeathMessage(cause, deathMessages));
    }
  }

  update(deltaMs = 16) {
    if (!this.open || !this.background) return;
    this._elapsed += deltaMs;
    const pulse = 0.5 + 0.5 * Math.sin(this._elapsed / 260);
    this.background.setAlpha(0.55 + pulse * 0.25);
  }

  destroy() {
    if (!this.open) return;
    this.open = false;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    this.background = null;
    this.subtitle = null;
    this.cause = null;
  }
}
