// Performans / V-Sync / derinlik sıralaması regresyon testi:
// FrameLimiter, GameSettings V-Sync/FPS kaydı, Depth kova yardımcıları,
// SettingsPanel V-Sync/FPS düğmeleri ve GroundLayer canvas pişirme yolu.
// Çalıştır: node test/performance.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`PASS  ${label}`);
  } else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

// --- 1. GameSettings: V-Sync / FPS kaydı ve temizleme ----------------------
// Kayıtlı bozuk/eksik değerler yüklenirken düzeltilir.
global.localStorage = {
  store: {
    'mapex.settings.v1': JSON.stringify({
      vsync: false,
      fpsLimit: '144.6',
      chatName: 12345,
      masterVolume: 0.5
    })
  },
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null;
  },
  setItem(key, value) { this.store[key] = String(value); }
};

const {
  getSettings, setVsync, setFpsLimit, onSettingsChange
} = await import(new URL('../../src/core/GameSettings.js', import.meta.url).href);
const {
  FPS_LIMIT_OPTIONS, effectiveFpsLimit, applyFrameLimit, nextFpsLimit
} = await import(new URL('../../src/core/FrameLimiter.js', import.meta.url).href);

let s = getSettings();
check('kayitli V-Sync tercihi korunur', s.vsync === false, s.vsync);
check('kayitli FPS siniri yuvarlanir', s.fpsLimit === 145, s.fpsLimit);
check('bozuk metin ayari varsayilana doner', s.chatName === '', s.chatName);

let changes = 0;
const off = onSettingsChange(() => { changes++; });
setVsync(true);
check('setVsync ayari yazar', getSettings().vsync === true, getSettings().vsync);
check('setVsync localStorage kaydeder',
  JSON.parse(localStorage.getItem('mapex.settings.v1')).vsync === true);
setFpsLimit(180);
check('setFpsLimit ayari yazar', getSettings().fpsLimit === 180, getSettings().fpsLimit);
check('setFpsLimit localStorage kaydeder',
  JSON.parse(localStorage.getItem('mapex.settings.v1')).fpsLimit === 180);
setFpsLimit(-20);
check('negatif FPS siniri 0 olur', getSettings().fpsLimit === 0, getSettings().fpsLimit);
setFpsLimit(99999);
check('asiri FPS siniri 1000 ile sinirli', getSettings().fpsLimit === 1000, getSettings().fpsLimit);
check('degisiklik dinleyicisi cagrildi', changes >= 4, changes);
off();

// --- 2. FrameLimiter: etkin sinir ve canli uygulama ------------------------
check('V-Sync acikken sinir yok (monitor hizi)', effectiveFpsLimit({ vsync: true, fpsLimit: 144 }) === 0);
check('V-Sync kapaliyken secilen sinir uygulanir', effectiveFpsLimit({ vsync: false, fpsLimit: 144 }) === 144);
check('V-Sync kapali + 0 sinirsizdir', effectiveFpsLimit({ vsync: false, fpsLimit: 0 }) === 0);
check('ayarsiz etkin sinir 0', effectiveFpsLimit(null) === 0);
check('gecersiz deger 0 sayilir', effectiveFpsLimit({ vsync: false, fpsLimit: 'abc' }) === 0);

const applied = [];
const debugGame = {
  loop: { setFPSLimit(limit) { applied.push(limit); } }
};
applyFrameLimit(debugGame, { vsync: true, fpsLimit: 144 });
check('V-Sync acikken dongu sinirsiz ayarlanir', applied.length === 1 && applied[0] === 0,
  JSON.stringify(applied));
applyFrameLimit(debugGame, { vsync: true, fpsLimit: 144 });
check('ayni sinir tekrar uygulanmaz', applied.length === 1, JSON.stringify(applied));
applyFrameLimit(debugGame, { vsync: false, fpsLimit: 180 });
check('V-Sync kapatilinca sinir canli uygulanir',
  applied.length === 2 && applied[1] === 180, JSON.stringify(applied));
applyFrameLimit({}, { vsync: false, fpsLimit: 60 });
check('loop olmadan da limit hesaplanir',
  applyFrameLimit({}, { vsync: false, fpsLimit: 60 }) === 60);

check('FPS secenekleri 0 (sinirsiz) icerir', FPS_LIMIT_OPTIONS[0] === 0,
  FPS_LIMIT_OPTIONS.join(','));
