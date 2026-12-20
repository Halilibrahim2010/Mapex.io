// Misafir oyuncular için benzersiz "Oyuncu####" adı üretir.
// - Seçilmemiş isimler (boş / "Oyuncu" / "Misafir") otomatik atanır.
// - Aynı anda aktif iki oyuncu aynı adı/numarayı paylaşamaz.
// - Bağlantı kopunca numara serbest bırakılır; sonraki misafir kullanabilir.
class GuestNameAllocator {
  constructor({ rng = Math.random } = {}) {
    this.rng = typeof rng === 'function' ? rng : Math.random;
    this.bySocket = new Map(); // socketId -> 'Oyuncu1234'
    this.digits = new Set();
  }

  isUnnamed(value) {
    const trimmed = String(value || '').trim().toLocaleLowerCase('tr-TR');
    return !trimmed || trimmed === 'oyuncu' || trimmed === 'misafir';
  }

  isDigitsTaken(digits, activeNames = []) {
    if (this.digits.has(digits)) return true;
    for (const raw of activeNames) {
      if (typeof raw !== 'string') continue;
      const key = raw.trim().toLocaleLowerCase('tr-TR');
      if (key === 'oyuncu' + digits) return true;
    }
    return false;
  }

  allocate(socketId, activeNames = []) {
    if (!socketId) return null;
    // Aynı soket için ikinci kez çağrılırsa mevcut adı koru.
    if (this.bySocket.has(socketId)) return this.bySocket.get(socketId);
    const pick = () => String(Math.floor(this.rng() * 10000) % 10000).padStart(4, '0');
    let digits = null;
    for (let i = 0; i < 400; i++) {
      const candidate = pick();
      if (!this.isDigitsTaken(candidate, activeNames)) { digits = candidate; break; }
    }
    if (digits === null) {
      for (let n = 0; n < 10000; n++) {
        const candidate = String(n).padStart(4, '0');
        if (!this.isDigitsTaken(candidate, activeNames)) { digits = candidate; break; }
      }
    }
    if (digits === null) return null;
    const name = 'Oyuncu' + digits;
    this.bySocket.set(socketId, name);
    this.digits.add(digits);
    return name;
  }

  nameOf(socketId) {
    return this.bySocket.get(socketId) || null;
  }

  release(socketId) {
    const name = this.bySocket.get(socketId);
    if (!name) return null;
    this.bySocket.delete(socketId);
    this.digits.delete(name.slice('Oyuncu'.length));
    return name;
  }
}

module.exports = { GuestNameAllocator };
