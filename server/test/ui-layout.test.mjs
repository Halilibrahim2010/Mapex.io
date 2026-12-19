// Arayüz yerleşim testi: üretim açıkken envanter sola kayar, üretim paneli
// ekran kenarına yapışmaz (~100px daraltılmış) ve envanterle çakışmaz.
// Çalıştır: node test/ui-layout.test.mjs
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

const { ensureGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
await ensureGameData();
const { loadCraftingData } = await import(new URL('../../src/core/Crafting.js', import.meta.url).href);
const gameplay = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'gameplay.json'), 'utf8'));
loadCraftingData(gameplay.crafting);
const { InventoryView } = await import(new URL('../../src/ui/InventoryView.js', import.meta.url).href);
const { CraftingView } = await import(new URL('../../src/ui/CraftingView.js', import.meta.url).href);

function makeDisplay(x, y, w, h) {
  const obj = {
    x, y, w, h, width: w, height: h, text: '', visible: true, depth: 0, scale: 1,
    setDepth() { return this; },
    setScrollFactor() { return this; },
    setStrokeStyle() { return this; },
    setInteractive() { return this; },
    setFillStyle() { return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setVisible(v) { this.visible = v; return this; },
    setText(t) { this.text = t; return this; },
    setColor() { return this; },
    setScale(s) { this.scale = s; return this; },
    setOrigin() { return this; },
    setAlpha() { return this; },
    setWordWrapWidth() { return this; },
    setTexture() { return this; },
    on() { return this; },
    off() { return this; },
    destroy() { this.destroyed = true; }
  };
  return obj;
}

function makeScene(width, height) {
  const rectangles = [];
  const scene = {
    rectangles,
    cameras: { main: { width, height } },
    textures: { exists: () => true },
    inventory: { count: () => 0 },
    input: { on() {}, off() {} },
    add: {
      group() {
        return { add() { return this; }, destroy() {} };
      },
      rectangle(x, y, w, h) {
        const obj = makeDisplay(x, y, w, h);
        rectangles.push(obj);
        return obj;
      },
      text(x, y, text) { return makeDisplay(x, y, Math.max(1, String(text || '').length * 9), 20); },
      image(x, y) { return makeDisplay(x, y, 16, 16); }
    }
  };
  return scene;
}

for (const [width, height] of [[1280, 720], [640, 360]]) {
  const scene = makeScene(width, height);
  const inventoryView = new InventoryView(scene);
  const centered = inventoryView._computeGeometry(false);
  const shifted = inventoryView._computeGeometry(true);
  const craft = shifted.craftBounds;
  const inv = shifted.bounds;
  const groupLeft = Math.min(inv.x, craft.x);
  const groupRight = Math.max(inv.x + inv.w, craft.x + craft.w);
  const groupCenter = (groupLeft + groupRight) / 2;
  check(`${width}x${height}: envanter + üretim bütünü ortalandı`,
    Math.abs(groupCenter - width / 2) <= 1
      && groupLeft >= 16 && groupRight <= width - 16
      && Math.abs(centered.bounds.x + centered.bounds.w / 2 - width / 2) < 0.001,
    { inv, craft, groupLeft, groupRight, groupCenter });

  const inventoryViewStub = {
    iconOf: () => null,
    labelOf: (id) => id,
    _fitIcon() {}
  };
  const craftingView = new CraftingView(scene, inventoryViewStub);
  scene.rectangles.length = 0;
  craftingView.openPanel({ ...inv, craftBounds: craft });
  const panel = scene.rectangles[0];
  const panelLeft = panel.x - panel.w / 2;
  const panelRight = panel.x + panel.w / 2;
  const invRight = inv.x + inv.w;
  check(`${width}x${height}: üretim paneli envanterle çakışmıyor`,
    panelLeft >= invRight + 12 - 0.001
      && Math.abs(panelLeft - craft.x) < 0.001
      && Math.abs(panel.w - craft.w) < 0.001,
    { panelLeft, invRight, craftX: craft.x, panelW: panel.w, craftW: craft.w });
  if (width === 1280) {
    check('1280x720: üretim paneli daraltıldı ve ekran kenarına yapışmıyor',
      panel.w <= 480 && panel.w >= 420
        && panelRight <= width - 100,
      { width: panel.w, right: panelRight, gap: width - panelRight });
  } else {
    check('640x360: üretim paneli dar ekranda kenardan boşluk bırakır',
      panel.w >= 140 && panelRight <= width - 50,
      { width: panel.w, right: panelRight, gap: width - panelRight });
  }
  craftingView.close();
}

console.log(failed === 0 ? 'Arayüz yerleşim testi geçti' : `Arayüz yerleşim testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
