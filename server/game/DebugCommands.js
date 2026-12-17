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
    let x;
    let y;
    if (parsed.mode === 'coords') {
      x = Number(parsed.x);
      y = Number(parsed.y);
    } else {
      const dest = findPlayerByName(ctx.players, parsed.destName);
      if (!dest) return fail(`"${parsed.destName}" adli oyuncu bulunamadi.`);
      x = (Number(dest.player.x) || 0) + shared.TELEPORT_BESIDE_OFFSET;
      y = Number(dest.player.y) || 0;
    }
    ctx.players.teleport(resolved.id, x, y);
    return {
      ok: true,
      reply: `${target.name} isinlandi: (${Math.round(x)}, ${Math.round(y)}).`,
      broadcast: {
        event: 'playerTeleport',
        data: { id: resolved.id, x, y }
      }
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
    const now = Date.now();
    const created = system.spawnManual(enemyName, parsed.count, parsed.x, parsed.y, now);
    if (typeof system.emitState === 'function' && ctx.io) {
      system.emitState(ctx.io, now);
    }
    const baseReply = `${enemyName} x${created.length} doguruldu (${Math.round(parsed.x)}, ${Math.round(parsed.y)}).`;
    return {
      ok: true,
      reply: parsed.warning ? `${parsed.warning} ${baseReply}` : baseReply,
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
    const store = adminStoreOf(ctx);
    const name = issuer && issuer.player ? issuer.player.name : null;
    if (!store.isAdmin(name)) {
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
  loadShared
};
