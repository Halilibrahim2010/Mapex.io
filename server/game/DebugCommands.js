// Ortak komut yurutucusu: ayristirma ve kullanim metinleri shared/commands.js
// icindedir; burada yalnizca sunucu yetkili islemler yapilir.
// Istemci sohbeti "client" baglamiyla (varsayilanlar komut sahibine gore),
// sunucu terminali "server" baglamiyla (hedef ismi zorunlu) calisir.
const path = require('path');
const { pathToFileURL } = require('url');
const GameData = require('./GameData');
const { AdminStore } = require('./AdminStore');

let sharedPromise = null;
function loadShared() {
  if (!sharedPromise) {
    const file = path.join(__dirname, '..', '..', 'shared', 'commands.js');
    sharedPromise = import(pathToFileURL(file).href);
  }
  return sharedPromise;
}

function isCommand(text) {
  return String(text || '').trim().startsWith('/');
}

function normalizeName(value) {
  let text = String(value || '').trim();
  try {
    text = text.toLocaleLowerCase('tr-TR');
  } catch (error) {
    text = text.toLowerCase();
  }
  return text;
}

function findPlayerByName(players, name) {
  if (!players) return null;
  const wanted = normalizeName(name);
  if (!wanted) return null;
  const all = players.all ? players.all() : players;
  const list = Object.entries(all || {});
  for (const [id, player] of list) {
    if (normalizeName(player.name) === wanted) return { id, player };
  }
  for (const [id, player] of list) {
    if (normalizeName(player.name).startsWith(wanted)) return { id, player };
  }
  return null;
}

const RESET_CONFIRM_WINDOW_MS = 15000;
let resetRequestedAt = 0;

function tileSize() {
  const size = Number(GameData.data && GameData.data.tileSize);
  return Number.isFinite(size) && size > 0 ? size : 32;
}

function issuerOf(ctx) {
  if (!ctx || !ctx.socket || !ctx.players) return null;
  const player = ctx.players.get(ctx.socket.id);
  return player ? { id: ctx.socket.id, player } : null;
}

function resolveTarget(ctx, targetName) {
  if (targetName) {
    const found = findPlayerByName(ctx.players, targetName);
    if (!found) return { error: `"${targetName}" adli oyuncu bulunamadi.` };
    return found;
  }
  const issuer = issuerOf(ctx);
  if (!issuer) return { error: 'Oyuncu bulunamadi.' };
  return issuer;
}

function fail(reply) {
  return { ok: false, reply, broadcast: null };
}

const ADMIN_DENIED = 'Yönetici olmayanlar için bu komut engellendi.';
let defaultAdminStore = null;
function adminStoreOf(ctx) {
  if (ctx && ctx.adminStore) return ctx.adminStore;
  if (!defaultAdminStore) defaultAdminStore = new AdminStore();
  return defaultAdminStore;
}

function requiresAdmin(parsed) {
  if (parsed.context !== 'client') return false;
  if (parsed.name === 'time' && parsed.action === 'get') return false;
  if (parsed.name === 'help') return false;
  if (parsed.name === 'time') return true;
  return ADMIN_COMMANDS.has(parsed.name);
}

// Yonetici yetkisi hesap oturumuna baglidir: rol 'admin' olan kayitli hesap
// veya kullanici adi adminSettings.json listesinde olan kayitli hesap. Misafir
// oyuncu yalnizca ismini degistirerek admin olamaz. Test kancasi acikken eski
// isim tabanli davranis korunur (izole e2e testleri).
function isAdminAuthority(ctx, issuer) {
  if (!issuer) return false;
  const store = adminStoreOf(ctx);
  const playerName = issuer.player && issuer.player.name;
  if (process.env.MAPEX_ALLOW_TEST_HOOKS === '1' && store.isAdmin(playerName)) return true;
  const sessions = ctx && ctx.sessions;
  // Oturum haritasi verilmemis dogrudan cagrilar (birim testleri / eski
  // entegrasyonlar) isim tabanli davranisi korur; gercek sunucu her zaman
  // sessions haritasini gecirir.
  if (!sessions || typeof sessions.get !== 'function') return store.isAdmin(playerName);
  const session = sessions.get(issuer.id);
  if (!session) return false;
  if (session.isAdmin) return true;
  if (!session.isGuest && store.isAdmin(session.displayName)) return true;
  return false;
}

