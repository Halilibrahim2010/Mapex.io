// Ölüm sonrası rastgele doğuş noktası: kural tek kaynak shared/worldRules.js'te.
// Bu modül sunucu/CommonJS tüketicileri için ince bir sarmalayıcıdır.
const rules = require('../../shared/worldRules.js');

module.exports = {
  pickRespawnPoint: rules.pickRespawnPoint,
  RESPAWN_MIN: rules.RESPAWN_MIN,
  RESPAWN_MAX: rules.RESPAWN_MAX
};
