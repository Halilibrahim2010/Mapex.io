// Veri odaklı nesne sistemi: toplanabilir nesne arama ve kesme (hold)
// etkileşimi + çarpışma çözümü. Hedef türleri JSON'daki "interaction"
// alanından gelir (hold | pickup); kodda tür adı geçmez.
import { getObjectDef, getFishingDefs } from '../core/ObjectDefs.js';
import { FEET_OFFSET, PLAYER_RADIUS, PICKUP_RANGE } from '../core/SharedRules.js';

export class InteractionSystem {
  constructor(scene, layer) {
    this.scene = scene;
    this.layer = layer;
    this.holdTarget = null;
    this.soundTimer = 0;
    this.chopBar = scene.add.graphics().setDepth(9001);
    this.hoverText = null;
    this.hoverRecord = null;
    this.hoverSource = null;
    this._hoverAccum = 0;
  }

  // Tek hover metni: toplanabilir nesne veya yerdeki eşya (aynı görsel dil).
  // Kayıt türüne göre konum alanı değişir: dünya nesnesi data.x/y, drop x/y.
  showHover(source, record, label) {
    const x = record.x === undefined ? record.data.x : record.x;
    const y = record.y === undefined ? record.data.y : record.y;
    if (!this.hoverText) {
      this.hoverText = this.scene.add.text(x, y - 30, label, {
              fontFamily: 'Monocraft', fontSize: '12px', color: '#ffe9b0',
        stroke: '#000000', strokeThickness: 2
      }).setOrigin(0.5).setDepth(9500);
    } else {
      this.hoverText.setPosition(x, y - 30).setText(label).setVisible(true);
    }
    this.hoverRecord = record;
    this.hoverSource = source;
  }

  hideHover() {
    this.hoverRecord = null;
    this.hoverSource = null;
    if (this.hoverText) this.hoverText.setVisible(false);
  }

  // --- Toplanabilir nesneler (taş, odun) ---

  // Oyuncuya en yakın toplanabilir nesneyi döndürür.
  nearestPickup(maxRange) {
    const player = this.scene.player;
    if (!player) return null;
    const feetX = player.x;
    const feetY = player.y + FEET_OFFSET;
    let nearest = null;
    let nearestDistance = Infinity;

    for (const record of this.layer.all()) {
      if (!record.def.pickable || !record.sprite) continue;
      const range = maxRange || record.def.pickup.range;
      const distance = Math.hypot(record.data.x - feetX, record.data.y - feetY);
      if (distance >= range || distance >= nearestDistance) continue;
      nearestDistance = distance;
      nearest = record;
    }
    return nearest;
  }

  // Toplanabilir nesneyi sunucuya bildirir (sunucu envanteri günceller).
  pick(record) {
    if (!record) return false;
    this.layer.markRemoved(record.id);
    if (this.scene.network && this.scene.network.sendObjectRemoved) {
      this.scene.network.sendObjectRemoved(record.type, record.id);
    }
    this.scene.network.sendPick(record.def.id);
    this.scene.sfx.pickup();
    return true;
  }

  pickNearest(maxRange = PICKUP_RANGE) {
    return this.pick(this.nearestPickup(maxRange));
  }

  // --- Hover metni (yakındaki eşyanın adı) ---

  // Etkileşimli en yakın öğe: yerdeki eşya mı yoksa dünyadaki nesne mi?
  updateHover(drops, deltaMs) {
    // Yakınlık/hover taraması her karede gerekmez; ~10 Hz yeterli ve
    // envanter/katman taramalarını büyük ölçüde azaltır.
    if (deltaMs !== undefined) {
      this._hoverAccum += Math.max(0, Number(deltaMs) || 0);
      if (this._hoverAccum < 90) return;
      this._hoverAccum = 0;
    }
    const staged = drops ? drops.stagedNearest() : null;
    if (staged) {
      this.showHover('drop', staged.record, staged.label);
      return;
    }
    const drop = drops ? drops.nearest() : null;
    if (drop) {
      const def = this._dropDef(drop.itemId);
      if (def) {
        this.showHover('drop', drop, def.stackLabel || def.name);
        return;
      }
    }
    // Yere konan nesne (ör. kamp ateşi) yakındaysa hover etiketi onu gösterir.
    const placed = this.scene.placed;
    if (placed && typeof placed.nearestRecord === 'function') {
      const record = placed.nearestRecord();
      if (record) {
        this.showHover('placed', { x: record.x, y: record.y }, record.def.stackLabel || record.def.name);
        return;
      }
    }
    const record = this.nearestPickup(PICKUP_RANGE);
    if (record) {
      this.showHover('object', record, record.def.stackLabel || record.def.name);
      return;
    }
    if (this._showFishingHint()) return;
    this.hideHover();
  }

