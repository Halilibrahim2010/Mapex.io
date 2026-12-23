// Alet/silah dayanıklılık uyarı testi: kritik seviye ve kırılma bildirimleri
// yalnızca durum kötüleşince bir kez üretilir; onarım sonrası yeniden kurulur.
// Çalıştır: node test/durability-warn.test.mjs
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
const { ensureGameData, getObjectDef, getEventsDefs } = await import(
  new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const {
  durabilityWarnState, durabilityWarningFor, collectDurabilityWarnings, DURABILITY_LOW_THRESHOLD
} = await import(new URL('../../src/core/ToolDurability.js', import.meta.url).href);

const def = getObjectDef('stone_axe');
const max = def.durability.max;
check('taş balta dayanıklılık tanımı var', max > 0, def.durability);
check('dayanıklılığı olmayan eşya uyarı vermez', durabilityWarnState(getObjectDef('log'), { itemId: 'log' }) === null);

check('tam dayanıklılık ok', durabilityWarnState(def, { durability: max }) === 'ok');
check('eşik altı low', durabilityWarnState(def, { durability: Math.floor(max * DURABILITY_LOW_THRESHOLD) }) === 'low');
check('sıfır dayanıklılık broken', durabilityWarnState(def, { durability: 0 }) === 'broken');
check('durability alanı yoksa tam sayılır', durabilityWarnState(def, {}) === 'ok');

check('ok -> low bildirir', durabilityWarningFor('ok', 'low') === 'low');
check('low -> low tekrar bildirmez', durabilityWarningFor('low', 'low') === null);
check('ok -> ok bildirmez', durabilityWarningFor('ok', 'ok') === null);
check('low -> broken broken bildirir', durabilityWarningFor('low', 'broken') === 'broken');
check('broken -> broken tekrar bildirmez', durabilityWarningFor('broken', 'broken') === null);
check('null -> low ilk geçişte bildirir', durabilityWarningFor(null, 'low') === 'low');

// collectDurabilityWarnings: durum haritası geçişleri ve temizlik.
const stateMap = new Map();
const getDef = (id) => getObjectDef(id);
let warnings = collectDurabilityWarnings([
  { itemId: 'stone_axe', durability: max },
  { itemId: 'log', count: 3 }
], stateMap, getDef);
check('başlangıçta uyarı yok, harita kaydedildi',
  warnings.length === 0 && stateMap.get('stone_axe') === 'ok');

warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: max * 0.15 }], stateMap, getDef);
check('kritik seviyeye düşünce tek uyarı', warnings.length === 1
  && warnings[0].state === 'low' && warnings[0].itemId === 'stone_axe'
  && warnings[0].name === def.name, warnings);

warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: max * 0.1 }], stateMap, getDef);
check('low durumu tekrar etmez', warnings.length === 0, warnings);

warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: 0 }], stateMap, getDef);
check('kırılınca broken uyarısı', warnings.length === 1 && warnings[0].state === 'broken', warnings);

// Tamir edilince ok'a döner; tekrar kırılınca yeniden uyarır.
warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: max }], stateMap, getDef);
check('onarımda uyarı yok, durum ok', warnings.length === 0 && stateMap.get('stone_axe') === 'ok');
warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: max * 0.1 }], stateMap, getDef);
check('onarımdan sonra low yeniden uyarır', warnings.length === 1 && warnings[0].state === 'low', warnings);

// Envanterden tamamen çıkınca kayıt silinir; yeniden alınca uyarı çalışır.
warnings = collectDurabilityWarnings([], stateMap, getDef);
check('envanterden çıkan eşya haritadan silinir', !stateMap.has('stone_axe'));
warnings = collectDurabilityWarnings([{ itemId: 'stone_axe', durability: 0 }], stateMap, getDef);
check('yeniden alınan kırık eşya uyarır', warnings.length === 1 && warnings[0].state === 'broken', warnings);

// Türkçe bildirim şablonları.
const events = getEventsDefs() || {};
check('toolLow ve toolBroken Türkçe şablonları tanımlı',
  Boolean(events.toolLow && events.toolLow.title && String(events.toolLow.text).includes('{item}')
    && events.toolBroken && events.toolBroken.title && String(events.toolBroken.text).includes('{item}')
    && events.toolLow.durationMs > 0 && events.toolBroken.durationMs > 0),
  { toolLow: events.toolLow, toolBroken: events.toolBroken });
check('MainScene dayanıklılık uyarılarını bağlar',
  fs.readFileSync(path.join(root, 'src/scenes/MainScene.js'), 'utf8')
    .includes('_checkToolDurabilityWarnings'));

console.log(failed === 0 ? '\nDayanıklılık uyarı testi geçti' : `\nDayanıklılık uyarı testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
