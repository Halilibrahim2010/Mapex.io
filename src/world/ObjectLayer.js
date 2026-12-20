// Dünyadaki nesneler (taş, kaya, ağaç, çiçek, lamba…) tek katmanda yaşar.
// Hangi türün nasıl çizileceği tamamen shared/world.json'dan gelir:
// yeni bir nesne eklemek için buraya kod yazmak GEREKMEZ.
import { eachChunkInWindow } from '../world/WindowHelper.js';
import { getObjectDef, getGameData, resolveCollider, resolveGroundOffset } from '../core/ObjectDefs.js';
import { tileIsDesertAtWorld } from '../core/SharedRules.js';
import { depthOffsetForScroll, sortedDepth } from './Depth.js';

const SHADOW_DEPTH = 1;

export class ObjectLayer {
  constructor(scene, generator, terrain, removed) {
    this.scene = scene;
    this.gen = generator;
    this.terrain = terrain;
    this.removed = removed; // kind → Set(id)
    this.records = new Map(); // id → kayıt (görsel + veri)
    this._ySorted = new Set(); // y-sort kullanan kayıt id'leri
    this.colliders = new Map(); // id → { x, y, w, h } (sadece obstacle türleri)
    this.lights = new Map(); // id → { x, y, radius, strength } (gece ışığı yayanlar)
    this.stumps = []; // kesilen ağaçlardan kalan gövdeler
    this._lastX = null;
    this._lastY = null;
    this._lastDepthOffset = null;
    this.types = getGameData().defs;
  }

  update(cx, cy) {
    if (cx === this._lastX && cy === this._lastY) return;
    this._lastX = cx;
    this._lastY = cy;

    const visible = new Set();
    eachChunkInWindow(cx, cy, this.scene.RENDER_DISTANCE, (chunkX, chunkY) => {
      const perType = this.gen.generateObjects(chunkX, chunkY);
      for (const [type, list] of Object.entries(perType)) {
        for (const data of list) {
          const id = `${type}:${chunkX},${chunkY}:${data.index}`;
          if (this.removed[type] && this.removed[type].has(id)) continue;
          visible.add(id);
          if (!this.records.has(id)) this._build(id, type, data);
        }
      }
    });

    for (const [id, record] of this.records) {
      if (visible.has(id)) continue;
      this._destroy(id, record);
    }
  }

  _build(id, type, data) {
    const def = getObjectDef(type);
    if (!def) return;
    const { sprite, shadow, groundY, ySort, depth } = this._createSprite(def, data);
    const record = {
      id,
      type,
      def,
      data,
      sprite,
      shadow,
      groundY,
      ySort: Boolean(ySort && sprite),
      _lastDepth: depth,
      progress: 0,
      interruptible: def.kind !== 'decor',
      harvestable: def.choppable,
      pickupable: def.pickable
    };
    this.records.set(id, record);
    if (record.ySort) this._ySorted.add(id);

    // Çarpışma kutusu nesnenin AYAK İZİDİR: yere basan noktaya göre
    // ortalanır, genişliği/derinliği box.w/box.h ile verilir.
    // Varyant tanımlıysa (örn. Log1–Log4) o PNG'ye ait box kullanılır.
    // box.angle (derece) kutuyu merkezde döndürür; box.left/top lokal ofseti,
    // box.offsetY dikey kaydırır.
    const colliderDef = resolveCollider(def, data.texture);
    const box = colliderDef && colliderDef.box;
    if (box) {
      const w = box.w;
      const h = box.h;
      const left = Number.isFinite(box.left) ? box.left : 0;
      const top = Number.isFinite(box.top) ? box.top : 0;
      const offsetY = Number.isFinite(box.offsetY) ? box.offsetY : 0;
      const angle = Number.isFinite(box.angle) ? Phaser.Math.DegToRad(box.angle) : 0;
      const cx = data.x + left;
      const cy = groundY + top - h / 2 + offsetY;
      const collider = {
        x: cx - w / 2,
        y: cy - h / 2,
        w,
        h,
        cx,
        cy,
        angle
      };
      record.collider = collider;
      this.colliders.set(id, collider);
    }
    if (def.light) {
      this.lights.set(id, { x: data.x, y: data.y, radius: def.light.radius, strength: def.light.strength });
    }
  }

  _createSprite(def, data) {
    const texture = data.texture || def.textures[0];
    if (!texture) return { sprite: null, shadow: null, groundY: 0, ySort: false, depth: 0 };
    const sprite = this.scene.add.image(data.x, data.y, texture);
    const origin = def.sprite.origin;
    sprite.setOrigin(origin === undefined ? 0.5 : origin,
      def.sprite.originY === undefined ? 0.5 : def.sprite.originY);
    if (def.sprite.scale) sprite.setScale(def.sprite.scale);
    // groundOffset: sprite merkezinden yere dokunana kadar olan mesafe (px).
    // Gölge ve çarpışma kutusu bu ortak "yer çizgisine" göre hizalanır.
    // Varyant (PNG) başına farklı olabilir — Log1–Log4 gibi.
    const groundOffset = resolveGroundOffset(def, data.texture);
    const groundY = data.y + groundOffset;
    const ySort = !!(def && def.sprite && Number.isFinite(def.sprite.depth) && def.sprite.depth >= 3000);
    const depth = this._resolveDepth(def, groundY);
    sprite.setDepth(depth);
    const shadow = this._createShadow(def, data.x, groundY);
    if (shadow) shadow.setDepth(SHADOW_DEPTH);
    return { sprite, shadow, groundY, ySort, depth };
  }