  // Elinde olta varken su kenarındaysa "G / F: Balık tut" ipucu gösterilir.
  _showFishingHint() {
    const player = this.scene.player;
    if (!player) return false;
    const itemId = player.heldItemId;
    const def = itemId ? getObjectDef(itemId) : null;
    if (!def || !def.tool || def.tool.action !== 'fish') return false;
    const cfg = getFishingDefs() || {};
    const range = Number(cfg.range) > 0 ? Number(cfg.range) : 96;
    const terrain = this.scene.terrain;
    if (!terrain || typeof terrain.isWaterAt !== 'function') return false;
    let near = false;
    for (let i = 0; i < 12 && !near; i++) {
      const angle = (i / 12) * Math.PI * 2;
      near = terrain.isWaterAt(player.x + Math.cos(angle) * range, player.y + Math.sin(angle) * range);
    }
    if (!near) return false;
    this.showHover('fish', { x: player.x, y: player.y - 22 }, 'G / F: Balık tut');
    return true;
  }

  _dropDef(itemId) {
    return getObjectDef(itemId);
  }

  // E tuşu: önce yerdeki eşya, sonra yere konan nesne, en son toplanabilir nesne.
  pickUpNearby(drops) {
    if (drops && drops.pickupNearest()) return true;
    if (this.scene.placed && this.scene.placed.pickupNearest()) return true;
    return this.pickNearest(PICKUP_RANGE);
  }

  // --- Kesme (hold) etkileşimi ---

  pointerDown(worldX, worldY) {
    const target = this._pickHarvestable(worldX, worldY);
    const nextId = target ? target.id : null;
    if (this.holdTarget && this.holdTarget !== nextId) this._resetProgress(this.holdTarget);
    if (target && target.id !== this.holdTarget) target.progress = 0;
    this.holdTarget = nextId;
    this.soundTimer = 0;
    this._broadcastHold();
  }

  pointerMove(worldX, worldY) {
    if (!this.holdTarget) return;
    const target = this._pickHarvestable(worldX, worldY);
    if (!target || target.id !== this.holdTarget) this.cancel();
  }

  pointerUp() {
    this.cancel();
  }

  cancel() {
    this._resetProgress(this.holdTarget);
    this.holdTarget = null;
    if (this.chopBar) this.chopBar.clear();
    if (this.scene.player) this.scene.player.setChopping(false);
    this._broadcastHold();
  }

  // Kesme hedefi/ilerlemesi sunucuya bildirilir: karşı taraf sarı barı görsün.
  _broadcastHold() {
    if (!this.scene.movementSync) return;
    this.scene.movementSync.setHold(this._holdSnapshot());
  }

  // Elindeki alet kesme hızını artırıyorsa (ör. Taş Balta) etkin süre kısalır.
  _holdTime(record) {
    const base = Number(record.def.harvest.holdTime) || 0;
    const heldId = this.scene.player && this.scene.player.heldItemId;
    const heldDef = heldId ? getObjectDef(heldId) : null;
    const mult = heldDef && heldDef.tool && heldDef.tool.action === 'chop'
      ? Number(heldDef.tool.speedMultiplier) || 1
      : 1;
    return mult > 1 ? base / mult : base;
  }

  _holdSnapshot() {
    if (!this.holdTarget) return { id: null, progress: 0, x: 0, y: 0 };
    const record = this.layer.get(this.holdTarget);
    if (!record) return { id: null, progress: 0, x: 0, y: 0 };
    const ratio = Math.min(1, record.progress / Math.max(0.001, this._holdTime(record)));
    return { id: this.holdTarget, progress: Math.round(ratio * 100) / 100, x: record.data.x, y: record.data.y };
  }

  _resetProgress(id) {
    if (!id) return;
    const record = this.layer.get(id);
    if (record) record.progress = 0;
  }

  _pickHarvestable(worldX, worldY) {
    const player = this.scene.player;
    if (!player) return null;
    const target = this.layer.pick(worldX, worldY, (record) => record.harvestable);
    if (!target) return null;
    const range = target.def.harvest.range;
    const distance = this.layer.distanceToRecord(target, player.x, player.y + FEET_OFFSET);
    return distance > range ? null : target;
  }