const ADMIN_COMMANDS = new Set(['hitbox', 'grid', 'ray', 'ai', 'hp', 'heal', 'invincible', 'give', 'tp', 'spawn']);

const DEBUG_LABELS = {
  hitbox: 'Hitboxlar',
  grid: 'Chunk izgarasi',
  ray: 'Isin cizgileri',
  ai: 'AI durum etiketleri'
};

function debugStateData(ctx) {
  const state = ctx.debugState || {};
  return {
    hitbox: Boolean(state.hitbox),
    grid: Boolean(state.grid),
    ray: Boolean(state.ray),
    ai: Boolean(state.ai)
  };
}

const HANDLERS = {
  help: async (ctx, parsed, shared) => ({
    ok: true,
    reply: shared.helpText(parsed.context),
    broadcast: null
  }),

  op: async (ctx, parsed) => {
    if (parsed.context !== 'server') return fail('Bilinmeyen komut: /op');
    const name = String(parsed.targetName || '').trim();
    if (!name) return fail('Kullanici adi gerekli.');
    const store = adminStoreOf(ctx);
    if (store.isBlocked(name)) {
      return fail(`"${name}" engellenmis kullanicilar listesinde; op verilemez.`);
    }
    const next = store.toggle(name);
    return {
      ok: true,
      reply: `"${name}" yonetici yetkisi ${next ? 'acildi' : 'kapatildi'}.`,
      broadcast: null
    };
  },

  exit: async (ctx, parsed) => {
    if (parsed.context !== 'server') return fail('Bilinmeyen komut: /exit');
    return { ok: true, exit: true, reply: 'Sunucu kapatiliyor...', broadcast: null };
  },

  hitbox: async (ctx, parsed, shared, name) => toggleDebug(ctx, parsed, name),
  grid: async (ctx, parsed, shared, name) => toggleDebug(ctx, parsed, name),
  ray: async (ctx, parsed, shared, name) => toggleDebug(ctx, parsed, name),
  ai: async (ctx, parsed, shared, name) => toggleDebug(ctx, parsed, name),

  time: async (ctx, parsed, shared) => {
    const clock = ctx.clock;
    if (!clock) return fail('Oyun saati bulunamadi.');
    const state = clock.state ? clock.state() : {};
    const dayLength = Number(state.dayLength) || 15 * 60 * 1000;
    if (parsed.action === 'get') {
      const parts = shared.clockPartsFromMs(clock.now(), dayLength);
      return {
        ok: true,
        reply: `Saat: ${parts.text} (${shared.timePeriod(parts.hour)}).`,
        broadcast: null
      };
    }
    clock.setTime(parsed.hour, parsed.minute);
    const text = shared.formatClock(parsed.hour, parsed.minute);
    return {
      ok: true,
      reply: `Saat ${text} (${shared.timePeriod(parsed.hour)}) olarak ayarlandi.`,
      broadcast: null
    };
  },

  hp: async (ctx, parsed, shared) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    if (parsed.amount === null) {
      const health = Math.ceil(Number(player.health) || 0);
      return {
        ok: true,
        reply: `${player.name} cani: ${health}/${player.maxHealth}.`,
        broadcast: null
      };
    }
    const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
    const clamped = Math.max(0, Math.min(max, Math.floor(parsed.amount)));
    ctx.players.setHealth(resolved.id, clamped, max);
    return {
      ok: true,
      reply: `${player.name} cani ${clamped} yapildi.`,
      broadcast: {
        event: 'playerHealthUpdate',
        data: { id: resolved.id, health: clamped, maxHealth: max }
      }
    };
  },

  heal: async (ctx, parsed) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
    ctx.players.setHealth(resolved.id, max, max);
    return {
      ok: true,
      reply: `${player.name} cani dolduruldu (${max}/${max}).`,
      broadcast: {
        event: 'playerHealthUpdate',
        data: { id: resolved.id, health: max, maxHealth: max }
      }
    };
  },

  invincible: async (ctx, parsed) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    const current = Boolean(player.invincible);
    const next = parsed.mode === null ? !current : Boolean(parsed.mode);
    ctx.players.setInvincible(resolved.id, next);
    return {
      ok: true,
      reply: `${player.name} dokunulmazligi ${next ? 'acildi' : 'kapatildi'}.`,
      broadcast: {
        event: 'playerInvincibleUpdate',
        data: { id: resolved.id, invincible: next }
      }
    };
  },

  give: async (ctx, parsed, shared) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const itemId = String(parsed.itemId || '').trim();
    if (!GameData.isDefinedItem(itemId)) {
      return fail(shared.usageError('give', parsed.context, `Bilinmeyen esya: ${itemId}.`));
    }
    const result = ctx.store.give(resolved.id, itemId, parsed.count);
    if (!result) return fail(`${resolved.player.name} envanteri bulunamadi.`);
    if (result.added > 0) {
      if (typeof ctx.persistGrant === 'function') {
        void ctx.persistGrant(resolved.id, itemId, result.added, result.snapshot);
      }
      if (ctx.io && typeof ctx.io.to === 'function') {
        ctx.io.to(resolved.id).emit('inventoryState', result.snapshot);
      }
      const reply = result.added < parsed.count
        ? `${resolved.player.name} envanterine ${itemId} x${result.added} eklendi (istenen ${parsed.count}, envanter siniri).`
        : `${resolved.player.name} envanterine ${itemId} x${result.added} eklendi.`;
      return { ok: true, reply, broadcast: null };
    }
    return fail(`${resolved.player.name} envanteri dolu; ${itemId} eklenemedi.`);
  },

  tp: async (ctx, parsed, shared) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const target = resolved.player;
    const size = tileSize();
    let x;
    let y;
    if (parsed.mode === 'coords') {
      // Komut koordinatlari HUD'daki karo koordinatlaridir; dunya pikseline cevir.
      const world = shared.tileToWorld(parsed.x, parsed.y, size);
      x = world.x;
      y = world.y;
    } else {
      const dest = findPlayerByName(ctx.players, parsed.destName);
      if (!dest) return fail(`"${parsed.destName}" adli oyuncu bulunamadi.`);
      x = (Number(dest.player.x) || 0) + shared.TELEPORT_BESIDE_OFFSET;
      y = Number(dest.player.y) || 0;
    }
    ctx.players.teleport(resolved.id, x, y);
    const tile = shared.worldToTile(x, y, size);
    return {
      ok: true,
      reply: `${target.name} isinlandi: (${tile.x}, ${tile.y}).`,
      broadcast: {
        event: 'playerTeleport',
        data: { id: resolved.id, x, y }
      }
    };
  },

  who: async (ctx) => {
    const all = ctx.players && ctx.players.all ? ctx.players.all() : {};
    const names = Object.values(all || {}).map((player) => player.name).filter(Boolean);
    if (!names.length) return { ok: true, reply: 'Cevrimici oyuncu yok.', broadcast: null };
    return {
      ok: true,
      reply: `Cevrimici oyuncular (${names.length}): ${names.join(', ')}`,
      broadcast: null
    };
  },

  where: async (ctx, parsed, shared) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    const tile = shared.worldToTile(Number(player.x) || 0, Number(player.y) || 0, tileSize());
    return {
      ok: true,
      reply: `${player.name} konumu: (${tile.x}, ${tile.y}).`,
      broadcast: null
    };
  },

  stats: async (ctx, parsed) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    const trackerId = ctx.store && ctx.store.stats ? ctx.store.stats.idOf(resolved.id) : null;
    const data = trackerId ? ctx.store.stats.get(trackerId) : {};
    const defs = GameData.data.stats || [];
    const parts = defs.map((stat) => `${stat.label}: ${Number(data[stat.id]) || 0}`);
    const achievementDefs = (GameData.achievementsDefs() || {}).achievements || [];
    const unlocked = ctx.achievements && typeof ctx.achievements.unlockedOf === 'function'
      ? ctx.achievements.unlockedOf(resolved.id).length
      : 0;
    parts.push(`Basarim: ${unlocked}/${achievementDefs.length}`);
    return {
      ok: true,
      reply: `${player.name} istatistikleri: ${parts.join(', ')}.`,
      broadcast: null
    };
  },

  achievements: async (ctx, parsed) => {
    const resolved = resolveTarget(ctx, parsed.targetName);
    if (resolved.error) return fail(resolved.error);
    const player = resolved.player;
    const defs = (GameData.achievementsDefs() || {}).achievements || [];
    const unlocked = new Set(
      ctx.achievements && typeof ctx.achievements.unlockedOf === 'function'
        ? ctx.achievements.unlockedOf(resolved.id)
        : []
    );
    const lines = defs.map((def) => `${unlocked.has(def.id) ? '[x]' : '[ ]'} ${def.name} (+${Number(def.gold) || 0} altin)`);
    return {
      ok: true,
      reply: `${player.name} basarimlari (${unlocked.size}/${defs.length}):\n${lines.join('\n')}`,
      broadcast: null
    };
  },

  top: async (ctx) => {
    const all = ctx.players && ctx.players.all ? ctx.players.all() : {};
    const sessions = ctx.sessions || null;
    const rows = [];
    for (const [id, player] of Object.entries(all || {})) {
      if (!player) continue;
      const session = sessions && typeof sessions.get === 'function' ? sessions.get(id) : null;
      const economy = session && typeof session.snapshot === 'function' ? session.snapshot() : {};
      const achievementCount = session && Array.isArray(session.achievements)
        ? session.achievements.length : 0;
      rows.push({
        name: player.name || 'Oyuncu',
        level: Math.max(1, Number(economy.level) || 1),
        xp: Math.max(0, Number(economy.xp) || 0),
        gold: Math.max(0, Number(economy.gold) || 0),
        achievements: achievementCount
      });
    }
    if (!rows.length) return { ok: true, reply: 'Cevrimici oyuncu yok.', broadcast: null };
    rows.sort((a, b) => b.level - a.level || b.xp - a.xp || b.gold - a.gold
      || b.achievements - a.achievements);
    const lines = rows.map((row, index) =>
      `${index + 1}. ${row.name} - Sv.${row.level} (${row.xp} XP, ${row.gold} altin, ${row.achievements} basarim)`);
    return { ok: true, reply: `Liderlik tablosu:\n${lines.join('\n')}`, broadcast: null };
  },

  roll: async (ctx, parsed) => {
    const max = Math.max(1, Math.floor(Number(parsed.max) || 100));
    const value = 1 + Math.floor(Math.random() * max);
    const player = ctx.socket && ctx.players ? ctx.players.get(ctx.socket.id) : null;
    const who = player ? player.name : (ctx.context === 'server' ? 'Sunucu' : 'Oyuncu');
    return {
      ok: true,
      reply: `${who} zar atti: ${value} (1-${max})`,
      broadcast: null
    };
  },

  spawn: async (ctx, parsed, shared) => {
    const enemyName = parsed.enemyName;
    if (!GameData.enemyDef(enemyName)) {
      return fail(shared.usageError('spawn', parsed.context, `Bilinmeyen yaratik tipi: ${enemyName}.`));
    }
    const system = ctx.world && ctx.world.enemySystem;
    if (!system || typeof system.spawnManual !== 'function') {
      return fail('Dusman sistemi bulunamadi.');
    }
    const size = tileSize();
    // Acik koordinat verildiyse HUD karo koordinatidir; varsayilan (issuer
    // yani / sunucu merkezi) zaten dunya pikselidir.
    let spawnX = Number(parsed.x);
    let spawnY = Number(parsed.y);
    if (!parsed.coordsDefaulted) {
      const world = shared.tileToWorld(parsed.x, parsed.y, size);
      spawnX = world.x;
      spawnY = world.y;
    }
    const now = Date.now();
    const created = system.spawnManual(enemyName, parsed.count, spawnX, spawnY, now);
    if (typeof system.emitState === 'function' && ctx.io) {
      system.emitState(ctx.io, now);
    }
    const tile = shared.worldToTile(spawnX, spawnY, size);
    const baseReply = `${enemyName} x${created.length} doguruldu (${tile.x}, ${tile.y}).`;
    return {
      ok: true,
      reply: parsed.warning ? `${parsed.warning} ${baseReply}` : baseReply,
      broadcast: null
    };
  },

  'reset-server': async (ctx, parsed) => {
    if (parsed.context !== 'server') return fail('Bilinmeyen komut: /reset-server');
    const now = Date.now();
    if (resetRequestedAt && now - resetRequestedAt <= RESET_CONFIRM_WINDOW_MS) {
      resetRequestedAt = 0;
      if (typeof ctx.resetServer === 'function') {
        await ctx.resetServer();
      } else {
        if (ctx.world && typeof ctx.world.reset === 'function') ctx.world.reset();
        if (ctx.store && typeof ctx.store.resetDrops === 'function') ctx.store.resetDrops();
        const repo = ctx.repository;
        if (repo && typeof repo.resetWorldState === 'function') {
          await repo.resetWorldState();
        }
      }
      adminStoreOf(ctx).reset();
      if (ctx.io && typeof ctx.io.emit === 'function' && ctx.world) {
        ctx.io.emit('worldReset', { at: now });
        ctx.io.emit('worldState', ctx.world.snapshot());
      }
      return {
        ok: true,
        reply: 'Sunucu sifirlandi: dunya, kalici dunya verisi ve yetki listesi temizlendi.',
        broadcast: null,
        serverReset: true
      };
    }
    resetRequestedAt = now;
    return {
      ok: true,
      reply: 'Dikkat: Bu komut dunyayi, yerdeki esyalari, kalici dunya verisini ve yetki listesini sifirlar. Onaylamak icin 15 saniye icinde tekrar /reset-server yazin.',
      broadcast: null
    };
  }
};

