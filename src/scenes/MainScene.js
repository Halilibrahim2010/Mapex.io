// Oyun sahnesi: yalnızca sistemleri kurar ve her frame onları çalıştırır.
// Oyun mantığı sistemlerde (world/, systems/, ui/) yaşar; sahne ince kalır.
import { getGameData, statsList, getCharacters, getCombatDefs } from '../core/ObjectDefs.js';
import { consumeStartRequest } from '../core/StartRequest.js';
import { WorldGenerator } from '../core/WorldGenerator.js';
import { safeSpawnPoint } from '../world/SpawnPoint.js';
import { TerrainSystem } from '../systems/TerrainSystem.js';
import { InteractionSystem } from '../systems/InteractionSystem.js';
import { DropSystem } from '../systems/DropSystem.js';
import { AmbienceSystem } from '../systems/AmbienceSystem.js';
import { EnemySystem } from '../systems/EnemySystem.js';
import { NetworkManager } from '../network/NetworkManager.js';
import { MovementSync } from '../network/MovementSync.js';
import { GroundLayer, GROUND_KIND } from '../world/GroundLayer.js';
import { InventoryUi } from '../ui/InventoryUi.js';
import { ObjectLayer } from '../world/ObjectLayer.js';
import { DayNightCycle } from '../world/DayNightCycle.js';
import { Player } from '../entities/Player.js';
import { SoundFX } from '../core/SoundFX.js';
import { Hud } from '../ui/Hud.js';
import { PauseMenu } from '../ui/PauseMenu.js';
import { DeathScreen } from '../ui/DeathScreen.js';
import { InventoryView } from '../ui/InventoryView.js';
import { CraftingView } from '../ui/CraftingView.js';
import { Inventory } from '../core/Inventory.js';
import { SettingsPanel } from '../ui/SettingsPanel.js';
import { UI_DEPTH } from '../ui/uiDepth.js';
import { getSettings, onSettingsChange, keyCodeName } from '../core/GameSettings.js';
import { ChatService } from '../chat/ChatService.js';
import { ChatBox } from '../chat/ChatBox.js';
import { ChatNotice } from '../chat/ChatNotice.js';
import { DebugOverlay } from '../debug/DebugOverlay.js';
import { applySessionState } from '../account/index.js';

const CURSOR_TIP_OFFSET_X = -6;
const CURSOR_TIP_OFFSET_Y = -10;

// 'Enter' gibi adları Phaser'ın tuş adlarına çevirir (ayarlarda öyle saklanır).
const KEY_NAME_ALIASES = { Enter: 'ENTER', Escape: 'ESC', ' ': 'SPACE' };

// Klavye olayındaki tuşu ayarlardaki KeyCodes adına çevirir (ör. 'ENTER').
function keyNameOfEvent(event) {
  const alias = KEY_NAME_ALIASES[event.key];
  if (alias) return alias;
  return keyCodeName(event.keyCode);
}

export class MainScene extends Phaser.Scene {
  constructor() {
    super({ key: 'MainScene' });
    this.removedByKind = {};
    this.clickEffects = [];
    this.chopCursor = null;
    this.isStarted = false;
    this.lastAttackAt = -Infinity;
    this.dead = false;
    this.deathScreen = null;
  }

