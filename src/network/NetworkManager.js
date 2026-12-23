import { RemotePlayer } from "../entities/RemotePlayer.js";
import { LocalServer } from "./LocalServer.js";
import { ANIM_STATE } from "../entities/AnimState.js";
import { normalizeServerUrl, getServerUrl } from "../account/ServerAddress.js";

const CLIENT_VERSION = "1.3.0";

export class NetworkManager {
  constructor(scene, name = "Oyuncu", char = 1, session = null, serverAddress = null) {
    this.scene = scene;
    this.name = name;
    this.char = char || 1;
    // Secilen sunucu adresi (bos/varsayilan -> 127.0.0.1:12090).
    this.serverUrl = serverAddress
      ? normalizeServerUrl(serverAddress)
      : getServerUrl();
    // Oturum dışarıdan enjekte edilir: bu sınıf hesap sistemini import etmez.
    // Yalnızca iki bilgiyi kullanır: jeton (kimlik) ve displayName (etiket).
    this.session = session;
    this.sessionToken = session && session.token ? session.token : null;
    this._lastHurtAt = 0;
    this.remotePlayers = new Map();
    // Yönetici (op) yetkisi sunucudan adminState olayıyla gelir.
    this.isAdmin = false;
    // Sunucu yoksa yerel mod aynı olayları üretir; oyun tek kişilik devam eder.
    this.socket = this._connect();
    this._bindEvents();
    // LocalServer'da socket.io 'connect' olayı yoktur: hello'yu burada tetikle.
    if (this.socket instanceof LocalServer) {
      this.emit("hello", { name: this.name, char: this.char });
      if (this.scene && this.scene.sendViewport) this.scene.sendViewport();
    }
  }

  _connect() {
    if (typeof io !== "function") return new LocalServer(this.scene);

    // Socket.IO bağlanırken 'auth' objesi içinde sürümü fırlatıyoruz:
    const socket = io(this.serverUrl, {
      reconnectionAttempts: 1,
      timeout: 2500,
      auth: {
        version: CLIENT_VERSION,
      },
    });

    socket.on("connect_error", (err) => {
      // 🔴 SÜRÜM UYUMSUZLUĞU YAKALANDI
      if (err && err.message === "VERSION_MISMATCH") {
        console.error("[network] Sürüm Uyuşmazlığı:", err.data);

        // Yeniden bağlanma denemelerini sıfırla ki durmadan darlamasın
        if (socket.io) socket.io.reconnectionAttempts(0);
        socket.disconnect();

        // Kullanıcıya ekran overlay'i ile uyarı bas
        const overlay = document.getElementById("menu-overlay");
        if (overlay) {
          const minVer = err.data?.min || "1.0.0";
          const maxVer = err.data?.max || "1.0.0";
          overlay.style.display = "flex";
          overlay.innerHTML = `
            <div class="menu-card" style="text-align: center; background: #1e1e1e; border: 2px solid #ff4757; padding: 20px; border-radius: 8px;">
              <h1 class="menu-title" style="color: #ff4757;">Güncelleme Gerekli</h1>
              <p class="menu-sub">Oyununuzun sürümü eski veya uyumsuz.</p>
              <p style="font-size: 14px; color: #aaa; margin-top: 10px;">
                Mevcut: <b>${CLIENT_VERSION}</b> | Gereken: <b>${minVer} - ${maxVer}</b>
              </p>
              <p style="font-size: 12px; color: #888; margin-top: 15px;">Lütfen istenen sürümde tekrar deneyin.</p>
            </div>`;
        }
        return; // Sürüm hatası varsa LocalServer'a düşmesin, oyunu kilitlesin!
      }

      // Genel bağlantı kopmaları / sunucu kapalılığı için eski mantık (LocalServer):
      if (socket.io) socket.io.reconnectionAttempts(0);
      this._useLocalServer();
    });

    return socket;
  }

  _useLocalServer() {
    if (this.socket instanceof LocalServer) return;
    this.socket.removeAllListeners();
    this.socket.disconnect();
    this.socket = new LocalServer(this.scene);
    this._bindEvents();
    this.emit("hello", { name: this.name, char: this.char });
  }

  on(event, callback) {
    if (this.socket instanceof LocalServer) {
      this.socket.on(event, callback);
      return;
    }
    if (event === "connect" && this.socket.connected) {
      callback();
      return;
    }
    this.socket.on(event, callback);
  }

