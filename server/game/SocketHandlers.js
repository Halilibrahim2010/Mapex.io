// Soket olay yönlendirmesi: tüm oyun mantığı Game* sınıflarında, burada sadece
// olayları bağlar ve yayınlar. İstemci ile sunucu aynı shared/world.json'u
// kullanır; sunucu yalnızca değişiklikleri (removed + drops) tutar.
//
// HESAP SİSTEMİ İLE İLİŞKİ (önemli):
//   Bu dosya "kullanıcı giriş yaptı mı?" sorusunu SORMAZ. Yalnızca oturum
//   nesnesini (UserSession arayüzü) tutar ve ondan iki şey okur:
//     session.storageKey → envanter/istatistik anahtarı
//     session.can(...)   → yetenek sorgusu
//   Giriş yapmış oyuncu ile misafir arasındaki tüm fark Auth adaptörlerinde
//   (AccountSession / GuestSession) yaşar. Yeni bir oturum türü eklendiğinde
//   bu dosya değişmez.
const GameData = require('./GameData');
const CraftingData = require('./CraftingData');
const { ChatStore } = require('./ChatStore');
const DebugCommands = require('./DebugCommands');
const { SessionFactory } = require('../auth/SessionFactory');
const { AdminStore } = require('./AdminStore');
const { GuestNameAllocator } = require('./GuestNameAllocator');
const { AchievementSystem } = require('./AchievementSystem');
const { pickRespawnPoint } = require('./Respawn');
const { TradeStore } = require('./TradeStore');
const Rules = require('../../shared/worldRules.js');
const ArcheryRules = require('../../shared/archeryRules.js');

