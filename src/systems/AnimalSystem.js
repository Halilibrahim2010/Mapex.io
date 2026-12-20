import { Animal } from "../entities/Animal.js";
import { getWildlifeGlobal } from "../core/ObjectDefs.js";

function nowMs() {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

// İstemci tarafı vahşi hayat görüntüleyicisi: sunucudan (veya offline modda
// LocalServer'dan) gelen hayvan karelerini arayüzde tutar ve yumuşatır.
export class AnimalSystem {
  constructor(scene) {
    this.scene = scene;
    this.animals = new Map(); // id -> Animal
  }

  // Beklenen kare: { t, animals: [{ id, name, x, y, vx, vy, anim, health, dead }] }
  sync(payload) {
    if (!payload) return;
    const list = Array.isArray(payload) ? payload : payload.animals || [];
    const incoming = new Set();
    for (const data of list) {
      if (!data || !data.id) continue;
      incoming.add(data.id);
      const existing = this.animals.get(data.id);
      if (existing) {
        existing.setServerState(data);
        continue;
      }
      try {
        this.animals.set(data.id, new Animal(this.scene, data.x, data.y, data));
      } catch (error) {
        // Eksik/atanmamış sprite: tür görünmez ama oyun akmasın.
        this.animals.delete(data.id);
      }
    }
    for (const [id, animal] of this.animals) {
      if (incoming.has(id)) continue;
      animal.destroy();
      this.animals.delete(id);
    }
  }

  // Tıklanan dünya noktasındaki en yakın hayvan (av için).
  pickAt(worldX, worldY) {
    const render = getWildlifeGlobal().render || {};
    const defaultRx = Number(render.clickRadius) || 34;
    const defaultRy = Number(render.clickRadiusY) || Math.max(defaultRx, defaultRx * 1.4);
    let best = null;
    let bestScore = Infinity;
    for (const animal of this.animals.values()) {
      if (animal.dead || animal.health <= 0) continue;
      const own = (animal.def && animal.def.render) || {};
      const rx = Number(own.clickRadius) > 0 ? Number(own.clickRadius) : defaultRx;
      const ry = Number(own.clickRadiusY) > 0 ? Number(own.clickRadiusY) : defaultRy;
      const nx = (worldX - animal.x) / rx;
      const ny = (worldY - (animal.y - 4)) / ry;
      const score = nx * nx + ny * ny;
      if (score <= 1 && score < bestScore) {
        bestScore = score;
        best = animal;
      }
    }
    return best;
  }

  update(deltaMs = 16.7) {
    // Map doğrudan gezilir: Array.from her karede kopya üretmez. Geçerli
    // girdiyi silmek JavaScript'te güvenlidir.
    for (const [id, animal] of this.animals) {
      // Ölüm animasyonu biten beden kendini yok eder: haritadan düşür.
      if (animal.interpolate(deltaMs)) this.animals.delete(id);
    }
  }

  clear() {
    for (const animal of this.animals.values()) animal.destroy();
    this.animals.clear();
  }
}
