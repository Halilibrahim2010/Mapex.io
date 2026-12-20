// Arazi yardımcıları: göller ve su sorgusu. Göller chunk'a göre deterministiktir
// (JSON'daki terrain.lake ayarlarıyla üretilir) ve suya girilemez. Üretim
// kuralları sunucuyla ortak shared/worldRules.js'ten gelir.
import { getGameData } from '../core/ObjectDefs.js';
import {
  lakesAt as sharedLakesAt,
  waterDepthAt,
  waterInfoAt,
  isWaterAtPoint
} from '../core/SharedRules.js';

export class TerrainSystem {
  constructor(generator) {
    this.gen = generator;
    this.chunkSize = generator.chunkSize;
    this.tileSize = generator.tileSize;
    this.lake = getGameData().terrain.lake;
    this.cache = new Map();
  }

  // Biyom sorgulari: secim WorldGenerator'dadir; zemin/katmanlar buradan da
  // ayni sonucu okur (istemci-sunucu determinizmi korunur).
  biomeAt(chunkX, chunkY) {
    return this.gen.biomeAt(chunkX, chunkY);
  }

  biomeDefOf(chunkX, chunkY) {
    return this.gen.biomeDef(this.biomeAt(chunkX, chunkY));
  }

  groundTextureAt(chunkX, chunkY) {
    return this.gen.groundTextureAt(chunkX, chunkY);
  }

  groundTextureAtCell(chunkX, chunkY, col, row) {
    return this.gen.groundTextureAtCell(chunkX, chunkY, col, row);
  }

  groundTileAtCell(chunkX, chunkY, col, row) {
    return this.gen.groundTileAtCell(chunkX, chunkY, col, row);
  }

  // Chunk içindeki göller; her göl 1-3 daireden oluşan düzensiz bir şekildir.
  lakesAt(chunkX, chunkY) {
    const key = `lakes:${chunkX},${chunkY}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const lakes = sharedLakesAt(this.chunkSize, this.lake, chunkX, chunkY);
    this.cache.set(key, lakes);
    return lakes;
  }

  // Dünya koordinatındaki nokta su mu? (oyuncu hareketi bunu kullanır)
  // Su collider'ı kıyıya doğru pay eklenerek genişletilir; oyuncu kenara
  // sürtünüp suya giremez.
  isWaterAt(worldX, worldY) {
    const isTileWater = (tx, ty) => {
      const chunkX = Math.floor(tx / this.chunkSize);
      const chunkY = Math.floor(ty / this.chunkSize);
      return this.waterDepthAt(
        chunkX, chunkY,
        tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize
      ) >= 0;
    };
    return isWaterAtPoint(worldX, worldY, this.tileSize, isTileWater);
  }

  // Karonun göl derinliği: 0 (kıyı) .. 1 (en derin). Suda değilse -1.
  waterDepthAt(chunkX, chunkY, col, row) {
    return waterDepthAt(this.lakesAt(chunkX, chunkY), col, row);
  }

  // Karonun su bilgisi: { depth, kind } (kind: lake / large / sea).
  waterInfoAt(chunkX, chunkY, col, row) {
    return waterInfoAt(this.lakesAt(chunkX, chunkY), col, row);
  }

  // Dünya koordinatındaki su türü ('lake' | 'large' | 'sea' | null).
  waterKindAt(worldX, worldY) {
    const tx = Math.floor((Number(worldX) || 0) / this.tileSize);
    const ty = Math.floor((Number(worldY) || 0) / this.tileSize);
    const chunkX = Math.floor(tx / this.chunkSize);
    const chunkY = Math.floor(ty / this.chunkSize);
    return this.waterInfoAt(chunkX, chunkY, tx - chunkX * this.chunkSize, ty - chunkY * this.chunkSize).kind;
  }
}