function toggleDebug(ctx, parsed, name) {
  if (!ctx.debugState) ctx.debugState = {};
  const current = Boolean(ctx.debugState[name]);
  const next = parsed.mode === null ? !current : Boolean(parsed.mode);
  ctx.debugState[name] = next;
  return {
    ok: true,
    reply: `${DEBUG_LABELS[name]} ${next ? 'acildi' : 'kapatildi'}.`,
    broadcast: { event: 'debugState', data: debugStateData(ctx) }
  };
}

async function run(ctx, text) {
  if (!isCommand(text)) return null;
  const shared = await loadShared();
  const context = ctx && ctx.context
    ? ctx.context
    : (ctx && ctx.socket ? 'client' : 'server');
  const issuer = issuerOf(ctx);
  const parsed = shared.parseCommand(text, {
    context,
    enemyNames: GameData.enemyNames(),
    issuer: issuer ? issuer.player : null
  });
  if (!parsed.isCommand) return null;
  if (!parsed.ok) {
    return { ok: false, reply: parsed.error, broadcast: null };
  }
  if (requiresAdmin(parsed)) {
    if (!isAdminAuthority(ctx, issuer)) {
      return fail(ADMIN_DENIED);
    }
  }
  const handler = HANDLERS[parsed.name];
  if (!handler) {
    return fail(shared.usageError('help', context));
  }
  try {
    return await handler(ctx, parsed, shared, parsed.name);
  } catch (error) {
    return fail('Komut hatasi: ' + error.message);
  }
}

module.exports = {
  isCommand,
  run,
  findPlayerByName,
  loadShared,
  isAdminAuthority
};
