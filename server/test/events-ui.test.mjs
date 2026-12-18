// İstemci tarafı etkinlik şeridi (EventBanner) davranış testi:
// yukarıdan kayarak girer, notice süresi dolunca çıkar, goal tamamlanana kadar kalır.
// Çalıştır: node test/events-ui.test.mjs
let failed = 0;
const results = [];
function check(label, ok, detail) {
  results.push({ label, ok: Boolean(ok) });
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

function makeDisplay(x, y) {
  return {
    x, y, visible: true, destroyed: false,
    setOrigin() { return this; },
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; }
  };
}

const scene = {
  scale: { width: 1280, height: 720 },
  add: {
    group() {
      const children = [];
      return {
        children,
        destroyed: false,
        add(o) { children.push(o); return this; },
        destroy() { this.destroyed = true; for (const c of children) c.destroyed = true; children.length = 0; }
      };
    },
    rectangle(x, y, w, h) { return makeDisplay(x, y); },
    text(x, y, text) { return makeDisplay(x, y); }
  }
};

const { EventBanner } = await import('../../src/ui/EventBanner.js');
const banner = new EventBanner(scene);

let now = 1000;
const realNow = performance.now;
performance.now = () => now;

try {
  const notice = banner.push({ id: 'controls', kind: 'notice', title: 'Hoş geldin!', text: 'WASD', durationMs: 5000 });
  check('notice şeridi eklendi', Boolean(notice) && banner.count === 1);
  check('şerit başlangıçta ekranın üstünde (gizli)', notice.y < 0, notice.y);
  for (let i = 0; i < 40; i++) { now += 30; banner.update(); }
  check('şerit yukarıdan kayarak görünür alana geldi', notice.y >= 0 && notice.y <= 30, notice.y);

  now += 5100;
  banner.update();
  check('notice süresi dolunca çıkışa geçti', notice.leaving === true);
  for (let i = 0; i < 80; i++) { now += 30; banner.update(); }
  check('notice ekrandan kayboldu', banner.count === 0 && notice.group.destroyed);

  const goal = banner.push({ id: 'firstChopHint', kind: 'goal', title: 'İlk Görev', text: 'Ağaç kes' });
  for (let i = 0; i < 40; i++) { now += 30; banner.update(); }
  now += 60000;
  banner.update();
  check('goal süre geçse de ekranda kalır', banner.has('firstChopHint') && !goal.leaving);
  check('aynı id ile ikinci goal eklenmez',
    banner.push({ id: 'firstChopHint', kind: 'goal', text: 'tekrar' }) === goal && banner.records.length === 1);
  banner.completeGoal('firstChopHint');
  for (let i = 0; i < 80; i++) { now += 30; banner.update(); }
  check('goal tamamlanınca kayboldu', !banner.has('firstChopHint') && banner.count === 0);
} finally {
  performance.now = realNow;
}

console.log(failed === 0 ? `Etkinlik şeridi testi geçti (${results.length} kontrol)` : `Etkinlik şeridi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
