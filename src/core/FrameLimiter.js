// Kare hızı sınırı yardımcıları. V-Sync açıkken sınır yoktur (0): Phaser
// time step'i her requestAnimationFrame'de çalışır; 180 Hz monitörde bu 180
// FPS demektir. V-Sync kapalıyken kullanıcının seçtiği FPS sınırı uygulanır.
// Tarayıcı compositor V-Sync'ini JS ile kapatmak mümkün değildir; bu ayar
// oyun döngüsünün kare sınırını yönetir.
export const FPS_LIMIT_OPTIONS = [0, 60, 90, 120, 144, 180, 240];

export function effectiveFpsLimit(settings) {
  if (!settings) return 0;
  if (settings.vsync !== false) return 0;
  const limit = Number(settings.fpsLimit);
  return Number.isFinite(limit) && limit > 0 ? Math.min(1000, Math.round(limit)) : 0;
}

export function applyFrameLimit(game, settings) {
  const limit = effectiveFpsLimit(settings);
  const loop = game && game.loop;
  if (!loop || typeof loop.setFPSLimit !== 'function') return limit;
  if (game._mapexAppliedFpsLimit === limit) return limit;
  game._mapexAppliedFpsLimit = limit;
  loop.setFPSLimit(limit);
  return limit;
}

export function nextFpsLimit(current) {
  const value = Number(current) || 0;
  const index = FPS_LIMIT_OPTIONS.indexOf(value);
  if (index >= 0) {
    return FPS_LIMIT_OPTIONS[(index + 1) % FPS_LIMIT_OPTIONS.length];
  }
  const next = FPS_LIMIT_OPTIONS.find((option) => option > value);
  return next === undefined ? 0 : next;
}
