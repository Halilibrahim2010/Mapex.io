// Oyuncuların yere koyduğu nesneler (ör. kamp ateşi): sunucudan gelen
// "placed" listesi çizilir, ışık yayanlar gece katmanına kaydedilir ve E ile
// geri alınabilir. Yeni bir yerleştirilebilir nesne eklemek için JSON'daki
// "placeable" bloğu yeterlidir (kodda tür adı geçmez).
import { PICKUP_RANGE, tileIsDesertAtWorld } from '../core/SharedRules.js';
import { getObjectDef } from '../core/ObjectDefs.js';


export class PlacedSystem {
  constructor(scene) {
    this.scene = scene;
    this.records = new Map(); // id → { id, itemId, x, y, sprite, shadow }
    this.colliders = new Map(); // id → { x, y, w, h } (duvar/çit gibi katı yapılar)
  }

  // Sunucudan gelen tam liste (worldState).
  applyState(list) {
    for (const id of Array.from(this.records.keys())) this.remove(id);
    for (const entry of list || []) this.add(entry);
  }

  add(data) {
    if (!data || !data.id || this.records.has(data.id)) return null;
    const def = getObjectDef(data.itemId);
    if (!def || !def.textures.length) return null;
    const scene = this.scene;
    const sprite = scene.add.image(data.x, data.y, def.textures[0])
      .setDepth(def.sprite.depth || 40)
      .setScale(def.sprite.scale || 1);
    if (def.sprite.originY !== undefined) sprite.setOrigin(0.5, def.sprite.originY);
    let shadow = null;
    if (def.shadowTexture && scene.textures.exists(def.shadowTexture) && !this._isDesertAt(data.x, data.y)) {
      shadow = scene.add.image(data.x, data.y + (def.shadow.offsetY || 0), def.shadowTexture)
        .setDepth((def.sprite.depth || 40) - 1);
      if (def.shadow.width && def.shadow.height) shadow.setDisplaySize(def.shadow.width, def.shadow.height);
      if (def.shadow.alpha !== undefined) shadow.setAlpha(def.shadow.alpha);
    }
    const record = { id: data.id, itemId: data.itemId, x: data.x, y: data.y, sprite, shadow, def };
    this.records.set(data.id, record);

    // Yapı (duvar/çit) tanımındaki collider: oyuncuyu fiziksel olarak engeller.
    const col = def.placeable && def.placeable.collider;
    if (col && Number(col.w) > 0 && Number(col.h) > 0) {
      const cy = Number(data.y) + (Number(col.offsetY) || 0);
      this.colliders.set(data.id, {
        x: Number(data.x) - Number(col.w) / 2,
        y: cy - Number(col.h) / 2,
        w: Number(col.w),
        h: Number(col.h)
      });
    }

    // Işık yayan nesneler gece katmanına eklenir (DayNightCycle layer.lights okur).
    if (def.light && scene.layer && scene.layer.lights) {
      scene.layer.lights.set(`placed:${data.id}`, {
        x: data.x,
        y: data.y,
        radius: def.light.radius,
        strength: def.light.strength
      });
    }
    // Aura yayan yapılar (ör. Kırağı Totemi) zemin üzerinde soluk bir halka çizer.
    const aura = def.placeable && def.placeable.aura;
    if (aura && Number(aura.radius) > 0 && scene.add && typeof scene.add.circle === 'function') {
      try {
        const auraColor = Number.isFinite(Number(aura.color))
          ? Number(aura.color)
          : (aura.kind === 'slowEnemies' ? 0x7fd8ff : 0xff8a3c);
        const ring = scene.add.circle(data.x, data.y, Number(aura.radius), auraColor, 0.08)
          .setDepth((def.sprite.depth || 40) - 2);
        if (ring.setStrokeStyle) ring.setStrokeStyle(1.5, auraColor, 0.35);
        record.auraRing = ring;
        if (scene.tweens && typeof scene.tweens.add === 'function') {
          scene.tweens.add({
            targets: ring,
            alpha: { from: 0.55, to: 1 },
            duration: 1200,
            yoyo: true,
            repeat: -1,
            ease: 'Sine.easeInOut'
          });
        }
      } catch (error) { /* görsel süsleme oyunu durdurmasın */ }
    }
    this._playAppear(record);
    return record;
  }

  _isDesertAt(x, y) {
    const scene = this.scene;
    const gen = scene && (scene.generator || (scene.layer && scene.layer.gen) || (scene.ground && scene.ground.gen));
    const cfg = gen && gen.biomeConfig;
    if (!cfg) return false;
    const chunkSize = Math.max(1, Number(gen.chunkSize) || 16);
    const tileSize = Math.max(1, Number(gen.tileSize) || 32);
    return tileIsDesertAtWorld(cfg, chunkSize, tileSize, x, y);
  }

  _playAppear(record) {
    if (!record.sprite || !this.scene.tweens) return;
    record.sprite.setScale((record.def.sprite.scale || 1) * 0.4);
    this.scene.tweens.add({
      targets: record.sprite,
      scale: record.def.sprite.scale || 1,
      duration: 180,
      ease: 'Back.easeOut'
    });
  }

  remove(id) {
    const record = this.records.get(id);
    if (!record) return;
    this.records.delete(id);
    this.colliders.delete(id);
    if (record.sprite) record.sprite.destroy();
    if (record.shadow) record.shadow.destroy();
    if (record.auraRing) record.auraRing.destroy();
    if (this.scene.layer && this.scene.layer.lights) {
      this.scene.layer.lights.delete(`placed:${id}`);
    }
  }

  clear() {
    for (const id of Array.from(this.records.keys())) this.remove(id);
    this.colliders.clear();
  }

  // Oyuncuyu yerleştirilmiş katı yapıların dışına iter (InteractionSystem çağırır).
  resolveCollisions() {
    if (!this.colliders.size) return;
    const player = this.scene.player;
    const interactions = this.scene.interactions;
    if (!player || !interactions || typeof interactions._pushOutOfRect !== 'function') return;
    for (const rect of this.colliders.values()) {
      interactions._pushOutOfRect(player, rect);
    }
  }

  // Oyuncuya en yakın yerleştirilmiş nesne (menzil içindeyse).
  nearestRecord() {
    const player = this.scene.player;
    if (!player) return null;
    let nearest = null;
    let best = Infinity;
    for (const record of this.records.values()) {
      const dist = Math.hypot(player.x - record.x, player.y - record.y);
      if (dist >= PICKUP_RANGE || dist >= best) continue;
      best = dist;
      nearest = record;
    }
    return nearest;
  }

  // E tuşu: yakındaki yerleştirilmiş nesne depolama ise (sandık) açar,
  // değilse geri almayı (envantere döndürmeyi) dener.
  pickupNearest() {
    const nearest = this.nearestRecord();
    if (!nearest) return false;
    if (nearest.def.storage) {
      if (this.scene.openChest) this.scene.openChest(nearest.id);
      return true;
    }
    if (this.scene.network && this.scene.network.sendRemovePlaced) {
      this.scene.network.sendRemovePlaced(nearest.id);
    }
    return true;
  }

  // Hover etiketi için en yakın yerleştirilmiş nesne adı.
  nearestLabel() {
    const nearest = this.nearestRecord();
    if (!nearest) return null;
    const base = nearest.def.stackLabel || nearest.def.name || nearest.itemId;
    return nearest.def.storage ? `${base} (E: Aç)` : base;
  }
}