  _resolveDepth(def, groundY) {
    if (!def || !def.sprite || !Number.isFinite(def.sprite.depth)) return 0;
    return def.sprite.depth >= 3000 ? this._sortDepth(groundY) : def.sprite.depth;
  }

  // Gölge: tanımdaki "shadow" bloğu varsa nesnenin AYAKLARININ ALTINA,
  // nesnenin hemen ARKASINA (depth - 1) yumuşak bir leke çizilir.
  // Hangi gölge asset'inin (1..6) kullanılacağı ve ne kadar yayılacağı
  // tamamen JSON'dan gelir; kodda nesne adı geçmez.
  _isDesertAt(x, y) {
    const gen = this.gen || (this.terrain && this.terrain.generator) || null;
    const cfg = gen && gen.biomeConfig;
    if (!cfg) return false;
    const chunkSize = Math.max(1, Number(gen.chunkSize) || 16);
    const tileSize = Math.max(1, Number(gen.tileSize) || 32);
    return tileIsDesertAtWorld(cfg, chunkSize, tileSize, x, y);
  }

  _createShadow(def, x, groundY) {
    const shadow = def.shadow;
    const texture = def.shadowTexture;
    if (!shadow || !texture || !this.scene.textures.exists(texture)) return null;
    // Çöl karolarında gölge oluşmaz.
    if (this._isDesertAt(x, groundY)) return null;
    // offsetY yer çizgisinden ölçülür; 0 gölgeyi tam ayağın üstüne oturtur.
    const sprite = this.scene.add.image(x + (shadow.offsetX || 0), groundY + (shadow.offsetY || 0), texture);
    if (shadow.width && shadow.height) sprite.setDisplaySize(shadow.width, shadow.height);
    const scale = def && def.sprite && Number.isFinite(def.sprite.scale) ? def.sprite.scale : 1;
    if (scale !== 1) sprite.setScale(scale);
    if (shadow.alpha !== undefined) sprite.setAlpha(shadow.alpha);
    sprite.setOrigin(0.5, 0.5);
    return sprite;
  }

  // Y-sort: nesne ayağı kameraya göre derinlik alır (ağaçlar oyuncunun önünde/arkasında).
  _sortDepth(feetY) {
    return sortedDepth(feetY, this.scene.cameras.main.scrollY);
  }

  refreshDepths() {
    // Tüm y-sort derinlikleri ortak kova ofsetini kullanır. Kamera aynı 512px
    // kovasında kaldıkça sıralama değişmez; bu yüzden her karede nesne
    // depth'lerini yeniden yazmayız, yalnızca kova sınırı geçilince bir kez.
    const scrollY = this.scene.cameras.main.scrollY;
    const offset = depthOffsetForScroll(scrollY);
    if (this._lastDepthOffset === offset) return;
    this._lastDepthOffset = offset;
    for (const id of this._ySorted) {
      const record = this.records.get(id);
      if (!record || !record.sprite) continue;
      const depth = 3000 + Math.round(record.groundY) - offset;
      if (record._lastDepth !== depth) {
        record._lastDepth = depth;
        record.sprite.setDepth(depth);
      }
    }
  }

  // Kırılan/kesilen nesne: görsel bırakır (stump), eşya düşürür.
  remove(id) {
    const record = this.records.get(id);
    if (!record) return null;
    const def = record.def;
    const x = record.data.x;
    const y = record.data.y;
    const groundY = record.groundY;
    this._destroy(id, record);
    if (def.stump) this._createStump(def, x, groundY);
    const drop = def.drop ? { itemId: def.drop.itemId, count: def.drop.count, x, y } : null;
    return { x, y, drop };
  }

  // Kalıntı (stump) nesnenin yer çizgisine oturur: artık havada durmaz.
  _createStump(def, x, groundY) {
    const texture = def.stumpTexture;
    if (!texture || !this.scene.textures.exists(texture)) return;
    const stump = def.stump;
    const sx = x + (stump.offsetX || 0);
    const sy = groundY + (stump.offsetY || 0);
    const shadow = this._createShadowFrom(stump.shadow || def.shadow, sx, sy);
    const sprite = this.scene.add.image(sx, sy, texture)
      .setScale(stump.scale || 1)
      .setDepth(def.sprite.depth === 3000 ? 2 : def.sprite.depth);
    if (shadow) shadow.setDepth(sprite.depth - 1);
    this.stumps.push({ sprite, shadow, x, y: groundY, collider: stump.collider });
  }

