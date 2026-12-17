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
    this.remotePlayers = new Map();
    // Yönetici (op) yetkisi sunucudan adminState olayıyla gelir.
    this.isAdmin = false;
    // Sunucu yoksa yerel mod aynı olayları üretir; oyun tek kişilik devam eder.
    this.socket = this._connect();
    this._bindEvents();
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
        );
    });

    this.on("playerNameSet", (info) => {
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
        player.maxHealth = max;
        player.health = Math.max(0, Math.min(max, Number(info.health) || 0));
        if (this.scene.hud && this.scene.hud.setHealth) {
          this.scene.hud.setHealth(player.health, player.maxHealth);
        }
        if (this.scene.onLocalHealthChanged) {
          this.scene.onLocalHealthChanged(player.health, player.maxHealth);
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
          if (this.scene.movementSync) this.scene.movementSync.reset();
          if (this.scene.playerNameText) this.scene.playerNameText.setPosition(x, y - 44);
        }
        return;
      }
      const remote = this.remotePlayers.get(info.id);
      if (!remote) return;
      if (remote.teleport) remote.teleport(x, y);
      else {
        remote.targetX = x;
        remote.targetY = y;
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

    this.on("dropsSpawned", (data) => {
      if (this.scene.drops) this.scene.drops.spawnMany(data.drops, 900);
    });

    this.on("dropRemoved", (data) => {
      if (this.scene.drops) this.scene.drops.remove(data.id);
    });

    this.on("timeState", (state) => {
      if (this.scene.dayNight) this.scene.dayNight.syncTime(state);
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
    if (info.invincible !== undefined) remote.invincible = Boolean(info.invincible);
    this.remotePlayers.set(info.id, remote);
  }

  sendMove(x, y, facingLeft, anim, hold, heldItem, energy) {
    this.emit("playerMove", { x, y, facingLeft, anim, hold, heldItem, energy });
  }

  sendHealth(health, maxHealth) {
    this.emit("playerHealth", { health, maxHealth });
  }

  // Düşmana vurma isteği: mesafe/bekleme/hasar sunucuda doğrulanır.
  sendAttack(enemyId) {
    this.emit("playerAttack", { enemyId });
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

  sendPickupDrop(id) {
    this.emit("pickup", { id });
  }

  sendTimeSkip(ms) {
    this.emit("timeSkip", { ms });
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

  update() {
    this.remotePlayers.forEach((remote) => remote.interpolate());
  }
}