function attachSocketHandlers(io, world, store, clock, players, authLayer, adminStoreInput) {
  const adminStore = adminStoreInput || new AdminStore();
  const repository = (authLayer && authLayer.repository) || null;
  // Sohbet tek bir depoda tutulur: sunucu geçmişin ve doğrulamanın sahibidir.
  const chat = new ChatStore();
  // Debug komutlarinin durumu sunucuda yasanir (hitbox/grid/ray/ai):
  // boylece sonradan katilan oyuncular da mevcut durumu alir.
  const debugState = { hitbox: false, grid: false, ray: false, ai: false };
  // Auth katmanı verilmediyse (eski testler) misafir oturumlarıyla devam et.
  const sessions = (authLayer && authLayer.sessions)
    || new SessionFactory({ auth: null, repository: null }).useDefaults();
  // socket.id -> UserSession
  const sessionOf = new Map();
  // Bu sunucu çalışmasında görülen envanter anahtarları: kontrolleri anlatan
  // ilk giriş etkinliği yalnızca ilk bağlantıda gösterilir.
  const knownKeys = new Set();
  // Misafir adları: seçilmemiş isimler için aktif oyuncular arasında benzersiz
  // "Oyuncu####" üretilir; bağlantı kopunca numara serbest bırakılır.
  const guestNames = new GuestNameAllocator();
  function activePlayerNames() {
    const all = players.all ? players.all() : {};
    return Object.values(all || {}).map((p) => p && p.name).filter(Boolean);
  }
  // Başarım takibi (sunucu yetkili) ve ölüm tekrarını önleyen küme.
  const achievements = new AchievementSystem();
  const deadPlayers = new Set();
  // Oyuncu-arası takas: teklifler sunucuda rehin tutulur; ölüm/kopma/mesafe
  // durumlarında rehin eşyalar geri iade edilir.
  const trades = new TradeStore();
  function cancelTradeForExternal(socketId, reason) {
    const trade = trades.tradeOf(socketId);
    if (!trade) return;
    const result = trades.cancel(socketId, store, reason);
    if (!result) return;
    for (const side of [result.trade.a, result.trade.b]) {
      const sock = io && io.sockets && io.sockets.sockets && io.sockets.sockets.get
        ? io.sockets.sockets.get(side.id)
        : null;
      if (!sock) continue;
      sock.emit('tradeClosed', { id: result.trade.id, reason });
      sock.emit('inventoryState', store.snapshot(store.stats.idOf(side.id)));
      void persistInventory(side.id, null);
    }
  }
  // Tüketilebilir eşya (çilek vb.) için oyuncu başına son kullanım zamanı.
  const lastConsumeAt = new Map();
  const lastFishAt = new Map();
  const lastPingAt = new Map();
  const lastHarvestAt = new Map();
  // Dünyadan toplanan nesneyle eşleşen bekleyen 'pick' isteği: istemci önce
  // objectRemoved, hemen ardından pick gönderir. Üretimde pick yalnızca bu
  // doğrulanmış nesnenin eşyasını kabul eder.
  const pendingPickups = new Map();
  // Ekonomi işlemleri (dükkan al/sat) oyuncu başına sıraya alınır; böylece
  // await sırasında araya giren ikinci istek envanteri/altını tutarsız bırakmaz.
  const economyLocks = new Map();
  function withEconomyLock(socketId, task) {
    const previous = economyLocks.get(socketId) || Promise.resolve();
    const next = previous.then(task, task).catch(() => {});
    economyLocks.set(socketId, next);
    next.finally(() => {
      if (economyLocks.get(socketId) === next) economyLocks.delete(socketId);
    });
    return next;
  }

  // Yeni düşen eşyaları yayınlar; MAX_DROPS nedeniyle dünyadan düşen eski
  // kayıtları da dropRemoved ile bildirir (istemcide hayalet eşya kalmaz).
  function broadcastDrops(drops) {
    if (!io || typeof io.emit !== 'function') return;
    if (Array.isArray(drops) && drops.length) io.emit('dropsSpawned', { drops });
    const evicted = typeof store.takeEvictedDropIds === 'function'
      ? store.takeEvictedDropIds()
      : [];
    for (const id of evicted) io.emit('dropRemoved', { id });
  }

  // Yönetici yetkisi hesap oturumuna bağlıdır (misafir isim taklidi yetki
  // vermez). Test kancası açıkken eski isim tabanlı davranış korunur.
  function isAdminPlayer(socketId, player) {
    if (process.env.MAPEX_ALLOW_TEST_HOOKS === '1' && player && adminStore.isAdmin(player.name)) return true;
    const session = sessionOf.get(socketId);
    if (!session) return false;
    if (session.isAdmin) return true;
    if (!session.isGuest && adminStore.isAdmin(session.displayName)) return true;
    return false;
  }

  // "tür:chunkX,chunkY:index" id'sini deterministik dünya üretimiyle doğrular.
  // Oyuncunun yakınındaki chunk'lar dışına çıkıp pahalı üretim tetiklenemez.
  function locateWorldObject(kind, id, player) {
    if (typeof kind !== 'string' || typeof id !== 'string' || id.length > 160) return null;
    const match = /^([A-Za-z0-9_]+):(-?\d+),(-?\d+):(\d+)$/.exec(id);
    if (!match || match[1] !== kind) return null;
    const cx = Number(match[2]);
    const cy = Number(match[3]);
    const index = Number(match[4]);
    if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cy) || !Number.isSafeInteger(index)) return null;
    const collision = world && world.enemySystem && world.enemySystem.worldCollision;
    if (!collision || typeof collision.generateObjects !== 'function') return null;
    const worldSize = Number(collision.worldSize) || 512;
    const px = Number(player && player.x) || 0;
    const py = Number(player && player.y) || 0;
    const pcx = Math.floor(px / worldSize);
    const pcy = Math.floor(py / worldSize);
    if (Math.abs(cx - pcx) > 2 || Math.abs(cy - pcy) > 2) return null;
    const perType = collision.generateObjects(cx, cy);
    const list = perType && perType[kind];
    if (!Array.isArray(list)) return null;
    const data = list.find((entry) => entry && Number(entry.index) === index);
    if (!data) return null;
    return { x: Number(data.x) || 0, y: Number(data.y) || 0, data };
  }

  // --- Kalıcı dünya köprüsü ------------------------------------------------
  // Kesilen nesneler ve yerdeki eşyalar veritabanına (varsa) sırayla yazılır.
  let worldWriteChain = Promise.resolve();
  function worldPersistPayload() {
    const data = world.persistenceState
      ? world.persistenceState()
      : { removed: [], drops: world.drops || [], placed: world.placed || [], placedSeq: world.placedSeq || 0 };
    return {
      removed: data.removed || [],
      drops: data.drops || [],
      placed: data.placed || [],
      dropSeq: Number(store.dropSeq) || 0,
      placedSeq: Number(data.placedSeq) || Number(world.placedSeq) || 0
    };
  }
  function persistWorldNow() {
    if (!repository || typeof repository.saveWorldState !== 'function') return Promise.resolve();
    const payload = worldPersistPayload();
    worldWriteChain = worldWriteChain
      .then(() => repository.saveWorldState(payload))
      .catch((error) => console.warn('[world] dünya durumu yazılamadı:', error.message));
    return worldWriteChain;
  }
  const worldLoadPromise = repository && typeof repository.loadWorldState === 'function'
    ? Promise.resolve(repository.loadWorldState())
      .then((state) => {
        if (!state) return null;
        if (world.restorePersisted) world.restorePersisted(state);
        if (store.restoreDropSeq) store.restoreDropSeq(state.dropSeq);
        return state;
      })
      .catch((error) => {
        console.warn('[world] kayıtlı dünya durumu okunamadı:', error.message);
        return null;
      })
    : Promise.resolve(null);

  function emitSessionState(socket, session) {
    if (!socket || !session) return;
    socket.emit('sessionState', {
      ...session.describe(),
      isAuthenticated: session.isAuthenticated,
      capabilities: session.capabilities,
      economy: session.snapshot(),
      achievements: Array.isArray(session.achievements) ? session.achievements.slice() : []
    });
  }

  // Deneyim puanı: seviye atlanırsa istemciye levelUp + oturum güncellemesi.
  async function grantXp(socketId, reasonKey, amountOverride) {
    const session = socketOf(socketId);
    if (!session || typeof session.addXp !== 'function') return;
    const progression = GameData.progressionDefs() || {};
    const table = progression.xp || {};
    const amount = Number.isFinite(Number(amountOverride)) && Number(amountOverride) > 0
      ? Number(amountOverride)
      : Number(table[reasonKey]);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const perLevel = Number(progression.xpPerLevel) > 0 ? Number(progression.xpPerLevel) : 100;
    try {
      const result = await session.addXp(amount, reasonKey, perLevel);
      const sock = socketById(socketId);
      if (!sock || !result || !result.ok) return;
      emitSessionState(sock, session);
      if (result.leveledUp) {
        // Her yeni seviye kalıcı can ve enerji tavanı kazandırır (economy.json (progression)).
        const per = progression.perLevel || {};
        const player = players.get(socketId);
        if (player) {
          const previousApplied = Math.max(1, Number(player.levelApplied) || 1);
          const newLevel = Math.max(previousApplied, Number(result.levels || result.level) || previousApplied);
          const gained = newLevel - previousApplied;
          player.levelApplied = newLevel;
          if (gained > 0) {
            const hpBonus = Math.max(0, Number(per.maxHealth) || 0) * gained;
            const enBonus = Math.max(0, Number(per.maxEnergy) || 0) * gained;
            if (hpBonus > 0) {
              const oldMax = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
              player.maxHealth = oldMax + hpBonus;
              const health = Number.isFinite(Number(player.health))
                ? Math.min(player.maxHealth, Number(player.health) + hpBonus)
                : player.maxHealth;
              players.setHealth(socketId, health, player.maxHealth);
              if (io && typeof io.emit === 'function') {
                io.emit('playerHealthUpdate', {
                  id: socketId,
                  health: player.health,
                  maxHealth: player.maxHealth
                });
              }
            }
            if (enBonus > 0) {
              const oldMaxEnergy = Number(player.maxEnergy) > 0 ? Number(player.maxEnergy) : 100;
              player.maxEnergy = oldMaxEnergy + enBonus;
              player.energy = Math.min(player.maxEnergy, (Number(player.energy) || oldMaxEnergy) + enBonus);
            }
            persistPlayerStateNow(socketId, player);
          }
        }
        const leveledPlayer = players.get(socketId);
        sock.emit('levelUp', {
          level: result.levels || result.level,
          xp: result.xp,
          reason: reasonKey,
          economy: session.snapshot(),
          maxHealth: leveledPlayer ? leveledPlayer.maxHealth : undefined,
          maxEnergy: leveledPlayer ? leveledPlayer.maxEnergy : undefined
        });
      }
    } catch (error) {
      console.warn('[xp] deneyim eklenemedi:', error.message);
    }
  }

  function socketOf(socketId) {
    return sessionOf.get(socketId) || null;
  }

  function socketById(socketId) {
    if (!io || !io.sockets || !io.sockets.sockets) return null;
    return io.sockets.sockets.get(socketId) || null;
  }

  // Elde tutulan aletin kırılıp kırılmadığını oyuncu kaydına yansıtır.
  function refreshHeldToolState(socketId, player) {
    if (!player || !player.heldItem) {
      if (player) player.heldBroken = false;
      return false;
    }
    const def = GameData.def(player.heldItem);
    const dur = def && def.durability;
    if (!dur || !(Number(dur.max) > 0)) {
      player.heldBroken = false;
      return false;
    }
    const usable = store.hasUsableTool(socketId, player.heldItem);
    player.heldBroken = !usable;
    return usable;
  }

  // Altın ödülü (ör. düşman öldürme): oturuma ekle, HUD'u güncelle, bildir.
  async function grantGold(socketId, amount, reason) {
    const session = sessionOf.get(socketId);
    const gold = Math.max(0, Math.floor(Number(amount) || 0));
    if (!session || gold <= 0 || typeof session.addGold !== 'function') return;
    try {
      await session.addGold(gold, reason || 'reward');
    } catch (error) {
      console.warn('[gold] altın eklenemedi:', error.message);
      return;
    }
    const sock = socketById(socketId);
    if (!sock) return;
    emitSessionState(sock, session);
    sock.emit('goldGained', { amount: gold, reason: reason || 'reward', economy: session.snapshot() });
  }

  // Başarım açıldığında: altına ekle, kalıcı kaydet, istemciye bildir.
  async function grantAchievement(socketId, def) {
    const session = sessionOf.get(socketId);
    if (!session) return;
    const unlocked = Array.isArray(session.achievements) ? session.achievements.slice() : [];
    if (!unlocked.includes(def.id)) {
      unlocked.push(def.id);
      if (typeof session.syncAchievements === 'function') {
        await session.syncAchievements(unlocked);
      } else {
        session.achievements = unlocked;
      }
    }
    if (typeof session.addGold === 'function') {
      try { await session.addGold(Number(def.gold) || 0, 'achievement:' + def.id); }
      catch (error) { console.warn('[achievement] altın eklenemedi:', error.message); }
    }
    const sock = socketById(socketId);
    if (sock) {
      emitSessionState(sock, session);
      sock.emit('achievementUnlocked', {
        id: def.id,
        name: def.name,
        desc: def.desc,
        gold: Number(def.gold) || 0,
        economy: session.snapshot()
      });
    }
    void grantXp(socketId, 'achievement');
  }
  achievements.onUnlock = (socketId, def) => {
    void grantAchievement(socketId, def);
  };

  // Oyuncu ölümü: envanterin yarısını yere düşür, başarım ilerlemesini sıfırla.
  function handlePlayerDeath(socketId, player, killerId, cause) {
    if (!socketId || deadPlayers.has(socketId)) return;
    deadPlayers.add(socketId);
    cancelTradeForExternal(socketId, 'death');
    achievements.recordDeath(socketId, clock);
    const killer = killerId && killerId !== socketId ? players.get(killerId) : null;
    const deathCause = killerId && killerId !== socketId
      ? { kind: 'player', name: (killer && killer.name) || null }
      : (cause && typeof cause === 'object' && cause.kind ? cause : { kind: 'unknown' });
    const deathSock = io && io.sockets && io.sockets.sockets && io.sockets.sockets.get
      ? io.sockets.sockets.get(socketId)
      : null;
    if (deathSock) deathSock.emit('playerDied', { cause: deathCause });
    const px = player ? Number(player.x) || 0 : 0;
    const py = player ? Number(player.y) || 0 : 0;
    // Taşıma kipindeki eşya da ölümden nasibini alsın: önce envantere geri
    // konur, ardından diğer yığınlarla birlikte yarısı düşürülür.
    if (store.cancelCursor) store.cancelCursor(socketId);
    const result = store.dropOnDeath ? store.dropOnDeath(socketId, px, py) : null;
    if (result) {
      if (result.drops.length) broadcastDrops(result.drops);
      const sock = io && io.sockets && io.sockets.sockets && io.sockets.sockets.get
        ? io.sockets.sockets.get(socketId)
        : null;
      if (sock) sock.emit('inventoryState', result.snapshot);
      void persistInventory(socketId, result.snapshot);
      void persistWorldNow();
    }
    if (killerId && killerId !== socketId) {
      achievements.recordPlayerKill(killerId);
      void grantXp(killerId, 'killPlayer');
    }
  }

  function handlePlayerRespawned(socketId) {
    if (!deadPlayers.has(socketId)) return false;
    deadPlayers.delete(socketId);
    achievements.recordRespawn(socketId, clock);
    return true;
  }

  // Yere konmuş yeniden doğuş çapaları (çadır): ölüm noktasına en yakın
  // çadırın çevresinde güvenli bir-doğuş noktası tercih edilir.
  function respawnAnchors() {
    if (!Array.isArray(world.placed)) return [];
    return world.placed.filter((placed) => {
      if (!placed) return false;
      const def = GameData.def(placed.itemId);
      return Boolean(def && def.placeable && def.placeable.respawnAnchor);
    });
  }

  // Rastgele doğuş noktası: çadır varsa onun yanında; yoksa [-100, 100]
  // aralığında, su ve nesne collider'larından kaçınır (mümkün olduğunca).
  function respawnPoint(player) {
    const collision = world && world.enemySystem && world.enemySystem.worldCollision;
    const isBlocked = collision && typeof collision.isBlockedAt === 'function'
      ? (x, y) => collision.isBlockedAt(x, y)
      : null;
    return pickRespawnPoint({
      isBlocked,
      anchors: respawnAnchors(),
      from: player ? { x: player.x, y: player.y } : null
    });
  }

  // Ölümden dönüş: rastgele doğuş noktasına ışınla, doğuş animasyonunu (#10)
  // ve ışınlama olayını herkese yayınla. Hem istemci can isteği hem de
  // yönetici /hp, /heal komutları bu tek akışı kullanır.
  function respawnPlayerAtRandom(socketId) {
    const dyingPlayer = players.get(socketId);
    if (!handlePlayerRespawned(socketId)) return null;
    const point = respawnPoint(dyingPlayer);
    const respawned = players.teleport(socketId, point.x, point.y);
    if (!respawned) return null;
    respawned.anim = 5;
    respawned.hold = null;
    respawned.respawnGraceUntil = Date.now() + 700;
    if (io && typeof io.emit === 'function') {
      io.emit('playerTeleport', {
        id: socketId,
        x: point.x,
        y: point.y,
        respawn: true
      });
      io.emit('playerMoved', respawned);
    }
    persistPlayerStateNow(socketId, respawned);
    return respawned;
  }

  // Envanter anahtarı artık IP değil, oturumun storageKey'i: aynı ağdaki iki
  // misafir birbirinin eşyalarını görmez, giriş yapan oyuncu ise nereden
  // bağlanırsa bağlansın kendi envanterini bulur.
  function storageKeyOf(socket) {
    const session = sessionOf.get(socket.id);
    return session ? session.storageKey : null;
  }

  // --- Kalıcılık köprüsü ---------------------------------------------------
  // Oyun döngüsü bellekteki InventoryStore ile çalışır (hızlı, sunucu yetkili).
  // Kayıtlı oyuncu için aynı eşya veritabanına da yazılır. Yazma işlemleri
  // "ateşle ve unut" (fire-and-forget) DEĞİL, sıralı tutulur: böylece önceki
  // yazma bitmeden yenisi başlamaz ve sayaç kayması olmaz.
  const pendingWrites = new Map(); // socket.id -> Promise zinciri

  function queueWrite(socket, task) {
    const previous = pendingWrites.get(socket.id) || Promise.resolve();
    const next = previous
      .then(task)
      .catch((error) => console.warn('[auth] envanter yazılamadı:', error.message));
    pendingWrites.set(socket.id, next);
    next.finally(() => {
      if (pendingWrites.get(socket.id) === next) pendingWrites.delete(socket.id);
    });
    return next;
  }

  // Envanterin tamamini veritabanina esitler. Her envanter degisiminden
  // sonra cagrilir; boylece toplama/birakma/uretim/give ayni kaynakla tutarli
  // kalir ve artimli yazmalarda olusan cift sayim olmaz. Misafirler harictir.
  function inventoryItemsFromSnapshot(snapshot) {
    const items = [];
    const pushItem = (itemId, rawCount, durability) => {
      if (!itemId) return;
      const count = Math.max(0, Math.floor(Number(rawCount) || 0));
      if (count <= 0) return;
      const entry = {
        itemId,
        itemType: GameData.typeOfItem(itemId),
        count
      };
      if (durability !== undefined && durability !== null) {
        entry.durability = Math.max(0, Number(durability) || 0);
      }
      items.push(entry);
    };
    for (const slot of (snapshot && snapshot.slots) || []) {
      if (!slot) continue;
      pushItem(slot.itemId, slot.count, slot.durability);
    }
    // Taşıma kipindeki imleç de oyuncunun malıdır; araya giren bir kayıt
    // işlemi eşyayı veritabanından düşürmesin.
    if (snapshot && snapshot.cursor) pushItem(snapshot.cursor.itemId, snapshot.cursor.count, snapshot.cursor.durability);
    return items;
  }

  async function persistInventory(socketId, snapshot) {
    const session = sessionOf.get(socketId);
    if (!session || session.isGuest || typeof session.syncInventory !== 'function') return;
    const state = snapshot || store.snapshot(session.storageKey);
    const items = inventoryItemsFromSnapshot(state);
    await queueWrite({ id: socketId }, () => session.syncInventory(items));
  }

  // /give komutu da tam envanter anlik goruntusunu kaydeder.
  async function persistGrant(socketId, itemId, count, snapshot) {
    await persistInventory(socketId, snapshot);
  }

  // Konum/can kaliciligi: yalnizca kayitli hesaplar icin (misafirler haric).
  const lastStateSave = new Map();
  function persistPlayerStateNow(socketId, playerOverride) {
    const session = sessionOf.get(socketId);
    if (!session || session.isGuest || typeof session.savePlayerState !== 'function') return;
    const player = playerOverride || players.get(socketId);
    if (!player) return;
    const state = {
      x: Number(player.x) || 0,
      y: Number(player.y) || 0,
      health: Number.isFinite(Number(player.health)) ? Number(player.health) : 100,
      maxHealth: Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100,
      char: Number(player.char) || 1
    };
    void Promise.resolve(session.savePlayerState(state)).catch((error) =>
      console.warn('[auth] oyuncu durumu yazilamadi:', error.message)
    );
  }

  function maybePersistPlayerState(socketId) {
    const now = Date.now();
    if (now - (lastStateSave.get(socketId) || 0) < 2000) return;
    lastStateSave.set(socketId, now);
    persistPlayerStateNow(socketId);
  }

  // Dusman hasari oyuncunun canini degistirir; kayitli hesapta hemen kaydet.
  if (world && world.enemySystem) {
    world.enemySystem.onPlayerHealthChanged = (player) => {
      if (player && player.id) persistPlayerStateNow(player.id, player);
    };
    world.enemySystem.onPlayerDied = (player, sourceEnemy, cause) => {
      if (!player || !player.id) return;
      persistPlayerStateNow(player.id, player);
      const deathCause = cause || (sourceEnemy
        ? { kind: 'enemy', name: sourceEnemy.name || null }
        : null);
      handlePlayerDeath(player.id, player, null, deathCause);
    };
    world.enemySystem.onEnemyKilled = (enemy, byId, meta) => {
      if (!enemy || !byId) return;
      achievements.recordKillEnemy(byId, {
        name: enemy.name,
        groupId: enemy.groupId,
        groupSize: enemy.groupSize,
        weaponId: meta && meta.weaponId ? meta.weaponId : null
      }, clock);
      void grantXp(byId, 'killEnemy');
      // Düşman ganimeti: tanımdaki "loot" listesi yere serilir ve herkese yayınlanır.
      const enemyDef = GameData.enemyDef(enemy.name);
      if (enemyDef && Number(enemyDef.gold) > 0) {
        void grantGold(byId, Number(enemyDef.gold), 'enemy:' + enemy.name);
      }
      const loot = enemyDef && Array.isArray(enemyDef.loot) ? enemyDef.loot : [];
      if (loot.length && typeof store.dropLoot === 'function') {
        const drops = store.dropLoot(Number(enemy.x) || 0, Number(enemy.y) || 0, loot);
        if (drops.length) {
          broadcastDrops(drops);
          void persistWorldNow();
        }
      }
    };
    // Okla vurulan hayvanda avcıya ilk av ipucu için animalHit olayı gönder.
    world.enemySystem.onAnimalArrowHit = (shooterId, hitResult) => {
      if (!shooterId || !hitResult) return;
      const sock = socketById(shooterId);
      if (sock) sock.emit('animalHit', hitResult);
    };
    // Okla vurulan başka oyuncu (PvP): zırh, can güncelleme, ölüm ve başarım.
    world.enemySystem.onPlayerArrowHitPlayer = (projectile, target, rawDamage, distance, sweetSpot) => {
      if (!target || !projectile) return;
      let damage = Math.max(1, Number(rawDamage) || 1);
      if (target.armorUntil && Number(target.armorUntil) > Date.now()) {
        const armorMult = Number(target.armorMultiplier);
        if (Number.isFinite(armorMult) && armorMult > 0 && armorMult < 1) {
          damage = Math.max(1, Math.round(damage * armorMult));
        }
      }
      const maxHealth = Number(target.maxHealth) > 0 ? Number(target.maxHealth) : 100;
      target.health = Math.max(0, (Number(target.health) || 0) - damage);
      target.maxHealth = maxHealth;
      const cause = { kind: 'player', name: projectile.ownerName || null };
      if (io && typeof io.emit === 'function') {
        io.emit('playerHealthUpdate', {
          id: target.id,
          health: target.health,
          maxHealth,
          cause: target.health <= 0 ? cause : undefined
        });
        io.emit('arrowHit', {
          x: Math.round(Number(target.x) || 0),
          y: Math.round(Number(target.y) || 0),
          damage,
          distance: Math.round(distance),
          sweetSpot: Boolean(sweetSpot),
          kind: 'player',
          targetId: target.id,
          shooterId: projectile.ownerId
        });
      }
      persistPlayerStateNow(target.id, target);
      if (target.health <= 0) {
        handlePlayerDeath(target.id, target, projectile.ownerId, cause);
      }
    };
  }

  // Vahşi hayat: avlanan hayvanın ganimeti yere serilir, XP ve başarım
  // ilerlemesi verilir; saldırgan hayvanların hasarı düşman hasarıyla aynı hattan akar.
  if (world && world.animalSystem) {
    world.animalSystem.onKill = (animal, byId) => {
      if (!animal || !byId) return;
      const def = GameData.animalDef(animal.name) || {};
      achievements.recordKillAnimal(byId, { name: animal.name }, clock);
      void grantXp(byId, 'killAnimal', Number(def.xp) || 0);
      const loot = Array.isArray(def.loot) ? def.loot : [];
      if (loot.length && typeof store.dropLoot === 'function') {
        const drops = store.dropLoot(Number(animal.x) || 0, Number(animal.y) || 0, loot);
        if (drops.length) {
          broadcastDrops(drops);
          void persistWorldNow();
        }
      }
    };
    world.animalSystem.onAttackPlayer = (player, damage, now, animal) => {
      if (!world.enemySystem || !player) return;
      // Zırh iksiri ve ölüm kontrolü dahil: hasar hattı düşmanlarla birebir aynı.
      const cause = animal ? { kind: 'animal', name: animal.name || null } : null;
      world.enemySystem.damagePlayer(io, player, damage, null, now, cause);
    };
  }

  // Oyuncuya oyuncu saldirisi (PvP): mesafe/bekleme/enerji sunucuda dogrulanir.
  function handlePlayerAttackPlayer(socketId, targetId) {
    if (!targetId || targetId === socketId) return false;
    const attacker = players.get(socketId);
    const target = players.get(targetId);
    if (!attacker || !target) return false;
    if ((attacker.health !== undefined && attacker.health <= 0)) return false;
    if ((target.health !== undefined && target.health <= 0)) return false;
    if (target.invincible) return false;

    const combat = GameData.combatDefs() || {};
    const attack = (combat.player && combat.player.attack) || {};
    const energyCfg = (combat.player && combat.player.energy) || {};
    const heldDef = attacker.heldItem ? GameData.def(attacker.heldItem) : null;
    refreshHeldToolState(socketId, attacker);
    const usableWeapon = heldDef && !attacker.heldBroken ? heldDef : null;
    const profile = Rules.meleeAttackProfile(attack, usableWeapon, energyCfg);
    const range = profile.range;
    const cooldown = profile.cooldownMs;
    let damage = profile.damage;
    const energyCost = profile.energyCost;
    const now = Date.now();
    damage = Rules.applyDamageBoost(damage, attacker, now);
    if (now - (Number(attacker.lastAttackAt) || 0) < cooldown) return false;
    const dist = Math.hypot(target.x - attacker.x, target.y - attacker.y);
    if (dist > range) return false;

    const maxEnergy = Number(attacker.maxEnergy) > 0
      ? Number(attacker.maxEnergy)
      : (Number(energyCfg.max) > 0 ? Number(energyCfg.max) : 100);
    if (!Number.isFinite(Number(attacker.energy))) attacker.energy = maxEnergy;
    if (attacker.energy < energyCost) return false;
    attacker.energy = Math.max(0, attacker.energy - energyCost);
    attacker.lastEnergyUseAt = now;
    attacker.lastAttackAt = now;

    if (target.armorUntil && Number(target.armorUntil) > Date.now()) {
      const armorMult = Number(target.armorMultiplier);
      if (Number.isFinite(armorMult) && armorMult > 0 && armorMult < 1) {
        damage = damage * armorMult;
      }
    }
    const maxHealth = Number(target.maxHealth) > 0 ? Number(target.maxHealth) : 100;
    target.health = Math.max(0, (Number(target.health) || 0) - damage);
    target.maxHealth = maxHealth;
    if (io && typeof io.emit === 'function') {
      io.emit('playerHealthUpdate', {
        id: targetId,
        health: target.health,
        maxHealth,
        cause: target.health <= 0
          ? { kind: 'player', name: attacker.name || null }
          : undefined
      });
    }
    persistPlayerStateNow(targetId, target);
    if (heldDef && heldDef.weapon && heldDef.durability && store.hasUsableTool(socketId, attacker.heldItem)) {
      const worn = store.wearTool(socketId, attacker.heldItem, 1);
      if (worn && worn.snapshot) {
        const sock = socketById(socketId);
        if (sock) sock.emit('inventoryState', worn.snapshot);
        void persistInventory(socketId, worn.snapshot);
        refreshHeldToolState(socketId, attacker);
      }
    }
    if (target.health <= 0) {
      handlePlayerDeath(targetId, target, socketId, { kind: 'player', name: attacker.name || null });
    }
    return true;
  }

  // Komut yan etkisi can/isinlama degistirdiyse kalici durumu da tazele.
  function persistCommandBroadcast(result) {
    if (!result || !result.broadcast) return;
    const { event, data } = result.broadcast;
    if (!data || !data.id) return;
    if (event === 'playerHealthUpdate' || event === 'playerTeleport') {
      persistPlayerStateNow(data.id, players.get(data.id));
    }
    if (event === 'playerHealthUpdate' && Number(data.health) <= 0) {
      handlePlayerDeath(data.id, players.get(data.id), null);
    } else if (event === 'playerHealthUpdate' && Number(data.health) > 0) {
      respawnPlayerAtRandom(data.id);
    }
  }

  // Yonetici (op) durumu istemciye bildirilir: Shift ile zaman hizlandirma
  // gibi istemci tarafindaki yetkili eylemler yalnizca op icin calisir.
  function emitAdminState(socket, player) {
    if (!socket || !player) return;
    socket.emit('adminState', { isAdmin: isAdminPlayer(socket.id, player) });
  }

  function broadcastAdminStates() {
    if (!io || !io.sockets || !io.sockets.sockets) return;
    for (const socket of io.sockets.sockets.values()) {
      const player = players.get(socket.id);
      if (player) emitAdminState(socket, player);
    }
  }

  io.on('connection', (socket) => {
    players.create(socket.id);
    socket.emit('currentPlayers', players.all());
    // Kalıcı dünya önce yüklenir; yeni bağlanan oyuncu kayıtlı durumu görsün.
    void worldLoadPromise.then(() => {
      if (!socket.connected) return;
      socket.emit('worldState', world.snapshot());
    });
    socket.emit('timeState', clock.state());
    // Debug durumu yeni katilana da gonderilir (hitbox/grid/ray/ai).
    socket.emit('debugState', {
      hitbox: Boolean(debugState.hitbox),
      grid: Boolean(debugState.grid),
      ray: Boolean(debugState.ray),
      ai: Boolean(debugState.ai)
    });
    socket.broadcast.emit('playerJoined', players.get(socket.id));

    // Aynı sokete art arda gelen hello istekleri tek seferde çözülür;
    // ikinci istek ilk çözümleme tamamlanmadan oturum/envanteri ikinci kez
    // yüklemez (yarış durumu koruması).
    let helloInFlight = null;
    socket.on('hello', (data) => {
      if (helloInFlight) return helloInFlight;
      helloInFlight = Promise.resolve().then(() => {

      let player = players.setName(socket.id, data) || players.get(socket.id);
      players.setChar(socket.id, data && data.char);

      // Oturum bir bağlantıda BİR KEZ çözülür. Aynı soket tekrar hello
      // gönderirse (istemci yeniden adlandırma, yeniden bağlanma denemesi)
      // mevcut oturum korunur; aksi halde misafir oyuncu envanterini ve
      // ilerlemesini her hello'da kaybederdi.
      if (sessionOf.has(socket.id)) {
        socket.broadcast.emit('playerNameSet', { id: socket.id, name: player.name, char: player.char });
        emitAdminState(socket, player);
        const existing = sessionOf.get(socket.id);
        const existingPlayer = players.get(socket.id);
        if (existingPlayer && typeof existing.snapshot === 'function') {
          existingPlayer.levelApplied = Math.max(1, Number(existing.snapshot().level) || 1);
        }
        achievements.register(socket.id, clock, existing.achievements || []);
        socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
        emitSessionState(socket, existing);
        return Promise.resolve();
      }

      // Oturum burada çözülür: jeton varsa kayıtlı hesap, yoksa misafir.
      // İstemci oyuna girerken jetonu bu olayla birlikte gönderir.
      const resolved = sessions.forConnection({
        token: data && data.sessionToken,
        displayName: player.name,
        onError: (provider, error) => console.warn(`[auth] ${provider} oturumu çözülemedi:`, error.message)
      });
      return resolved.then((session) => {
        sessionOf.set(socket.id, session);
        // Kayıtlı hesapta görünen ad hesabın kullanıcı adıdır; isim taklidi
        // (ör. başka bir yöneticinin adıyla girmek) engellenir.
        if (!session.isGuest && session.displayName && player.name !== session.displayName) {
          const renamed = players.setName(socket.id, { name: session.displayName });
          if (renamed) player = renamed;
        }
        // Seçilmemiş isimle giren misafire benzersiz Oyuncu#### verilir.
        if (session.isGuest && guestNames.isUnnamed(player && player.name)) {
          const assigned = guestNames.allocate(
            socket.id,
            activePlayerNames().filter((name) => name !== (player && player.name))
          );
          if (assigned) {
            const renamed = players.setName(socket.id, { name: assigned });
            if (renamed) player = renamed;
            session.displayName = assigned;
          }
        }
        // Üretimde misafir oyuncu yönetici listesindeki bir adı alamaz.
        if (session.isGuest && process.env.MAPEX_ALLOW_TEST_HOOKS !== '1'
          && adminStore.isAdmin(player && player.name)) {
          const assigned = guestNames.allocate(socket.id, activePlayerNames());
          if (assigned && players.setName(socket.id, { name: assigned })) {
            player = players.get(socket.id);
            session.displayName = assigned;
          }
        }
        const storageKey = storageKeyOf(socket);
        const joinedPlayer = players.get(socket.id);
        if (joinedPlayer && typeof session.snapshot === 'function') {
          joinedPlayer.levelApplied = Math.max(1, Number(session.snapshot().level) || 1);
        }
        store.stats.assign(socket.id, storageKey);
        achievements.register(socket.id, clock, session.achievements || []);
        // Kayitli oyuncunun envanteri ve son konum/cani geri yuklenir.
        // Misafirler bu kaliciliktan muaftir.
        if (!session.isGuest) {
          store.loadItems(storageKey, session.snapshot().items || []);
          const saved = session.playerState;
          if (saved) {
            if (Number.isFinite(Number(saved.char))) players.setChar(socket.id, Number(saved.char));
            if (Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
              players.teleport(socket.id, Number(saved.x), Number(saved.y));
              socket.emit('playerTeleport', { id: socket.id, x: players.get(socket.id).x, y: players.get(socket.id).y });
              socket.broadcast.emit('playerMoved', players.get(socket.id));
            }
            if (Number.isFinite(Number(saved.health))) {
              players.setHealth(socket.id, Number(saved.health), Number(saved.maxHealth));
              socket.emit('playerHealthUpdate', {
                id: socket.id,
                health: players.get(socket.id).health,
                maxHealth: players.get(socket.id).maxHealth
              });
            }
          }
        }
        socket.broadcast.emit('playerNameSet', { id: socket.id, name: player.name, char: player.char });
        emitAdminState(socket, players.get(socket.id) || player);
        socket.emit('inventoryState', store.snapshot(storageKey));
        // İstemci HUD'u bu olaydan gold/gems/level okur (oyun kodu tip ayrımı yapmaz).
        emitSessionState(socket, session);
        // İlk giriş eğitim bildirimleri: kayıtlı hesaplarda kalıcı bayrak,
        // misafirlerde sunucu ömrü boyunca isimle takip edilir. Böylece
        // ölüm/doğuş veya sayfa yenileme sonrası tekrar gösterilmez.
        let firstJoin;
        if (!session.isGuest && typeof session.tutorialSeen === 'boolean') {
          firstJoin = !session.tutorialSeen;
          if (firstJoin && typeof session.markTutorialSeen === 'function') {
            Promise.resolve(session.markTutorialSeen()).catch((error) =>
              console.warn('[auth] eğitim durumu yazılamadı:', error.message));
          }
        } else {
          const guestKey = 'guest-name:' + String(player.name || '').toLocaleLowerCase('tr-TR');
          firstJoin = !knownKeys.has(guestKey);
          knownKeys.add(guestKey);
        }
        socket.emit('welcome', { firstJoin });
      });
      }).finally(() => { helloInFlight = null; });
      return helloInFlight;
    });

    socket.on('setName', (data) => {
      let payload = data;
      if (guestNames.nameOf(socket.id)) {
        const requested = typeof data === 'string' ? data : (data && data.name);
        if (guestNames.isUnnamed(requested)) {
          payload = { ...(data && typeof data === 'object' ? data : {}), name: guestNames.nameOf(socket.id) };
        } else {
          guestNames.release(socket.id);
        }
      }
      const previous = players.get(socket.id);
      let player = players.setName(socket.id, payload);
      if (!player) return;
      players.setChar(socket.id, payload && payload.char);
      const session = sessionOf.get(socket.id);
      // Misafir oyuncu ismini değiştirerek yönetici adına bürünemez.
      if (session && session.isGuest && process.env.MAPEX_ALLOW_TEST_HOOKS !== '1'
        && adminStore.isAdmin(player.name) && previous && previous.name) {
        player = players.setName(socket.id, { name: previous.name }) || player;
      }
      if (session && session.isGuest) session.displayName = player.name;
      socket.broadcast.emit('playerNameSet', { id: socket.id, name: player.name, char: player.char });
      emitAdminState(socket, player);
    });

    socket.on('playerMove', (data) => {
      if (!data) return;
      const existing = players.get(socket.id);
      let payload = data;
      // Doğuş ışınlamasından hemen sonra istemciden gelen eski (ölüm
      // noktasındaki) hareket paketi sunucudaki rastgele doğuş noktasını
      // ezmesin; animasyon bilgisi korunur, konum doğuş noktasında kalır.
      if (existing && existing.respawnGraceUntil && existing.respawnGraceUntil > Date.now()) {
        // İlk paket doğuştan hemen önce gönderilmiş eski konumu taşır; doğuş
        // noktası korunur. Sonraki paketler istemcinin güncel konumudur.
        existing.respawnGraceUntil = 0;
        payload = { ...data, x: existing.x, y: existing.y };
      }
      // Elde tutulan eşya yalnızca envanterde gerçekten bulunan bir eşya
      // olabilir; sahte silah beyanı engellenir.
      if (payload && payload.heldItem !== undefined) {
        const requested = payload.heldItem ? String(payload.heldItem).slice(0, 64) : null;
        let allowed = null;
        if (requested && GameData.isDefinedItem(requested)) {
          const trackerId = store.stats.idOf(socket.id);
          const inv = trackerId ? store.of(trackerId) : null;
          const owns = !inv || inv.slots.some((slot) => slot && slot.itemId === requested && slot.count > 0);
          if (owns) allowed = requested;
        }
        payload = { ...payload, heldItem: allowed };
      }
      // Üretimde hareket sunucu tarafından sınırlanır: ışınlanma hilesi
      // (tek pakette haritanın öbür ucuna atlama) ve su/engel içine geçiş
      // engellenir. Test kancası açıkken e2e testleri serbestçe ışınlanabilir.
      let correction = null;
      if (process.env.MAPEX_ALLOW_TEST_HOOKS !== '1' && payload && existing) {
        const nx = Number(payload.x);
        const ny = Number(payload.y);
        if (!Number.isFinite(nx) || !Number.isFinite(ny)
          || Math.abs(nx) > 1e7 || Math.abs(ny) > 1e7) return;
        const now = Date.now();
        const elapsed = Math.max(0, Math.min(1.5, (now - (existing.lastMoveAt || now)) / 1000));
        const cap = 600;
        const current = Number.isFinite(existing.moveBudget) ? existing.moveBudget : cap;
        let budget = Math.max(0, Math.min(cap, current + elapsed * 420));
        const dx = nx - existing.x;
        const dy = ny - existing.y;
        const dist = Math.hypot(dx, dy);
        let tx = nx;
        let ty = ny;
        if (dist > budget && dist > 1e-6) {
          const ratio = budget / dist;
          tx = existing.x + dx * ratio;
          ty = existing.y + dy * ratio;
        }
        budget = Math.max(0, budget - Math.min(dist, budget));
        const collision = world && world.enemySystem && world.enemySystem.worldCollision;
        if (collision && typeof collision.resolveEntity === 'function') {
          const temp = { x: tx, y: ty };
          collision.resolveEntity(temp, existing.x, existing.y);
          tx = temp.x;
          ty = temp.y;
        }
        existing.moveBudget = budget;
        if (Math.hypot(tx - nx, ty - ny) > 6) correction = { x: tx, y: ty };
        payload = { ...payload, x: tx, y: ty };
      }
      const player = players.move(socket.id, payload);
      if (player) {
        refreshHeldToolState(socket.id, player);
        socket.broadcast.emit('playerMoved', player);
        achievements.recordPosition(socket.id, player.x, player.y);
        maybePersistPlayerState(socket.id);
        if (correction) {
          socket.emit('playerTeleport', { id: socket.id, x: player.x, y: player.y });
        }
      }
    });

    // İstemcinin görünür alan ölçüsü: düşmanlar viewport DIŞINDA doğsun diye.
    socket.on('viewport', (data) => {
      players.setViewport(socket.id, data);
    });

    // Vuruş sonrası elde tutulan silahın dayanıklılığını düşür (düşman ve av
    // aynı kuralı kullanır; körelen silah vuramaz hâle gelir).
    function wearHeldTool(socketId) {
      const player = players.get(socketId);
      if (!player || !player.heldItem) return;
      const def = GameData.def(player.heldItem);
      if (!def || !def.weapon || !def.durability) return;
      if (!store.hasUsableTool(socketId, player.heldItem)) return;
      const worn = store.wearTool(socketId, player.heldItem, 1);
      if (!worn || !worn.snapshot) return;
      socket.emit('inventoryState', worn.snapshot);
      void persistInventory(socketId, worn.snapshot);
      refreshHeldToolState(socketId, player);
    }

    // Oyuncunun düşmana vurma isteği: mesafe/bekleme sunucuda doğrulanır.
    socket.on('playerAttack', (data) => {
      const player = players.get(socket.id);
      if (player) refreshHeldToolState(socket.id, player);
      const hit = world.playerAttack(io, players, socket.id, data);
      if (!hit) return;
      wearHeldTool(socket.id);
    });

    // Av vuruşu: hayvana giden hasar ve mesafe sunucuda doğrulanır;
    // ganimet/XP/başarım AnimalSystem.onKill kancasında verilir.
    socket.on('animalAttack', (data) => {
      const player = players.get(socket.id);
      if (player) refreshHeldToolState(socket.id, player);
      const hit = world.playerAttackAnimal(players, socket.id, data);
      if (!hit) return;
      socket.emit('animalHit', hit);
      wearHeldTool(socket.id);
    });

    // Oyuncuya yumruk (PvP): hedef ölürse envanteri yarısı yere düşer.
    socket.on('playerAttackPlayer', (data) => {
      handlePlayerAttackPlayer(socket.id, data && (data.targetId || data.id));
    });

    // Okçuluk: yayla gerilip bırakılan ok sunucuda doğrulanır (yay dayanıklılığı,
    // ok mühimmatı, enerji ve bekleme süresi).
    socket.on('playerShootArrow', (data) => {
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      if (player.health !== undefined && player.health <= 0) return;
      const heldId = player.heldItem;
      const heldDef = heldId ? GameData.def(heldId) : null;
      if (!ArcheryRules.isRangedWeapon(heldDef)) return;
      refreshHeldToolState(socket.id, player);
      if (heldDef.durability && !store.hasUsableTool(socket.id, heldId)) {
        socket.emit('bowError', { code: 'broken' });
        return;
      }
      const ammoItem = (heldDef.weapon && heldDef.weapon.ammoItem) || 'arrow';
      const ammoDef = GameData.def(ammoItem);
      const trackerId = store.stats.idOf(socket.id);
      const inv = trackerId ? store.of(trackerId) : null;
      const hasAmmo = Boolean(inv && inv.slots.some((slot) => slot && slot.itemId === ammoItem && slot.count > 0));
      if (!hasAmmo) {
        socket.emit('bowError', { code: 'no_arrows', ammoItem });
        return;
      }
      const projectile = world.shootArrow(players, socket.id, heldDef, ammoDef, data || {});
      if (!projectile) return;
      const removed = store.removeItem(socket.id, ammoItem, 1);
      if (heldDef.durability) {
        store.wearTool(socket.id, heldId, 1);
        refreshHeldToolState(socket.id, player);
      }
      const snapshot = (removed && removed.snapshot) || store.snapshot(storageKeyOf(socket));
      socket.emit('inventoryState', snapshot);
      void persistInventory(socket.id, snapshot);
      io.emit('arrowShot', {
        id: projectile.id,
        shooterId: socket.id,
        x: projectile.x,
        y: projectile.y,
        angle: Math.atan2(projectile.vy, projectile.vx),
        charge: projectile.charge
      });
      world.enemySystem.emitState(io, Date.now());
    });

    // Can sunucu yetkilidir: istemcinin gönderdiği can/maxHealth değerleri
    // kabul edilmez. Bu olay yalnızca "ölümden dönme" niyetini taşır; can
    // değişimleri düşman/hayvan hasarı, tüketim ve kamp ateşi gibi sunucu
    // kaynaklarından gelir.
    socket.on('playerHealth', (data) => {
      if (!data) return;
      const player = players.get(socket.id);
      if (!player) return;
      const reported = Number(data.health);
      if (!Number.isFinite(reported)) return;
      // Yalnızca test ortamı: kalıcılık testleri sunucu canını doğrudan
      // ayarlayabilsin (üretimde bu yol kapalıdır; can sunucu yetkilidir).
      if (process.env.MAPEX_ALLOW_TEST_HOOKS === '1') {
        players.setHealth(socket.id, reported, data.maxHealth);
        socket.broadcast.emit('playerHealthUpdate', {
          id: socket.id,
          health: player.health,
          maxHealth: player.maxHealth
        });
        if (player.health <= 0) {
          persistPlayerStateNow(socket.id, player);
          handlePlayerDeath(socket.id, player, null, data.cause);
          return;
        }
        if (deadPlayers.has(socket.id)) respawnPlayerAtRandom(socket.id);
        else persistPlayerStateNow(socket.id, player);
        return;
      }
      if (reported > 0 && deadPlayers.has(socket.id)) {
        const max = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
        players.setHealth(socket.id, max, max);
        respawnPlayerAtRandom(socket.id);
      }
    });

    // İstemci ölüm/doğma bildirimi: yerel modla aynı envanter düşürme akışı.
    socket.on('playerDeath', (data) => {
      const player = players.get(socket.id);
      if (!player) return;
      // Üretimde ölüm sunucunun can durumuna bağlıdır; istemci canı dolu
      // oyuncu için ölüm tetikleyemez ve ölüm koordinatı sunucudan gelir.
      if (process.env.MAPEX_ALLOW_TEST_HOOKS !== '1') {
        if (Number(player.health) > 0) return;
        handlePlayerDeath(socket.id, player, null, data && data.cause);
        return;
      }
      if (data && Number.isFinite(Number(data.x))) player.x = Number(data.x);
      if (data && Number.isFinite(Number(data.y))) player.y = Number(data.y);
      handlePlayerDeath(socket.id, player, null, data && data.cause);
    });

    // İstemci yerel olarak kaldırılan nesneyi bildirir (kesme tamamlanmadan
    // veya yerel mod uyumu için). Sunucu dünya durumunu günceller.
    socket.on('objectRemoved', (data) => {
      if (!data || typeof data.kind !== 'string' || typeof data.id !== 'string') return;
      if (!store.stats.idOf(socket.id) || deadPlayers.has(socket.id)) return;
      const def = GameData.def(data.kind);
      if (!def || !def.pickable || !world.isRemovable(data.kind)) return;
      if (data.id.length > 160) return;
      const testHooks = process.env.MAPEX_ALLOW_TEST_HOOKS === '1';
      if (!testHooks) {
        const player = players.get(socket.id);
        if (!player) return;
        const located = locateWorldObject(data.kind, data.id, player);
        if (!located) return;
        const range = Math.max(48, Number(def.pickup && def.pickup.range) || 60) + 64;
        if (Math.hypot(located.x - (Number(player.x) || 0), located.y - (Number(player.y) || 0)) > range) return;
      }
      if (!world.remove(data.kind, data.id)) return;
      pendingPickups.set(socket.id, { itemId: def.id || data.kind, at: Date.now() });
      socket.broadcast.emit('objectRemoved', { kind: data.kind, id: data.id });
      socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
      void persistWorldNow();
    });

    // Kesme tamamlandı: nesne dünyadan düşer, tanımındaki drop eşyası yere
    // serilir ve herkese yayınlanır.
    socket.on('harvest', (data) => {
      if (!data || typeof data.id !== 'string' || typeof data.kind !== 'string') return;
      if (!store.stats.idOf(socket.id)) return;
      const harvester = players.get(socket.id);
      if (!harvester || deadPlayers.has(socket.id)) return;
      const harvestDef = GameData.def(data.kind);
      if (!harvestDef || !harvestDef.harvest || !world.isRemovable(data.kind)) return;
      // Koordinat gelmezse oyuncunun kendi konumu kullanılır; istemcinin
      // uydurduğu uzak koordinat aşağıdaki mesafe kontrolüne takılır.
      const rawX = Number(data.x);
      const rawY = Number(data.y);
      let x = Number.isFinite(rawX) ? rawX : (Number(harvester.x) || 0);
      let y = Number.isFinite(rawY) ? rawY : (Number(harvester.y) || 0);
      // Üretimde (test kancası kapalıyken) nesnenin gerçekten var olması,
      // mesafe ve kesme süresi sunucuda uygulanır; hileli istemci sahte id
      // veya uzak koordinatla anında ağaç kesemez.
      const testHooks = process.env.MAPEX_ALLOW_TEST_HOOKS === '1';
      if (!testHooks) {
        const located = locateWorldObject(data.kind, data.id, harvester);
        if (!located) return;
        const holdTime = Math.max(0, Number(harvestDef.harvest.holdTime) || 0);
        const heldDef = harvester.heldItem ? GameData.def(harvester.heldItem) : null;
        const mult = heldDef && heldDef.tool && heldDef.tool.action === 'chop'
          ? Math.max(1, Number(heldDef.tool.speedMultiplier) || 1) : 1;
        const needed = holdTime > 0 ? (holdTime * 1000) / mult : 0;
        const now = Date.now();
        if (needed > 0 && now - (lastHarvestAt.get(socket.id) || 0) < needed * 0.85) return;
        const range = Math.max(40, Number(harvestDef.harvest.range) || 70);
        const dist = Math.hypot(located.x - (Number(harvester.x) || 0), located.y - (Number(harvester.y) || 0));
        if (dist > range + 40) return;
        lastHarvestAt.set(socket.id, now);
        x = located.x;
        y = located.y;
      }
      const result = store.chop(socket.id, data.kind, data.id, x, y);
      if (!result) return;
      if (harvester.heldItem) {
        const heldDef = GameData.def(harvester.heldItem);
        if (heldDef && heldDef.tool && heldDef.tool.action === 'chop') {
          store.wearTool(socket.id, harvester.heldItem, 1);
          refreshHeldToolState(socket.id, harvester);
        }
      }
      socket.broadcast.emit('objectRemoved', { kind: data.kind, id: data.id });
      if (result.drops.length) broadcastDrops(result.drops);
      if (result.removed) {
        achievements.recordChop(socket.id, data.kind, clock);
        void grantXp(socket.id, data.kind === 'tree' ? 'chopTree' : 'chopLog');
      }
      void persistWorldNow();
      const storageKey = storageKeyOf(socket);
      if (storageKey) {
        const snapshot = store.snapshot(storageKey);
        socket.emit('inventoryState', snapshot);
        void persistInventory(socket.id, snapshot);
      }
    });

    // Toplama: sunucu envanteri tek sahiptir; istemci yalnızca bildirir.
    socket.on('pick', (data) => {
      const itemId = data && data.itemId;
      if (!itemId || !GameData.isKnownItem(itemId)) {
        socket.emit('pickResult', { ok: false, itemId: itemId || null, added: 0 });
        return;
      }
      // Üretimde pick yalnızca biraz önce doğrulanmış dünya nesnesiyle
      // eşleşen eşyayı verir; istemci rastgele eşya talep edemez.
      if (process.env.MAPEX_ALLOW_TEST_HOOKS !== '1') {
        const player = players.get(socket.id);
        const pending = pendingPickups.get(socket.id);
        pendingPickups.delete(socket.id);
        if (!player || deadPlayers.has(socket.id) || !pending || pending.itemId !== itemId
          || Date.now() - pending.at > 3000) {
          socket.emit('pickResult', { ok: false, itemId, added: 0 });
          return;
        }
      }
      const result = store.pick(socket.id, itemId);
      if (result) {
        socket.emit('inventoryState', result.snapshot);
        void persistInventory(socket.id, result.snapshot);
        if (result.added > 0) void grantXp(socket.id, 'pick');
      }
      socket.emit('pickResult', {
        ok: Boolean(result && result.added > 0),
        itemId,
        added: result ? result.added : 0
      });
    });

    socket.on('pickup', (data) => {
      if (!data || typeof data.id !== 'string') {
        socket.emit('pickupResult', { ok: false, id: null, removedIds: [] });
        return;
      }
      const storageKey = storageKeyOf(socket);
      if (!storageKey) return;
      const target = (world.drops || []).find((d) => d && d.id === data.id);
      if (!target) {
        socket.emit('pickupResult', { ok: false, id: data.id, removedIds: [] });
        return;
      }
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const px = Number(player.x) || 0;
      const py = Number(player.y) || 0;
      const tx = Number(target.x) || 0;
      const ty = Number(target.y) || 0;
      // Hedef drop oyuncunun erişim alanında olmalı; aksi halde haritanın
      // öbür ucundaki eşyalar uzaktan toplanabilirdi.
      const targetDist = Math.hypot(tx - px, ty - py);
      const testHooks = process.env.MAPEX_ALLOW_TEST_HOOKS === '1';
      if (!testHooks && targetDist > Rules.PICKUP_RANGE + 24) {
        socket.emit('pickupResult', { ok: false, id: target.id, itemId: target.itemId, count: 0, removedIds: [] });
        return;
      }
      // Aynı türden yakındaki tüm düşenler tek atomik istekte toplanır.
      // İstemcinin bildirdiği ek kimlikler yalnızca aynı tür ve mevcut ise
      // dikkate alınır (sunucu doğrulaması).
      const nearPlayer = (drop) =>
        Math.hypot((Number(drop.x) || 0) - px, (Number(drop.y) || 0) - py) <= Rules.PICKUP_RANGE;
      const nearby = (world.drops || [])
        .filter((drop) => drop && drop.itemId === target.itemId && (
          (drop.id === target.id && (testHooks || targetDist <= Rules.PICKUP_RANGE + 24)) ||
          nearPlayer(drop) ||
          ((testHooks || targetDist <= Rules.PICKUP_RANGE + 24) &&
            Math.hypot((Number(drop.x) || 0) - tx, (Number(drop.y) || 0) - ty) <= Rules.PICKUP_TARGET_RANGE)
        ))
        .map((drop) => drop.id);
      const candidateIds = [...nearby];
      if (Array.isArray(data.ids)) {
        for (const id of data.ids) {
          if (typeof id !== 'string' || candidateIds.includes(id)) continue;
          const drop = (world.drops || []).find((d) => d && d.id === id);
          if (!drop || drop.itemId !== target.itemId) continue;
          const dropDist = Math.hypot((Number(drop.x) || 0) - px, (Number(drop.y) || 0) - py);
          const targetDistDrop = Math.hypot((Number(drop.x) || 0) - tx, (Number(drop.y) || 0) - ty);
          if (!testHooks && dropDist > Rules.PICKUP_RANGE &&
            !(targetDist <= Rules.PICKUP_RANGE + 24 && targetDistDrop <= Rules.PICKUP_TARGET_RANGE)) continue;
          candidateIds.push(id);
        }
      }
      const result = store.takeDrops(socket.id, candidateIds);
      if (!result) return;
      const removedIds = Array.isArray(result.removedIds) ? result.removedIds : [];
      if (!removedIds.length) {
        // Envanter dolu / hiçbiri alınamadı: eşyalar yerinde kalır, kaldırma
        // bildirimi gönderilmez; envanter durumu değişmeden bir kez bildirilir.
        if (result.snapshot) socket.emit('inventoryState', result.snapshot);
        socket.emit('pickupResult', {
          ok: false,
          id: target.id,
          itemId: target.itemId,
          count: 0,
          removedIds: []
        });
        return;
      }
      socket.emit('inventoryState', result.snapshot);
      for (const removedId of removedIds) {
        io.emit('dropRemoved', { id: removedId });
      }
      socket.emit('pickupResult', {
        ok: true,
        id: target.id,
        itemId: result.itemId || target.itemId,
        count: result.count || removedIds.length,
        removedIds
      });
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // Yerdeki eşyalar herkes görsün.
    socket.on('drop', (data) => {
      if (!data) return;
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      let dx = Number(data.x);
      let dy = Number(data.y);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        dx = Number(player.x) || 0;
        dy = Number(player.y) || 0;
      }
      // Üretimde eşya yalnızca oyuncunun yanına bırakılabilir; istemci
      // koordinat uydurup eşyayı haritanın öbür ucuna taşıyamaz.
      if (process.env.MAPEX_ALLOW_TEST_HOOKS !== '1') {
        const px = Number(player.x) || 0;
        const py = Number(player.y) || 0;
        const maxDist = 180;
        if (Math.hypot(dx - px, dy - py) > maxDist) {
          dx = px;
          dy = py;
        }
      }
      const result = store.breakdown(socket.id, data.itemId, data.n, dx, dy);
      if (!result) return;
      socket.emit('inventoryState', result.snapshot);
      broadcastDrops(result.drops);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // Envanteri sırala: sunucu yetkili slot düzeni, sonuç tüm istemciye yayınlanır.
    socket.on('sortInventory', () => {
      if (store.cancelCursor) store.cancelCursor(socket.id);
      const state = store.sortInventory(socket.id);
      if (!state) return;
      socket.emit('inventoryState', state);
      void persistInventory(socket.id, state);
    });

    // --- Sunucu yetkili envanter taşıma (kalıcı sürükleme kipi) -----------
    // İstemci yalnızca "al / bırak / iptal / yere at" niyetini bildirir;
    // slotların ve imlecin (cursor) tek sahibi sunucudur.
    function inventoryUsable() {
      const player = players.get(socket.id);
      return Boolean(player && !deadPlayers.has(socket.id));
    }
    function emitInventoryCursor(state) {
      if (!state) {
        socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
        return;
      }
      socket.emit('inventoryState', state);
      // Slot değişimi hesaba yazılmalı; imleçteki eşya kalıcı envanter
      // görüntüsüne dahil edilmez (iptal/yere bırakma anında düzelir).
      if (!state.cursor) void persistInventory(socket.id, state);
    }
    socket.on('inventoryLift', (data) => {
      if (!inventoryUsable()) return;
      const state = store.lift(socket.id, data && data.index, Boolean(data && data.half));
      emitInventoryCursor(state);
    });
    socket.on('inventoryPlace', (data) => {
      if (!inventoryUsable()) return;
      const state = store.placeCursor(socket.id, data && data.index, Boolean(data && data.one));
      emitInventoryCursor(state);
    });
    socket.on('inventoryCancel', () => {
      const state = store.cancelCursor ? store.cancelCursor(socket.id) : null;
      if (!state) return;
      socket.emit('inventoryState', state);
      void persistInventory(socket.id, state);
    });
    socket.on('inventoryDrop', (data) => {
      if (!inventoryUsable()) return;
      const player = players.get(socket.id);
      let x = Number.isFinite(Number(data && data.x)) ? Number(data.x) : (player ? Number(player.x) || 0 : 0);
      let y = Number.isFinite(Number(data && data.y)) ? Number(data.y) : (player ? Number(player.y) || 0 : 0);
      if (process.env.MAPEX_ALLOW_TEST_HOOKS !== '1' && player) {
        const px = Number(player.x) || 0;
        const py = Number(player.y) || 0;
        if (Math.hypot(x - px, y - py) > 180) {
          x = px;
          y = py;
        }
      }
      const result = store.dropCursor ? store.dropCursor(socket.id, x, y) : null;
      if (!result) return;
      socket.emit('inventoryState', result.snapshot);
      if (result.drops && result.drops.length) broadcastDrops(result.drops);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // --- Oyuncu takası -----------------------------------------------------
    // Teklifler sunucuda rehin tutulur (escrow); iki onay gelmeden eşya el
    // değiştirmez. Mesafe/ölüm/kopma guard'ları TradeStore üzerinden yürür.
    function tradePrecheck(otherId) {
      const me = players.get(socket.id);
      const other = players.get(otherId);
      if (!me || !other) return { ok: false, error: 'Karşı taraf artık burada değil.' };
      if (deadPlayers.has(socket.id) || deadPlayers.has(otherId)) {
        return { ok: false, error: 'Hayatta olmayan oyuncularla takas yapılamaz.' };
      }
      const dist = Math.hypot((Number(me.x) || 0) - (Number(other.x) || 0),
        (Number(me.y) || 0) - (Number(other.y) || 0));
      if (dist > trades.maxDistance) {
        return { ok: false, error: 'Takas için çok uzaksınız; yaklaşın.' };
      }
      return { ok: true };
    }
    function tradeNameOf(socketId) {
      const player = players.get(socketId);
      return (player && player.name) || 'Oyuncu';
    }
    function emitTradeState(trade) {
      if (!trade) return;
      const snapshot = trades.snapshot(trade);
      for (const side of [trade.a, trade.b]) {
        const sock = socketById(side.id);
        if (sock) sock.emit('tradeState', snapshot);
      }
    }

    socket.on('tradeRequest', (data) => {
      const toId = data && data.to;
      if (typeof toId !== 'string' || toId === socket.id) return;
      const check = tradePrecheck(toId);
      if (!check.ok) {
        socket.emit('tradeNotice', { error: check.error });
        return;
      }
      const trade = trades.tradeOf(socket.id);
      if (trade) {
        socket.emit('tradeNotice', { error: 'Zaten bir takastasınız.' });
        return;
      }
      const other = socketById(toId);
      if (!other) {
        socket.emit('tradeNotice', { error: 'Karşı taraf artık burada değil.' });
        return;
      }
      const result = trades.request(socket.id, tradeNameOf(socket.id), toId, tradeNameOf(toId));
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      other.emit('tradeIncoming', { from: socket.id, fromName: tradeNameOf(socket.id) });
      socket.emit('tradeNotice', { info: `${tradeNameOf(toId)} oyuncusuna takas isteği gönderildi.` });
    });

    socket.on('tradeRespond', (data) => {
      const fromId = data && data.from;
      const accept = Boolean(data && data.accept);
      if (typeof fromId !== 'string') return;
      const result = trades.respond(socket.id, fromId, accept);
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      if (!accept) {
        const from = socketById(fromId);
        if (from) from.emit('tradeNotice', { error: `${tradeNameOf(socket.id)} teklifinizi reddetti.` });
        return;
      }
      const check = tradePrecheck(fromId);
      if (!check.ok) {
        trades.cancel(socket.id, store, 'too_far');
        socket.emit('tradeNotice', { error: check.error });
        return;
      }
      emitTradeState(result.trade);
    });

    socket.on('tradeOffer', (data) => {
      const trade = trades.tradeOf(socket.id);
      if (!trade) return;
      const result = trades.offerAdd(socket.id, data && data.itemId, data && data.count, store);
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      emitTradeState(trade);
    });

    // Teklif satırını geri çek (tamamı veya bir kısmı).
    socket.on('tradeOfferRemove', (data) => {
      const trade = trades.tradeOf(socket.id);
      if (!trade) return;
      const result = trades.offerRemove(socket.id, data && data.index, data && data.count, store);
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      emitTradeState(trade);
    });

    socket.on('tradeClearOffers', () => {
      const trade = trades.tradeOf(socket.id);
      if (!trade) return;
      const result = trades.clearOffers(socket.id, store);
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      if (result.snapshot) {
        socket.emit('inventoryState', result.snapshot);
        void persistInventory(socket.id, result.snapshot);
      }
      emitTradeState(trade);
    });

    socket.on('tradeAccept', (data) => {
      const trade = trades.tradeOf(socket.id);
      if (!trade) return;
      const accept = Boolean(data && data.accept);
      if (accept) {
        const check = tradePrecheck(trade.a.id === socket.id ? trade.b.id : trade.a.id);
        if (!check.ok) {
          socket.emit('tradeNotice', { error: check.error });
          return;
        }
      }
      const result = trades.setAccepted(socket.id, accept, store);
      if (!result.ok) {
        socket.emit('tradeNotice', { error: result.error });
        return;
      }
      if (result.completed) {
        const snapshotA = result.snapshots.a;
        const snapshotB = result.snapshots.b;
        for (const side of [result.trade.a, result.trade.b]) {
          const sock = socketById(side.id);
          if (!sock) continue;
          sock.emit('tradeDone', { with: side.id === result.trade.a.id ? result.trade.b.name : result.trade.a.name });
          sock.emit('inventoryState', side.id === result.trade.a.id ? snapshotA : snapshotB);
          void persistInventory(side.id, null);
        }
        void persistWorldNow();
        return;
      }
      emitTradeState(trade);
    });

    socket.on('tradeCancel', () => {
      cancelTradeForExternal(socket.id, 'cancelled');
    });

    // --- Sandık / depolama -------------------------------------------------
    // Yere konan sandığın içeriği world.placed kaydındaki "items" dizisidir
    // ve kalıcı dünya durumuyla birlikte veritabanına yazılır.
    function chestOf(id) {
      if (typeof id !== 'string') return null;
      const placed = (world.placed || []).find((item) => item && item.id === id);
      if (!placed) return null;
      const def = GameData.def(placed.itemId);
      if (!def || !def.storage) return null;
      const capacity = Math.max(1, Math.min(60, Math.floor(Number(def.storage.slots) || 15)));
      if (!Array.isArray(placed.items)) placed.items = new Array(capacity).fill(null);
      if (placed.items.length !== capacity) placed.items = placed.items.slice(0, capacity);
      while (placed.items.length < capacity) placed.items.push(null);
      return {
        placed,
        capacity,
        range: Math.max(40, Number(def.storage.range) || 96)
      };
    }
    function playerCanReachChest(player, chest) {
      if (!player || !chest) return false;
      return Math.hypot((Number(player.x) || 0) - chest.placed.x, (Number(player.y) || 0) - chest.placed.y)
        <= chest.range + 8;
    }
    function emitChestState(socket, id, chest) {
      socket.emit('chestState', {
        id,
        slots: chest.placed.items,
        capacity: chest.capacity
      });
    }

    socket.on('chestOpen', (data) => {
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const chest = chestOf(data && data.id);
      if (!chest || !playerCanReachChest(player, chest)) return;
      emitChestState(socket, data.id, chest);
      void persistWorldNow();
    });

    socket.on('chestStore', (data) => {
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const chest = chestOf(data && data.id);
      if (!chest || !playerCanReachChest(player, chest)) return;
      let result = null;
      if (data.slotIndex === 'all') {
        const inv = store.of(storageKeyOf(socket));
        for (let i = 0; i < (inv ? inv.slots.length : 0); i++) {
          const moved = store.chestStore(socket.id, chest.placed, i);
          if (moved) result = moved;
        }
      } else {
        result = store.chestStore(socket.id, chest.placed, data.slotIndex);
      }
      if (!result) return;
      emitChestState(socket, data.id, chest);
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    socket.on('chestTake', (data) => {
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const chest = chestOf(data && data.id);
      if (!chest || !playerCanReachChest(player, chest)) return;
      let result = null;
      if (data.slotIndex === 'all') {
        for (let i = 0; i < chest.placed.items.length; i++) {
          const moved = store.chestTake(socket.id, chest.placed, i);
          if (moved) result = moved;
        }
      } else {
        result = store.chestTake(socket.id, chest.placed, data.slotIndex);
      }
      if (!result) return;
      emitChestState(socket, data.id, chest);
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // Dükkan: altınla eşya satın alma (fiyat/ürün shared/economy.json (shop)).
    socket.on('shopBuy', async (data) => {
      await withEconomyLock(socket.id, async () => {
        const session = sessionOf.get(socket.id);
        const player = players.get(socket.id);
        if (!session || !player || deadPlayers.has(socket.id)) return;
        const entry = (GameData.shopDefs() || []).find((item) => item.id === (data && data.id));
        if (!entry) {
          socket.emit('shopResult', { ok: false, error: 'Ürün bulunamadı.' });
          return;
        }
        const trackerId = store.stats.idOf(socket.id);
        const inv = trackerId ? store.of(trackerId) : null;
        if (!inv) return;
        const price = Math.max(0, Number(entry.price) || 0);
        const count = Math.max(1, Math.floor(Number(entry.count) || 1));
        const previewSlots = inv.slots.map((slot) => (slot ? { ...slot } : null));
        const simulated = GameData.addToInventory({ slots: previewSlots }, entry.itemId, count);
        if (simulated.added < count) {
          socket.emit('shopResult', { ok: false, error: 'Envanter dolu.' });
          return;
        }
        if (typeof session.spendGold !== 'function') {
          socket.emit('shopResult', { ok: false, error: 'Ödeme yapılamadı.' });
          return;
        }
        let paid = null;
        try {
          paid = await session.spendGold(price, 'shop:' + entry.id);
        } catch (error) {
          socket.emit('shopResult', { ok: false, error: 'Ödeme yapılamadı.' });
          return;
        }
        if (!paid || !paid.ok) {
          socket.emit('shopResult', { ok: false, error: (paid && paid.error) || 'Yetersiz altın.' });
          return;
        }
        // Ödeme ile teslimat arasında envanter yeniden kontrol edilir; kısmi
        // teslimatta eklenen kısım geri alınır ve ödeme iade edilir.
        const result = store.give(socket.id, entry.itemId, count);
        if (!result || result.added < count) {
          if (result && result.added > 0) {
            GameData.removeFromInventory(store.of(trackerId), entry.itemId, result.added);
          }
          let refunded = false;
          if (typeof session.addGold === 'function') {
            try { await session.addGold(price, 'shop:refund'); refunded = true; } catch (error) { /* yoksay */ }
          }
          if (!refunded) console.warn('[shop] iade edilemedi:', socket.id, price);
          socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
          socket.emit('shopResult', { ok: false, error: 'Envanter dolu.' });
          return;
        }
        emitSessionState(socket, session);
        socket.emit('inventoryState', result.snapshot);
        socket.emit('shopResult', {
          ok: true,
          id: entry.id,
          itemId: entry.itemId,
          count: result.added,
          name: (GameData.def(entry.itemId) || {}).name || entry.itemId,
          price,
          economy: session.snapshot()
        });
        void persistGrant(socket.id, entry.itemId, result.added, result.snapshot);
      });
    });

    // Dükkan: envanterdeki eşyayı altına satma.
    socket.on('shopSell', async (data) => {
      await withEconomyLock(socket.id, async () => {
        const session = sessionOf.get(socket.id);
        const player = players.get(socket.id);
        if (!session || !player || deadPlayers.has(socket.id)) return;
        const itemId = data && typeof data.itemId === 'string' ? data.itemId : '';
        const entry = (GameData.shopSellDefs() || []).find((item) => item.itemId === itemId);
        if (!entry) {
          socket.emit('shopResult', { ok: false, error: 'Bu eşya satılamaz.' });
          return;
        }
        const trackerId = store.stats.idOf(socket.id);
        if (!trackerId) return;
        const inv = store.of(trackerId);
        // Hata durumunda envanteri birebir geri getirmek için anlık kopya.
        const backupSlots = inv.slots.map((slot) => (slot ? { ...slot } : null));
        const count = Math.max(1, Math.min(99, Math.floor(Number(data && data.count) || 1)));
        const result = store.removeItem(socket.id, entry.itemId, count);
        if (!result) {
          socket.emit('shopResult', { ok: false, error: 'Envanterde yeterli eşya yok.' });
          return;
        }
        const earned = Math.max(0, Number(entry.price) || 0) * result.removed;
        let credited = null;
        try {
          if (typeof session.addGold === 'function') {
            credited = await session.addGold(earned, 'shopSell:' + entry.itemId);
          } else {
            credited = { ok: true };
          }
        } catch (error) {
          credited = null;
        }
        if (!credited || credited.ok === false) {
          // Altın eklenemedi: eşyalar iade edilir, satış iptal edilir.
          inv.slots = backupSlots;
          socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
          socket.emit('shopResult', { ok: false, error: 'Satış tamamlanamadı.' });
          return;
        }
        emitSessionState(socket, session);
        socket.emit('inventoryState', result.snapshot);
        socket.emit('shopResult', {
          ok: true,
          action: 'sell',
          itemId: entry.itemId,
          name: (GameData.def(entry.itemId) || {}).name || entry.itemId,
          count: result.removed,
          goldEarned: earned,
          price: entry.price,
          economy: session.snapshot()
        });
        void persistInventory(socket.id, result.snapshot);
      });
    });

    // Balık tutma: olta gerekir, bekleme süresi sunucuda uygulanır. Su gövdesi
    // (küçük göl / büyük göl / deniz) ve hava durumu nadir av şansını değiştirir.
    socket.on('fish', () => {
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const defs = GameData.fishingDefs() || {};
      const now = Date.now();
      if (now - (lastFishAt.get(socket.id) || 0) < Math.max(0, Number(defs.cooldownMs) || 0)) return;
      const weatherType = (clock.state() && clock.state().weather && clock.state().weather.type) || 'clear';
      const collision = world && world.enemySystem && world.enemySystem.worldCollision;
      let waterKind = null;
      if (collision && typeof collision.waterKindAt === 'function') {
        const range = Number(defs.range) > 0 ? Number(defs.range) : 96;
        for (let r = 1; r <= 2 && !waterKind; r++) {
          const dist = range * (r === 1 ? 0.55 : 1);
          for (let i = 0; i < 12 && !waterKind; i++) {
            const angle = (i / 12) * Math.PI * 2 + (r - 1) * 0.26;
            waterKind = collision.waterKindAt(
              player.x + Math.cos(angle) * dist,
              player.y + Math.sin(angle) * dist
            );
          }
        }
      }
      // Balık yalnızca su kenarında tutulabilir; susuz yerde istek reddedilir.
      // (Test kancası açıkken eski e2e senaryoları için esnek kalınır.)
      const testHooks = process.env.MAPEX_ALLOW_TEST_HOOKS === '1';
      if (!waterKind && !testHooks) return;
      if (defs.requiresItem && GameData.durabilityOf(defs.requiresItem)
        && !store.hasUsableTool(socket.id, defs.requiresItem)) {
        socket.emit('fishFailed', { reason: 'broken', itemId: defs.requiresItem });
        return;
      }
      const rareMultiplier = Rules.fishingRareMultiplier(
        defs, GameData.weatherDefs(), waterKind || 'lake', weatherType
      );
      const result = store.fish(socket.id, defs, { rareMultiplier, waterKind, weatherType });
      if (!result) return;
      lastFishAt.set(socket.id, now);
      if (defs.requiresItem) {
        const worn = store.wearTool(socket.id, defs.requiresItem, 1);
        if (worn && worn.snapshot) {
          result.snapshot = worn.snapshot;
          refreshHeldToolState(socket.id, player);
        }
      }
      socket.emit('inventoryState', result.snapshot);
      const itemDef = GameData.def(result.itemId) || {};
      const caughtPayload = {
        itemId: result.itemId,
        name: itemDef.name || result.itemId,
        count: result.count
      };
      if (result.lureUsed) caughtPayload.lureUsed = result.lureUsed;
      socket.emit('fishCaught', caughtPayload);
      void persistInventory(socket.id, result.snapshot);
      if (waterKind) socket.emit('fishWater', { waterKind, weather: weatherType });
      achievements.recordFish(socket.id, result.itemId, weatherType);
      void grantXp(socket.id, 'fish');
    });

    // Tüketilebilir eşya kullan (ör. çilek yemek): can + enerji yeniler.
    socket.on('consume', (data) => {
      if (!data || typeof data.itemId !== 'string') return;
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const def = GameData.def(data.itemId);
      const cfg = def && def.consume;
      if (!cfg) return;
      const now = Date.now();
      const cooldown = Math.max(0, Number(cfg.cooldownMs) || 0);
      const elapsed = now - (lastConsumeAt.get(socket.id) || 0);
      if (elapsed < cooldown) {
        socket.emit('consumeFailed', {
          itemId: data.itemId,
          reason: 'cooldown',
          remainingMs: Math.max(1, cooldown - elapsed)
        });
        return;
      }
      const result = store.consume(socket.id, data.itemId);
      if (!result) {
        socket.emit('consumeFailed', { itemId: data.itemId, reason: 'empty' });
        return;
      }
      lastConsumeAt.set(socket.id, now);
      const maxHealth = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
      const healthGain = Math.max(0, Number(cfg.health) || 0);
      const energyGain = Math.max(0, Number(cfg.energy) || 0);
      const before = Number.isFinite(Number(player.health)) ? Number(player.health) : maxHealth;
      if (healthGain > 0 && before > 0) {
        player.health = Math.min(maxHealth, before + healthGain);
        if (player.health !== before) {
          if (io && typeof io.emit === 'function') {
            io.emit('playerHealthUpdate', {
              id: socket.id,
              health: player.health,
              maxHealth
            });
          }
          persistPlayerStateNow(socket.id, player);
        }
      }
      // Enerji kazancı sunucu durumuna da yansır; istemci enerji paketleri
      // yalnızca düşüş kabul ettiği için aksi halde tüketimden sonra sunucu
      // enerjisi eski düşük değerde kalırdı.
      if (energyGain > 0) {
        const maxEnergy = Number(player.maxEnergy) > 0 ? Number(player.maxEnergy) : 100;
        const currentEnergy = Number.isFinite(Number(player.energy)) ? Number(player.energy) : maxEnergy;
        player.energy = Math.min(maxEnergy, currentEnergy + energyGain);
      }
      if (cfg.damageReduction && Number(cfg.damageReduction.durationMs) > 0) {
        const mult = Number(cfg.damageReduction.multiplier);
        player.armorMultiplier = Math.max(0.1, Math.min(1, Number.isFinite(mult) ? mult : 1));
        player.armorUntil = now + Math.max(0, Number(cfg.damageReduction.durationMs) || 0);
      }
      // Alev Yağı gibi hasar artırıcılar sunucu oyuncusunda tutulur; yakın
      // dövüş hasarı bu çarpanla hesaplanır.
      if (cfg.damageBoost) Rules.applyDamageBoostEffect(cfg.damageBoost, now, player);
      // Kırağı Bombası: çevredeki düşmanları yavaşlatır (sunucu yetkili).
      let slowedEnemies = 0;
      if (cfg.areaSlow && world && world.enemySystem
        && typeof world.enemySystem.applyAreaSlow === 'function') {
        slowedEnemies = world.enemySystem.applyAreaSlow(player.x, player.y, cfg.areaSlow, now);
        if (slowedEnemies > 0 && world.enemySystem.lastServerTime) {
          world.enemySystem.lastServerTime = now;
        }
      }
      socket.emit('inventoryState', result.snapshot);
      socket.emit('itemConsumed', {
        itemId: data.itemId,
        health: player.health,
        maxHealth,
        energy: energyGain,
        speedBoost: cfg.speedBoost || null,
        damageReduction: cfg.damageReduction || null,
        damageBoost: cfg.damageBoost || null,
        areaSlow: cfg.areaSlow || null,
        slowedEnemies
      });
      void persistInventory(socket.id, result.snapshot);
    });

    // Yere nesne koyma (ör. kamp ateşi): envanterden 1 adet düşer, dünyaya eklenir.
    socket.on('place', (data) => {
      if (!data || typeof data.itemId !== 'string') return;
      const player = players.get(socket.id);
      if (!player || (player.health !== undefined && player.health <= 0)) return;
      const def = GameData.def(data.itemId);
      if (!def || !def.placeable) return;
      const x = Number(data.x);
      const y = Number(data.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const range = Math.max(40, Number(def.placeable.range) || 90) + 40;
      if (Math.hypot(x - player.x, y - player.y) > range) return;
      // Su üstüne yerleştirme sunucuda da reddedilir (istemciye güvenilmez).
      const collision = world && world.enemySystem && world.enemySystem.worldCollision;
      if (collision && typeof collision.isWaterAt === 'function' && collision.isWaterAt(x, y)) return;
      const result = store.placeItem(socket.id, data.itemId, x, y);
      if (!result) return;
      io.emit('objectPlaced', result.placed);
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // Yere konan nesneyi geri alma (E): dünyadan silinir, envantere döner.
    socket.on('removePlaced', (data) => {
      if (!data || typeof data.id !== 'string') return;
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const placed = (world.placed || []).find((item) => item.id === data.id);
      if (!placed) return;
      if (Math.hypot(placed.x - player.x, placed.y - player.y) > 96) return;
      const result = store.removePlaced(socket.id, data.id);
      if (!result || result.full) return;
      io.emit('placedRemoved', { id: data.id });
      socket.emit('inventoryState', result.snapshot);
      void persistInventory(socket.id, result.snapshot);
      void persistWorldNow();
    });

    // Üretim: sunucu tarif + envanteri doğrular, sonucu yayınlar.
    // Kamp ateşi gibi istasyon isteyen tariflerde oyuncunun yakınında ilgili
    // yerleştirilmiş nesne yoksa ret nedeni istemciye bildirilir.
    socket.on('craft', (data) => {
      if (!data || typeof data.recipeId !== 'string') return;
      if (!players.get(socket.id) || deadPlayers.has(socket.id)) {
        socket.emit('craftFailed', { recipeId: data.recipeId, reason: 'failed' });
        return;
      }
      const recipe = CraftingData.getRecipe(data.recipeId);
      if (!recipe) {
        socket.emit('craftFailed', { recipeId: data.recipeId, reason: 'recipe' });
        return;
      }
      if (recipe.station) {
        const player = players.get(socket.id);
        const placed = (world && world.placed) || [];
        if (!player || !Rules.craftingStationNearby(recipe, placed, player.x, player.y)) {
          socket.emit('craftFailed', {
            recipeId: data.recipeId,
            reason: 'station',
            station: recipe.station
          });
          return;
        }
      }
      const state = store.craft(socket.id, data.recipeId, data.slots);
      if (state) {
        socket.emit('inventoryState', state);
        void persistInventory(socket.id, state);
        achievements.recordCraft(socket.id, recipe.output ? recipe.output.itemId : null);
        void grantXp(socket.id, 'craft');
      } else {
        socket.emit('craftFailed', { recipeId: data.recipeId, reason: 'failed' });
      }
    });

    // Shift ile zaman hizlandirma yalnizca yonetici (op) yetkisi olanlara acik.
    socket.on('timeSkip', (data) => {
      const player = players.get(socket.id);
      if (!player || !isAdminPlayer(socket.id, player)) {
        // Istemcinin yetki bilgisi bayatsa duzelt.
        emitAdminState(socket, player);
        return;
      }
      clock.skip(data && data.ms);
    });

    // Harita işaretçisi (orta fare): sunucu mesafe/bekleme süresini doğrular
    // ve işaretçiyi tüm oyunculara yayınlar. İsim sunucudaki oyuncu adıdır.
    socket.on('mapPingRequest', (data) => {
      if (!data) return;
      const cfg = GameData.pingDefs ? GameData.pingDefs() : null;
      if (cfg && cfg.enabled === false) return;
      const player = players.get(socket.id);
      if (!player || deadPlayers.has(socket.id)) return;
      const x = Number(data.x);
      const y = Number(data.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const range = cfg ? cfg.range : 1200;
      const dist = Math.hypot(x - (Number(player.x) || 0), y - (Number(player.y) || 0));
      if (dist > range) return;
      const now = Date.now();
      const cooldown = cfg ? cfg.cooldownMs : 800;
      if (now - (lastPingAt.get(socket.id) || 0) < cooldown) return;
      lastPingAt.set(socket.id, now);
      io.emit('mapPing', {
        id: socket.id,
        name: player.name || 'Oyuncu',
        x,
        y,
        at: now,
        durationMs: cfg ? cfg.durationMs : 4500,
        color: cfg ? cfg.color : 0xffe066
      });
    });

    // Sohbet: mesaj doğrulanır (boş/uzun/spam reddedilir), sonra yayılır.
    // Genel mesaj herkese, özel mesaj yalnızca hedef oyuncuya gider.
    // "/" ile başlayan metin debug komutudur: sohbete düşmez, çalıştırılır.
    socket.on('chatSend', async (data) => {
      const player = players.get(socket.id);
      const rawText = data && typeof data.text === 'string' ? data.text.trim() : '';
      if (DebugCommands.isCommand(rawText)) {
        const result = await DebugCommands.run(
          { io, socket, players, store, clock, world, chat, debugState, adminStore, context: 'client', persistGrant, achievements, sessions: sessionOf },
          rawText
        );
        if (result && result.reply) {
          socket.emit('chatMessage', chat.store({
            kind: 'system', fromId: null, from: 'Sistem', to: player ? player.name : null, text: result.reply
          }));
        }
        if (result && result.broadcast) {
          io.emit(result.broadcast.event, result.broadcast.data);
          persistCommandBroadcast(result);
        }
        return;
      }
      if (!player) return;
      // Özel mesaj yalnızca çevrimiçi bir alıcıya gönderilebilir.
      if (data && data.kind === 'private') {
        const wanted = String(data.to || '').trim().slice(0, 16);
        const targets = Object.values(players.all()).filter((target) => target && target.name === wanted);
        if (!targets.length) return;
      }
      const message = chat.sanitize(data, player);
      if (!message) return;
      if (message.kind !== 'private') {
        io.emit('chatMessage', message);
        return;
      }
      for (const [id, target] of Object.entries(players.all())) {
        if (target.name !== message.to) continue;
        io.to(id).emit('chatMessage', message);
      }
    });

    // Yeniden bağlanan istemci son mesajları ister: sohbet boş görünmesin.
    socket.on('chatRequest', () => {
      const player = players.get(socket.id);
      if (!player) return;
      socket.emit('chatHistory', chat.historyFor(player));
    });

    // Başarımlar paneli açılınca istemci ilerleme sayaçlarını ister.
    socket.on('achievementsProgress', () => {
      if (!sessionOf.get(socket.id)) return;
      socket.emit('achievementProgress', { entries: achievements.progressOf(socket.id) });
    });

    socket.on('disconnect', () => {
      // Bekleyen takas isteği ve açık takas: rehin eşyalar sahibine döner.
      for (const key of Array.from(trades.requests.keys())) {
        const req = trades.requests.get(key);
        if (req && (req.fromId === socket.id || req.toId === socket.id)) trades.requests.delete(key);
      }
      cancelTradeForExternal(socket.id, 'left');
      if (store.cancelCursor) store.cancelCursor(socket.id);
      persistPlayerStateNow(socket.id, players.get(socket.id));
      players.remove(socket.id);
      store.disconnect(socket.id);
      lastStateSave.delete(socket.id);
      lastConsumeAt.delete(socket.id);
      lastFishAt.delete(socket.id);
      lastPingAt.delete(socket.id);
      lastHarvestAt.delete(socket.id);
      pendingPickups.delete(socket.id);
      economyLocks.delete(socket.id);
      chat.forget(socket.id);
      sessionOf.delete(socket.id);
      guestNames.release(socket.id);
      achievements.unregister(socket.id);
      deadPlayers.delete(socket.id);
      io.emit('playerLeft', socket.id);
    });
  });

  // Kamp ateşi şifası: yanındaki oyuncuların canını yavaşça yeniler.
  function applyCampfireHealing() {
    if (!world.placed || !world.placed.length) return;
    const fires = [];
    for (const placed of world.placed) {
      const def = GameData.def(placed.itemId);
      if (def && def.placeable && Number(def.placeable.healPerSecond) > 0) {
        fires.push({ placed, placeable: def.placeable });
      }
    }
    if (!fires.length) return;
    const all = players.all ? players.all() : players;
    for (const player of Object.values(all || {})) {
      if (!player) continue;
      const maxHealth = Number(player.maxHealth) > 0 ? Number(player.maxHealth) : 100;
      const health = Number(player.health);
      if (!Number.isFinite(health) || health <= 0 || health >= maxHealth) continue;
      let fire = null;
      for (const candidate of fires) {
        const radius = Math.max(1, Number(candidate.placeable.healRadius) || 120);
        if (Math.hypot(player.x - candidate.placed.x, player.y - candidate.placed.y) <= radius) {
          fire = candidate;
          break;
        }
      }
      if (!fire) continue;
      const weatherType = (clock.state() && clock.state().weather && clock.state().weather.type) || 'clear';
      const weatherEffects = (GameData.weatherDefs() && GameData.weatherDefs().effects) || {};
      const effect = weatherEffects[weatherType] || {};
      const healMult = Number(effect.campfireHealMultiplier) > 0
        ? Number(effect.campfireHealMultiplier) : 1;
      const amount = Math.max(0.5, Number(fire.placeable.healPerSecond) * 0.5 * healMult);
      player.health = Math.min(maxHealth, health + amount);
      if (io && typeof io.emit === 'function') {
        io.emit('playerHealthUpdate', {
          id: player.id,
          health: Math.round(player.health),
          maxHealth
        });
      }
      persistPlayerStateNow(player.id, player);
    }
  }

  // Hayatta kalma günlerini ve kamp ateşi şifasını periyodik kontrol et
  // (unref: test sürecini tutmaz).
  // Takas mesafe bekçisi: uzaklaşan veya kaybolan tarafın takası iptal
  // edilir, rehin eşyalar sahiplerine döner.
  function checkTradeDistances() {
    for (const trade of Array.from(trades.trades.values())) {
      const pa = players.get(trade.a.id);
      const pb = players.get(trade.b.id);
      if (!pa || !pb) {
        cancelTradeForExternal(trade.a.id, 'left');
        continue;
      }
      const dist = Math.hypot((Number(pa.x) || 0) - (Number(pb.x) || 0),
        (Number(pa.y) || 0) - (Number(pb.y) || 0));
      if (dist > trades.maxDistance) cancelTradeForExternal(trade.a.id, 'too_far');
    }
  }

  const survivalTimer = setInterval(() => {
    achievements.tick(clock);
    applyCampfireHealing();
    checkTradeDistances();
  }, 500);
  if (survivalTimer.unref) survivalTimer.unref();

  // Sunucu terminali /reset-server onayı sonrası: bekleyen yazmaları bitir,
  // dünyayı + kalıcı dünya verisini temizle.
  async function resetServerWorld() {
    await worldWriteChain.catch(() => {});
    if (world && typeof world.reset === 'function') world.reset();
    if (store && typeof store.resetDrops === 'function') store.resetDrops();
    if (repository && typeof repository.resetWorldState === 'function') {
      await repository.resetWorldState();
    }
  }

  // Sunucu tarafından doğrudan komut çalıştırma (terminal REPL / test için).
  // Sohbet akışındaki "/komut" mantığının aynısıdır; yalnızca cevap terminale
  // yazılır ve broadcast (io.emit) yapılır. socket gerekmez — null geçilir.
  async function runCommand(text) {
    const result = await DebugCommands.run(
      {
        io, socket: null, players, store, clock, world, chat, debugState,
        adminStore, context: 'server', persistGrant, repository,
        resetServer: resetServerWorld, achievements, sessions: sessionOf
      },
      text
    );
    if (result && result.broadcast) {
      io.emit(result.broadcast.event, result.broadcast.data);
      persistCommandBroadcast(result);
    }
    if (/^\/op(?:\s|$)/i.test(String(text || '').trim())) {
      broadcastAdminStates();
    }
    if (result && result.serverReset) {
      broadcastAdminStates();
    }
    return result;
  }

  // Kapanışta bekleyen envanter/dünya yazmalarını ve hesap dosyası
  // gecikmeli kaydını tamamlar; veri kaybı olmadan kapanmayı sağlar.
  async function flushPendingWrites() {
    await Promise.allSettled(Array.from(pendingWrites.values()));
    await worldWriteChain.catch(() => {});
    if (repository && typeof repository.flushAccounts === 'function') {
      try { repository.flushAccounts(); } catch (error) { /* yoksay */ }
    }
    if (repository && typeof repository.flush === 'function') {
      try { await repository.flush(); } catch (error) { /* yoksay */ }
    }
  }

  return {
    debugState, runCommand, adminStore, achievements, worldLoadPromise,
    flushPendingWrites
  };
}

module.exports = { attachSocketHandlers };