  create() {
    const data = getGameData();
    this.TILE_SIZE = data.tileSize;
    this.CHUNK_SIZE = data.chunkSize;
    this.RENDER_DISTANCE = 2;
    this.menuOpen = false;
    this.inventoryOpen = false;
    this.settingsOpen = false;
    this.chatOpen = false;
    this.sfx = new SoundFX();

    this.generator = new WorldGenerator(data.chunkSize, data.tileSize);
    this.terrain = new TerrainSystem(this.generator);
    // Nesneler suya spawn olamaz: jeneratör su kontrolünü terrain'den alır.
    this.generator.isWaterAt = (x, y) => this.terrain.isWaterAt(x, y);

    const spawn = this._safeSpawnPoint();
    this.player = new Player(this, spawn.x, spawn.y);
    // Ana menüde arka planda sadece harita görünsün: karakter oyun başlayana dek gizli.
    this.player.setVisible(false);
    this.cameras.main.setRoundPixels(true);
    this.cameras.main.startFollow(this.player, true, 1, 1);

    this.ground = new GroundLayer(this, this.generator, this.terrain, this._removedSet(GROUND_KIND));
    this.layer = new ObjectLayer(this, this.generator, this.terrain, this.removedByKind);
    this.drops = new DropSystem(this);
    this.interactions = new InteractionSystem(this, this.layer);
    this.enemySystem = new EnemySystem(this);
    this.inventory = new Inventory();
    this.inventoryView = new InventoryView(this);
    this.inventoryView.createHotbar(5);
    // Üretim paneli: envanterin sağında açılır, sahneye üretim kararını sorar.
    this.craftingView = new CraftingView(this, this.inventoryView);
    this.inventoryView.craftingView = this.craftingView;
    this.craftingView.onCraft = (recipeId, slots) => this.craftItem(recipeId, slots);

    this.hud = new Hud(this);
    this.hud.create();
    if (this.player) {
      this.hud.setEnergy(this.player.energy, this.player.maxEnergy);
    }
    this.pauseMenu = new PauseMenu(this, {
      onOpenInventory: () => this.toggleInventory(),
      onStateChange: (open) => { this.menuOpen = open; }
    });
    this.deathScreen = new DeathScreen(this, {
      onMainMenu: () => window.location.reload(),
      onRespawn: () => this.respawnPlayer()
    });
    this.dayNight = new DayNightCycle(this);
    this.dayNight.create();
    this.ambience = new AmbienceSystem(this, this.terrain);
    this.settingsPanel = new SettingsPanel(this);

    this._bindInput();
    this.ground.update(0, 0);
    this.layer.update(0, 0);

    this.scale.on('resize', (gameSize) => {
      const w = gameSize.width;
      const h = gameSize.height;
      if (this.dayNight) this.dayNight.refreshSize(w, h);
      if (this.inventoryView) this.inventoryView.layoutHotbar(w, h);
      if (this._layoutChatUi) this._layoutChatUi();
      // Ekran ölçüsü değişti: sunucuya yeni görünür alanı bildir.
      this.sendViewport();
    });

    // Menü, oyun sahnesi hazır olmadan tıklandıysa bekleyen isteği şimdi uygula;
    // aksi halde sonraki tıklamayı bekle.
    consumeStartRequest((name, char, session, serverAddress) => this.startGame(name, char, session, serverAddress));
  }

  // Doğuş noktası mantığı world/SpawnPoint.js içinde (engel + su kontrolü).
  _safeSpawnPoint() {
    return safeSpawnPoint(this.generator, this.terrain, this.TILE_SIZE);
  }


  preload() {
    // Asset yükleme PreloadScene'de tamamlanır (JSON'dan türetilir).
  }

  _removedSet(kind) {
    if (!this.removedByKind[kind]) this.removedByKind[kind] = new Set();
    return this.removedByKind[kind];
  }

  _bindInput() {
    this.input.setDefaultCursor('url(assets/cross.png) 25 25, default');
    this.input.on('pointerdown', (pointer) => this._pointerDown(pointer));
    this.input.on('pointerup', () => this.interactions.pointerUp());
    this.input.on('pointermove', (pointer) => this._pointerMove(pointer));
    // Tek klavye dinleyicisi: sohbet acikken tuslar sohbete, degilse oyuna gider.
    this.input.keyboard.on('keydown', (event) => this._handleKeydown(event));
  }

  // Odak sirasi: sohbet > envanter > sohbet kisayolu. Sohbet acikken oyun
  // tuslari (hareket, envanter, kesme) calismaz; yazi yazma onceliklidir.
  _handleKeydown(event) {
    if (this.dead) return;
    if (this.chatBox && this.chatBox.handleKeydown(event)) return;
    if (this._handleInventoryKeys(event)) return;
    if (!this.chatOpen && !this.menuOpen && !this.settingsOpen) {
      if (event.key >= '1' && event.key <= '5') {
        const index = parseInt(event.key, 10) - 1;
        if (this.inventoryView && this.inventoryView.hotbar) {
          this.inventoryView.selectHotbar(index);
          if (this.player) this.player.setHeldItem(this.inventoryView.selectedHotbarItem);
        }
      }
    }
    this._handleChatToggle(event);
  }

  _handleChatToggle(event) {
    if (!this.chatBox) return;
    if (this.menuOpen || this.settingsOpen) return;
    const wanted = getSettings().keys.chatOpen;
    const name = keyNameOfEvent(event);
    if (!name || name !== wanted) return;
    this.chatBox.toggle();
  }

