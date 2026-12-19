import { getAnimationsDefs } from '../core/ObjectDefs.js';

// Tüm karakter animasyonları shared/creatures.json (animations)'dan üretilir.
// Örn. 12. sprite dizisi yumruk, 11. sprite dizisi fırlatma (throw) animasyonudur.
export function createCharAnims(scene, charKey) {
  const defs = getAnimationsDefs();
  for (const [name, cfg] of Object.entries(defs)) {
    const fullKey = `${charKey}_${name}`;
    if (scene.anims.exists(fullKey)) continue;
    scene.anims.create({
      key: fullKey,
      frames: scene.anims.generateFrameNumbers(charKey, {
        start: cfg.start,
        end: cfg.end
      }),
      frameRate: cfg.frameRate,
      repeat: cfg.repeat === undefined ? 0 : cfg.repeat
    });
  }
}