check('nextFpsLimit 0 -> 60', nextFpsLimit(0) === 60, nextFpsLimit(0));
check('nextFpsLimit 240 -> 0', nextFpsLimit(240) === 0, nextFpsLimit(240));
check('nextFpsLimit listede olmayan degeri sonraki secenege tasir',
  nextFpsLimit(100) === 120, nextFpsLimit(100));
check('nextFpsLimit listenin ustunu 0 yapar', nextFpsLimit(300) === 0, nextFpsLimit(300));

// --- 3. Depth: kova tabanli y-siralama -------------------------------------
const {
  SORT_DEPTH_BASE, SORT_DEPTH_BUCKET, depthOffsetForScroll, sortedDepth
} = await import(new URL('../../src/world/Depth.js', import.meta.url).href);

check('derinlik tabani gece katmaninin altinda kalir', SORT_DEPTH_BASE > 0 && SORT_DEPTH_BASE < 5000,
  SORT_DEPTH_BASE);
check('scroll ofseti 512 px kovalariyla hesaplanir',
  depthOffsetForScroll(0) === 0
  && depthOffsetForScroll(511) === 0
  && depthOffsetForScroll(512) === 512
  && depthOffsetForScroll(-1) === -512,
  [0, 511, 512, -1].map(depthOffsetForScroll).join(','));
check('ayni kovada kalan scroll derinligi degistirmez',
  sortedDepth(1200, 100) === sortedDepth(1200, 511),
  `${sortedDepth(1200, 100)} vs ${sortedDepth(1200, 511)}`);
check('alt ayak daha kucuk derinlik alir (ustte kalir)',
  sortedDepth(500, 0) < sortedDepth(700, 0),
  `${sortedDepth(500, 0)} < ${sortedDepth(700, 0)}`);
check('gorunur dunya gece katmaninin (5000) altinda',
  sortedDepth(500, 500) < 5000,
  sortedDepth(500, 500));
check('kova sinirinda atlama 512 px olur',
  sortedDepth(1200, 511) - sortedDepth(1200, 512) === SORT_DEPTH_BUCKET,
  `${sortedDepth(1200, 511)} -> ${sortedDepth(1200, 512)}`);