  _worldPoint(pointer) {
    return {
      x: pointer.x + this.cameras.main.scrollX,
      y: pointer.y + this.cameras.main.scrollY
    };
  }

  _pointerDown(pointer) {
    if (this.dead || this.menuOpen || this.inventoryOpen || this.settingsOpen || this.chatOpen) return;
    const point = this._worldPoint(pointer);
    const cursorX = point.x + CURSOR_TIP_OFFSET_X;
    const cursorY = point.y + CURSOR_TIP_OFFSET_Y;
    this.chopCursor = { x: cursorX, y: cursorY };
    // Düşmana tıklandıysa kesme başlatma: yakınsa yumruk at.
    const enemy = this.enemySystem ? this.enemySystem.pickAt(point.x, point.y) : null;
    if (enemy) {
      if (this.interactions.holdTarget) this.interactions.cancel();
      this.spawnClickEffect(cursorX, cursorY);
      this._attackEnemy(enemy);
      return;
    }
    this.spawnClickEffect(cursorX, cursorY);
    this.interactions.pointerDown(cursorX, cursorY);
    // Rastgele bir yere tıklanınca (kesilecek nesne yoksa) düşmana saldırır
    // gibi yumruk at: aynı bekleme süresi ve enerji maliyeti geçerli.
    if (!this.interactions.holdTarget) {
      this._punchAt(point.x);
    }
  }

  _punchEnergyCost() {
    const attack = (getCombatDefs().player || {}).attack || {};
    const configured = Number(attack.punchCost ?? attack.energyCost);
    if (Number.isFinite(configured) && configured >= 0) return configured;
    return this.player && this.player.energyConfig
      ? this.player.energyConfig.punchCost
      : 5;
  }

  _punchCooldownMs() {
    const attack = (getCombatDefs().player || {}).attack || {};
    const configured = Number(attack.cooldownMs);
    return Number.isFinite(configured) && configured > 0 ? configured : 420;
  }

  // Rastgele tıklama: yalnızca enerji ve bekleme süresi uygunsa yumruk atar.
  _punchAt(worldX) {
    if (!this.player) return false;
    const now = this.time.now;
    if (now - this.lastAttackAt < this._punchCooldownMs()) return false;
    const cost = this._punchEnergyCost();
    if (!this.player.canSpendEnergy(cost)) return false;
    if (!this.player.spendEnergy(cost)) return false;
    this.lastAttackAt = now;
    this.player.faceToward(worldX);
    this.player.triggerAttack();
    return true;
  }

  // Tıklanan düşmana yakın mesafedeyse yumruk animasyonu + sunucu isteği.
  _attackEnemy(enemy) {
    if (!enemy || !this.player) return false;
    const attack = (getCombatDefs().player || {}).attack || {};
    const range = Number(attack.range) || 95;
    const now = this.time.now;
    this.player.faceToward(enemy.x);
    const distance = Math.hypot(enemy.x - this.player.x, enemy.y - this.player.y);
    if (distance > range) return false;
    if (now - this.lastAttackAt < this._punchCooldownMs()) return false;
    const cost = this._punchEnergyCost();
    if (!this.player.canSpendEnergy(cost)) return false;
    if (!this.player.spendEnergy(cost)) return false;
    this.lastAttackAt = now;
    this.player.triggerAttack(attack.animationDurationMs);
    if (this.network && this.network.sendAttack) {
      this.network.sendAttack(enemy.id);
    }
    return true;
  }

  // Yerel oyuncunun canı değiştiğinde (sunucu hasarı veya yerel güncelleme):
  // can sıfıra düşerse ölüm ekranını açar.
  onLocalHealthChanged(health) {
    if (!this.isStarted) return;
    if (Number(health) <= 0) {
      this._triggerDeath();
      return;
    }
    // Sunucu canı yeniden yükselttiyse (örn. debug komutu) ölüm ekranını kapat.
    if (this.dead && this.deathScreen && this.deathScreen.isOpen) {
      this.dead = false;
      this.deathScreen.destroy();
      this.sendViewport();
    }
  }