  emit(event, data) {
    if (this.socket) this.socket.emit(event, data);
  }

  _bindEvents() {
    this.on("connect", () => {
      // sessionToken: kayıtlı oyuncunun oturumu sunucuda çözülür. Jeton yoksa
      // sunucu misafir oturumu atar; yani bu alan opsiyoneldir.
      this.emit("hello", {
        name: this.name,
        char: this.char,
        sessionToken: this.sessionToken,
      });
      // Düşman doğum alanı için görünür dünya ölçüsünü gönder.
      if (this.scene && this.scene.sendViewport) this.scene.sendViewport();
    });

    // Sunucu oturumu (misafir mi, kayıtlı mı) bu olayla bildirir. Oyun kodu
    // tip ayrımı yapmaz; sahne yalnızca HUD için veriyi iletir.
    this.on("sessionState", (state) => {
      if (this.scene.applySessionState) this.scene.applySessionState(state);
    });

    // İlk giriş bilgisi: kontrolleri anlatan etkinlik yalnızca ilk girişte.
    this.on("welcome", (data) => {
      if (this.scene.onWelcome) this.scene.onWelcome(data || {});
    });

    // Başarım açıldı: üst şerit + ses + HUD ekonomisi.
    this.on("achievementUnlocked", (data) => {
      if (this.scene.showAchievement) this.scene.showAchievement(data || {});
    });

    // Başarımlar paneli ilerleme sayaçları (kalan av/üretim/keşif).
    this.on("achievementProgress", (data) => {
      if (this.scene.onAchievementProgress) this.scene.onAchievementProgress(data || {});
    });

    // Seviye atlandı: üst şerit + ses + oturum/HUD güncellemesi.
    this.on("levelUp", (data) => {
      if (this.scene.showLevelUp) this.scene.showLevelUp(data || {});
    });

    // Sunucu terminalinden /reset-server: istemci dünyayı baştan kurar.
    this.on("worldReset", (data) => {
      if (this.scene.applyWorldReset) this.scene.applyWorldReset(data || {});
    });

    this.on("currentPlayers", (players) => {
      const self = this.socket.id;
      for (const player of Object.values(players || {})) {
        if (player.id !== self) this.addRemotePlayer(player);
      }
    });

    this.on("playerJoined", (info) => this.addRemotePlayer(info));

    this.on("playerMoved", (info) => {
      const remote = this.remotePlayers.get(info.id);
      if (remote)
        remote.setServerPosition(
          info.x,
          info.y,
          info.facingLeft,
          info.anim,
          info.hold,
          info.heldItem,
          info.bow,
        );
    });

    // Sunucu ölüm nedenini ayrıca yollar (örn. istemci kendi ölümünü bildirdiyse).
    this.on("playerDied", (info) => {
      if (this.scene && typeof this.scene.onPlayerDied === "function") {
        this.scene.onPlayerDied(info || {});
      }
    });

    this.on("playerNameSet", (info) => {
      if (!info) return;
      if (this.socket && info.id === this.socket.id) {
        this.name = info.name;
        if (this.scene && typeof this.scene.applyLocalName === "function") {
          this.scene.applyLocalName(info.name);
        }
        return;
      }
      const remote = this.remotePlayers.get(info.id);
      if (!remote) return;
      remote.setName(info.name);
      if (info.char) remote.setCharacter(info.char);
    });

    this.on("playerLeft", (id) => {
      const remote = this.remotePlayers.get(id);
      if (!remote) return;
      remote.destroy();
      this.remotePlayers.delete(id);
    });

    this.on("worldState", (state) => {
      if (this.scene.applyWorldState) this.scene.applyWorldState(state);
    });

    // Sunucu düşman + mermi snapshot'ı yollar: { t, enemies, projectiles }.
    this.on("enemiesUpdate", (payload) => {
      if (this.scene.applyEnemiesUpdate) this.scene.applyEnemiesUpdate(payload);
    });

    // Düşman öldürüldü: kısa dağılma efekti + ses (sunucu genel yayını).
    this.on("enemyKilled", (payload) => {
      if (this.scene.onEnemyKilled) this.scene.onEnemyKilled(payload || {});
    });

    // Vahşi hayat karesi: { t, animals: [...] } (hayvanlar sunucuda yaşar).
    this.on("animalsState", (payload) => {
      if (this.scene.applyAnimalsUpdate) this.scene.applyAnimalsUpdate(payload);
    });

    // Av vuruşunun sunucu onayı: hasar/öldürme bilgisi.
    this.on("animalHit", (payload) => {
      if (this.scene.onAnimalHit) this.scene.onAnimalHit(payload);
    });

    // Okçuluk olayları: atış sesi, isabet efekti ve eksik ok/kırık yay uyarısı.
    this.on("arrowShot", (payload) => {
      if (this.scene.onArrowShot) this.scene.onArrowShot(payload);
    });

    this.on("arrowHit", (payload) => {
      if (this.scene.onArrowHit) this.scene.onArrowHit(payload);
    });

    this.on("bowError", (payload) => {
      if (this.scene.onBowError) this.scene.onBowError(payload);
    });

    this.on("objectRemoved", (data) => {
      if (this.scene.handleRemoteObjectRemoved)
        this.scene.handleRemoteObjectRemoved(data.kind, data.id);
    });

    this.on("playerHealthUpdate", (info) => {
      if (!info) return;
      const remote = this.remotePlayers.get(info.id);
      if (remote && remote.setHealth) {
        remote.setHealth(info.health, info.maxHealth);
        return;
      }
      // Kendi canimiz: /player set health ile sunucuda degistirilmis olabilir.
      // Dogrudan uygulanir (setHealth echo paketi gondermesin diye).
      if (info.id === this.socket.id && this.scene.player) {
        const player = this.scene.player;
        const max =
          Number(info.maxHealth) > 0
            ? Number(info.maxHealth)
            : player.maxHealth;
        const previous = Number(player.health);
        player.maxHealth = max;
        player.health = Math.max(0, Math.min(max, Number(info.health) || 0));
        // Hasar aldıysak kısa bir darbe sesi (aşırı sıklıkta çalmasın).
        const now = Date.now();
        if (player.health < previous && player.health > 0) {
          if (this.scene.spawnDamageText) {
            this.scene.spawnDamageText(player.x, player.y - 44, previous - player.health, 'player');
          }
          if (now - (this._lastHurtAt || 0) > 260) {
            this._lastHurtAt = now;
            if (this.scene.sfx && this.scene.sfx.hurt) this.scene.sfx.hurt();
          }
        }
        if (info.slow && player.applySlow) {
          player.applySlow(info.slow.multiplier, info.slow.durationMs);
        }
        if (this.scene.hud && this.scene.hud.setHealth) {
          this.scene.hud.setHealth(player.health, player.maxHealth);
        }
        if (this.scene.onLocalHealthChanged) {
          this.scene.onLocalHealthChanged(player.health, player.maxHealth, info.cause || null);
        }
      }
    });

    // Oyuncu isinlama (/tp): kendimiz veya uzak oyuncu icin konum aninda uygulanir.
    this.on("playerTeleport", (info) => {
      if (!info) return;
      const x = Number(info.x) || 0;
      const y = Number(info.y) || 0;
      const selfId = this.socket && this.socket.id;
      if (info.id === selfId) {
        const player = this.scene.player;
        if (player) {
          player.setPosition(x, y);
          if (info.respawn && player.playRespawn && player.animState !== ANIM_STATE.RESPAWN) {
            player.playRespawn();
          }
          if (this.scene.movementSync) this.scene.movementSync.reset();
          if (this.scene.playerNameText) this.scene.playerNameText.setPosition(x, y - 44);
        }
        return;
      }
      const remote = this.remotePlayers.get(info.id);
      if (!remote) return;
      if (remote.teleport) remote.teleport(x, y, Boolean(info.respawn));
      else {
        remote.targetX = x;
        remote.targetY = y;
        if (info.respawn) remote.animState = ANIM_STATE.RESPAWN;
      }
    });

    // Dokunulmazlik (/invincible): sunucu durumunu istemciye yansitir.
    this.on("playerInvincibleUpdate", (info) => {
      if (!info) return;
      const invincible = Boolean(info.invincible);
      const selfId = this.socket && this.socket.id;
      if (info.id === selfId) {
        if (this.scene.player) this.scene.player.invincible = invincible;
        return;
      }
      const remote = this.remotePlayers.get(info.id);
      if (remote) remote.invincible = invincible;
    });

    // Yönetici (op) yetkisi: Shift ile zaman hızlandırma gibi işlemler
    // yalnızca yetkili oyuncularda çalışır.
    this.on("adminState", (state) => {
      this.isAdmin = Boolean(state && state.isAdmin);
      if (this.scene && this.scene.dayNight) {
        this.scene.dayNight.setAdmin(this.isAdmin);
      }
    });

    // Debug durumu (hitbox/grid/ray/ai) sunucudan gelen tek olayla senkronlanir.
    this.on("debugState", (state) => {
      if (this.scene.debugOverlay) {
        this.scene.debugOverlay.setDebugState(state || {});
      }
    });

    // Eski olaylar (geriye donuk uyumluluk): tek bayragi gunceller.
    this.on("debugCollider", (data) => {
      if (this.scene.debugOverlay) {
        this.scene.debugOverlay.setHitboxVisible(Boolean(data && data.visible));
      }
    });
    this.on("debugTile", (data) => {
      if (this.scene.debugOverlay) {
        this.scene.debugOverlay.setGridVisible(Boolean(data && data.visible));
      }
    });

    this.on("inventoryState", (state) => {
      if (this.scene.applyInventoryState) this.scene.applyInventoryState(state);
    });

    // Üretim reddedildi (ör. kamp ateşinden uzaklaştın): panelde nedenini göster.
    this.on("craftFailed", (data) => {
      if (this.scene.onCraftResult) this.scene.onCraftResult(data);
    });

    this.on("dropsSpawned", (data) => {
      if (this.scene.drops) this.scene.drops.spawnMany(data.drops, 900);
    });

    this.on("dropRemoved", (data) => {
      if (this.scene.drops) this.scene.drops.remove(data.id);
    });

    this.on("pickupResult", (result) => {
      if (this.scene.drops && this.scene.drops.handlePickupResult) {
        this.scene.drops.handlePickupResult(result);
      }
    });

    this.on("pickResult", (result) => {
      if (this.scene.drops && this.scene.drops.handlePickResult) {
        this.scene.drops.handlePickResult(result);
      }
    });

    this.on("objectPlaced", (data) => {
      if (this.scene.placed) this.scene.placed.add(data);
      if (this.scene.sfx && this.scene.sfx.place) this.scene.sfx.place();
    });

    this.on("placedRemoved", (data) => {
      if (this.scene.placed) this.scene.placed.remove(data && data.id);
    });

    // Tüketilebilir eşya kullanıldı: enerjiyi yerel oyuncuya uygula, ses çal.
    // Altın kazanıldı (düşman ödülü vb.): kısa bildirim + ses.
    this.on("goldGained", (data) => {
      if (!data) return;
      if (this.scene.onGoldGained) this.scene.onGoldGained(data);
    });

    // Dükkan satın alma sonucu (başarılı/başarısız) panele iletilir.
    this.on("shopResult", (data) => {
      if (this.scene.onShopResult) this.scene.onShopResult(data);
    });

    // Oyuncu takası olayları: durum Change doğrulanmış hâliyle gelir.
    this.on("tradeIncoming", (data) => {
      if (this.scene.onTradeIncoming) this.scene.onTradeIncoming(data);
    });
    this.on("tradeState", (data) => {
      if (this.scene.onTradeState) this.scene.onTradeState(data);
    });
    this.on("tradeNotice", (data) => {
      if (this.scene.onTradeNotice) this.scene.onTradeNotice(data);
    });
    this.on("tradeDone", (data) => {
      if (this.scene.onTradeDone) this.scene.onTradeDone(data);
    });
    this.on("tradeClosed", (data) => {
      if (this.scene.onTradeClosed) this.scene.onTradeClosed(data);
    });

    // Balık tutuldu: ses + kısa bildirim. Altın Sazan daha parlak bir fanfarla gelir.
    this.on("fishCaught", (data) => {
      if (!data) return;
      if (this.scene.sfx) {
        if (data.itemId === "golden_fish" && this.scene.sfx.rareFishCatch) {
          this.scene.sfx.rareFishCatch();
        } else if (this.scene.sfx.fishCatch) {
          this.scene.sfx.fishCatch();
        }
      }
      if (this.scene.onFishCaught) this.scene.onFishCaught(data);
    });

    // Sandık içeriği: açık sandık paneli varsa tazelenir.
    this.on("chestState", (data) => {
      if (this.scene.chestPanel) this.scene.chestPanel.handleState(data);
    });

    this.on("itemConsumed", (data) => {
      if (!data) return;
      const player = this.scene.player;
      if (player && Number(data.energy) > 0 && player.setEnergy) {
        const max = Number(player.maxEnergy) > 0 ? Number(player.maxEnergy) : 100;
        player.setEnergy(Math.min(max, (Number(player.energy) || 0) + Number(data.energy)), max);
      }
      if (player && data.speedBoost && player.applySpeedBoost) {
        player.applySpeedBoost(data.speedBoost.multiplier, data.speedBoost.durationMs);
      }
      if (player && data.damageBoost && player.applyDamageBoost) {
        player.applyDamageBoost(data.damageBoost.multiplier, data.damageBoost.durationMs);
      }
      if (player && data.damageReduction) {
        player.armorMultiplier = Math.max(0.1, Math.min(1, Number(data.damageReduction.multiplier) || 1));
        player.armorUntil = Date.now() + Math.max(0, Number(data.damageReduction.durationMs) || 0);
      }
      if (this.scene.sfx && this.scene.sfx.consume) this.scene.sfx.consume();
      if (this.scene.onItemConsumed) this.scene.onItemConsumed(data);
    });

    // Tüketim reddi (bekleme süresi dolmadı veya eşya bitti): kullanıcıya bildir.
    this.on("consumeFailed", (data) => {
      if (this.scene.onConsumeFailed) this.scene.onConsumeFailed(data || {});
    });

    this.on("mapPing", (data) => {
      if (this.scene && typeof this.scene.onMapPing === 'function') this.scene.onMapPing(data);
    });

    this.on("timeState", (state) => {
      if (this.scene.dayNight) this.scene.dayNight.syncTime(state);
      if (this.scene.weather && typeof this.scene.weather.syncState === 'function') {
        this.scene.weather.syncState(state && state.weather);
      }
    });
  }

