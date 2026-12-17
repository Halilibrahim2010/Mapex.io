// Sunucu adresi: ana menudeki kutuya yazilan deger hem Socket.IO baglantisini
// hem de hesap (kayit/giris) isteklerini yonlendirir. Bos/varsayilan deger
// 127.0.0.1:12090'ya duser. Secim tarayicida hatirlanir.
export const DEFAULT_SERVER_ADDRESS = '127.0.0.1:12090';
const STORAGE_KEY = 'mapex.server.address';

let current = null;

function storageGet(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch (error) {
    return null;
  }
}

function storageSet(key, value) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch (error) {
    /* gizli sekme / depolama kapali */
  }
}

export function normalizeServerUrl(input) {
  let raw = String(input === undefined || input === null ? '' : input).trim();
  if (!raw) raw = DEFAULT_SERVER_ADDRESS;
  let protocol = 'http:';
  if (/^https:\/\//i.test(raw)) {
    protocol = 'https:';
    raw = raw.slice(8);
  } else if (/^http:\/\//i.test(raw)) {
    raw = raw.slice(7);
  }
  const slash = raw.indexOf('/');
  if (slash >= 0) raw = raw.slice(0, slash);
  raw = raw.trim();
  if (!raw) raw = DEFAULT_SERVER_ADDRESS;
  return `${protocol}//${raw}`;
}

export function serverAddressFromUrl(url) {
  return String(url || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '') || DEFAULT_SERVER_ADDRESS;
}

export function normalizeServerAddress(input) {
  return serverAddressFromUrl(normalizeServerUrl(input));
}

export function setServerAddress(input) {
  current = normalizeServerAddress(input);
  storageSet(STORAGE_KEY, current);
  return current;
}

export function getServerAddress() {
  if (!current) current = normalizeServerAddress(storageGet(STORAGE_KEY) || DEFAULT_SERVER_ADDRESS);
  return current;
}

export function getServerUrl() {
  return normalizeServerUrl(getServerAddress());
}