  _triggerDeath() {
    if (this.dead) return;
    this.dead = true;
    if (this.player) this.player.chopAnim = false;
    if (this.interactions && this.interactions.holdTarget) this.interactions.cancel();
    if (this.chatBox && this.chatBox.isOpen) this.chatBox.close();
    if (this.inventoryView && this.inventoryView.isOpen) {
      this.inventoryView.close();
      if (this.craftingView) this.craftingView.close();
      this.inventoryOpen = false;
    }
    if (this.settingsPanel && this.settingsPanel.open) {
      // Ayarlar pause menüsünden açıldıysa geri dönüş pause menüyü tekrar
      // açmasın: önce geri çağrıyı kaldır, sonra kapat.
      this.settingsPanel.onBack = null;
      this.settingsPanel.closePanel();
    }
    if (this.pauseMenu && this.pauseMenu.isOpen) this.pauseMenu.close();
    if (this.cameras && this.cameras.main && this.cameras.main.flash) {
      this.cameras.main.flash(320, 150, 0, 0);
    }
    if (!this.deathScreen) {
      this.deathScreen = new DeathScreen(this, {
        onMainMenu: () => window.location.reload(),
        onRespawn: () => this.respawnPlayer()
      });
    }
    this.deathScreen.show();
  }

  // Ölüm ekranındaki "Tekrar Doğma": canı doldur, sunucuya bildir, ekranı kapat.
  respawnPlayer() {
    if (!this.dead) return;
    this.dead = false;
    if (this.deathScreen) this.deathScreen.destroy();
    if (this.player) {
      const max = this.player.maxHealth > 0 ? this.player.maxHealth : 100;
      this.player.setHealth(max, max);
      this.player.setEnergy(this.player.maxEnergy, this.player.maxEnergy);
    }
    this.lastAttackAt = -Infinity;
    this.sendViewport();
  }

  // Görünür dünya alanını (kamera viewport) sunucuya bildirir.
  sendViewport() {
    if (!this.network || !this.network.sendViewport) return;
    const cam = this.cameras.main;
    const zoom = cam.zoom > 0 ? cam.zoom : 1;
    const view = cam.worldView;
    const width = view && view.width > 0 ? view.width : cam.width / zoom;
    const height = view && view.height > 0 ? view.height : cam.height / zoom;
    this.network.sendViewport(width, height);
  }

  _pointerMove(pointer) {
    const point = this._worldPoint(pointer);
    this.chopCursor = { x: point.x + CURSOR_TIP_OFFSET_X, y: point.y + CURSOR_TIP_OFFSET_Y };
    this.interactions.pointerMove(this.chopCursor.x, this.chopCursor.y);
  }

  // Oyuncu adı ve karakteri menüden gelir; ağ bağlantısı burada kurulur.
  // session: hesap katmanından gelen oturum nesnesi (misafir/kayıtlı/çevrimdışı).
  // Sahne bu nesnenin TÜRÜNÜ bilmez; yalnızca displayName ve economy okur.
  startGame(name, char, session, serverAddress) {
    if (this.isStarted) return;
    this.isStarted = true;
    // Ana menü önizlemesi bitiyor: karakter, konum/saat yazıları ve hotbar görünür.
    this.player.setVisible(true);
    this.hud.setVisible(true);
    this.dayNight.setClockVisible(true);
    this.inventoryView.setHotbarVisible(true);
    this.session = session || null;
    this.playerName = (name && String(name).trim()) || (this.session && this.session.displayName) || 'Oyuncu';
    const charCount = getCharacters().count;
    const charId = (char && char >= 1 && char <= charCount) ? char : 1;
    this.player.setCharacter(`char${charId}`);
    if (this.hud) {
      this.hud.setCharacter(`char${charId}`);
      this.hud.setHealth(this.player.health, this.player.maxHealth);
    }
    this.player.activateInput();
    this.playerNameText = this.add.text(this.player.x, this.player.y, this.playerName, {
      fontFamily: "Monocraft",
      fontSize: '20px',
      color: '#ffffff'
    }).setOrigin(0.5)
      .setShadow(1, 1, 'rgba(0, 0, 0, 0.6)', 2)
      .setDepth(10);

    // Debug katmani agdan once hazir olmali: sunucunun gonderdigi ilk
    // debugState (hitbox/grid/ray/ai) kacirilmaz.
    this.debugOverlay = new DebugOverlay(this);
    this.network = new NetworkManager(this, this.playerName, charId, this.session, serverAddress);
    this.sendViewport();
    // Ağ senkronu için gönderilen son değerler (gereksiz paket göndermemek için).
    this.inventoryUi = new InventoryUi(this);
    this.movementSync = new MovementSync(this);
    this.pauseMenu.bindEscapeKey();
    this._bindKeyActions();
    this._startChat();
  }

