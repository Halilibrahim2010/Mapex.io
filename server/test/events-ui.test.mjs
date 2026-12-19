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

function makeDisplay(x, y, w = 0, h = 0) {
  return {
    x, y, visible: true, destroyed: false, width: w, height: h, scale: 1,
    setOrigin(ox = 0, oy = 0) { this.originX = ox; this.originY = oy; return this; },
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setScale(value) { this.scale = value; return this; },
    setWordWrapWidth(value) { this.wordWrapWidth = value; return this; },
    setText(value) { this.text = value; return this; }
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
    rectangle(x, y, w, h) { return makeDisplay(x, y, w, h); },
    text(x, y, text) {
      const obj = makeDisplay(x, y, Math.max(1, String(text || '').length * 9), 20);
      obj.text = text;
      return obj;
    }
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

  const achievement = banner.push({
    id: 'ach:first_tree',
    kind: 'achievement',
    title: 'Başarım Kazanıldı! - Oduncu Değil, Sanatçı',
    text: 'İlk ağacını kestin. Orman seni affetmeyecek.',
    reward: '+20 altın',
    durationMs: 5000
  });
  for (let i = 0; i < 40; i++) { now += 30; banner.update(); }
  check('başarım başlığı isimle birlikte tek satırda',
    achievement.titleText.text === 'Başarım Kazanıldı! - Oduncu Değil, Sanatçı'
      && achievement.titleText.scale <= 1 && achievement.height >= 66,
    achievement.titleText.text);
  const achX = achievement.bg.x;
  check('başarım açıklaması ile altın ödülü aynı satırda ayrı hizalı',
    achievement.bodyText.y === achievement.rewardText.y
      && achievement.bodyText.x === achX + 14
      && achievement.rewardText.x === achX + achievement.width - 14
      && achievement.rewardText.originX === 1
      && achievement.rewardText.x > achievement.bodyText.x + 100,
    { bodyX: achievement.bodyText.x, rewardX: achievement.rewardText.x, achX, width: achievement.width });
  const bodyLimit = achievement.width - 28 - Math.min(achievement.width * 0.42,
    Math.max(1, '+20 altın'.length * 9) + 12);
  check('başarım açıklaması ödül için ayrılan alana taşmaz',
    achievement.bodyText.wordWrapWidth <= bodyLimit
      && achievement.bodyText.scale <= 1,
    { wrap: achievement.bodyText.wordWrapWidth, limit: bodyLimit, scale: achievement.bodyText.scale });
  banner.clear();
} finally {
  performance.now = realNow;
}

console.log(failed === 0 ? `Etkinlik şeridi testi geçti (${results.length} kontrol)` : `Etkinlik şeridi testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
