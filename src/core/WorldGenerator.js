// Deterministik dünya üretimi: her chunk'ın içeriği chunk tohumundan türetilir,
// böylece tüm istemciler aynı nesneleri görür. Üretilecek nesne türleri ve
// oranları tamamen shared/world.json'daki "spawn" alanından gelir; hesaplama
// kuralları sunucuyla ortak shared/worldRules.js'ten gelir.
import { getGameData } from './ObjectDefs.js';
import {
  randomAt,
  biomeAt,
  biomeDef,
  biomeSpawnMultiplier,
  formatTileNumber,
  groundBlockIsDesert,
  groundTileAtCell,
  groundTextureAtCell,
  generateObjects
} from './SharedRules.js';

export class WorldGenerator {
  constructor(chunkSize, tileSize) {
    this.chunkSize = chunkSize;
    this.tileSize = tileSize;
    this.worldSize = chunkSize * tileSize;
    this.cache = new Map();
    this.data = getGameData();
    this.renderConfig = this.data.render;
    this.biomeConfig = this.data.biomes || null;
    this.terrainConfig = this.data.terrain || null;
    this._groundTileCache = new Map();
    // MainScene bunu TerrainSystem.isWaterAt'a bağlar; su kontrolü için kullanılır.
    this.isWaterAt = null;
  }

  // --- Biyomlar ------------------------------------------------------------
  // Chunk koordinatından deterministik biyom seçer (sunucuyla ortak kural).
  biomeAt(chunkX, chunkY) {
    return biomeAt(this.biomeConfig, chunkX, chunkY);
  }

  biomeDef(biomeId) {
    return biomeDef(this.biomeConfig, biomeId);
  }

  // Biyomda bir nesne türünün spawn çarpanı (tanımlı değilse 1).
  biomeSpawnMultiplier(biomeId, objectId) {
    return biomeSpawnMultiplier(this.biomeConfig, biomeId, objectId);
  }

  // Chunk'ın varsayılan zemin dokusu: biyom tanımındaki karo, yoksa genel karo.
  groundTextureAt(chunkX, chunkY) {
    const biome = this.biomeDef(this.biomeAt(chunkX, chunkY));
    const ground = (biome && biome.ground) || (this.terrainConfig && this.terrainConfig.ground);
    if (!ground || !ground.atlas) return this.renderConfig ? this.renderConfig.fallbackTile : '';
    return ground.atlas.replace('{n}', formatTileNumber(ground.n));
  }

  // Karo bazlı zemin görseli: eski FieldsTile tileseti 32px kaynaktan 2x
  // ölçekle 64x64 çizilir ve 2x2 mantıksal karoyu kaplar (kırpma yoktur).
  // Çöl ↔ doğal geçiş 2x2 bloklar halinde zikzaklı ve iç içe geçebilir.
  groundTileAtCell(chunkX, chunkY, col, row) {
    const key = `${chunkX},${chunkY}`;
    let tiles = this._groundTileCache.get(key);
    if (!tiles) {
      tiles = new Array(this.chunkSize * this.chunkSize);
      this._groundTileCache.set(key, tiles);
    }
    const index = row * this.chunkSize + col;
    if (tiles[index] !== undefined) return tiles[index];
    const tile = groundTileAtCell(
      this.biomeConfig,
      this.terrainConfig && this.terrainConfig.ground,
      this.chunkSize,
      chunkX,
      chunkY,
      col,
      row
    );
    tiles[index] = tile;
    return tile;
  }

  // Geriye uyumlu metin anahtarı.
  groundTextureAtCell(chunkX, chunkY, col, row) {
    const tile = this.groundTileAtCell(chunkX, chunkY, col, row);
    if (tile.frame === null || tile.frame === undefined) return tile.texture;
    return tile.texture + '#' + tile.frame +
      (tile.flipX ? 'x' : '') + (tile.flipY ? 'y' : '');
  }

  // Chunk + salt için tohumlu rastgele üretici (göl, çim gibi özel üretimler).
  randomAt(chunkX, chunkY, salt = 0) {
    return randomAt(chunkX, chunkY, salt);
  }

  _cached(key, producer) {
    if (this.cache.has(key)) return this.cache.get(key);
    const value = producer();
    this.cache.set(key, value);
    return value;
  }

  // Tüm veri odaklı nesne türlerini tek seferde üretir (chunk başına).
  generateObjects(chunkX, chunkY) {
    const key = `objects:${chunkX},${chunkY}`;
    return this._cached(key, () => generateObjects({
      objects: this.data.defs,
      biomeConfig: this.biomeConfig,
      chunkSize: this.chunkSize,
      tileSize: this.tileSize,
      worldSize: this.worldSize,
      chunkX,
      chunkY,
      isWaterAt: this.isWaterAt,
      ruinConfig: this.terrainConfig && this.terrainConfig.ruins
    }));
  }

  // Zemin: çim örtüsü ve karoları JSON'daki render ayarından gelir.
  generateGround(chunkX, chunkY) {
    const key = `ground:${chunkX},${chunkY}`;
    return this._cached(key, () => {
      const rnd = this.randomAt(chunkX, chunkY, 9);
      const cfg = this.renderConfig;
      const biomeId = this.biomeAt(chunkX, chunkY);
      const biome = this.biomeDef(biomeId);
      const grassCfg = (biome && biome.grass) || {};
      // Çöl çarpanı chunk'ın tamamını değil, yalnızca çöl karolarını eler;
      // böylece çöl içindeki doğal ceplerde çim kalabilir.
      const chanceMult = biomeId === 'desert'
        ? 1 : (grassCfg.chanceMultiplier === undefined
          ? 1 : Math.max(0, Number(grassCfg.chanceMultiplier) || 0));
      const densityMult = biomeId === 'desert'
        ? 1 : (grassCfg.densityMultiplier === undefined
          ? 1 : Math.max(0, Number(grassCfg.densityMultiplier) || 0));
      const grassChance = Math.min(1, Math.max(0, Number(cfg.grassChance) * chanceMult));
      const grassDensity = Math.min(1, Math.max(0, Number(cfg.grassDensity) * densityMult));
      const startX = chunkX * this.worldSize;
      const startY = chunkY * this.worldSize;
      const items = [];
      if (grassChance <= 0 || grassDensity <= 0) return items;

      for (let row = 0; row < this.chunkSize; row++) {
        for (let col = 0; col < this.chunkSize; col++) {
          const gx = chunkX * this.chunkSize + col;
          const gy = chunkY * this.chunkSize + row;
          const desertTile = groundBlockIsDesert(this.biomeConfig, this.chunkSize, gx, gy);
          if (rnd() >= grassChance) continue;
          if (desertTile) {
            // RNG akışını koru: çim yoğunluk zarını yine tüket ama ekleme.
            rnd();
            continue;
          }
          if (rnd() >= grassDensity) continue;
          items.push({
            x: startX + col * this.tileSize,
            y: startY + row * this.tileSize,
            variant: 1 + Math.floor(rnd() * cfg.grassCells),
            row,
            col
          });
        }
      }
      return items;
    });
  }
}
