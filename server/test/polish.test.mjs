// Cila testleri: ölüm nedeni mesajları, benzersiz misafir adları, GUI/debug
// derinlik sırası, buton basma animasyonu ve göl dağılımı hedefi.
// Sunucu gerektirmez: node test/polish.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

const gameplay = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
const messages = gameplay.events.deathMessages;

// --- 1. Ölüm nedenine göre alt başlık ---------------------------------------
{
  const { pickDeathMessage } = await import(new URL('../../src/ui/DeathScreen.js', import.meta.url).href);
  const first = () => 0; // her zaman ilk alternatif
  const last = () => 0.9999; // her zaman son alternatif
  check('varsayılan ölüm mesajı üç alternatif taşır',
    Array.isArray(messages.default) && messages.default.length >= 3, messages.default);
  check('bilinmeyen neden kendi mesaj havuzundan seçer',
    messages.unknown.includes(pickDeathMessage({ kind: 'unknown' }, messages, first))
      && messages.unknown.includes(pickDeathMessage({ kind: 'unknown' }, messages, last)),
    pickDeathMessage({ kind: 'unknown' }, messages, first));
  check('ateş canavarı ölümü canavara özel mesaj verir',
    messages.enemy['Ateş Canavarı'].includes(
      pickDeathMessage({ kind: 'enemy', name: 'Ateş Canavarı' }, messages, first)),
    pickDeathMessage({ kind: 'enemy', name: 'Ateş Canavarı' }, messages, first));
  check('harabe bekçisi ölümü kendi mesajını verir',
    messages.enemy['Harabe Bekçisi'].includes(
      pickDeathMessage({ kind: 'enemy', name: 'Harabe Bekçisi' }, messages, last)),
    pickDeathMessage({ kind: 'enemy', name: 'Harabe Bekçisi' }, messages, last));
  check('domuz ölümü hayvan mesaj havuzundan gelir',
    messages.animal.Boar.includes(
      pickDeathMessage({ kind: 'animal', name: 'Boar' }, messages, first)),
    pickDeathMessage({ kind: 'animal', name: 'Boar' }, messages, first));
  check('bilinmeyen hayvan türü hayvan varsayılanına düşer',
    messages.animal.default.includes(
      pickDeathMessage({ kind: 'animal', name: 'Ejderha' }, messages, first)),
    pickDeathMessage({ kind: 'animal', name: 'Ejderha' }, messages, first));
  check('oyuncu ölümü PvP mesaj havuzundan gelir',
    messages.player.includes(pickDeathMessage({ kind: 'player' }, messages, first)),
    pickDeathMessage({ kind: 'player' }, messages, first));
  check('bilinmeyen neden türü genel varsayılana düşer',
    messages.default.includes(pickDeathMessage({ kind: 'bilinmeyen' }, messages, first)),
    pickDeathMessage({ kind: 'bilinmeyen' }, messages, first));
}

// --- 2. Benzersiz misafir adları ---------------------------------------------
{
  const { GuestNameAllocator } = require('../game/GuestNameAllocator.js');
  const makeRng = (values) => {
    let i = 0;
    return () => (i < values.length ? values[i++] : values[values.length - 1]);
  };
  const allocator = new GuestNameAllocator({ rng: makeRng([0.1111, 0.1111, 0.2222, 0.1111]) });
  check('boş isim misafirde otomatik atanır', allocator.isUnnamed('') && allocator.isUnnamed('Oyuncu') && allocator.isUnnamed('Misafir'));
  check('seçilmiş isim korunur', !allocator.isUnnamed('Ayşe') && !allocator.isUnnamed('Mehmet42'));
  const first = allocator.allocate('s1', []);
  check('misafir adı Oyuncu + 4 rakam biçiminde', /^Oyuncu\d{4}$/.test(first), first);
  const second = allocator.allocate('s2', ['Oyuncu1111']);
  check('aynı anda iki misafir aynı adı almaz', second !== first, { first, second });
  check('ikinci misafir çakışan numarayı atlar', second === 'Oyuncu2222', second);
  allocator.release('s1');
  const third = allocator.allocate('s3', []);
  check('ayrılan misafir numarası yeniden kullanılabilir', third === 'Oyuncu1111', third);
  const again = allocator.allocate('s2', []);
  check('aynı soket için ad yeniden üretilmez', again === second, { second, again });
  const explicit = new GuestNameAllocator({ rng: () => 0.5 });
  check('açık isim verilen misafire otomatik ad atanmaz', explicit.isUnnamed('Zeynep') === false);
}

