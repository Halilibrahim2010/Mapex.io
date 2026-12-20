// Ana menü arka planındaki ortam yaratıkları: yalnızca shared/creatures.json (enemies)
// içindeki zaman penceresi (startTime/endTime) uygunsa görünürler. Sunucu
// yokken menüde de dünya canlı görünsün diye tamamen istemci taraflıdır.
import { createCharAnims } from '../animations/CharAnims.js';
import { getEnemyDefs, getEnemiesGlobal } from '../core/ObjectDefs.js';
import { sortedDepth } from '../world/Depth.js';

export function timeToMinutes(value) {
  if (!value || typeof value !== 'string') return 0;
  const parts = value.split(':');
  const hours = parseInt(parts[0], 10);
  const minutes = parseInt(parts[1], 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0;
  return hours * 60 + minutes;
}

export function isInTimeRange(current, start, end) {
  if (start === end) return true;
  if (start < end) return current >= start && current < end;
  // Gece yarısını aşan aralık (örn. 18:30 -> 04:00)
  return current >= start || current < end;
}

export function clockTextToMinutes(text) {
  return timeToMinutes(String(text || '00:00'));
}

export function isEnemySpawnActive(def, minutes) {
  const spawn = def && def.spawn;
  if (!spawn) return false;
  if (!spawn.startTime && !spawn.endTime) return true;
  const start = timeToMinutes(spawn.startTime);
  const end = timeToMinutes(spawn.endTime);
  return isInTimeRange(minutes, start, end);
}

export class MenuBackdrop {
  constructor(scene, config = {}) {
    this.scene = scene;
    this.config = config;
    this.creatures = [];
    this.spawnTimer = Math.min(1800, Math.max(300, Number(config.creatureIntervalMs) || 4200) * 0.35);
    this.maxCreatures = Math.max(0, Math.floor(Number(config.creatureMax) || 0));
    this.intervalMs = Math.max(500, Number(config.creatureIntervalMs) || 4200);
    this.lifetimeMs = Math.max(1500, Number(config.creatureLifetimeMs) || 14000);
  }

  _eligibleDefs(minutes) {
    const defs = getEnemyDefs() || {};
    const list = [];
    for (const [name, def] of Object.entries(defs)) {
      if (!def || !def.spawn) continue;
      if (isEnemySpawnActive(def, minutes)) list.push({ name, def });
    }
    return list;
  }

  update(deltaMs, minutes) {
    if (this.maxCreatures <= 0) return;
    const scene = this.scene;
    if (!scene || !scene.add || typeof scene.add.sprite !== 'function') return;
    const dt = Math.max(0, Math.min(100, Number(deltaMs) || 16.7)) / 1000;
    const currentMinutes = Number.isFinite(Number(minutes))
      ? Number(minutes)
      : clockTextToMinutes(scene.dayNight && scene.dayNight.formatClock
        ? scene.dayNight.formatClock()
        : '00:00');

    this.spawnTimer -= Number(deltaMs) || 16.7;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = this.intervalMs * (0.75 + Math.random() * 0.5);
      if (this.creatures.length < this.maxCreatures) {
        this.spawnOne(currentMinutes);
      }
    }

    const cam = scene.cameras.main;
    const scrollX = cam ? cam.scrollX : 0;
    const scrollY = cam ? cam.scrollY : 0;
    const viewW = cam && Number(cam.width) > 0 ? cam.width : 1280;
    for (let i = this.creatures.length - 1; i >= 0; i--) {
      const creature = this.creatures[i];
      creature.ageMs += Number(deltaMs) || 16.7;
      creature.sprite.x += creature.vx * dt;
      creature.sprite.y += creature.vy * dt;
      if (creature.sprite.setFlipX) creature.sprite.setFlipX(creature.vx < 0);
      const depth = sortedDepth(creature.sprite.y + 34, scrollY);
      if (creature.sprite.setDepth) creature.sprite.setDepth(depth);
      const offscreen = creature.sprite.x < scrollX - 180 ||
        creature.sprite.x > scrollX + viewW + 180;
      if (creature.ageMs >= creature.lifeMs || offscreen) {
        if (creature.sprite.destroy) creature.sprite.destroy();
        this.creatures.splice(i, 1);
      }
    }
  }

  spawnOne(minutes) {
    const scene = this.scene;
    if (!scene || typeof scene.add.sprite !== 'function') return null;
    const eligible = this._eligibleDefs(minutes);
    if (!eligible.length) return null;
    const pick = eligible[Math.floor(Math.random() * eligible.length)];
    const def = pick.def || {};
    const charKey = def.charKey || 'char1';
    try {
      createCharAnims(scene, charKey);
    } catch (error) { /* animasyonlar yoksa da temel sprite çizilebilir */ }
    const cam = scene.cameras.main;
    const viewW = cam && Number(cam.width) > 0 ? cam.width : 1280;
    const viewH = cam && Number(cam.height) > 0 ? cam.height : 720;
    const scrollX = cam ? cam.scrollX : 0;
    const scrollY = cam ? cam.scrollY : 0;
    const scaleCfg = (getEnemiesGlobal() || {}).render || {};
    const scale = Number(scaleCfg.scale) > 0 ? Number(scaleCfg.scale) : 3;
    const x = scrollX + viewW * (0.15 + Math.random() * 0.7);
    const y = scrollY + viewH * (0.48 + Math.random() * 0.3);
    let sprite;
    try {
      sprite = scene.add.sprite(x, y, charKey);
      if (sprite.setScale) sprite.setScale(scale);
      if (sprite.setDepth) sprite.setDepth(sortedDepth(y + 34, scrollY));
      if (sprite.play && scene.anims && scene.anims.exists && scene.anims.exists(`${charKey}_walk`)) {
        sprite.play(`${charKey}_walk`, true);
      }
    } catch (error) {
      return null;
    }
    const speed = 18 + Math.random() * 26;
    const dir = Math.random() < 0.5 ? -1 : 1;
    const creature = {
      name: pick.name,
      sprite,
      vx: dir * speed,
      vy: (Math.random() - 0.5) * 6,
      ageMs: 0,
      lifeMs: this.lifetimeMs * (0.8 + Math.random() * 0.4)
    };
    this.creatures.push(creature);
    return creature;
  }

  clear() {
    for (const creature of this.creatures) {
      if (creature.sprite && creature.sprite.destroy) creature.sprite.destroy();
    }
    this.creatures = [];
  }
}