  // Her frame: hold süresi dolunca nesne kırılır.
  update(deltaMs) {
    if (this.scene.menuOpen || this.scene.inventoryOpen || this.scene.settingsOpen) {
      if (this.holdTarget) this.cancel();
      else if (this.scene.player) this.scene.player.setChopping(false);
      return;
    }
    if (!this.holdTarget) {
      if (this.scene.player) this.scene.player.setChopping(false);
      return;
    }
    const record = this.layer.get(this.holdTarget);
    if (!record) {
      this.cancel();
      return;
    }
    const player = this.scene.player;
    const harvest = record.def.harvest;
    const distance = this.layer.distanceToRecord(record, player.x, player.y + FEET_OFFSET);
    if (distance > harvest.range + 8) {
      this.cancel();
      return;
    }

    player.facingLeft = record.data.x < player.x;
    player.setChopping(true);

    const dt = (deltaMs || 16.7) / 1000;
    this.soundTimer -= dt;
    if (this.soundTimer <= 0) {
      this.soundTimer = 0.5;
      this._playHit(record);
    }
    record.progress += dt;
    this._drawProgressBar(record);
    this._broadcastHold();
    if (record.progress >= this._holdTime(record)) {
      this._break(record);
      this.holdTarget = null;
      this.chopBar.clear();
      player.setChopping(false);
      this._broadcastHold();
    }
  }

  _playHit(record) {
    this.scene.sfx.chop();
    const cursor = this.scene.chopCursor;
    if (cursor) this.scene.spawnClickEffect(cursor.x, cursor.y);
    if (!record.sprite) return;
    const shakes = record.def.harvest.shakes || 1;
    this.scene.tweens.add({
      targets: record.sprite,
      angle: { from: -2.5, to: 2.5 },
      duration: 60,
      yoyo: true,
      repeat: shakes - 1,
      onComplete: () => { if (record.sprite) record.sprite.angle = 0; }
    });
  }

  _drawProgressBar(record) {
    const g = this.chopBar;
    if (!g) return;
    g.clear();
    const w = 52;
    const h = 6;
    const x = record.data.x - w / 2;
    const y = record.data.y - 74;
    const progress = Math.min(1, record.progress / Math.max(0.001, this._holdTime(record)));
    g.fillStyle(0x000000, 0.55).fillRoundedRect(x - 1, y - 1, w + 2, h + 2, 3);
    g.fillStyle(0x3a2a18, 1).fillRoundedRect(x, y, w, h, 2);
    g.fillStyle(0x7ec850, 1).fillRoundedRect(x, y, Math.max(2, w * progress), h, 2);
  }

  // Kesme: görsel kaldırılır, düşen eşya ve dünya durumu sunucuya bildirilir.
  // Düşenlerin adedi sunucuda üretilir (deterministik olsun diye); istemci
  // yalnızca nesnenin konumunu bildirir.
  _break(record) {
    const scene = this.scene;
    const x = record.data.x;
    const y = record.data.y;
    this.layer.markRemoved(record.id);
    scene.network.sendHarvest(record.type, record.id, x, y);
  }

  // --- Çarpışma: kaya (obstacle) ve kesilen ağaç gövdeleri ---

  resolveCollisions() {
    const player = this.scene.player;
    if (!player) return;
    for (const rect of this.layer.colliders.values()) {
      this._pushOutOfRect(player, rect);
    }
    for (const stump of this.layer.stumps) {
      this._pushOutOfCircle(player, stump.x, stump.y, stump.collider);
    }
    // Oyuncuların yerleştirdiği duvar/çit gibi katı yapılar.
    if (this.scene.placed && typeof this.scene.placed.resolveCollisions === 'function') {
      this.scene.placed.resolveCollisions();
    }
  }

