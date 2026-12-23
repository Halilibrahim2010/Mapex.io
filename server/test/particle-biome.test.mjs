// Biyoma özel hareket tozu rengi testi: çölde kum tonu, diğer biyomlarda
// varsayılan tint; terrain/ayar yoksa güvenli geri dönüş.
// Çalıştır: node test/particle-biome.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

global.fetch = async (url) => {
  const file = String(url).replace(/^shared\//, '');
  try {
    const text = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } catch (error) {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};
const { ensureGameData, getParticleSettings } = await import(
  new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { MovementParticles } = await import(
  new URL('../../src/systems/MovementParticles.js', import.meta.url).href);

const settings = getParticleSettings();
const desertTint = settings.biomeTints && settings.biomeTints.desert;
check('çöl toz rengi JSON ayarından okunur',
  desertTint === 14464362 && desertTint !== settings.walk.tint, { desertTint, base: settings.walk.tint });
check('diğer biyomlar için özel ton tanımlı değil',
  settings.biomeTints.plains === undefined && settings.biomeTints.forest === undefined);

function makeScene(biome, withTerrain = true) {
  const gfx = {
    clear() {}, fillStyle() {}, fillCircle() {}, setDepth() { return this; }
  };
  return {
    add: { graphics: () => gfx },
    terrain: withTerrain
      ? { biomeAt: () => biome, gen: { worldSize: 512 } }
      : null
  };
}

const player = { x: 1024, y: 1024, facingLeft: false, depth: 100 };
const desert = new MovementParticles(makeScene('desert'), player);
desert._spawn(desert.config.walk, false);
check('çölde yürüme tozu kum tonunda üretilir',
  desert.particles.length === 1 && desert.particles[0].tint === desertTint,
  desert.particles[0]);

const forest = new MovementParticles(makeScene('forest'), player);
forest._spawn(forest.config.sprint, true);
check('ormanda toz varsayılan rengi korur',
  forest.particles.length === forest.config.sprint.count
    && forest.particles.every((p) => p.tint === forest.config.sprint.tint),
  forest.particles[0]);

const noTerrain = new MovementParticles(makeScene(null, false), player);
noTerrain._spawn(noTerrain.config.walk, false);
check('arazi yoksa toz üretimi hata vermeden varsayılan renkte çalışır',
  noTerrain.particles.length === 1
    && noTerrain.particles[0].tint === noTerrain.config.walk.tint,
  noTerrain.particles[0]);

// Parçacık güncellemesi çizim yolunda hata fırlatmaz.
let threw = false;
try {
  desert.update(16, true, false);
  desert.update(16, true, true);
  desert.update(16, false, false);
} catch (error) { threw = true; }
check('parçacık güncellemesi çöl tonuyla çalışır', !threw && desert.particles.length > 0);

console.log(failed === 0 ? '\nBiyom tozu testi geçti' : `\nBiyom tozu testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
