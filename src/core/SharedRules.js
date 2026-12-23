// Tarayıcı ESM sarmalayıcısı: ortak kurallar tek kaynak shared/worldRules.js'te
// yaşar; burada yalnızca global API'yi isimli export olarak dışa açarız.
import '../../shared/worldRules.js';
import '../../shared/timeRules.js';
import '../../shared/creatureRules.js';
import '../../shared/archeryRules.js';
import '../../shared/enemyRules.js';

const MapexWorldRules = globalThis.MapexWorldRules;
const MapexTimeRules = globalThis.MapexTimeRules;
const MapexCreatureRules = globalThis.MapexCreatureRules;
const MapexArcheryRules = globalThis.MapexArcheryRules;
const MapexEnemyRules = globalThis.MapexEnemyRules;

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
  MAX_DROPS,
  FEET_OFFSET,
  WATER_FEET_OFFSET,
  WATER_COLLISION_MARGIN,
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
  isWaterAtPoint,
  fishingRareMultiplier,
  pickBiomeSpawnPoint,
  meleeAttackProfile,
  CRAFT_STATION_RANGE,
  nearbyPlaceable,
  craftingStationNearby,
  applySlowEffect,
  applyKnockback,
  applyDamageBoostEffect,
  applyDamageBoost,
  achievementProgress,
  ruinAt,
  resolveVariant,
  resolveFootprint,
  resolveCollider,
  resolveGroundOffset,
  pickTexture,
  claimFootprint,
  objectBounds,
  overlapsWater,
  generateSpawn,
  generateRuinObjects,
  generateObjects,
  isPointBlocked,
  pickRespawnPoint
} = MapexWorldRules;

export const worldRules = MapexWorldRules;

export const {
  DEFAULT_AVOID_ANGLES,
  avoidAngles,
  rayClear,
  steerDirection,
  chooseFleeTarget,
  pickWanderTarget,
  findWaterEdge,
  chooseDetour,
  spawnAllowed
} = MapexCreatureRules;

export const creatureRules = MapexCreatureRules;

export const {
  isRangedWeapon,
  chargeFromDrawMs,
  drawStageTexture,
  bowRangeBounds,
  arrowFlightParams,
  distanceMultiplierAt,
  arrowDamageAtDistance
} = MapexArcheryRules;

export const archeryRules = MapexArcheryRules;

export const {
  DEFAULT_PHILOSOPHY,
  parseClockMinutes,
  isWindowActive: isEnemyWindowActive,
  windowText: enemyWindowText,
  philosophyOf,
  isBehindTarget,
  meleeDamageMultiplier,
  packCountOf
} = MapexEnemyRules;

export const enemyRules = MapexEnemyRules;