  addRemotePlayer(info) {
    if (!info || !info.id) return;
    if (this.remotePlayers.has(info.id)) return;
    const remote = new RemotePlayer(
      this.scene,
      info.id,
      info.x,
      info.y,
      info.name || "Oyuncu",
      info.char,
    );
    if (info.health !== undefined && remote.setHealth) {
      remote.setHealth(info.health, info.maxHealth);
    }
    if (info.heldItem) remote.setHeldItem(info.heldItem);
    if (info.bow) remote.bow = info.bow;
    if (info.invincible !== undefined) remote.invincible = Boolean(info.invincible);
    this.remotePlayers.set(info.id, remote);
  }

  sendMove(x, y, facingLeft, anim, hold, heldItem, energy, bow = null) {
    this.emit("playerMove", { x, y, facingLeft, anim, hold, heldItem, energy, bow });
  }

  sendHealth(health, maxHealth) {
    this.emit("playerHealth", { health, maxHealth });
  }

  // Düşmana vurma isteği: mesafe/bekleme/hasar sunucuda doğrulanır.
  sendAttack(enemyId) {
    this.emit("playerAttack", { enemyId });
  }

  // Av vuruşu isteği: hayvanlar da sunucu yetkili (mesafe/bekleme/hasar).
  sendAttackAnimal(targetId) {
    this.emit("animalAttack", { targetId });
  }

