// Kullanıcı/ekonomi/envanter deposu — Prisma sürümü.
//
// RACE CONDITION KORUMASI (kritik):
//   Bakiye düşme işlemi tek bir UPDATE cümlesiyle yapılır:
//       UPDATE users SET gold = gold - $amount WHERE id = $id AND gold >= $amount
//   Etkilenen satır 0 ise harcama gerçekleşmemiştir (yarışı başkası kazandı).
//   "Önce oku, sonra yaz" (check-then-act) deseni bilerek kullanılmaz; iki eş
//   zamanlı istek aynı bakiyeyi okuyup iki kez harcayamaz.
//
// Bu dosya Prisma yüklü değilse oyunu durdurmaz: Prisma istemcisi dışarıdan
// enjekte edilir, yoksa MemoryUserRepository kullanılır.
const ROLE_DEFAULT = 'player';
const CURRENCY_COLUMN = { gold: 'gold', gems: 'gems' };

class PrismaUserRepository {
  constructor(prisma) {
    if (!prisma) throw new Error('PrismaUserRepository için prisma istemcisi gerekli.');
    this.db = prisma;
  }

  // --- Kullanıcı ----------------------------------------------------------
  async findByEmail(email) {
    const rows = await this.db.$queryRaw`
      SELECT id, email, username, password_hash AS "passwordHash", role,
             is_verified AS "isVerified", created_at AS "createdAt",
             last_login AS "lastLogin", gold, gems
      FROM users WHERE email = ${email} LIMIT 1`;
    return rows[0] || null;
  }

  async findByUsername(username) {
    const rows = await this.db.$queryRaw`
      SELECT id, email, username, password_hash AS "passwordHash", role,
             is_verified AS "isVerified", gold, gems
      FROM users WHERE username = ${username} LIMIT 1`;
    return rows[0] || null;
  }

  async findById(id) {
    const rows = await this.db.$queryRaw`
      SELECT id, email, username, password_hash AS "passwordHash", role,
             is_verified AS "isVerified", gold, gems
      FROM users WHERE id = ${id}::uuid LIMIT 1`;
    return rows[0] || null;
  }

