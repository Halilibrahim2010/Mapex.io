// Düşük can vinyet testi: eşik altı tehlike düzeyi, nabız opaklığı ve
// ekran kenarı çizimi. Çalıştır: node test/low-health-overlay.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

const {
  lowHealthLevel, lowHealthPeriodMs, lowHealthPulseAlpha, LowHealthOverlay, LOW_HEALTH_THRESHOLD
} = await import(new URL('../../src/ui/LowHealthOverlay.js', import.meta.url).href);

check('eşik %30', LOW_HEALTH_THRESHOLD === 0.3);
check('sağlıklı can tehlike değil', lowHealthLevel(80, 100) === 0);
check('tam eşik %30 tehlike değil', lowHealthLevel(30, 100) === 0);
check('ölü can tehlike değil', lowHealthLevel(0, 100) === 0);
check('negatif can sıfırlanır', lowHealthLevel(-10, 100) === 0);
check('%15 can yarım tehlike', Math.abs(lowHealthLevel(15, 100) - 0.5) < 1e-9, lowHealthLevel(15, 100));
check('%1 can tam tehlikeye yakın', lowHealthLevel(1, 100) > 0.9, lowHealthLevel(1, 100));
check('tehlike monotonic: daha az can daha yüksek düzey',
  lowHealthLevel(5, 100) > lowHealthLevel(20, 100)
  && lowHealthLevel(20, 100) > lowHealthLevel(29, 100));

check('nabız periyodu düşük düzeyde ~1100ms', lowHealthPeriodMs(0) === 1100);
check('nabız periyodu yüksek düzeyde kısalır', lowHealthPeriodMs(1) === 780);
check('yüksek düzeyde periyot daha kısa', lowHealthPeriodMs(0.9) < lowHealthPeriodMs(0.1));

const healthyAlpha = lowHealthPulseAlpha(0, 1234);
const deadAlpha = lowHealthPulseAlpha(lowHealthLevel(0, 100), 1234);
check('sağlıklı/ölü durumda vinyet opaklığı 0', healthyAlpha === 0 && deadAlpha === 0);

const samples = [];
let minAlpha = Infinity;
let maxAlpha = -Infinity;
for (let t = 0; t <= 1000; t += 50) {
  const a = lowHealthPulseAlpha(1, t);
  samples.push(a);
  if (a < minAlpha) minAlpha = a;
  if (a > maxAlpha) maxAlpha = a;
}
check('tehlike anında vinyet sınırlar içinde ve nabız gibi değişir',
  minAlpha >= 0 && maxAlpha <= 0.46 && maxAlpha - minAlpha > 0.05,
  { minAlpha, maxAlpha });
check('daha düşük can daha güçlü ortalama vinyet',
  lowHealthPulseAlpha(1, 0) > lowHealthPulseAlpha(0.3, 0));

// Sahte sahneyle çizim/yeniden boyutlama/güncelleme davranışı.
function makeFakeScene() {
  const calls = [];
  const gfx = {
    visible: true,
    alpha: 1,
    calls,
    setScrollFactor() { return this; },
    setDepth() { return this; },
    setVisible(v) { this.visible = v; calls.push(['visible', v]); return this; },
    setAlpha(a) { this.alpha = a; calls.push(['alpha', Math.round(a * 1000) / 1000]); return this; },
    clear() { calls.push(['clear']); return this; },
    fillStyle(color, alpha) { calls.push(['fillStyle', color, alpha]); return this; },
    fillRect(x, y, w, h) { calls.push(['fillRect', x, y, w, h]); return this; },
    destroy() { calls.push(['destroy']); this.destroyed = true; }
  };
  return {
    calls,
    gfx,
    scale: { width: 1280, height: 720 },
    add: { graphics: () => gfx }
  };
}
const scene = makeFakeScene();
const overlay = new LowHealthOverlay(scene);
overlay.create();
check('vinyet başlangıçta gizli ve UI derinliğinde altta',
  scene.gfx.visible === false && scene.calls.some((c) => c[0] === 'fillRect'));
check('ekran boyutuna göre üç kademeli dört kenar çizilir',
  scene.calls.filter((c) => c[0] === 'fillRect').length === 12
  && scene.calls.filter((c) => c[0] === 'fillRect' && c[3] === 1280).length === 6
  && scene.calls.filter((c) => c[0] === 'fillRect' && c[3] < 100 && c[4] > 100).length === 6,
  scene.calls.length);

// Görsel görünürlük: düşük can aktifken açılır, iyileşince kapanır.
overlay.update(10, 100, 0, true);
check('düşük canda vinyet görünür', scene.gfx.visible === true && scene.gfx.alpha > 0);
overlay.update(90, 100, 0, true);
check('can yükselince vinyet kapanır', scene.gfx.visible === false && scene.gfx.alpha === 0);
overlay.update(10, 100, 0, false);
check('oyun dışı (ölü/menü) durumda kapalı', scene.gfx.visible === false);

// Yeniden boyutlandırma yeni ölçülerle yeniden çizer.
scene.calls.length = 0;
overlay.layout(800, 600);
check('yeniden boyutlandırmada yeni genişlik kullanılır',
  overlay.width === 800 && overlay.height === 600
  && scene.calls.some((c) => c[0] === 'fillRect' && c[3] === 800),
  scene.calls.slice(0, 4));

overlay.destroy();
check('yok etme grafiği temizler', scene.gfx.destroyed === true && overlay.gfx === null);

check('MainScene düşük can vinyetini bağlar',
  fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8')
    .includes('lowHealthOverlay'));

console.log(failed === 0 ? '\nDüşük can vinyet testi geçti' : `\nDüşük can vinyet testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