// --- 3. GUI / debug derinlik sırası -----------------------------------------
{
  const { UI_DEPTH } = await import(new URL('../../src/ui/uiDepth.js', import.meta.url).href);
  const { DEBUG_DEPTH } = await import(new URL('../../src/debug/DebugOverlay.js', import.meta.url).href);
  check('debug hitbox/karo ızgarası GUI panellerinin arkasında kalır',
    DEBUG_DEPTH < UI_DEPTH, { DEBUG_DEPTH, UI_DEPTH });
  check('debug çizimi dünya barlarının üstünde kalır', DEBUG_DEPTH > 9500, DEBUG_DEPTH);
  const uiDir = path.join(root, 'src', 'ui');
  let tooHigh = null;
  for (const file of fs.readdirSync(uiDir)) {
    if (!file.endsWith('.js') || file === 'uiDepth.js') continue;
    const source = fs.readFileSync(path.join(uiDir, file), 'utf8');
    // Paneller UI_DEPTH + 0..100 aralığında kalmalı; 200+ taşma layering hatasıdır.
    const match = source.match(/UI_DEPTH\s*\+\s*(\d{3,})/);
    if (match && Number(match[1]) >= 200) tooHigh = tooHigh || [file, match[0]];
  }
  check('GUI panelleri UI_DEPTH + 200 sınırını aşmaz', !tooHigh, tooHigh);
}

// --- 4. Buton basma animasyonu ----------------------------------------------
{
  const { attachPressFeedback } = await import(new URL('../../src/ui/ButtonFeedback.js', import.meta.url).href);
  const handlers = {};
  const target = {
    scale: 1,
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); return this; },
    emit(event) { for (const fn of handlers[event] || []) fn(); },
    setScale(value) { this.scale = value; return this; }
  };
  const label = { scale: 1, setScale(value) { this.scale = value; return this; } };
  attachPressFeedback({}, target, { partners: [label] });
  target.emit('pointerdown');
  check('butona basınca hafifçe küçülür', target.scale < 1 && target.scale >= 0.94,
    { target: target.scale, label: label.scale });
  check('buton etiketi de aynı anda küçülür', label.scale === target.scale,
    { target: target.scale, label: label.scale });
  target.emit('pointerup');
  check('bırakınca buton eski boyutuna döner', target.scale === 1 && label.scale === 1,
    { target: target.scale, label: label.scale });
  const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
  check('DOM düğmelerinde de basma animasyonu var',
    /\.mode-button:active\s*\{[^}]*scale\(0\.9\d\)/s.test(css)
      && /\.account-submit:active[\s\S]*?scale\(0\.9\d\)/.test(css));
}

// --- 5. Göl dağılımı: ~10 küçük : 3 büyük : 1 deniz -------------------------
{
  const world = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
  const lake = world.terrain.lake;
  const smallPerChunk = Number(lake.chance) || 0;
  const largePerChunk = (Number(lake.large?.chance) || 0) /
    (Math.max(1, Number(lake.large?.regionChunks) || 6) ** 2);
  const seaPerChunk = (Number(lake.sea?.chance) || 0) /
    (Math.max(1, Number(lake.sea?.regionChunks) || 10) ** 2);
  const small = smallPerChunk / seaPerChunk;
  const large = largePerChunk / seaPerChunk;
  check('küçük göller kaldırılmadı', smallPerChunk > 0, smallPerChunk);
  check('göl oranı hedefe yakın (~10:3:1)',
    small >= 8 && small <= 12 && large >= 2.2 && large <= 3.8,
    { small: Number(small.toFixed(2)), large: Number(large.toFixed(2)), sea: 1 });
}


// --- 6. Ateş Canavarı gecikmeli nişanı yarıya indirildi ---------------------
{
  const creatures = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'creatures.json'), 'utf8'));
  const fire = creatures.enemies?.enemies?.['Ateş Canavarı'] || creatures.enemies?.['Ateş Canavarı'];
  const aimLagMs = Number(fire?.attack?.projectile?.aimLagMs);
  check('ateş canavarı gecikmeli nişan süresi yarıya indirildi',
    aimLagMs > 0 && aimLagMs <= 120 && aimLagMs >= 100,
    { aimLagMs });
}

console.log(failed === 0 ? '\nCila testi geçti' : `\nCila testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