  // Verilen gölge bloğundan sprite üretir (stump gibi yerel gölgeler için).
  _createShadowFrom(shadow, x, y) {
    if (!shadow) return null;
    if (this._isDesertAt(x, y)) return null;
    const texture = this._shadowFile(shadow);
    if (!texture || !this.scene.textures.exists(texture)) return null;
    const sprite = this.scene.add.image(x + (shadow.offsetX || 0), y + (shadow.offsetY || 0), texture);
    if (shadow.width && shadow.height) sprite.setDisplaySize(shadow.width, shadow.height);
    if (shadow.alpha !== undefined) sprite.setAlpha(shadow.alpha);
    return sprite;
  }

  _shadowFile(shadow) {
    return shadow.atlas ? shadow.atlas.replace('{n}', String(shadow.n)) : null;
  }

  _destroy(id, record) {
    if (record.sprite) record.sprite.destroy();
    if (record.shadow) record.shadow.destroy();
    this.records.delete(id);
    this._ySorted.delete(id);
    this.colliders.delete(id);
    this.lights.delete(id);
  }

  // /reset-server sonrası: tüm görsel kayıtları ve kütük kalıntılarını temizle,
  // chunk önbelleğini sıfırla ki bir sonraki karede dünya yeniden kurulsun.
  reset() {
    for (const [id, record] of Array.from(this.records)) this._destroy(id, record);
    for (const stump of this.stumps) {
      if (stump.sprite) stump.sprite.destroy();
      if (stump.shadow) stump.shadow.destroy();
    }
    this.stumps = [];
    this._ySorted.clear();
    this._lastX = null;
    this._lastY = null;
    this._lastDepthOffset = null;
  }

  get(id) {
    return this.records.get(id) || null;
  }

  markRemoved(id) {
    const record = this.records.get(id);
    if (!record) return null;

    if (!this.removed[record.type]) {
      this.removed[record.type] = new Set();
    }

    this.removed[record.type].add(id);

    return this.remove(id);
  }


  // Kırma/hedefleme arayüzü: verilen dünya noktasına denk gelen en yakın nesne.
  pick(worldX, worldY, predicate) {
    let best = null;
    let bestDistance = Infinity;
    for (const record of this.records.values()) {
      if (predicate && !predicate(record)) continue;
      const hit = this._hitTest(record, worldX, worldY);
      if (!hit) continue;
      const dx = worldX - record.data.x;
      const dy = worldY - record.data.y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = record;
      }
    }
    return best;
  }

  // Hedefleme alani sprite merkezi degil nesnenin hitbox/ayak izidir:
  // agacin govdesine (hitbox'a) tiklanir, yapraklarina degil. Collider'i
  // olmayan nesnelerde eski harvest.hitHalfWidth yedegi kullanilir.
  _hitTest(record, worldX, worldY) {
    const harvest = record.def.harvest;
    if (!harvest) return false;
    const padding = Number.isFinite(Number(harvest.hitPadding)) ? Number(harvest.hitPadding) : 4;
    const collider = record.collider;
    if (collider) {
      if (collider.angle) {
        const cos = Math.cos(collider.angle);
        const sin = Math.sin(collider.angle);
        const dx = worldX - collider.cx;
        const dy = worldY - collider.cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        return Math.abs(lx) <= collider.w / 2 + padding && Math.abs(ly) <= collider.h / 2 + padding;
      }
      return (
        worldX >= collider.x - padding &&
        worldX <= collider.x + collider.w + padding &&
        worldY >= collider.y - padding &&
        worldY <= collider.y + collider.h + padding
      );
    }
    const dx = Math.abs(worldX - record.data.x);
    const dy = worldY - record.data.y;
    return dx <= harvest.hitHalfWidth && dy >= -40 && dy <= 40;
  }

  // Oyuncunun ayak noktasindan nesnenin hitbox'ina en kisa mesafe.
  distanceToRecord(record, worldX, worldY) {
    const collider = record.collider;
    if (!collider) {
      return Math.hypot(worldX - record.data.x, worldY - record.data.y);
    }
    let lx = worldX - collider.cx;
    let ly = worldY - collider.cy;
    if (collider.angle) {
      const cos = Math.cos(collider.angle);
      const sin = Math.sin(collider.angle);
      const rx = lx * cos + ly * sin;
      const ry = -lx * sin + ly * cos;
      lx = rx;
      ly = ry;
    }
    const dx = Math.max(Math.abs(lx) - collider.w / 2, 0);
    const dy = Math.max(Math.abs(ly) - collider.h / 2, 0);
    return Math.hypot(dx, dy);
  }

  // Türün etkileşim türüne göre ilk aday (toplanabilir eşya için).
  pickClosestByKind(worldX, worldY, kind) {
    return this.pick(worldX, worldY, (record) => record.def.kind === kind);
  }

  all() {
    return this.records.values();
  }
}