  // Oyuncuya vurma isteği (PvP): hedef ölürse envanteri yarısı düşer.
  sendAttackPlayer(targetId) {
    this.emit("playerAttackPlayer", { targetId });
  }

  // Ok atışı isteği: hedef koordinatı, germe oranı (0..1) ve scroll menzil sınırı sunucuya gider.
  sendShootArrow(targetX, targetY, charge, rangeLimit = null) {
    this.emit("playerShootArrow", { targetX, targetY, charge, rangeLimit });
  }

  // Ölüm bildirimi: yerel/istemci kaynaklı ölümde envanter düşürme tetiklensin.
  sendDeath(x, y) {
    this.emit("playerDeath", { x, y });
  }

  // Yere nesne koyma / geri alma (ör. kamp ateşi).
  sendPlace(itemId, x, y) {
    this.emit("place", { itemId, x, y });
  }

  sendRemovePlaced(id) {
    this.emit("removePlaced", { id });
  }

  // Tüketilebilir eşya kullan (ör. çilek yemek).
  sendConsume(itemId) {
    this.emit("consume", { itemId });
  }

  // Dükkandan ürün satın al (sunucu fiyatı ve bakiyeyi doğrular).
  sendShopBuy(id) {
    this.emit("shopBuy", { id });
  }

