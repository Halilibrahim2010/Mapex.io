// Soket olay yönlendirmesi: tüm oyun mantığı Game* sınıflarında, burada sadece
// olayları bağlar ve yayınlar. İstemci ile sunucu aynı shared/objectDefs.json'u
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
const { ChatStore } = require('./ChatStore');
const DebugCommands = require('./DebugCommands');
const { SessionFactory } = require('../auth/SessionFactory');
const { AdminStore } = require('./AdminStore');

function attachSocketHandlers(io, world, store, clock, players, authLayer, adminStoreInput) {
  const adminStore = adminStoreInput || new AdminStore();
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
    return next;
  }

  // Envanterin tamamini veritabanina esitler. Her envanter degisiminden
  // sonra cagrilir; boylece toplama/birakma/uretim/give ayni kaynakla tutarli
  // kalir ve artimli yazmalarda olusan cift sayim olmaz. Misafirler harictir.
  function inventoryItemsFromSnapshot(snapshot) {
    const items = [];
    for (const slot of (snapshot && snapshot.slots) || []) {
      if (!slot || !slot.itemId) continue;
      const count = Math.max(0, Math.floor(Number(slot.count) || 0));
      if (count <= 0) continue;
      items.push({
        itemId: slot.itemId,
        itemType: GameData.typeOfItem(slot.itemId),
        count
      });
    }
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
  }

  // Komut yan etkisi can/isinlama degistirdiyse kalici durumu da tazele.
  function persistCommandBroadcast(result) {
    if (!result || !result.broadcast) return;
    const { event, data } = result.broadcast;
    if (!data || !data.id) return;
    if (event === 'playerHealthUpdate' || event === 'playerTeleport') {
      persistPlayerStateNow(data.id, players.get(data.id));
    }
  }

  // Yonetici (op) durumu istemciye bildirilir: Shift ile zaman hizlandirma
  // gibi istemci tarafindaki yetkili eylemler yalnizca op icin calisir.
  function emitAdminState(socket, player) {
    if (!socket || !player) return;
    socket.emit('adminState', { isAdmin: adminStore.isAdmin(player.name) });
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
    socket.emit('worldState', world.snapshot());
    socket.emit('timeState', clock.state());
    // Debug durumu yeni katilana da gonderilir (hitbox/grid/ray/ai).
    socket.emit('debugState', {
      hitbox: Boolean(debugState.hitbox),
      grid: Boolean(debugState.grid),
      ray: Boolean(debugState.ray),
      ai: Boolean(debugState.ai)
    });
    socket.broadcast.emit('playerJoined', players.get(socket.id));

    socket.on('hello', (data) => {
      const player = players.setName(socket.id, data) || players.get(socket.id);
      players.setChar(socket.id, data && data.char);

      // Oturum bir bağlantıda BİR KEZ çözülür. Aynı soket tekrar hello
      // gönderirse (istemci yeniden adlandırma, yeniden bağlanma denemesi)
      // mevcut oturum korunur; aksi halde misafir oyuncu envanterini ve
      // ilerlemesini her hello'da kaybederdi.
      if (sessionOf.has(socket.id)) {
        socket.broadcast.emit('playerNameSet', { id: socket.id, name: player.name, char: player.char });
        emitAdminState(socket, player);
        const existing = sessionOf.get(socket.id);
        socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
        socket.emit('sessionState', {
          ...existing.describe(),
          isAuthenticated: existing.isAuthenticated,
          capabilities: existing.capabilities,
          economy: existing.snapshot()
        });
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
        const storageKey = storageKeyOf(socket);
        store.stats.assign(socket.id, storageKey);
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
        socket.emit('sessionState', {
          ...session.describe(),
          isAuthenticated: session.isAuthenticated,
          capabilities: session.capabilities,
          economy: session.snapshot()
        });
      });
    });

    socket.on('setName', (data) => {
      const player = players.setName(socket.id, data);
      if (!player) return;
      players.setChar(socket.id, data && data.char);
      socket.broadcast.emit('playerNameSet', { id: socket.id, name: player.name, char: player.char });
      emitAdminState(socket, player);
    });

    socket.on('playerMove', (data) => {
      const player = players.move(socket.id, data);
      if (player) {
        socket.broadcast.emit('playerMoved', player);
        maybePersistPlayerState(socket.id);
      }
    });

    // İstemcinin görünür alan ölçüsü: düşmanlar viewport DIŞINDA doğsun diye.
    socket.on('viewport', (data) => {
      players.setViewport(socket.id, data);
    });

    // Oyuncunun düşmana vurma isteği: mesafe/bekleme sunucuda doğrulanır.
    socket.on('playerAttack', (data) => {
      world.playerAttack(io, players, socket.id, data);
    });

    socket.on('playerHealth', (data) => {
      if (!data) return;
      const player = players.setHealth(socket.id, data.health, data.maxHealth);
      if (player) {
        socket.broadcast.emit('playerHealthUpdate', {
          id: socket.id,
          health: player.health,
          maxHealth: player.maxHealth
        });
        persistPlayerStateNow(socket.id, player);
      }
    });

    // İstemci yerel olarak kaldırılan nesneyi bildirir (kesme tamamlanmadan
    // veya yerel mod uyumu için). Sunucu dünya durumunu günceller.
    socket.on('objectRemoved', (data) => {
      if (!data || !store.stats.idOf(socket.id)) return;
      if (!world.remove(data.kind, data.id)) return;
      socket.broadcast.emit('objectRemoved', { kind: data.kind, id: data.id });
      socket.emit('inventoryState', store.snapshot(storageKeyOf(socket)));
    });

    // Kesme tamamlandı: nesne dünyadan düşer, tanımındaki drop eşyası yere
    // serilir ve herkese yayınlanır.
    socket.on('harvest', (data) => {
      if (!data || typeof data.id !== 'string') return;
      const result = store.chop(socket.id, data.kind, data.id, data.x, data.y);
      if (!result) return;
      socket.broadcast.emit('objectRemoved', { kind: data.kind, id: data.id });
      if (result.drops.length) io.emit('dropsSpawned', { drops: result.drops });
      const storageKey = storageKeyOf(socket);
      if (storageKey) {
        socket.emit('inventoryState', store.snapshot(storageKey));
      }
    });

    // Toplama: sunucu envanteri tek sahiptir; istemci yalnızca bildirir.
    socket.on('pick', (data) => {
      if (!data || !GameData.isKnownItem(data.itemId)) return;
      const state = store.pick(socket.id, data.itemId);
      if (state) {
        socket.emit('inventoryState', state);
        void persistInventory(socket.id, state);
      }
    });

    socket.on('pickup', (data) => {
      if (!data || typeof data.id !== 'string') return;
      const storageKey = storageKeyOf(socket);
      if (!storageKey) return;
      const state = store.takeDrop(socket.id, data.id);
      if (state) {
        socket.emit('inventoryState', state);
        void persistInventory(socket.id, state);
      }
      io.emit('dropRemoved', { id: data.id });
    });

    // Yerdeki eşyalar herkes görsün.
    socket.on('drop', (data) => {
      if (!data) return;
      const result = store.breakdown(socket.id, data.itemId, data.n, data.x, data.y);
      if (!result) return;
      socket.emit('inventoryState', result.snapshot);
      io.emit('dropsSpawned', { drops: result.drops });
      void persistInventory(socket.id, result.snapshot);
    });

    // Üretim: sunucu tarif + envanteri doğrular, sonucu yayınlar.
    socket.on('craft', (data) => {
      if (!data || typeof data.recipeId !== 'string') return;
      const state = store.craft(socket.id, data.recipeId, data.slots);
      if (state) {
        socket.emit('inventoryState', state);
        void persistInventory(socket.id, state);
      }
    });

    // Shift ile zaman hizlandirma yalnizca yonetici (op) yetkisi olanlara acik.
    socket.on('timeSkip', (data) => {
      const player = players.get(socket.id);
      if (!player || !adminStore.isAdmin(player.name)) {
        // Istemcinin yetki bilgisi bayatsa duzelt.
        emitAdminState(socket, player);
        return;
      }
      clock.skip(data && data.ms);
    });

    // Sohbet: mesaj doğrulanır (boş/uzun/spam reddedilir), sonra yayılır.
    // Genel mesaj herkese, özel mesaj yalnızca hedef oyuncuya gider.
    // "/" ile başlayan metin debug komutudur: sohbete düşmez, çalıştırılır.
    socket.on('chatSend', async (data) => {
      const player = players.get(socket.id);
      const rawText = data && typeof data.text === 'string' ? data.text.trim() : '';
      if (DebugCommands.isCommand(rawText)) {
        const result = await DebugCommands.run(
          { io, socket, players, store, clock, world, chat, debugState, adminStore, context: 'client', persistGrant },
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

    socket.on('disconnect', () => {
      persistPlayerStateNow(socket.id, players.get(socket.id));
      players.remove(socket.id);
      store.disconnect(socket.id);
      lastStateSave.delete(socket.id);
      sessionOf.delete(socket.id);
      io.emit('playerLeft', socket.id);
    });
  });

  // Sunucu tarafından doğrudan komut çalıştırma (terminal REPL / test için).
  // Sohbet akışındaki "/komut" mantığının aynısıdır; yalnızca cevap terminale
  // yazılır ve broadcast (io.emit) yapılır. socket gerekmez — null geçilir.
  async function runCommand(text) {
    const result = await DebugCommands.run(
      { io, socket: null, players, store, clock, world, chat, debugState, adminStore, context: 'server', persistGrant },
      text
    );
    if (result && result.broadcast) {
      io.emit(result.broadcast.event, result.broadcast.data);
      persistCommandBroadcast(result);
    }
    if (/^\/op(?:\s|$)/i.test(String(text || '').trim())) {
      broadcastAdminStates();
    }
    return result;
  }

  return { debugState, runCommand, adminStore };
}

module.exports = { attachSocketHandlers };