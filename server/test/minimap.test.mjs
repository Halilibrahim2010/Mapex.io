// Mini harita testleri: yapı işaretlerinin türe göre renk/boyutu, çadır
// yeniden doğuş çapası halkası ve oyuncu yön oku.
// Sunucu gerektirmez: node test/minimap.test.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

const { Minimap } = await import(new URL('../../src/ui/Minimap.js', import.meta.url).href);

function makeGraphics() {
  const calls = [];
  return {
    calls,
    clear() { calls.length = 0; },
    fillStyle(color, alpha) { calls.push({ op: 'fillStyle', color, alpha }); },
    lineStyle(width, color, alpha) { calls.push({ op: 'lineStyle', width, color, alpha }); },
    fillCircle(x, y, r) { calls.push({ op: 'fillCircle', x, y, r }); },
    strokeCircle(x, y, r) { calls.push({ op: 'strokeCircle', x, y, r }); },
    fillTriangle(...args) { calls.push({ op: 'fillTriangle', args }); }
  };
}

function makeScene() {
  return {
    TILE_SIZE: 32,
    player: { x: 0, y: 0 },
    drops: { records: new Map() },
    placed: { records: new Map() },
    animals: { animals: new Map() },
    enemySystem: { enemies: new Map() },
    network: null
  };
}

// --- 1. Yapı işareti renkleri ------------------------------------------------
{
  const map = new Minimap(makeScene());
  const camp = map.placedMarker({ itemId: 'campfire' });
  const tent = map.placedMarker({ itemId: 'tent', def: { id: 'tent' } });
  const torch = map.placedMarker({ itemId: 'torch' });
  const chest = map.placedMarker({ itemId: 'chest' });
  const fallback = map.placedMarker({ itemId: 'bilinmeyen_nesne' });
  check('kamp ateşi sıcak turuncu işaret alır', camp.color === 0xff8a3c && camp.radius >= 3, camp);
  check('çadır belirgin turkuaz işaret alır', tent.color === 0x66d9c2 && tent.radius > camp.radius, tent);
  const totem = map.placedMarker({ itemId: 'frost_totem' });
  check('Kırağı Totemi buz mavisi işaret alır', totem.color === 0x7fd8ff && totem.radius >= 3, totem);
  check('meşale ve sandığın kendi işaret rengi var',
    torch.color === 0xffc04a && chest.color === 0xffd45c, { torch, chest });
  check('bilinmeyen yerleştirilmiş tür varsayılan işarete düşer',
    fallback.color === 0xd0a070 && fallback.radius === 3, fallback);
}

// --- 2. Çizim: yapılar, çapa halkası ve yön oku ----------------------------
{
  const scene = makeScene();
  scene.placed.records.set('p1', { itemId: 'campfire', x: 40, y: 0 });
  scene.placed.records.set('p2', {
    itemId: 'tent', x: -40, y: 0,
    def: { id: 'tent', placeable: { respawnAnchor: true } }
  });
  const map = new Minimap(scene);
  map.x = 1000;
  map.y = 45;
  map.overlay = makeGraphics();
  map.visible = true;

  map._drawOverlay();
  const circles = map.overlay.calls.filter((c) => c.op === 'fillCircle');
  const rings = map.overlay.calls.filter((c) => c.op === 'strokeCircle');
  check('yerleştirilmiş iki yapı haritada nokta olarak çizilir', circles.length === 2, circles);
  const tentRing = rings.find((ring) => ring.r > 3.4);
  check('yeniden doğuş çapası çadırı ek halka ile vurgulanır',
    rings.length === 1 && Boolean(tentRing), rings);
  const outline = map.overlay.calls.find((c) => c.op === 'fillTriangle');
  check('oyuncu yön oku üçgen olarak çizilir', Boolean(outline && outline.args.length === 6));

  // Sağa hareket: yön oku doğuya (0 radyan) döner.
  map.update(16);
  scene.player.x = 50;
  map.update(16);
  check('sağa hareket eden oyuncunun yön oku doğuya döner',
    Math.abs(map._facingAngle) < 0.01, map._facingAngle);
  // Aşağı hareket: güney (pi/2).
  scene.player.y = 60;
  map.update(16);
  check('aşağı hareket eden oyuncunun yön oku güneye döner',
    Math.abs(map._facingAngle - Math.PI / 2) < 0.01, map._facingAngle);
}

console.log(failed === 0 ? '\nMini harita testi geçti' : `\nMini harita testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