  // Sohbet: servis (ag), pencere (sol altta) ve bildirimler (ustte) birlikte kurulur.
  _startChat() {
    this.chat = new ChatService(this);
    this.chat.setPlayerName(this.playerName);
    this.chatBox = new ChatBox(this, this.chat.model, (text) => this.chat.send(text));
    this.chatBox.onOpenStateChange = (open) => this._onChatStateChange(open);
    this.chatNotice = new ChatNotice(this);
    this.chat.attach(this.network);
    this._layoutChatUi();
    this._chatKeyUnsubscribe = onSettingsChange(() => {
      this.chat.syncSettings();
    });
  }

  // Sunucu oturumu çözdüğünde (sessionState olayı) çağrılır. Sahne yalnızca
  // köprü görevi görür: veriyi oturum katmanına ve HUD'a iletir. "Kayıtlı mı
  // misafir mi" ayrımı burada YAPILMAZ — adaptörler zaten hallediyor.
  applySessionState(state) {
    if (!state) return;
    // storageKey sunucudan gelir: istemci ve sunucu aynı envanter anahtarını
    // kullanır (misafirde oturuma özel, kayıtlıda kullanıcı kimliği).
    applySessionState(state);
    if (this.session) {
      this.session.applyState(state);
      if (state.displayName) this.playerName = state.displayName;
    }
    if (this.hud) this.hud.setSession(state.economy ? state : this.session);
    if (this.sessionBarRefresh) this.sessionBarRefresh();
  }

  // Pencere açılıp kapanınca: oyun tuşları susturulur, bildirimler temizlenir.
  _onChatStateChange(open) {
    this.chatOpen = open;
    if (open && this.chatNotice) this.chatNotice.clear();
  }

  // Sohbet penceresi sol alt köşede durur; ekran ölçüsü değişince yeniden yerleşir.
  _layoutChatUi() {
    if (!this.chatBox) return;
    const origin = this.chatBox.origin();
    if (this.chatHint) this.chatHint.destroy();
    if (this.chatBox.open) this.chatBox.rebuild();
  }

  // Aksiyon tuşları Ayarlar'dan gelir; ayar değişince tuşlar canlı yeniden bağlanır.
  _bindKeyActions() {
    this._keyHandlers = {
      inventory: () => {
        if (!this.menuOpen && !this.settingsOpen && !this.chatOpen) this.toggleInventory();
      },
      pickup: () => {
        if (this.menuOpen || this.settingsOpen || this.chatOpen) return;
        this.interactions.pickUpNearby(this.drops);
      },
      dropItem: () => {
        if (this.menuOpen || this.settingsOpen || this.chatOpen) return;
        const entry = this.inventoryView.selectedEntry;
        if (this.inventoryView.isOpen && entry) this.dropItem(entry.slot.itemId, 1);
      }
    };
    this._attachAllKeys();
    // Ayar değişince tuşları yeniden bağla (panel kapandığında temizlenir).
    this._settingsUnsubscribe = onSettingsChange(() => this._rebindKeys());
  }

  // Tuş event adları Phaser'da 'keydown-<KeyCodes adı>' biçimindedir.
  _attachAllKeys() {
    this._attached = {};
    for (const [action, handler] of Object.entries(this._keyHandlers)) {
      const name = getSettings().keys[action];
      const eventName = 'keydown-' + name;
      this.input.keyboard.on(eventName, handler);
      this._attached[action] = { eventName, handler };
    }
  }

  _rebindKeys() {
    for (const { eventName, handler } of Object.values(this._attached || {})) {
      this.input.keyboard.removeListener(eventName, handler);
    }
    this._attachAllKeys();
  }

  // Sayı yaz + Enter: seçili slottan o kadar eşya yere bırakılır.
  // Tuşu işlediyse true döner (klavye yönlendirmesi buna göre karar verir).
  _handleInventoryKeys(event) {
    const view = this.inventoryView;
    if (!view.isOpen || view.selectedIndex === null) return false;
    if (/^[0-9]$/.test(event.key)) {
      if (view.dropBuffer.length < 3) {
        view.dropBuffer = (view.dropBuffer + event.key).replace(/^0+/, '') || '0';
      }
      return true;
    }
    if (event.key === 'Backspace') {
      view.dropBuffer = view.dropBuffer.slice(0, -1);
      return true;
    }
    if (event.key !== 'Enter') return false;
    const entry = view.selectedEntry;
    if (entry) this.dropItem(entry.slot.itemId, parseInt(view.dropBuffer, 10) || 0);
    view.dropBuffer = '';
    return true;
  }