  // Yeni kullanıcı + ilerleme satırı aynı işlemde oluşturulur.
  async createUser({ email, username, passwordHash, createdIp }) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw`
        INSERT INTO users (email, username, password_hash, role, is_verified, created_ip, gold, gems)
        VALUES (${email}, ${username}, ${passwordHash}, ${ROLE_DEFAULT}, false, ${createdIp}, 0, 0)
        RETURNING id, email, username, role, is_verified AS "isVerified", gold, gems,
                  password_hash AS "passwordHash"`;
      const user = rows[0];
      await tx.$executeRaw`
        INSERT INTO user_progress (user_id, level, xp) VALUES (${user.id}::uuid, 1, 0)`;
      return user;
    });
  }

  async updatePassword(id, passwordHash) {
    await this.db.$executeRaw`
      UPDATE users SET password_hash = ${passwordHash} WHERE id = ${id}::uuid`;
    return true;
  }

  async touchLogin(id, at) {
    await this.db.$executeRaw`
      UPDATE users SET last_login = ${at} WHERE id = ${id}::uuid`;
    return true;
  }

  async setVerified(id, verified = true) {
    await this.db.$executeRaw`
      UPDATE users SET is_verified = ${verified} WHERE id = ${id}::uuid`;
    return true;
  }

  async setRole(id, role) {
    await this.db.$executeRaw`
      UPDATE users SET role = ${role}::"Role" WHERE id = ${id}::uuid`;
    return true;
  }

  // --- Ekonomi ve ilerleme ------------------------------------------------
  async readAccount(id) {
    const rows = await this.db.$queryRaw`
      SELECT u.id, u.email, u.username, u.role, u.is_verified AS "isVerified",
             u.gold, u.gems, p.level, p.xp
      FROM users u LEFT JOIN user_progress p ON p.user_id = u.id
      WHERE u.id = ${id}::uuid LIMIT 1`;
    return rows[0] ? normalizeAccount(rows[0]) : null;
  }

  // ATOMİK harcama: koşul SQL'de. Yetersiz bakiyede satır etkilenmez.
  // Sütun adı parametre olamadığı için yalnızca beyaz listeden gelir.
  async trySpend(userId, currency, amount, reason) {
    const column = CURRENCY_COLUMN[currency];
    const cost = Math.max(0, Math.floor(Number(amount) || 0));
    if (!column || cost === 0) return { ok: false, balance: 0 };

    return this.db.$transaction(async (tx) => {
      const updated = await tx.$queryRawUnsafe(
        `UPDATE users SET ${column} = ${column} - $1
         WHERE id = $2::uuid AND ${column} >= $1
         RETURNING ${column} AS balance`,
        cost, userId
      );
      // Etkilenen satır yok: bakiye yetmedi veya eş zamanlı işlem önce düştü.
      if (!updated[0]) return { ok: false, balance: 0 };
      const balance = Number(updated[0].balance);
      await tx.$executeRaw`
        INSERT INTO wallet_transactions (user_id, currency, delta, balance, reason)
        VALUES (${userId}::uuid, ${currency}, ${-cost}, ${balance}, ${reason})`;
      return { ok: true, balance };
    });
  }

  async credit(userId, currency, amount, reason) {
    const column = CURRENCY_COLUMN[currency];
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (!column || gain === 0) return { ok: false, balance: 0 };

    return this.db.$transaction(async (tx) => {
      const updated = await tx.$queryRawUnsafe(
        `UPDATE users SET ${column} = ${column} + $1
         WHERE id = $2::uuid RETURNING ${column} AS balance`,
        gain, userId
      );
      if (!updated[0]) return { ok: false, balance: 0 };
      const balance = Number(updated[0].balance);
      await tx.$executeRaw`
        INSERT INTO wallet_transactions (user_id, currency, delta, balance, reason)
        VALUES (${userId}::uuid, ${currency}, ${gain}, ${balance}, ${reason})`;
      return { ok: true, balance };
    });
  }

  async addXp(userId, amount, xpPerLevel = 100) {
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    const perLevel = Number(xpPerLevel) > 0 ? Math.floor(Number(xpPerLevel)) : 100;
    // PostgreSQL UPDATE'de tüm sağ taraflar eski satır değerini okur:
    // seviye hesabı xp + gain üzerinden tek ifadede yapılır.
    const rows = await this.db.$queryRaw`
      UPDATE user_progress
      SET xp = xp + ${gain},
          level = GREATEST(1, floor((xp + ${gain}) / ${perLevel}) + 1),
          updated_at = now()
      WHERE user_id = ${userId}::uuid RETURNING level, xp`;
    return rows[0] ? { level: Number(rows[0].level), xp: Number(rows[0].xp) } : null;
  }

  // --- Oturum kaydı (denetim; kalıcı iptal listesi için) ------------------
  async createSession({ id, userId, ip, userAgent, expiresAt }) {
    await this.db.$executeRaw`
      INSERT INTO user_sessions (id, user_id, ip, user_agent, expires_at)
      VALUES (${id}::uuid, ${userId}::uuid, ${ip}, ${userAgent}, ${expiresAt})`;
    return true;
  }

  async revokeSession(id) {
    await this.db.$executeRaw`
      UPDATE user_sessions SET revoked_at = now() WHERE id = ${id}::uuid`;
    return true;
  }

  async isSessionRevoked(id) {
    const rows = await this.db.$queryRaw`
      SELECT revoked_at AS "revokedAt" FROM user_sessions WHERE id = ${id}::uuid LIMIT 1`;
    return Boolean(rows[0] && rows[0].revokedAt);
  }

  // --- Oyuncu durumu (konum / can / karakter) -----------------------------
  // user_progress satirinda tutulur; hesap sunucuya ozel oldugu icin ayni
  // kullanici adi baska bir sunucuda ayri kayittir.
  async readPlayerState(userId) {
    if (!userId) return null;
    const rows = await this.db.$queryRaw`
      SELECT pos_x AS "x", pos_y AS "y", health,
             max_health AS "maxHealth", char_id AS "char"
      FROM user_progress WHERE user_id = ${userId}::uuid LIMIT 1`;
    const row = rows[0];
    if (!row || row.x === null || row.x === undefined || row.y === null || row.y === undefined) {
      return null;
    }
    return {
      x: Number(row.x),
      y: Number(row.y),
      health: row.health === null || row.health === undefined ? 100 : Number(row.health),
      maxHealth: row.maxHealth === null || row.maxHealth === undefined ? 100 : Number(row.maxHealth),
      char: row.char === null || row.char === undefined ? 1 : Number(row.char)
    };
  }

  async savePlayerState(userId, state) {
    if (!userId || !state) return false;
    const x = Number(state.x);
    const y = Number(state.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const health = Number.isFinite(Number(state.health)) ? Math.max(0, Math.round(Number(state.health))) : 100;
    const maxHealth = Number(state.maxHealth) > 0 ? Math.round(Number(state.maxHealth)) : 100;
    const char = Math.max(1, Math.round(Number(state.char) || 1));
    await this.db.$executeRaw`
      INSERT INTO user_progress (user_id, level, xp, pos_x, pos_y, health, max_health, char_id, updated_at)
      VALUES (${userId}::uuid, 1, 0, ${x}, ${y}, ${health}, ${maxHealth}, ${char}, now())
      ON CONFLICT (user_id) DO UPDATE SET
        pos_x = EXCLUDED.pos_x,
        pos_y = EXCLUDED.pos_y,
        health = EXCLUDED.health,
        max_health = EXCLUDED.max_health,
        char_id = EXCLUDED.char_id,
        updated_at = now()`;
    return true;
  }

  // --- İlk giriş eğitimi --------------------------------------------------
  async readTutorialSeen(userId) {
    if (!userId) return false;
    const rows = await this.db.$queryRaw`
      SELECT tutorial_seen AS "tutorialSeen" FROM user_progress
      WHERE user_id = ${userId}::uuid LIMIT 1`;
    return Boolean(rows[0] && rows[0].tutorialSeen);
  }

  async saveTutorialSeen(userId, seen = true) {
    if (!userId) return false;
    await this.db.$executeRaw`
      INSERT INTO user_progress (user_id, level, xp, tutorial_seen, updated_at)
      VALUES (${userId}::uuid, 1, 0, ${Boolean(seen)}, now())
      ON CONFLICT (user_id) DO UPDATE SET
        tutorial_seen = EXCLUDED.tutorial_seen,
        updated_at = now()`;
    return true;
  }

  // --- Başarımlar ---------------------------------------------------------
  async readAchievements(userId) {
    if (!userId) return [];
    const rows = await this.db.$queryRaw`
      SELECT achievements FROM user_progress WHERE user_id = ${userId}::uuid LIMIT 1`;
    const value = rows[0] ? rows[0].achievements : [];
    if (Array.isArray(value)) return value.slice();
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch (error) {
        return [];
      }
    }
    return [];
  }

  async saveAchievements(userId, ids) {
    if (!userId) return false;
    const list = Array.isArray(ids) ? ids : [];
    await this.db.$executeRaw`
      INSERT INTO user_progress (user_id, level, xp, achievements, updated_at)
      VALUES (${userId}::uuid, 1, 0, ${JSON.stringify(list)}::jsonb, now())
      ON CONFLICT (user_id) DO UPDATE SET
        achievements = EXCLUDED.achievements,
        updated_at = now()`;
    return true;
  }

  // --- Kalıcı dünya durumu ------------------------------------------------
  async loadWorldState() {
    const rows = await this.db.$queryRaw`
      SELECT removed, drops, placed, drop_seq AS "dropSeq", placed_seq AS "placedSeq"
      FROM world_state WHERE id = 1 LIMIT 1`;
    const row = rows[0];
    if (!row) return { removed: [], drops: [], placed: [], dropSeq: 0, placedSeq: 0 };
    return {
      removed: parseJsonArray(row.removed),
      drops: parseJsonArray(row.drops),
      placed: parseJsonArray(row.placed),
      dropSeq: Math.max(0, Number(row.dropSeq) || 0),
      placedSeq: Math.max(0, Number(row.placedSeq) || 0)
    };
  }

  async saveWorldState(state) {
    if (!state) return false;
    const removed = JSON.stringify(Array.isArray(state.removed) ? state.removed : []);
    const drops = JSON.stringify(Array.isArray(state.drops) ? state.drops : []);
    const placed = JSON.stringify(Array.isArray(state.placed) ? state.placed : []);
    const dropSeq = Math.max(0, Math.floor(Number(state.dropSeq) || 0));
    const placedSeq = Math.max(0, Math.floor(Number(state.placedSeq) || 0));
    await this.db.$executeRaw`
      INSERT INTO world_state (id, removed, drops, placed, drop_seq, placed_seq, updated_at)
      VALUES (1, ${removed}::jsonb, ${drops}::jsonb, ${placed}::jsonb, ${dropSeq}, ${placedSeq}, now())
      ON CONFLICT (id) DO UPDATE SET
        removed = EXCLUDED.removed,
        drops = EXCLUDED.drops,
        placed = EXCLUDED.placed,
        drop_seq = EXCLUDED.drop_seq,
        placed_seq = EXCLUDED.placed_seq,
        updated_at = now()`;
    return true;
  }

  async resetWorldState() {
    await this.db.$executeRaw`DELETE FROM world_state WHERE id = 1`;
    return true;
  }

  // --- Envanter (aynı sınıfta toplandı: tek bağlantı, tek işlem sınırı) ---
  async list(userId) {
    const rows = await this.db.$queryRaw`
      SELECT item_id AS "itemId", item_type AS "itemType", count, durability,
             acquired_at AS "acquiredAt"
      FROM user_inventory WHERE user_id = ${userId}::uuid ORDER BY acquired_at ASC`;
    return rows.map((row) => {
      const out = { ...row, count: Number(row.count || 0) };
      if (out.durability !== null && out.durability !== undefined) out.durability = Number(out.durability);
      else if (typeof out.itemId === 'string' && out.itemId.includes('#')) {
        const idx = out.itemId.lastIndexOf('#');
        const raw = out.itemId.slice(idx + 1);
        if (/^\d+$/.test(raw)) {
          out.itemId = out.itemId.slice(0, idx);
          out.durability = Number(raw);
        }
      }
      return out;
    });
  }

  // (user_id, item_id) tekil: yarışta iki istek gelse bile satır ikiye katlanmaz.
  async grant(userId, itemId, itemType, count = 1) {
    const amount = Math.max(1, Math.floor(Number(count) || 1));
    const rows = await this.db.$queryRaw`
      INSERT INTO user_inventory (user_id, item_id, item_type, count)
      VALUES (${userId}::uuid, ${itemId}, ${itemType}, ${amount})
      ON CONFLICT (user_id, item_id)
      DO UPDATE SET count = user_inventory.count + ${amount}
      RETURNING item_id AS "itemId", item_type AS "itemType", count`;
    return rows[0] ? { ...rows[0], count: Number(rows[0].count) } : null;
  }

  // Envanterin tamamini tek islemde esitler: oyuncunun anlik envanteri
  // veritabaniyla birebir ayni kalir (toplama, birakma, uretim, /give).
  async syncInventory(userId, items) {
    if (!userId) return false;
    const merged = new Map();
    for (const item of items || []) {
      const itemId = item && (item.itemId || item.id);
      if (!itemId) continue;
      const count = Math.max(0, Math.floor(Number(item.count) || 0));
      if (count <= 0) continue;
      const hasDurability = item.durability !== undefined && item.durability !== null;
      const key = hasDurability ? `${itemId}|${Math.max(0, Number(item.durability) || 0)}` : itemId;
      const existing = merged.get(key);
      if (existing) existing.count += count;
      else {
        const entry = {
          itemId,
          itemType: item.itemType || item.item_type || 'misc',
          count,
          durability: hasDurability ? Math.max(0, Number(item.durability) || 0) : null
        };
        merged.set(key, entry);
      }
    }
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        DELETE FROM user_inventory WHERE user_id = ${userId}::uuid`;
      for (const item of merged.values()) {
        // Dayanıklılık taşıyan aletler aynı item_id ile birden fazla satır
        // olabilir; şemadaki (user_id, item_id) tekilliği için satırın
        // item_id'sine dayanıklılık eklenerek saklanır, okurken geri çözülür.
        const storedId = item.durability === null ? item.itemId : `${item.itemId}#${item.durability}`;
        await tx.$executeRaw`
          INSERT INTO user_inventory (user_id, item_id, item_type, count, durability)
          VALUES (${userId}::uuid, ${storedId}, ${item.itemType}, ${item.count}, ${item.durability})`;
      }
      return true;
    });
  }

  // Atomik düşme: yeterli adet yoksa hiçbir şey silinmez/azaltılmaz.
  async take(userId, itemId, count = 1) {
    const amount = Math.max(1, Math.floor(Number(count) || 1));
    return this.db.$transaction(async (tx) => {
      const updated = await tx.$queryRaw`
        UPDATE user_inventory SET count = count - ${amount}
        WHERE user_id = ${userId}::uuid AND item_id = ${itemId} AND count >= ${amount}
        RETURNING count`;
      if (!updated[0]) return { ok: false, remaining: 0 };
      const remaining = Number(updated[0].count);
      if (remaining <= 0) {
        await tx.$executeRaw`
          DELETE FROM user_inventory WHERE user_id = ${userId}::uuid AND item_id = ${itemId} AND count <= 0`;
      }
      return { ok: true, remaining };
    });
  }
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }
  return [];
}

// BigInt alanlarını JS number'a çevirir (istemciye giden veri saf JSON olsun).
function normalizeAccount(row) {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    role: row.role,
    isVerified: Boolean(row.isVerified),
    gold: Number(row.gold || 0),
    gems: Number(row.gems || 0),
    level: Number(row.level || 1),
    xp: Number(row.xp || 0)
  };
}

module.exports = { PrismaUserRepository, normalizeAccount, CURRENCY_COLUMN };