// Toplama geri bildirimi testi: sunucu reddi (dolu envanter) pickupResult ile
// bildirilir; istemci toplama sesini yalnızca onayda çalar ve geçici (staged)
// eşyayı reddedilirse sahneye geri koyar.
// Çalıştır: node test/pickup-feedback.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');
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

const worldSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
const { loadGameData, ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);

// İstemci DropSystem için oyun verisi yüklenir.
loadGameData(worldSource);
await ensureGameData();
const { DropSystem } = await import(new URL('../../src/systems/DropSystem.js', import.meta.url).href);

function makeScene() {
  const sounds = [];
  const scene = {
    sounds,
    player: { x: 0, y: 0 },
    sfx: { pickup: () => sounds.push('pickup') },
    network: { picked: [], sendPick(itemId) { this.picked.push(itemId); } },
    add: {
      image(x, y) {
        return {
          x, y, visible: true, destroyed: false,
          setDepth() { return this; }, setScale() { return this; },
          setVisible(v) { this.visible = v; return this; },
          destroy() { this.destroyed = true; }
        };
      }
    },
    tweens: { add() {} }
  };
  return scene;
}

// --- 1. Sunucu drop toplama: red ses çıkarmaz, onay çalar ------------------
{
  const scene = makeScene();
  const drops = new DropSystem(scene);
  drops.spawn({ id: 'd1', itemId: 'wood', x: 0, y: 0 });
  check('sunucu düşeni sahnede',
    drops.records.has('d1') && scene.sounds.length === 0, drops.records.size);
  const rejected = drops.handlePickupResult({ ok: false, id: 'd1', itemId: 'wood', removedIds: [] });
  check('reddedilen toplamada pickup sesi çalmaz',
    rejected === false && scene.sounds.length === 0 && drops.records.has('d1'),
    { rejected, sounds: scene.sounds, records: drops.records.size });
  const accepted = drops.handlePickupResult({ ok: true, id: 'd1', itemId: 'wood', removedIds: ['d1'] });
  check('onaylanan toplamada pickup sesi bir kez çalar',
    accepted === true && scene.sounds.length === 1, { accepted, sounds: scene.sounds });
}

// --- 2. Geçici eşya: red rollback, onay ses + silme -----------------------
{
  const scene = makeScene();
  const drops = new DropSystem(scene);
  drops.stageMany('wood', 1, 0, 0);
  const entry = drops.staged[0];
  entry.readyAt = 0; // hemen toplanabilir
  const picked = drops.pickupNearest();
  check('geçici eşya isteği gönderildi, ses henüz çalmadı',
    picked === true && scene.network.picked.length === 1
      && scene.sounds.length === 0
      && drops.staged.length === 0 && drops.pendingStaged.length === 1
      && entry.sprite.visible === false,
    { picked, pickedItems: scene.network.picked, staged: drops.staged.length, pending: drops.pendingStaged.length });

  const rejected = drops.handlePickResult({ ok: false, itemId: 'wood', added: 0 });
  check('reddedilen geçici toplama eşyayı geri getirir (rollback)',
    rejected === false && scene.sounds.length === 0
      && drops.pendingStaged.length === 0 && drops.staged.length === 1
      && drops.staged[0] === entry && entry.sprite.visible === true,
    { rejected, staged: drops.staged.length, pending: drops.pendingStaged.length, visible: entry.sprite.visible });

  // Tekrar topla, bu kez onay gelsin.
  entry.readyAt = 0;
  drops.pickupNearest();
  const accepted = drops.handlePickResult({ ok: true, itemId: 'wood', added: 1 });
  check('onaylanan geçici toplama spriteı siler ve ses çalar',
    accepted === true && scene.sounds.length === 1
      && drops.pendingStaged.length === 0 && entry.sprite.destroyed === true,
    { accepted, sounds: scene.sounds, destroyed: entry.sprite.destroyed });
}

// --- 3. Yerel sunucu pickupResult olayları ---------------------------------
{
  const { LocalServer } = await import(new URL('../../src/network/LocalServer.js', import.meta.url).href);
  const localScene = {
    player: { x: 0, y: 0, setPosition() {} },
    terrain: { isWaterAt: () => false },
    layer: { colliders: new Map() },
    playerName: 'Yerel'
  };
  const local = new LocalServer(localScene);
  local.inventory = new Array(worldSource.inventorySlots).fill(null)
    .map(() => ({ itemId: 'stone', count: 99 }));
  local.drops = [{ id: 'lw1', itemId: 'wood', x: 0, y: 0 }];
  const results = [];
  local.on('pickupResult', (data) => results.push(data));
  local._takeDrop('lw1');
  check('yerel dolu envanterde pickupResult red bildirir',
    results.length === 1 && results[0].ok === false && results[0].removedIds.length === 0
      && local.drops.length === 1,
    results);

  local.inventory = new Array(worldSource.inventorySlots).fill(null);
  results.length = 0;
  local._takeDrop('lw1');
  check('yerel başarılı toplamada pickupResult onay bildirir',
    results.length === 1 && results[0].ok === true && results[0].count === 1
      && local.drops.length === 0,
    results);
}

console.log(failed === 0 ? 'Toplama geri bildirimi testi geçti' : `Toplama geri bildirimi testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