  // Envanterden yere bırakma isteği: görsel hemen, doğrulama sunucudan.
  dropItem(itemId, count) {
    const amount = Math.max(0, Math.min(Math.floor(count), this.inventory.count(itemId)));
    if (amount === 0) return;
    this.drops.stageMany(itemId, amount, this.player.x, this.player.y);
    this.network.sendDrop(itemId, amount, this.player.x, this.player.y);
  }

  sendBreakdown(itemId, count, x, y) {
    this.drops.stageMany(itemId, count, x, y);
    this.network.sendDrop(itemId, count, x, y);
  }

  toggleInventory() {
    if (this.inventoryView.isOpen) {
      this.inventoryView.close();
      if (this.craftingView) this.craftingView.close();
      this.inventoryOpen = false;
      return;
    }
    if (this.menuOpen) this.closeMenu();
    this.inventoryOpen = true;
    this.inventoryView.open(this.inventoryItems());
    // Üretim düğmesi envanterin altına eklenir; basınca sağda paneller açılır.
    this.inventoryView.addCraftButton(() => this.toggleCrafting());
  }

  // Envanterin altındaki Üretim düğmesi: sağda tarif + üretim panelleri.
  toggleCrafting() {
    if (!this.inventoryView.isOpen) return;
    if (this.craftingView.isOpen) {
      this.craftingView.close();
      return;
    }
    this.craftingView.openPanel(this.inventoryView.panelBounds);
  }

  // Üretim isteği: sunucuya (veya yerel moda) gönderilir; sonuç
  // inventoryState ile gelir, slotlar o zaman boşaltılır.
  craftItem(recipeId, slots) {
    if (!this.network) return;
    if (this.network.sendCraft) {
      this.network.sendCraft(recipeId, slots);
    } else {
      this.network.emit('craft', { recipeId, slots });
    }
    // Yerel modda sonuç anında gelir; çok oyunculuda inventoryState beklenir.
    // Başarı varsayımıyla slotları hemen boşaltma: sunucu reddedebilir.
    // Bunun yerine CraftingView, envanter tazelenince sahneden haber alır.
    this._pendingCraft = { recipeId };
  }

  // Hotbar/envanter çizimi için sıralı liste (dolu slotlar).
  inventoryItems() {
    return this.inventoryUi.items();
  }

  // --- Sunucu olayları ---

  applyInventoryState(state) {
    if (!state) return;
    this.inventory.applyState(state.slots);
    this.stats = state.stats || {};
    if (state.drops) this.drops.applyState(state.drops);
    this.refreshUi();
    // Üretim sonucu geldi: bekleyen üretim varsa slotları boşalt.
    if (this._pendingCraft && this.craftingView && this.craftingView.isOpen) {
      this.craftingView.onCrafted();
    }
    this._pendingCraft = null;
  }

  applyWorldState(state) {
    if (!state) return;
    for (const item of state.removed || []) this.handleRemoteObjectRemoved(item.kind, item.id);
    if (state.drops) this.drops.applyState(state.drops);
    if (state.enemies && this.enemySystem) {
      this.enemySystem.sync({
        t: state.serverTime,
        enemies: state.enemies,
        projectiles: state.projectiles || []
      });
    }
  }

  // Sunucudan gelen snapshot: { t, enemies, projectiles } (eski dizi de olabilir).
  applyEnemiesUpdate(payload) {
    if (this.enemySystem) this.enemySystem.sync(payload || { enemies: [] });
  }

  refreshUi() {
    this.inventoryUi.refresh();
  }


  // Uzak oyuncu bir nesneyi kaldırdı: görseli sil, kütük varsa bırak.
  handleRemoteObjectRemoved(kind, id) {
    this._removedSet(kind).add(id);
    const record = this.layer.get(id);
    if (!record) {
      // Nesne bu istemcide kayıtlı değil: zemin ise chunk yeniden çizilir.
      if (kind === GROUND_KIND) {
        const chunk = this._chunkOf(id);
        this.ground.invalidate(chunk[0], chunk[1]);
      }
      return;
    }
    this.layer.remove(id);
    if (record.def.stump) this.sfx.treeBreak();
  }