  // Oyuncuyu dikdörtgenin dışına, en kısa yöne iterek çıkarır. İçeride
  // sıkışmışsa (distance 0) en yakın kenardan dışarı taşır; böylece asla
  // kilitlenip kalmaz.
  _pushOutOfRect(player, rect) {
    const feetX = player.x;
    const feetY = player.y + FEET_OFFSET;

    // Açılı kutu (OBB): ayak noktasını kutunun yerel uzayına taşıyıp klasik
    // daire–kutu çözümünü orada uygular, sonucu dünya uzayına geri çevirir.
    // Açı 0 ise bu dalga hiç çalışmaz (eski AABB davranışı birebir korunur).
    if (rect.angle) {
      const cos = Math.cos(rect.angle);
      const sin = Math.sin(rect.angle);
      const hw = rect.w / 2;
      const hh = rect.h / 2;
      const dx = feetX - rect.cx;
      const dy = feetY - rect.cy;
      // Dünya → yerel (kutu merkezinde, -angle kadar döndür).
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      // Uzak kutuları karekökten önce ele: çarpışma taraması her karede döner.
      if (Math.abs(lx) > hw + PLAYER_RADIUS || Math.abs(ly) > hh + PLAYER_RADIUS) return;
      const closestX = Math.max(-hw, Math.min(lx, hw));
      const closestY = Math.max(-hh, Math.min(ly, hh));
      const ddx = lx - closestX;
      const ddy = ly - closestY;
      const distanceSq = ddx * ddx + ddy * ddy;
      if (distanceSq >= PLAYER_RADIUS * PLAYER_RADIUS) return;
      const distance = Math.sqrt(distanceSq);

      let newLx;
      let newLy;
      if (distance > 0.001) {
        const push = (PLAYER_RADIUS - distance) / distance;
        newLx = lx + ddx * push;
        newLy = ly + ddy * push;
      } else {
        // Ayak kutusunun içinde: yerel uzayda en yakın kenardan dışarı it.
        const outLeft = lx + hw;
        const outRight = hw - lx;
        const outTop = ly + hh;
        const outBottom = hh - ly;
        const min = Math.min(outLeft, outRight, outTop, outBottom);
        if (min === outTop) { newLx = lx; newLy = ly - outTop - PLAYER_RADIUS; }
        else if (min === outBottom) { newLx = lx; newLy = ly + outBottom + PLAYER_RADIUS; }
        else if (min === outLeft) { newLx = lx - outLeft - PLAYER_RADIUS; newLy = ly; }
        else { newLx = lx + outRight + PLAYER_RADIUS; newLy = ly; }
      }
      // Yerel → dünya (angle kadar döndür) ve oyuncuya uygula.
      const ndx = newLx * cos - newLy * sin;
      const ndy = newLx * sin + newLy * cos;
      player.x = Math.round(rect.cx + ndx);
      player.y = Math.round(rect.cy + ndy - FEET_OFFSET);
      return;
    }

    // AABB erken eleme: çoğu collider oyuncudan uzaktır.
    if (
      feetX < rect.x - PLAYER_RADIUS || feetX > rect.x + rect.w + PLAYER_RADIUS ||
      feetY < rect.y - PLAYER_RADIUS || feetY > rect.y + rect.h + PLAYER_RADIUS
    ) return;

    const closestX = Math.max(rect.x, Math.min(feetX, rect.x + rect.w));
    const closestY = Math.max(rect.y, Math.min(feetY, rect.y + rect.h));
    const dx = feetX - closestX;
    const dy = feetY - closestY;
    const distanceSq = dx * dx + dy * dy;

    if (distanceSq >= PLAYER_RADIUS * PLAYER_RADIUS) return;
    const distance = Math.sqrt(distanceSq);

    if (distance > 0.001) {
      const push = (PLAYER_RADIUS - distance) / distance;
      player.x = Math.round(feetX + dx * push);
      player.y = Math.round(feetY + dy * push - FEET_OFFSET);
      return;
    }

    // Ayak noktası dikdörtgenin tam içinde: en yakın kenara doğru çıkar.
    const outLeft = feetX - rect.x;
    const outRight = rect.x + rect.w - feetX;
    const outTop = feetY - rect.y;
    const outBottom = rect.y + rect.h - feetY;
    const min = Math.min(outLeft, outRight, outTop, outBottom);
    if (min === outTop) {
      player.y = Math.round(rect.y - PLAYER_RADIUS - FEET_OFFSET);
    } else if (min === outBottom) {
      player.y = Math.round(rect.y + rect.h + PLAYER_RADIUS - FEET_OFFSET);
    } else if (min === outLeft) {
      player.x = Math.round(rect.x - PLAYER_RADIUS);
    } else {
      player.x = Math.round(rect.x + rect.w + PLAYER_RADIUS);
    }
  }

  _pushOutOfCircle(player, cx, cy, radius) {
    const feetX = player.x;
    const feetY = player.y + FEET_OFFSET;
    const dx = feetX - cx;
    const dy = feetY - cy;
    const minDistance = (radius || 12) + 13;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq >= minDistance * minDistance) return;
    const distance = Math.sqrt(distanceSq);
    const factor = distance > 0.001 ? (minDistance - distance) / distance : 0;
    const nx = distance > 0.001 ? dx * factor : 0;
    const ny = distance > 0.001 ? dy * factor : -minDistance;
    player.x = Math.round(player.x + nx);
    player.y = Math.round(player.y + ny);
  }
}