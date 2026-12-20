// Oyun ayarları: ses seviyeleri ve tuş atamaları. localStorage'a kaydedilir —
// yalnızca kullanıcı tercihleri saklanır, oyun durumu asla burada tutulmaz.
const STORAGE_KEY = 'mapex.settings.v1';

const DEFAULTS = {
  masterVolume: 0.8,   // tüm sesler (efektler + ambiyans)
  ambienceVolume: 1,   // ortam sesleri (kuş, cırcır, su)
  // V-Sync açıkken kare sınırı yoktur: tarayıcı çizim döngüsü monitörün
  // tazeleme hızında (ör. 180 Hz ekranda 180 FPS) çalışır. Kapalıyken
  // fpsLimit sınırı uygulanır (0 = sınırsız).
  vsync: true,
  fpsLimit: 0,
  chatName: '',        // sohbette "ben" sayılan ek ad (boşsa oyuncu adı kullanılır)
  chatMentions: '',    // ek bahsetme kelimeleri, virgülle: "ali,mehmet"
  keys: {
    pickup: 'E',       // eşya al
    inventory: 'I',    // envanter
    dropItem: 'Q',     // eşya bırak
    placeItem: 'F',    // seçili yiyecek/iksiri tüket veya eşyayı yere koy
    useItem: 'G',      // seçili tüketilebilir eşyayı kullan (ye/iç)
    shop: 'B',         // dükkan panelini aç/kapat
    timeSkip: '"',     // zaman hızlandır (tırnak tuşu)
    chatOpen: 'ENTER', // sohbet penceresini aç
    chatSend: 'ENTER'  // açık sohbette mesajı gönder
  }
};

// Metin ayarlarının gerçekten metin olması gerekir (bozuk kayıt düzeltilir).
function sanitize(saved) {
  const base = {
    ...DEFAULTS,
    ...saved,
    keys: { ...DEFAULTS.keys, ...((saved && saved.keys) || {}) }
  };
  // Eski varsayılan Shift artık sprint tuşu: zaman hızlandırma tırnak tuşuna taşındı.
  if (base.keys.timeSkip === 'SHIFT') base.keys.timeSkip = DEFAULTS.keys.timeSkip;
  base.chatName = typeof base.chatName === 'string' ? base.chatName : DEFAULTS.chatName;
  base.chatMentions = typeof base.chatMentions === 'string' ? base.chatMentions : DEFAULTS.chatMentions;
  base.vsync = base.vsync !== false;
  const rawFps = Number(base.fpsLimit);
  base.fpsLimit = Number.isFinite(rawFps) && rawFps > 0
    ? Math.min(1000, Math.round(rawFps))
    : 0;
  return base;
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitize(JSON.parse(raw));
  } catch (e) {
    // Okuma başarısız (gizli mod vb.): varsayılanlarla devam et.
  }
  return sanitize(null);
}

let settings = null;
const listeners = new Set();

export function getSettings() {
  if (!settings) settings = load();
  return settings;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (e) {
    // Yazma başarısız: ayarlar yalnızca bu oturumda geçerli kalır.
  }
}

function notify() {
  for (const fn of listeners) fn();
}

// Ses seviyesi güncelle (0..1).
export function setVolume(kind, value) {
  const s = getSettings();
  const clamped = Math.max(0, Math.min(1, value));
  if (kind === 'master') s.masterVolume = clamped;
  else if (kind === 'ambience') s.ambienceVolume = clamped;
  save();
  notify();
}

// V-Sync tercihi: açıkken kare sınırı yok (monitör tazeleme hızı).
export function setVsync(enabled) {
  const s = getSettings();
  s.vsync = Boolean(enabled);
  save();
  notify();
}

// İsteğe bağlı FPS sınırı (0 = sınırsız; V-Sync kapalıyken uygulanır).
export function setFpsLimit(value) {
  const s = getSettings();
  const n = Number(value);
  s.fpsLimit = Number.isFinite(n) && n > 0 ? Math.min(1000, Math.round(n)) : 0;
  save();
  notify();
}

// Tuş atamasını değiştir (keyName: Phaser KeyCodes adı, ör. 'E', 'SHIFT').
export function setBinding(action, keyName) {
  const s = getSettings();
  if (!s.keys[action]) return;
  s.keys[action] = keyName;
  save();
  notify();
}

// Ayar değişikliklerini dinle (dönen fonksiyon aboneliği iptal eder).
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Sohbet için metin ayarı: adı "ben" sayılan ek ad veya ek bahsetme kelimeleri.
export function setChatText(key, value) {
  const s = getSettings();
  if (key !== 'chatName' && key !== 'chatMentions') return;
  s[key] = typeof value === 'string' ? value.slice(0, 120) : '';
  save();
  notify();
}

// keyCode → KeyCodes adı ('E', 'SHIFT'...). Tuş yakalama için kullanılır.
export function keyCodeName(code) {
  // Tırnak tuşu ayarlarda kullanıcıya göründüğü gibi '"' olarak saklanır.
  if (code === 222) return '"';
  for (const [name, value] of Object.entries(Phaser.Input.Keyboard.KeyCodes)) {
    if (value === code) return name;
  }
  return null;
}