  // id bicimi: "kind:chunkX,chunkY:index" -> chunk koordinatlarini verir.
  _chunkOf(id) {
    const match = new RegExp(String.raw`:(-?\d+),(-?\d+):`).exec(id);
    if (!match) return [0, 0];
    return [parseInt(match[1], 10), parseInt(match[2], 10)];
  }
  // --- Frame döngüsü ---

  update(time, delta) {
    if (this.player && !this.dead && !this.menuOpen && !this.inventoryOpen && !this.settingsOpen) {
      // Katmanlar önce tazelenir: çarpışma çözümü güncel collider'larla yapılmalı.
      this._updateLayers();
      this.player.update(delta);
      this.interactions.resolveCollisions();
      this.interactions.update(delta);
      this._syncNetwork();
      this._updateDepth();
    }
    if (this.enemySystem) this.enemySystem.update(delta);
    this.interactions.updateHover(this.drops);
    this.updateClickEffects();
    this.ground.updateWater(time);
    this.dayNight.update(delta);
    this.ambience.update(delta);
    if (this.inventoryView.isOpen) this.refreshUi();
    this._updateChat();
    if (this.deathScreen) this.deathScreen.update(delta);
    if (this.debugOverlay) this.debugOverlay.update();
  }

  // Sohbet: yeni mesaj çizimi (throttle) + bekleyen bildirimler.
  _updateChat() {
    if (!this.chatBox) return;
    this.chatBox.update();
    if (this.chatNotice) this.chatNotice.update();
    const notes = this.chat.model.takeNotifications();
    for (const note of notes) {
      if (this.chatBox.open) continue;  // pencere açıkken bildirim gerekmez
      this.chatNotice.push(note);
    }
  }

  _syncNetwork() {
    if (this.movementSync) this.movementSync.update();
  }

  _updateLayers() {
    const chunkPixels = this.CHUNK_SIZE * this.TILE_SIZE;
    const chunkX = Math.floor(this.player.x / chunkPixels);
    const chunkY = Math.floor(this.player.y / chunkPixels);
    this.ground.update(chunkX, chunkY);
    this.layer.update(chunkX, chunkY);
    this.hud.setPosition(
      Math.round(this.player.x / this.TILE_SIZE),
      Math.round(-this.player.y / this.TILE_SIZE)
    );
  }

  _updateDepth() {
    const feetDepth = this._sortDepth(this.player.y + 34);
    this.player.setDepth(feetDepth);
    if (this.playerNameText) this.playerNameText.setDepth(feetDepth);
    this.layer.refreshDepths();
  }

  _sortDepth(feetY) {
    return 3000 + Math.round(feetY - this.cameras.main.scrollY);
  }

  closeMenu() {
    this.pauseMenu.close();
  }

  setMenuInfo(text) {
    this.pauseMenu.setInfo(text);
  }

  // Sohbet açık/kapalı bilgisi: kısayollar bunu kontrol eder.
  setChatOpen(open) {
    this.chatOpen = Boolean(open);
  }

  // --- Tıklama efekti (büyüyen artı işareti) ---

  spawnClickEffect(worldX, worldY) {
    const graphics = this.add.graphics().setDepth(9000);
    this.clickEffects.push({ t: 0, dur: 0.32, g: graphics, wx: worldX, wy: worldY, s: 4.5 });
  }

  updateClickEffects() {
    if (!this.clickEffects.length) return;
    const dt = 1 / 60;
    const diagonal = 0.7071;
    for (let i = this.clickEffects.length - 1; i >= 0; i--) {
      const effect = this.clickEffects[i];
      effect.t += dt;
      const k = Math.min(effect.t / effect.dur, 1);
      const alpha = 1 - k;
      const inner = 1.5 + 2 * k;
      const outer = effect.s + 1.5 * k;
      effect.g.clear();
      effect.g.lineStyle(2.5, 0xffffff, alpha);
      for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        effect.g.lineBetween(
          effect.wx + sx * inner * diagonal, effect.wy + sy * inner * diagonal,
          effect.wx + sx * outer * diagonal, effect.wy + sy * outer * diagonal
        );
      }
      effect.g.lineStyle(1.5, 0xffffff, alpha * 0.5);
      effect.g.strokeCircle(effect.wx, effect.wy, 3 + 11 * k);
      if (k >= 1) {
        effect.g.destroy();
        this.clickEffects.splice(i, 1);
      }
    }
  }
}