// --- 4. SettingsPanel: V-Sync / FPS dugmeleri ------------------------------
const windowHandlers = {};
global.window = {
  addEventListener(type, fn) { (windowHandlers[type] ||= []).push(fn); },
  removeEventListener(type, fn) {
    const list = windowHandlers[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
};
global.Phaser = { Input: { Keyboard: { KeyCodes: { ESC: 27, SHIFT: 16, E: 69, I: 73, Q: 81, P: 80, K: 75 } } } };

const created = { rects: [], texts: [] };
function makeDisplayObject(x, y, extra) {
  return {
    x, y, w: 0, h: 0, depth: 0, scrollFactor: 1, interactive: false, scale: 1,
    handlers: {},
    ...extra,
    setDepth(d) { this.depth = d; return this; },
    setScrollFactor(f) { this.scrollFactor = f; return this; },
    setInteractive() { this.interactive = true; return this; },
    setOrigin() { return this; },
    setText(text) { this.text = text; return this; },
    setColor(color) { this.color = color; return this; },
    setPosition(px, py) { this.x = px; this.y = py; return this; },
    setFillStyle() { return this; },
    setScale(v) { this.scale = v; return this; },
    setStrokeStyle() { return this; },
    on(type, fn) { (this.handlers[type] ||= []).push(fn); return this; },
    fire(type, payload) { for (const fn of this.handlers[type] || []) fn(payload); }
  };
}
const panelScene = {
  settingsOpen: false,
  cameras: { main: { width: 1280, height: 720 } },
  sfx: { _output: () => ({ gain: { value: 0 } }) },
  input: {
    handlers: {},
    on(type, fn) { (this.handlers[type] ||= []).push(fn); },
    off(type, fn) {
      const list = this.handlers[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
  },
  add: {
    group() {
      const children = [];
      return { add(o) { children.push(o); return this; }, destroy() { children.length = 0; } };
    },
    rectangle(x, y, w, h, color, alpha) {
      const rect = makeDisplayObject(x, y, { w, h, color, alpha });
      created.rects.push(rect);
      return rect;
    },
    text(x, y, text) {
      const t = makeDisplayObject(x, y, { text });
      created.texts.push(t);
      return t;
    },
    graphics() {
      const g = makeDisplayObject(0, 0, {});
      g.clear = function clear() { return this; };
      g.fillStyle = function fillStyle() { return this; };
      g.fillRect = function fillRect() { return this; };
      return g;
    }
  }
};

const { SettingsPanel } = await import(new URL('../../src/ui/SettingsPanel.js', import.meta.url).href);

// Panel varsayilan ayarlarla acilir: V-Sync acik, FPS etiketi V-Sync yazar.
setVsync(true);
setFpsLimit(0);
const panel = new SettingsPanel(panelScene);
panel.openPanel();
const displayButtons = created.rects.filter((r) => r.w === 190 && r.h === 28);
check('iki goruntu dugmesi var (V-Sync + FPS)', displayButtons.length === 2, displayButtons.length);
const vsyncBtn = displayButtons[0];
const fpsBtn = displayButtons[1];
const labelNear = (btn) => created.texts.find((t) => Math.abs(t.x - btn.x) < 0.01 && Math.abs(t.y - btn.y) < 0.01);
check('V-Sync dugmesi acik durumu gosterir', labelNear(vsyncBtn).text === 'V-Sync: AÇIK', labelNear(vsyncBtn).text);
check('V-Sync acikken FPS etiketi V-Sync yazar', labelNear(fpsBtn).text === 'FPS: V-Sync', labelNear(fpsBtn).text);

// FPS dugmesine basmak V-Sync'i kapatir ve ilk sinirli secenegi (60) secer.
fpsBtn.fire('pointerup');
check('FPS tiklayinca V-Sync kapanir', getSettings().vsync === false, getSettings().vsync);
check('FPS tiklayinca 60 siniri secilir', getSettings().fpsLimit === 60, getSettings().fpsLimit);
check('etiketler guncellendi (KAPALI / 60)',
  labelNear(vsyncBtn).text === 'V-Sync: KAPALI' && labelNear(fpsBtn).text === 'FPS: 60',
  `${labelNear(vsyncBtn).text} | ${labelNear(fpsBtn).text}`);

// V-Sync kapaliyken FPS dugmesi secenekler arasinda doner.
fpsBtn.fire('pointerup');
check('FPS dugmesi siradaki secenege gecer (90)', getSettings().fpsLimit === 90, getSettings().fpsLimit);
check('FPS etiketi 90 gosterir', labelNear(fpsBtn).text === 'FPS: 90', labelNear(fpsBtn).text);

// V-Sync dugmesi acilinca kayitli sinir korunur, etkin mod V-Sync olur.
vsyncBtn.fire('pointerup');
check('V-Sync dugmesi acar', getSettings().vsync === true, getSettings().vsync);
check('V-Sync acikken kayitli sinir korunur', getSettings().fpsLimit === 90, getSettings().fpsLimit);
check('V-Sync acikken FPS etiketi V-Sync dondurur', labelNear(fpsBtn).text === 'FPS: V-Sync', labelNear(fpsBtn).text);

// Tekrar kapatinca saklanan sinir (90) geri gelir.
vsyncBtn.fire('pointerup');
check('V-Sync tekrar kapaninca sinir 90 geri gelir',
  getSettings().vsync === false && getSettings().fpsLimit === 90, getSettings().fpsLimit);
check('FPS etiketi 90 geri gosterir', labelNear(fpsBtn).text === 'FPS: 90', labelNear(fpsBtn).text);

// Sinir 0'a cekilip V-Sync acilirsa FPS dugmesi yine 60'a baslar.
setFpsLimit(0);
setVsync(true);
panel.closePanel();
panel.openPanel();
const reopenedButtons = created.rects.filter((r) => r.w === 190 && r.h === 28).slice(-2);
const reopenedFps = reopenedButtons[1];
reopenedFps.fire('pointerup');
check('kayitli sinir yoksa FPS dugmesi 60 secer',
  getSettings().vsync === false && getSettings().fpsLimit === 60,
  `vsync=${getSettings().vsync} fps=${getSettings().fpsLimit}`);
panel.closePanel();

// --- 5. GroundLayer: canvas pişirme yolu ve geri donus ---------------------
const objectSource = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'world.json'), 'utf8'));
const { loadGameData } = await import(new URL('../../src/core/ObjectDefs.js', import.meta.url).href);
loadGameData(objectSource);
const { GroundLayer } = await import(new URL('../../src/world/GroundLayer.js', import.meta.url).href);

function makeFakeCtx() {
  const ops = { drawImage: 0, fillRect: 0, save: 0, restore: 0 };
  return {
    ops,
    globalAlpha: 1,
    fillStyle: '#000',
    imageSmoothingEnabled: true,
    save() { ops.save++; },
    restore() { ops.restore++; },
    translate() {},
    scale() {},
    drawImage() { ops.drawImage++; },
    fillRect() { ops.fillRect++; }
  };
}

function makeBakedScene(opts = {}) {
  const texturesMap = new Map();
  const createdCtx = [];
  const removedTextures = [];
  const addedImages = [];
  const addedRects = [];
  const groups = [];
  const textures = {
    createCanvas(key, w, h) {
      if (opts.failCreate) throw new Error('canvas yok');
      const ctx = opts.noContext ? null : makeFakeCtx();
      if (ctx) createdCtx.push(ctx);
      const canvas = { width: w, height: h };
      const tex = {
        key,
        context: ctx,
        canvas,
        refresh() { this.refreshed = (this.refreshed || 0) + 1; },
        getSourceImage() { return { ...canvas, naturalWidth: w, naturalHeight: h }; }
      };
      texturesMap.set(key, tex);
      return tex;
    },
    exists(key) { return texturesMap.has(key); },
    remove(key) { removedTextures.push(key); texturesMap.delete(key); },
    get(key) {
      if (texturesMap.has(key)) return texturesMap.get(key);
      return {
        getSourceImage() { return { width: 16, height: 16, naturalWidth: 16, naturalHeight: 16 }; },
        get() { return null; }
      };
    }
  };
  const scene = {
    RENDER_DISTANCE: 0,
    textures,
    add: {
      group() {
        const children = [];
        const g = {
          children,
          add(o) { children.push(o); return g; },
          destroy() { children.length = 0; }
        };
        groups.push(g);
        return g;
      },
      image(x, y, key) {
        const img = {
          type: 'image', x, y, key, depth: 0, origin: null, scale: 1,
          setOrigin(ox, oy) { this.origin = [ox, oy]; return this; },
          setDepth(d) { this.depth = d; return this; },
          setScale(v) { this.scale = v; return this; },
          setCrop() { return this; },
          setFlipX(v) { this.flipX = v; return this; },
          setFlipY(v) { this.flipY = v; return this; },
          setAlpha() { return this; }
        };
        addedImages.push(img);
        return img;
      },
      rectangle(x, y, w, h, color) {
        const r = {
          type: 'rect', x, y, w, h, color, depth: 0, alpha: 1,
          setOrigin() { return this; },
          setDepth(d) { this.depth = d; return this; },
          setAlpha(a) { this.alpha = a; return this; },
          setPosition(px, py) { this.x = px; this.y = py; return this; }
        };
        addedRects.push(r);
        return r;
      }
    }
  };
  return { scene, texturesMap, removedTextures, addedImages, addedRects, groups, createdCtx };
}

const TILE = 16;
const CHUNK = 16;
const CHUNK_PX = TILE * CHUNK;
const fakeGen = {
  chunkSize: CHUNK,
  tileSize: TILE,
  worldSize: CHUNK_PX,
  biomeConfig: { tileset: { blockTiles: 1 } },
  generateGround(cx, cy) {
    return [{ col: 1, row: 1, x: cx * CHUNK_PX + TILE, y: cy * CHUNK_PX + TILE, variant: 1 }];
  }
};
// İlk 4 satır su, 4. satır kıyı, kalanı kara.
const fakeTerrain = {
  groundTextureAt() { return 'fake_ground'; },
  groundTileAtCell() { return null; },
  waterDepthAt(cx, cy, col, row) {
    if (cy !== 0) return -1;
    if (row === 0) return 0.1;
    if (row === 1) return 0.3;
    if (row === 2) return 0.55;
    if (row === 3) return 0.9;
    return -1;
  }
};

const fakeDocument = {
  createElement(tag) {
    if (tag !== 'canvas') return {};
    return { width: 0, height: 0, getContext() { return makeFakeCtx(); } };
  }
};
const hadDocument = typeof global.document !== 'undefined';
global.document = fakeDocument;

const baked = makeBakedScene();
const layer = new GroundLayer(baked.scene, fakeGen, fakeTerrain, new Set());
check('canvas ortaminda pişirme yolu secilebilir', layer._canBake() === true);

layer.update(0, 0);
check('chunk tek doku olarak pişirildi', baked.texturesMap.has('mapex_ground_0_0'),
  [...baked.texturesMap.keys()].join(','));
check('chunk basina tek gorsel eklendi', baked.addedImages.length === 1,
  baked.addedImages.length);
const bakedImage = baked.addedImages[0];
check('gorsel dogru konum/origin/derinlikte',
  bakedImage.key === 'mapex_ground_0_0'
  && bakedImage.x === 0 && bakedImage.y === 0
  && bakedImage.origin[0] === 0 && bakedImage.origin[1] === 0
  && bakedImage.depth === 0,
  JSON.stringify({ key: bakedImage.key, x: bakedImage.x, origin: bakedImage.origin, depth: bakedImage.depth }));
const bakedCtx = baked.createdCtx[0];
check('zemin ve çim dokulari canvas uzerine cizildi', bakedCtx.ops.drawImage > 0, bakedCtx.ops.drawImage);
check('su/kıyı dolgulari canvas uzerine cizildi', bakedCtx.ops.fillRect > 0, bakedCtx.ops.fillRect);
check('chunk dokusu yenilenmis sayilir', baked.texturesMap.get('mapex_ground_0_0').refreshed === 1,
  baked.texturesMap.get('mapex_ground_0_0').refreshed);
check('chunk basina en fazla iki animasyonlu parıltı', layer.waterDots.length === 2,
  layer.waterDots.length);
check('parıltılar ayni chunk anahtarina bagli',
  layer.waterDots.every((d) => d.key === '0,0'), layer.waterDots.map((d) => d.key).join(','));
const group = layer.active.get('0,0');
check('grup tek gorsel + parıltıları tasir',
  Boolean(group) && group.children.length === 1 + layer.waterDots.length,
  group && group.children.length);

// Su parıltısı animasyonu: alfa degisir ve 0..1 araliginda kalir.
const dot0 = layer.waterDots[0];
const beforeAlpha = dot0.sprite.alpha;
layer.updateWater(1000);
check('su pariltisi animasyonu alfayi degistirir', dot0.sprite.alpha !== beforeAlpha,
  `${beforeAlpha} -> ${dot0.sprite.alpha}`);
check('su pariltisi alfasi gecerli aralikta', dot0.sprite.alpha >= 0 && dot0.sprite.alpha <= 1,
  dot0.sprite.alpha);

// Invalidate: eski doku silinip yeniden pişirilir, parıltılar çogalmaz.
layer.invalidate(0, 0);
check('invalidate eski dokuyu siler', baked.removedTextures.includes('mapex_ground_0_0'),
  baked.removedTextures.join(','));
check('invalidate chunki yeniden pişirir',
  baked.texturesMap.has('mapex_ground_0_0') && layer.waterDots.length === 2,
  `${baked.texturesMap.size} doku / ${layer.waterDots.length} parıltı`);

// Chunk penceresi kayinca eski chunk temizlenir, parıltıları tasinmaz.
layer.update(1, 0);
check('uzaklasan chunk dokusu silindi', !baked.texturesMap.has('mapex_ground_0_0'),
  [...baked.texturesMap.keys()].join(','));
check('yeni chunk tek gorsel + en fazla 2 parıltı',
  layer.active.has('1,0') && layer.waterDots.every((d) => d.key === '1,0')
  && layer.waterDots.length <= 2,
  `${layer.waterDots.map((d) => d.key).join(',')} / ${layer.waterDots.length}`);

// Canvas olusturulamazsa nesne tabanli eski yola sessizce duser.
const fallback = makeBakedScene({ failCreate: true });
const fallbackLayer = new GroundLayer(fallback.scene, fakeGen, fakeTerrain, new Set());
fallbackLayer.update(0, 0);
check('canvas hatasinda eski yola donulur',
  fallbackLayer.active.has('0,0') && fallback.addedImages.length > 1,
  fallback.addedImages.length);
check('eski yolda su pariltilari korunur', fallbackLayer.waterDots.length > 0,
  fallbackLayer.waterDots.length);

// reset(): tum doku ve parıltı kayitlari temizlenir.
layer.reset();
check('reset aktif chunk ve dokulari temizler',
  layer.active.size === 0 && layer.waterDots.length === 0 && baked.texturesMap.size === 0,
  `${layer.active.size} aktif / ${baked.texturesMap.size} doku`);

// document yoksa pişirme yolu kapali olur (başsız test stub'lari).
delete global.document;
check('document yokken pişirme kapali', layer._canBake() === false);
if (hadDocument) global.document = fakeDocument;

console.log(failed === 0 ? 'Performans testi geçti' : `Performans testi BAŞARISIZ (${failed})`);
process.exit(failed === 0 ? 0 : 1);
