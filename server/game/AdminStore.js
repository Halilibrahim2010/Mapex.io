// Yonetici (op) ve engelli kullanici adlari shared/adminSettings.json'da
// tutulur. Sunucu terminalindeki /op komutu bu dosyayi gunceller. Dosya
// calisma aninda disaridan degistirilirse mtime kontrolu ile yeniden okunur.
const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, '..', '..', 'shared', 'adminSettings.json');

function normalizeName(value) {
  let text = String(value || '').trim();
  try {
    text = text.toLocaleLowerCase('tr-TR');
  } catch (error) {
    text = text.toLowerCase();
  }
  return text;
}

function readNames(list) {
  const set = new Set();
  if (!Array.isArray(list)) return set;
  for (const value of list) {
    const key = normalizeName(value);
    if (key) set.add(key);
  }
  return set;
}

class AdminStore {
  constructor(filePath) {
    this.filePath = filePath || process.env.MAPEX_ADMIN_FILE || DEFAULT_FILE;
    this.admins = new Set();
    this.blocked = new Set();
    this.mtimeMs = -1;
    this._sync();
  }

  _sync() {
    let stat;
    try {
      stat = fs.statSync(this.filePath);
    } catch (error) {
      stat = null;
    }
    const mtime = stat ? stat.mtimeMs : 0;
    if (mtime === this.mtimeMs && stat) return;
    this.mtimeMs = mtime;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.admins = readNames(parsed.admins);
      this.blocked = readNames(parsed.blocked);
    } catch (error) {
      this.admins = new Set();
      this.blocked = new Set();
    }
  }

  _save() {
    const payload = {
      admins: Array.from(this.admins),
      blocked: Array.from(this.blocked)
    };
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      const stat = fs.statSync(this.filePath);
      this.mtimeMs = stat.mtimeMs;
    } catch (error) {
      console.warn('[AdminStore] adminSettings.json yazilamadi:', error.message);
    }
  }

  isBlocked(name) {
    this._sync();
    return Boolean(name) && this.blocked.has(normalizeName(name));
  }

  isAdmin(name) {
    this._sync();
    if (!name) return false;
    const key = normalizeName(name);
    return this.admins.has(key) && !this.blocked.has(key);
  }

  toggle(name) {
    this._sync();
    const key = normalizeName(name);
    if (!key) return false;
    let next;
    if (this.admins.has(key)) {
      this.admins.delete(key);
      next = false;
    } else {
      this.admins.add(key);
      next = true;
    }
    this._save();
    return next;
  }

  // /reset-server: yetki ve engelli listelerini tamamen temizler.
  reset() {
    this.admins = new Set();
    this.blocked = new Set();
    this._save();
  }

  adminNames() {
    this._sync();
    return Array.from(this.admins);
  }

  blockedNames() {
    this._sync();
    return Array.from(this.blocked);
  }
}

module.exports = { AdminStore, normalizeName };
