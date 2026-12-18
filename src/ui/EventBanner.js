// Etkinlik / görev / başarım şeritleri: ekranın üstünden kayarak girer.
// "goal" türü tamamlanana kadar kalıcıdır; "notice" ve "achievement" türleri
// belirli süre sonra kendiliğinden kaybolur. Aynı id'li görev tekrar eklenmez.
import { UI_DEPTH } from './uiDepth.js';

const BANNER_W = 560;
const BANNER_H = 66;
const BANNER_GAP = 8;
const EDGE_MARGIN = 14;
const SLIDE_SPEED = 900; // px/sn
const MAX_BANNERS = 4;

const KIND_COLORS = {
  goal: { fill: 0x14351c, stroke: 0x7ec850, title: '#d8ffc4', body: '#ffffff' },
  notice: { fill: 0x2b2410, stroke: 0xf0d37a, title: '#fff2c2', body: '#ffffff' },
  achievement: { fill: 0x2a1740, stroke: 0xd8a8ff, title: '#f0dcff', body: '#fff6d8' }
};

export class EventBanner {
  constructor(scene) {
    this.scene = scene;
    this.records = [];
    this._lastAt = performance.now();
  }

  _colors(kind) {
    return KIND_COLORS[kind] || KIND_COLORS.notice;
  }

  // Olayı ekle: { id, kind, title, text, durationMs }
  push(event) {
    if (!event || (!event.text && !event.title)) return null;
    const id = event.id || `ev:${Math.round(performance.now())}:${this.records.length}`;
    const existing = this.records.find((record) => record.id === id && !record.leaving);
    if (existing) {
      if (event.kind === 'goal') return existing;
      // Aynı notice tekrar gelirse kalan süreyi tazele.
      existing.createdAt = performance.now();
      if (event.durationMs) existing.durationMs = event.durationMs;
      return existing;
    }
    const scene = this.scene;
    const kind = event.kind || 'notice';
    const colors = this._colors(kind);
    const width = Math.min(BANNER_W, Math.max(260, scene.scale.width - 40));
    const title = event.title || '';
    const body = event.text || '';
    const hasTitle = Boolean(title);
    const height = hasTitle ? BANNER_H : 46;

    const group = scene.add.group();
    const bg = scene.add.rectangle(0, 0, width, height, colors.fill, 0.94)
      .setOrigin(0, 0)
      .setDepth(UI_DEPTH + 40)
      .setScrollFactor(0)
      .setStrokeStyle(2, colors.stroke, 0.95);
    group.add(bg);
    let titleText = null;
    if (hasTitle) {
      titleText = scene.add.text(0, 0, title, {
        fontFamily: 'Monocraft', fontSize: '15px', fontStyle: 'bold',
        color: colors.title, stroke: '#000000', strokeThickness: 3
      }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 41).setScrollFactor(0);
      group.add(titleText);
    }
    const bodyText = scene.add.text(0, 0, body, {
      fontFamily: 'Monocraft', fontSize: '17px', fontStyle: 'bold',
      color: colors.body, stroke: '#000000', strokeThickness: 3
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 41).setScrollFactor(0);
    group.add(bodyText);

    const now = performance.now();
    const record = {
      id,
      kind,
      group,
      bg,
      titleText,
      bodyText,
      width,
      height,
      createdAt: now,
      durationMs: kind === 'goal' ? Infinity : Math.max(1000, Number(event.durationMs) || 6500),
      y: -height - 12,
      leaving: false,
      removeAt: 0
    };
    this.records.push(record);
    // Ekranda çok fazla şerit birikmesin: en eski notice'leri kaldır.
    while (this.records.length > MAX_BANNERS) {
      const victim = this.records.find((r) => r.kind !== 'goal' && !r.leaving)
        || this.records.find((r) => !r.leaving)
        || this.records[0];
      if (victim.leaving) this._destroy(victim);
      else if (victim.kind === 'goal') this._destroy(victim);
      else this._startLeave(victim, now);
    }
    this._layout(now);
    return record;
  }

  // Görev tamamlandı: kalıcı şerit kayarak çıkar.
  completeGoal(id) {
    const record = this.records.find((r) => r.id === id && !r.leaving);
    if (!record) return false;
    this._startLeave(record, performance.now());
    return true;
  }

  dismiss(id) {
    return this.completeGoal(id);
  }

  has(id) {
    return this.records.some((record) => record.id === id && !record.leaving);
  }

  _startLeave(record, now) {
    if (record.leaving) return;
    record.leaving = true;
    record.removeAt = now + 4000;
  }

  // Hedef konumları sırayla hesaplar; yumuşak kayma update'te yapılır.
  _layout(now) {
    const sceneW = this.scene.scale.width;
    let index = 0;
    for (const record of this.records) {
      if (record.leaving) {
        record.targetY = -(record.height + 20);
        continue;
      }
      record.targetY = EDGE_MARGIN + index * (BANNER_H + BANNER_GAP);
      record.targetX = Math.round((sceneW - record.width) / 2);
      index += 1;
    }
  }

  update() {
    if (!this.records.length) return;
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this._lastAt) / 1000));
    this._lastAt = now;
    // Süresi dolan notice'leri çıkışa al.
    for (const record of this.records) {
      if (record.leaving) continue;
      if (record.durationMs !== Infinity && now - record.createdAt >= record.durationMs) {
        this._startLeave(record, now);
      }
    }
    this._layout(now);
    const maxStep = SLIDE_SPEED * dt;
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i];
      const dy = record.targetY - record.y;
      if (Math.abs(dy) <= maxStep) record.y = record.targetY;
      else record.y += Math.sign(dy) * maxStep;
      const x = record.targetX !== undefined
        ? record.targetX
        : Math.round((this.scene.scale.width - record.width) / 2);
      this._place(record, x, record.y);
      if (record.leaving && record.y <= -(record.height + 18)) {
        this._destroy(record);
        continue;
      }
      if (record.leaving && now >= record.removeAt) {
        this._destroy(record);
      }
    }
  }

  _place(record, x, y) {
    record.bg.setPosition(x, y);
    const padX = 14;
    if (record.titleText) {
      record.titleText.setPosition(x + padX, y + 20);
      record.bodyText.setPosition(x + padX, y + 44);
    } else {
      record.bodyText.setPosition(x + padX, y + record.height / 2);
    }
  }

  _destroy(record) {
    const index = this.records.indexOf(record);
    if (index !== -1) this.records.splice(index, 1);
    record.group.destroy(true);
  }

  clear() {
    for (const record of this.records.slice()) this._destroy(record);
  }

  get count() { return this.records.filter((record) => !record.leaving).length; }
}