  // Dükkana eşya sat (sunucu envanteri ve fiyatı doğrular).
  sendShopSell(itemId, count = 1) {
    this.emit("shopSell", { itemId, count });
  }

  // Başarımlar paneli için ilerleme sayaçlarını ister.
  sendAchievementsProgress() {
    this.emit("achievementsProgress", {});
  }

  // Balık tutma denemesi (olta + su kenarı şartı istemcide kontrol edilir).
  sendFish() {
    this.emit("fish", {});
  }

  // Envanteri sırala (sunucu yetkili).
  sendSortInventory() {
    this.emit("sortInventory", {});
  }

  // Sunucu yetkili envanter taşıma: kalıcı sürükleme kipi.
  sendInventoryLift(index, half = false) {
    this.emit("inventoryLift", { index, half: Boolean(half) });
  }

  sendInventoryPlace(index, one = false) {
    this.emit("inventoryPlace", { index, one: Boolean(one) });
  }

  sendInventoryCancel() {
    this.emit("inventoryCancel", {});
  }

  sendInventoryDrop(x, y) {
    this.emit("inventoryDrop", { x, y });
  }

  // Sandık açma ve eşya aktarma.
  sendChestOpen(id) {
    this.emit("chestOpen", { id });
  }

  sendChestStore(id, slotIndex) {
    this.emit("chestStore", { id, slotIndex });
  }

