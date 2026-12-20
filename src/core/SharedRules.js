// Tarayıcı ESM sarmalayıcısı: ortak kurallar tek kaynak shared/worldRules.js'te
// yaşar; burada yalnızca global API'yi isimli export olarak dışa açarız.
import '../../shared/worldRules.js';
import '../../shared/timeRules.js';

const MapexWorldRules = globalThis.MapexWorldRules;
const MapexTimeRules = globalThis.MapexTimeRules;

export const {
  DEFAULT_DAY_LENGTH_MS,
  BLOOD_MOON_EVERY_DAYS,
  dayInfoAt,
  isBloodMoonAt,
  bloodMoonPressure,
  WeatherTimeline
} = MapexTimeRules;

export const {
  PICKUP_RANGE,
  PICKUP_TARGET_RANGE,
  FEET_OFFSET,
  WATER_FEET_OFFSET,
  PLAYER_RADIUS,
  RESPAWN_TILE_SIZE,
  RESPAWN_MIN,
  RESPAWN_MAX,
  chunkSeed,
  seededRandom,
  randomAt,
  biomeAt,
  biomeDef,
  biomeSpawnMultiplier,
  formatTileNumber,
  smoothNoise,
  tileHash,
  desertValueAtTile,
  tileIsDesert,
  groundBlockSize,
  groundBlockAnchor,
  groundBlockSample,
  groundBlockIsDesert,
  groundBlockNeighborMask,
  groundTransitionTile,
  tileIsDesertAtWorld,
  groundTileAtCell,
  groundTextureAtCell,
  lakesAt,
  waterDepthAt,
  waterInfoAt,
  fishingRareMultiplier,
  ruinAt,
  resolveVariant,
  resolveFootprint,
  resolveCollider,
  resolveGroundOffset,
  pickTexture,
  claimFootprint,
  overlapsWater,
  generateSpawn,
  generateRuinObjects,
  generateObjects,
  isPointBlocked,
  pickRespawnPoint
} = MapexWorldRules;

export const worldRules = MapexWorldRules;
