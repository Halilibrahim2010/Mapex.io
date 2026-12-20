// Phaser butonlarına hafif basma animasyonu: pointerdown'da küçülür,
// pointerup/out'ta eski boyutuna döner. Tween yoksa (test stub'ı gibi)
// doğrudan setScale kullanılır; böylece başsız ortamda da güvenlidir.
const DEFAULT_PRESS_SCALE = 0.96;

export function attachPressFeedback(scene, target, opts = {}) {
  if (!target || typeof target.on !== 'function') return target;
  const pressScale = Number(opts.scale) > 0 ? Number(opts.scale) : DEFAULT_PRESS_SCALE;
  const partners = Array.isArray(opts.partners)
    ? opts.partners.filter((obj) => obj && typeof obj.setScale === 'function')
    : [];
  const targets = [target, ...partners].filter((obj) => obj && typeof obj.setScale === 'function');
  if (!targets.length) return target;
  const baseScales = targets.map((obj) => {
    const current = Number(obj.scale);
    return Number.isFinite(current) && current > 0 ? current : 1;
  });
  let pressed = false;

  const apply = (factor) => {
    targets.forEach((obj, index) => {
      const next = baseScales[index] * factor;
      const tweens = scene && scene.tweens;
      if (tweens && typeof tweens.add === 'function') {
        tweens.add({
          targets: obj,
          scale: next,
          duration: 70,
          ease: 'Quad.easeOut'
        });
      } else {
        obj.setScale(next);
      }
    });
  };

  target.on('pointerdown', () => {
    pressed = true;
    apply(pressScale);
  });
  const release = () => {
    if (!pressed) return;
    pressed = false;
    apply(1);
  };
  target.on('pointerup', release);
  target.on('pointerout', release);
  target.on('pointerupoutside', release);
  return target;
}