  sendChestTake(id, slotIndex) {
    this.emit("chestTake", { id, slotIndex });
  }

  // Görünür dünya ölçüsü: düşmanlar bu alanın dışında doğar.
  sendViewport(width, height) {
    this.emit("viewport", { width, height });
  }

  // Dünya nesnesi kaldırıldı (kesilen ağaç, toplanan taş, akan kaya…).
  sendObjectRemoved(kind, id) {
    this.emit("objectRemoved", { kind, id });
  }

  // Kesme tamamlandı: sunucu nesneyi kaldırır, düşenleri üretir ve yayınlar.
  sendHarvest(kind, id, x, y) {
    this.emit("harvest", { kind, id, x, y });
  }

  sendPick(itemId) {
    this.emit("pick", { itemId });
  }

  // Yere eşya bırakma (soyutlama/breakdown) — her bırakılan eşya ayrı drop olur.
  sendDrop(itemId, n, x, y) {
    this.emit("drop", { itemId, n, x, y });
  }

  sendPickupDrop(id, ids) {
    const payload = { id };
    if (Array.isArray(ids) && ids.length) payload.ids = ids;
    this.emit("pickup", payload);
  }

  sendTimeSkip(ms) {
    this.emit("timeSkip", { ms });
  }

  // Harita işaretçisi (orta fare): konum/mesafe/bekleme sunucuda doğrulanır.
  sendPing(x, y) {
    this.emit("mapPingRequest", { x, y });
  }

  // Sohbet: sunucu mesajı doğrular, yayar ve son mesajları saklar.
  sendChat(kind, text, to) {
    this.emit("chatSend", { kind, text, to });
  }

  // Üretim: tarif kimliği + slot içeriği sunucuya gider, sonuç inventoryState ile döner.
  sendCraft(recipeId, slots) {
    this.emit("craft", { recipeId, slots });
  }

  requestChatHistory() {
    this.emit("chatRequest");
  }

  // Oyuncu takası: tüm işlemler sunucuda doğrulanır; panel yalnızca
  // sunucudan gelen tradeState/tradeClosed durumlarını çizer.
  sendTradeRequest(to) {
    this.emit("tradeRequest", { to });
  }

  sendTradeRespond(from, accept) {
    this.emit("tradeRespond", { from, accept: Boolean(accept) });
  }

  sendTradeOffer(itemId, count) {
    this.emit("tradeOffer", { itemId, count });
  }

  sendTradeOfferRemove(index, count) {
    this.emit("tradeOfferRemove", { index, count });
  }

  sendTradeClearOffers() {
    this.emit("tradeClearOffers", {});
  }

  sendTradeAccept(accept) {
    this.emit("tradeAccept", { accept: Boolean(accept) });
  }

  sendTradeCancel() {
    this.emit("tradeCancel", {});
  }

  update() {
    this.remotePlayers.forEach((remote) => remote.interpolate());
  }
}
