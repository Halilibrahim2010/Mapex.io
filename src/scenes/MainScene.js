// Oyun sahnesi: yalnızca sistemleri kurar ve her frame onları çalıştırır.
// Oyun mantığı sistemlerde (world/, systems/, ui/) yaşar; sahne ince kalır.
import { getGameData, statsList, getCharacters, getCombatDefs, getEventsDefs, getFishingDefs, getObjectDef as getGameItemDef, getMenuBackgroundSettings, getEnemyDefs, getPingDefs } from '../core/ObjectDefs.js';
import { isRangedWeapon, meleeAttackProfile, isEnemyWindowActive, enemyWindowText, philosophyOf } from '../core/SharedRules.js';
import { consumeStartRequest } from '../core/StartRequest.js';
import { WorldGenerator } from '../core/WorldGenerator.js';
import { safeSpawnPoint } from '../world/SpawnPoint.js';
import { TerrainSystem } from '../systems/TerrainSystem.js';
import { InteractionSystem } from '../systems/InteractionSystem.js';
import { DropSystem } from '../systems/DropSystem.js';
import { PlacedSystem } from '../systems/PlacedSystem.js';
import { AmbienceSystem } from '../systems/AmbienceSystem.js';
import { WeatherSystem } from '../systems/WeatherSystem.js';
import { EnemySystem } from '../systems/EnemySystem.js';
import { AnimalSystem } from '../systems/AnimalSystem.js';
import { MenuBackdrop, clockTextToMinutes } from '../systems/MenuBackdrop.js';
import { NetworkManager } from '../network/NetworkManager.js';
import { MovementSync } from '../network/MovementSync.js';
import { GroundLayer, GROUND_KIND } from '../world/GroundLayer.js';
import { InventoryUi } from '../ui/InventoryUi.js';
import { ObjectLayer } from '../world/ObjectLayer.js';
import { sortedDepth } from '../world/Depth.js';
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
import { EventBanner } from '../ui/EventBanner.js';
import { AchievementsPanel } from '../ui/AchievementsPanel.js';
import { BestiaryPanel } from '../ui/BestiaryPanel.js';
import { HelpPanel } from '../ui/HelpPanel.js';
import { ChestPanel } from '../ui/ChestPanel.js';
import { ShopPanel } from '../ui/ShopPanel.js';
import { TradePanel } from '../ui/TradePanel.js';
import { Minimap } from '../ui/Minimap.js';
import { DebugOverlay } from '../debug/DebugOverlay.js';
import { applySessionState } from '../account/index.js';
import { hasSeenTutorial, markTutorialSeen, hasSeenHint, markHintSeen } from '../core/TutorialStorage.js';
import { collectDurabilityWarnings } from '../core/ToolDurability.js';
import { LowHealthOverlay } from '../ui/LowHealthOverlay.js';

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
    this.waterRipples = [];
    this.chopCursor = null;
    this.isStarted = false;
    this.lastAttackAt = -Infinity;
    this.dead = false;
    this.deathScreen = null;
    this.menuBackdrop = null;
    this.menuBackgroundConfig = null;
    this.menuScrollX = null;
    this.menuStartX = null;
    this.menuElapsedMs = 0;
    this.mapPings = [];
    this.mapPingGraphics = null;
    this._domBlockMiddle = null;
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
    this.achievementsOpen = false;
    this.bestiaryOpen = false;
    this.bestiaryKills = {};
    this.wildlifeKills = {};
    this.mapPings = [];
    this.mapPingGraphics = null;
    this._enemyWindowState = new Map();
    this._enemyWindowsReady = false;
    this.unlockedAchievements = new Set();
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
    this.placed = new PlacedSystem(this);
    this.interactions = new InteractionSystem(this, this.layer);
    this.enemySystem = new EnemySystem(this);
    this.animals = new AnimalSystem(this);
    this.inventory = new Inventory();
    this.inventoryView = new InventoryView(this);
    this.inventoryView.createHotbar(5);
    // Üretim paneli: envanterin sağında açılır, sahneye üretim kararını sorar.
    this.craftingView = new CraftingView(this, this.inventoryView);
    this.inventoryView.craftingView = this.craftingView;
    this.craftingView.onCraft = (recipeId, slots) => this.craftItem(recipeId, slots);

    this.hud = new Hud(this);
    this.hud.create();
    this.lowHealthOverlay = new LowHealthOverlay(this);
    this.lowHealthOverlay.create();
    // Üst şeritler: etkinlik / görev / başarım bildirimleri.
    this.eventBanner = new EventBanner(this);
    // Mini harita (oyun başlayınca görünür olur; M ile aç/kapa).
    this.minimap = new Minimap(this);
    this.minimap.create();
    if (this.player) {
      this.hud.setEnergy(this.player.energy, this.player.maxEnergy);
    }
    this.pauseMenu = new PauseMenu(this, {
      onOpenInventory: () => this.toggleInventory(),
      onOpenAchievements: () => this.toggleAchievements(),
      onOpenHelp: () => this.openHelp(),
      onOpenBestiary: () => this.toggleBestiary(),
      onOpenShop: () => this.openShop(true),
      onStateChange: (open) => { this.menuOpen = open; }
    });
    this.achievementsPanel = new AchievementsPanel(this);
    this.bestiaryPanel = new BestiaryPanel(this);
    this.helpPanel = new HelpPanel(this);
    this.chestPanel = new ChestPanel(this);
    this.shopPanel = new ShopPanel(this);
    this.tradePanel = new TradePanel(this);
    this.tradeOpen = false;
    this.deathScreen = new DeathScreen(this, {
      onMainMenu: () => this.returnToMainMenu(),
      onRespawn: () => this.respawnPlayer()
    });
    this.dayNight = new DayNightCycle(this);
    this.dayNight.create();
    this.ambience = new AmbienceSystem(this, this.terrain);
    this.weather = new WeatherSystem(this);
    this.weather.create();
    this.settingsPanel = new SettingsPanel(this);

    this._startMenuBackground();
    this._bindInput();
    this._installMiddleClickGuard();
    this._updateMenuLayers();

    this.scale.on('resize', (gameSize) => {
      const w = gameSize.width;
      const h = gameSize.height;
      if (this.dayNight) this.dayNight.refreshSize(w, h);
      if (this.minimap) this.minimap.layout(w, h);
      if (this.lowHealthOverlay) this.lowHealthOverlay.layout(w, h);
      if (this.inventoryView) this.inventoryView.layoutHotbar(w, h);
      if (this._layoutChatUi) this._layoutChatUi();
      // Ekran ölçüsü değişti: sunucuya yeni görünür alanı bildir.
      this.sendViewport();
    });

    // Menü, oyun sahnesi hazır olmadan tıklandıysa bekleyen isteği şimdi uygula;
    // aksi halde sonraki tıklamayı bekle.
    consumeStartRequest((name, char, session, serverAddress) => this.startGame(name, char, session, serverAddress));
  }

  // Ana menü arka planı: her açılışta/yenilemede rastgele negatif bir x'ten
  // başlar ve kamera yavaşça sağa kayar. Kamera takibi menüde kapalıdır.
  _startMenuBackground() {
    const cfg = getMenuBackgroundSettings();
    this.menuBackgroundConfig = cfg;
    const cam = this.cameras.main;
    if (cam.stopFollow) cam.stopFollow();
    const minX = Math.min(-1, cfg.startMinX);
    const maxX = Math.min(-1, cfg.startMaxX);
    const span = Math.max(0, maxX - minX);
    const startX = Math.round(Math.max(minX, Math.min(maxX, minX + Math.random() * span)));
    const playerY = this.player ? Number(this.player.y) || 0 : 0;
    const viewH = Number(cam.height) > 0 ? Number(cam.height) : 0;
    const startY = Math.round(playerY - viewH / 2);
    this.menuStartX = startX;
    this.menuScrollX = startX;
    this.menuElapsedMs = 0;
    if (typeof cam.setScroll === 'function') cam.setScroll(startX, startY);
    else { cam.scrollX = startX; cam.scrollY = startY; }
    if (this.menuBackdrop) this.menuBackdrop.clear();
    this.menuBackdrop = new MenuBackdrop(this, cfg);
  }

  _menuClockMinutes() {
    if (this.dayNight && typeof this.dayNight.formatClock === 'function') {
      return clockTextToMinutes(this.dayNight.formatClock());
    }
    return 10 * 60;
  }

  _updateMenuLayers() {
    const cam = this.cameras.main;
    const centerX = (Number(cam.scrollX) || 0) + (Number(cam.width) || 0) / 2;
    const centerY = (Number(cam.scrollY) || 0) + (Number(cam.height) || 0) / 2;
    const chunkPixels = this.CHUNK_SIZE * this.TILE_SIZE;
    const chunkX = Math.floor(centerX / chunkPixels);
    const chunkY = Math.floor(centerY / chunkPixels);
    this.ground.update(chunkX, chunkY);
    this.layer.update(chunkX, chunkY);
    this.layer.refreshDepths();
  }

  _updateMenuBackground(delta) {
    const cfg = this.menuBackgroundConfig || getMenuBackgroundSettings();
    const dt = Math.max(0, Math.min(120, Number(delta) || 0)) / 1000;
    this.menuElapsedMs = (this.menuElapsedMs || 0) + dt * 1000;
    const cam = this.cameras.main;
    this.menuScrollX = (Number.isFinite(this.menuScrollX) ? this.menuScrollX : cam.scrollX) +
      cfg.scrollSpeed * dt;
    if (typeof cam.setScroll === 'function') cam.setScroll(this.menuScrollX, cam.scrollY);
    else cam.scrollX = this.menuScrollX;
    this._updateMenuLayers();
    if (this.menuBackdrop) {
      this.menuBackdrop.update(dt * 1000, this._menuClockMinutes());
    }
  }

  // Ölüm ekranındaki "Ana Menü": sayfa yenilenir, menü arka planı yeni rastgele
  // negatif x ile baştan kurulur.
  returnToMainMenu() {
    window.location.reload();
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

  // Orta fare tuşu tarayıcının otomatik kaydırmasını tetiklemesin; işaretçi
  // bırakma girdisi Phaser'a ulaşsın. Dinleyici sahne kapanırken temizlenir.
  _installMiddleClickGuard() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    if (this._domBlockMiddle) return;
    this._domBlockMiddle = (event) => {
      if (event && event.button === 1) event.preventDefault();
    };
    window.addEventListener('mousedown', this._domBlockMiddle, { passive: false });
    window.addEventListener('auxclick', this._domBlockMiddle, { passive: false });
    if (this.events && typeof this.events.once === 'function') {
      this.events.once('shutdown', () => this._removeMiddleClickGuard());
    }
  }

  _removeMiddleClickGuard() {
    if (typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
    if (!this._domBlockMiddle) return;
    window.removeEventListener('mousedown', this._domBlockMiddle);
    window.removeEventListener('auxclick', this._domBlockMiddle);
    this._domBlockMiddle = null;
  }

  _bindInput() {
    this.input.setDefaultCursor('url(assets/cross.png) 25 25, default');
    this.input.on('pointerdown', (pointer) => this._pointerDown(pointer));
    this.input.on('pointerup', (pointer) => this._pointerUp(pointer));
    this.input.on('pointerupoutside', (pointer) => this._pointerUp(pointer));
    this.input.on('pointermove', (pointer) => this._pointerMove(pointer));
    this.input.on('wheel', (_pointer, _objects, _deltaX, deltaY) => this._onWheel(deltaY));
    // Tek klavye dinleyicisi: sohbet acikken tuslar sohbete, degilse oyuna gider.
    this.input.keyboard.on('keydown', (event) => this._handleKeydown(event));
  }

  // Dünya girdisi (hareket/dokunma/toplama/kısayol) yalnızca oyun aktifken
  // ve hiçbir modal (menü, ayarlar, sohbet, envanter, başarım, sandık, yardım,
  // dükkan, ölüm ekranı) açık değilken çalışır. Her işlev kendi yerinde açılır.
  _isWorldInputBlocked() {
    if (!this.isStarted || this.dead) return true;
    if (this.menuOpen || this.settingsOpen || this.chatOpen || this.inventoryOpen
      || this.achievementsOpen || this.bestiaryOpen || this.chestOpen || this.helpOpen
      || this.shopOpen || this.tradeOpen) return true;
    if (this.settingsPanel && this.settingsPanel.open) return true;
    return false;
  }

  // Odak sirasi: sohbet > envanter > sohbet kisayolu. Sohbet acikken oyun
  // tuslari (hareket, envanter, kesme) calismaz; yazi yazma onceliklidir.
  _handleKeydown(event) {
    if (!this.isStarted) return;
    if (this.dead) return;
    if (this.chatBox && this.chatBox.handleKeydown(event)) return;
    // Üretim tarif araması odaktayken klavye girişi oraya gider (oyun
    // kısayolları ve sayı bırakma tamponu çalışmaz).
    if (this.craftingView && typeof this.craftingView.handleKeydown === 'function'
      && this.craftingView.handleKeydown(event)) return;
    if (this._handleInventoryKeys(event)) return;
    if (this.achievementsOpen && (event.key === 'k' || event.key === 'K')) {
      this.toggleAchievements();
      return;
    }
    if (this.achievementsOpen && event.key === 'Escape') {
      this.toggleAchievements();
      this.escConsumedAt = performance.now();
      return;
    }
    // Başarımlar paneli açıkken diğer oyun tuşları çalışmaz.
    if (this.achievementsOpen) return;
    if (this.bestiaryOpen && event.key === 'Tab') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      this.bestiaryPanel.toggleMode();
      return;
    }
    if (this.bestiaryOpen && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'
      || event.key === 'PageUp' || event.key === 'PageDown')) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      const delta = (event.key === 'ArrowLeft' || event.key === 'PageUp') ? -1 : 1;
      this.bestiaryPanel.setPage(this.bestiaryPanel.page + delta);
      return;
    }
    if (this.bestiaryOpen && (event.key === 'n' || event.key === 'N')) {
      this.toggleBestiary();
      return;
    }
    if (this.bestiaryOpen && event.key === 'Escape') {
      this.toggleBestiary();
      this.escConsumedAt = performance.now();
      return;
    }
    if (this.bestiaryOpen) return;
    // Başka bir modal açıksa (menü/ayarlar/sohbet/envanter/sandık/yardım/dükkan)
    // kısayol tuşları arka planda işlev tetiklemez.
    if (this._isWorldInputBlocked()) return;
    if ((event.key === 'k' || event.key === 'K') && !event.ctrlKey && !event.altKey && !event.metaKey) {
      this.toggleAchievements();
      return;
    }
    if ((event.key === 'm' || event.key === 'M') && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (this.minimap) this.minimap.toggle();
      return;
    }
    if ((event.key === 'n' || event.key === 'N') && !event.ctrlKey && !event.altKey && !event.metaKey) {
      this.toggleBestiary();
      return;
    }
    if ((event.key === 't' || event.key === 'T') && !event.ctrlKey && !event.altKey && !event.metaKey) {
      this._requestTradeWithNearest();
      return;
    }
    if (event.key >= '1' && event.key <= '5') {
      const index = parseInt(event.key, 10) - 1;
      if (this.inventoryView && this.inventoryView.hotbar) {
        this.inventoryView.selectHotbar(index);
        if (this.player) this.player.setHeldItem(this.inventoryView.selectedHotbarItem);
      }
      return;
    }
    this._handleChatToggle(event);
  }

  // T tuşu: yakındaki en yakın oyuncuya takas isteği gönderir. Mesafe ve
  // geçerlilik doğrulaması sunucuda; istek kabul edilirse panel tradeState
  // olayıyla kendiliğinden açılır.
  _requestTradeWithNearest() {
    if (!this.isStarted || this.dead || !this.network) return;
    const remotes = this.network.remotePlayers;
    if (!remotes || !remotes.size) {
      this._tradeNotice({ error: 'Yakında takas yapabileceğin bir oyuncu yok.' });
      return;
    }
    const px = Number(this.player && this.player.x) || 0;
    const py = Number(this.player && this.player.y) || 0;
    let best = null;
    let bestDist = Infinity;
    for (const remote of remotes.values()) {
      if (!remote || !remote.sprite) continue;
      if (Number(remote.health) <= 0) continue;
      const dist = Math.hypot(remote.sprite.x - px, remote.sprite.y - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = remote;
      }
    }
    if (!best) {
      this._tradeNotice({ error: 'Yakında takas yapabileceğin bir oyuncu yok.' });
      return;
    }
    // Net mesafe kuralı sunucuda; burada yalnızca gereksiz isteği önceden söyle.
    if (bestDist > 260) {
      this._tradeNotice({ error: 'Takas için önce yaklaşman gerekiyor.' });
      return;
    }
    this.network.sendTradeRequest(best.id);
  }

  _tradeNotice(data) {
    if (this.tradePanel && this.tradePanel.isOpen) {
      this.tradePanel.setNotice(data);
      return;
    }
    const text = (data && (data.error || data.info)) || '';
    if (!text || !this.eventBanner) return;
    this.eventBanner.push({
      id: 'trade',
      kind: data && data.error ? 'warning' : 'notice',
      title: 'Takas',
      text,
      durationMs: 3500
    });
  }

  onTradeIncoming(data) {
    if (this.tradePanel) this.tradePanel.showIncoming(data);
  }

  onTradeState(data) {
    if (this.tradePanel) this.tradePanel.showState(data);
  }

  onTradeNotice(data) {
    this._tradeNotice(data);
  }

  onTradeDone(data) {
    if (this.tradePanel) this.tradePanel.close();
    const withName = (data && data.with) || 'oyuncu';
    if (this.eventBanner) {
      this.eventBanner.push({
        id: 'tradeDone', kind: 'success', title: 'Takas Tamamlandı',
        text: `${withName} ile takas tamamlandı.`, durationMs: 4000
      });
    }
  }

  onTradeClosed(data) {
    if (this.tradePanel) this.tradePanel.close();
    const reasons = {
      cancelled: 'Takas iptal edildi.',
      too_far: 'Çok uzaklaştınız; takas iptal edildi.',
      death: 'Takas sırasında hareketlenildi; takas iptal edildi.',
      left: 'Karşı taraf ayrıldı; takas iptal edildi.'
    };
    const reason = (data && data.reason) || 'cancelled';
    const text = reasons[reason] || reasons.cancelled;
    if (this.eventBanner) {
      this.eventBanner.push({
        id: 'tradeClosed', kind: reason === 'cancelled' ? 'notice' : 'warning',
        title: 'Takas', text, durationMs: 3500
      });
    }
  }

  _handleChatToggle(event) {
    if (!this.chatBox || !this.isStarted || this.dead) return;
    if (this._isWorldInputBlocked()) return;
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

  _heldWeaponDef() {
    const heldId = this.player && this.player.heldItemId;
    return heldId ? this.inventoryDefOf(heldId) : null;
  }

  _isHeldToolBroken(itemId) {
    if (!itemId || !this.inventory) return false;
    const def = this.inventoryDefOf(itemId);
    if (!def || !def.durability || !(Number(def.durability.max) > 0)) return false;
    const slots = this.inventory.slots || [];
    const usable = slots.some((slot) =>
      slot && slot.itemId === itemId && (slot.durability === undefined || Number(slot.durability) > 0)
    );
    return !usable;
  }

  _pointerDown(pointer) {
    if (this._isWorldInputBlocked()) return;
    if (pointer && pointer.button === 1) {
      const point = this._worldPoint(pointer);
      this._sendMapPing(point.x, point.y);
      return;
    }
    if (pointer && pointer.button !== undefined && pointer.button !== 0) return;
    const point = this._worldPoint(pointer);
    const cursorX = point.x + CURSOR_TIP_OFFSET_X;
    const cursorY = point.y + CURSOR_TIP_OFFSET_Y;
    this.chopCursor = { x: cursorX, y: cursorY };

    // Elde menzilli silah (yay) varsa sol tık basılı tutarak yayı ger.
    const heldDef = this._heldWeaponDef();
    if (isRangedWeapon(heldDef)) {
      if (this.interactions.holdTarget) this.interactions.cancel();
      this._startBowDraw(heldDef, point.x, point.y);
      return;
    }

    // Düşmana tıklandıysa kesme başlatma: yakınsa yumruk at.
    const enemy = this.enemySystem ? this.enemySystem.pickAt(point.x, point.y) : null;
    if (enemy) {
      if (this.interactions.holdTarget) this.interactions.cancel();
      this.spawnClickEffect(cursorX, cursorY);
      this._attackEnemy(enemy);
      return;
    }
    // Başka bir oyuncuya tıklandıysa (PvP) yakınsa yumruk at.
    const remote = this._pickRemotePlayerAt(point.x, point.y);
    if (remote) {
      if (this.interactions.holdTarget) this.interactions.cancel();
      this.spawnClickEffect(cursorX, cursorY);
      this._attackRemotePlayer(remote);
      return;
    }
    // Vahşi hayvana tıklandıysa avla: düşmanla aynı menzil/bekleme/enerji kuralları.
    const animal = this.animals ? this.animals.pickAt(point.x, point.y) : null;
    if (animal) {
      if (this.interactions.holdTarget) this.interactions.cancel();
      this.spawnClickEffect(cursorX, cursorY);
      this._attackAnimal(animal);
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

  _onWheel(deltaY) {
    if (this._isWorldInputBlocked() || !this.player) return;
    const heldDef = this._heldWeaponDef();
    if (!isRangedWeapon(heldDef)) return;
    const dy = Number(deltaY) || 0;
    if (dy === 0) return;
    // Yukarı kaydırma menzili büyütür, aşağı kaydırma kısaltır.
    const step = dy < 0 ? 1 : -1;
    this.player.adjustBowRange(step, heldDef);
  }

  _startBowDraw(heldDef, worldX, worldY) {
    if (!this.player || !heldDef) return false;
    const heldId = this.player.heldItemId;
    if (this._isHeldToolBroken(heldId)) {
      this.onBowError({ code: 'broken' });
      if (this.sfx && this.sfx.sprintDenied) this.sfx.sprintDenied();
      return false;
    }
    const weapon = heldDef.weapon || {};
    const ammoItem = weapon.ammoItem || 'arrow';
    if (this.inventory && this.inventory.count(ammoItem) <= 0) {
      this.onBowError({ code: 'no_arrows', ammoItem });
      if (this.sfx && this.sfx.sprintDenied) this.sfx.sprintDenied();
      return false;
    }
    const now = this.time.now;
    const cooldown = Math.max(80, Number(weapon.cooldownMs) || 320);
    if (now - this.lastAttackAt < cooldown) return false;
    const energyCost = Number.isFinite(Number(weapon.energyCost))
      ? Math.max(0, Number(weapon.energyCost))
      : 8;
    if (!this.player.canSpendEnergy(energyCost)) {
      if (this.sfx && this.sfx.sprintDenied) this.sfx.sprintDenied();
      return false;
    }
    if (this.player.startBowDraw(worldX, worldY)) {
      if (this.sfx && this.sfx.bowDraw) this.sfx.bowDraw();
      return true;
    }
    return false;
  }

  _pointerUp(pointer) {
    this.interactions.pointerUp();
    if (this.player && this.player.isDrawingBow && this.player.isDrawingBow()) {
      this._releaseBowDraw(pointer);
    }
  }

  _releaseBowDraw(pointer) {
    if (!this.player || !this.player.isDrawingBow()) return false;
    if (this._isWorldInputBlocked()) {
      this.player.cancelBowDraw();
      return false;
    }
    const heldDef = this._heldWeaponDef();
    if (!isRangedWeapon(heldDef)) {
      this.player.cancelBowDraw();
      return false;
    }
    const weapon = heldDef.weapon || {};
    const ammoItem = weapon.ammoItem || 'arrow';
    const point = pointer ? this._worldPoint(pointer) : {
      x: this.player.bowDraw.targetX,
      y: this.player.bowDraw.targetY
    };
    const charge = this.player.getBowCharge();
    const rangeLimit = this.player.getBowRangeLimit ? this.player.getBowRangeLimit(heldDef) : null;
    this.player.cancelBowDraw();

    if (this._isHeldToolBroken(this.player.heldItemId)) {
      this.onBowError({ code: 'broken' });
      return false;
    }
    if (this.inventory && this.inventory.count(ammoItem) <= 0) {
      this.onBowError({ code: 'no_arrows', ammoItem });
      return false;
    }
    const energyCost = Number.isFinite(Number(weapon.energyCost))
      ? Math.max(0, Number(weapon.energyCost))
      : 8;
    if (!this.player.canSpendEnergy(energyCost)) return false;
    if (!this.player.spendEnergy(energyCost)) return false;

    this.lastAttackAt = this.time.now;
    this.player.faceToward(point.x);
    this.player.triggerBowRelease();
    if (this.sfx && this.sfx.bowShoot) this.sfx.bowShoot(charge);
    if (this.network && this.network.sendShootArrow) {
      this.network.sendShootArrow(point.x, point.y, charge, rangeLimit);
    }
    return true;
  }

  onArrowShot(data) {
    if (!data) return;
    const selfId = this.network && this.network.socket && this.network.socket.id;
    if (data.shooterId && data.shooterId === selfId) return;
    if (this.sfx && this.sfx.bowShoot) this.sfx.bowShoot(Number(data.charge) || 0.6);
  }

  onArrowHit(data) {
    if (!data) return;
    const x = Number(data.x) || 0;
    const y = Number(data.y) || 0;
    if (this.sfx && this.sfx.arrowHit) this.sfx.arrowHit(Boolean(data.sweetSpot));
    this.spawnClickEffect(x, y);
    // Düşman tek okta/son okla öldüyse Enemy.js health farkını çizemeden
    // silineceği için hasar sayısını burada göster.
    if (data.kind === 'enemy' && this.enemySystem && this.enemySystem.enemies) {
      const target = this.enemySystem.enemies.get(data.targetId);
      if (!target || target.health <= (Number(data.damage) || 0)) {
        this.spawnDamageText(x, y - 52, data.damage, data.sweetSpot ? 'crit' : 'enemy');
      }
    }
    if (data.sweetSpot && this.add && this.tweens) {
      const tag = this.add.text(x, y - 72, 'TAM İSABET!', {
        fontFamily: 'Monocraft',
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#9cff8f',
        stroke: '#000000',
        strokeThickness: 3
      }).setOrigin(0.5).setDepth(9001);
      this.tweens.add({
        targets: tag,
        y: y - 102,
        alpha: 0,
        duration: 720,
        ease: 'Cubic.easeOut',
        onComplete: () => { if (tag && tag.destroy) tag.destroy(); }
      });
    }
  }

  onBowError(data) {
    if (!data || !this.eventBanner) return;
    const defs = getEventsDefs() || {};
    if (data.code === 'broken') {
      const def = defs.bowBroken || {
        id: 'bowBroken', kind: 'notice', title: 'Yay',
        text: 'Yayın körelmiş; üretimden odunla onarabilirsin.', durationMs: 3200
      };
      this.eventBanner.push({ ...def });
      return;
    }
    const def = defs.bowNoArrows || {
      id: 'bowNoArrows', kind: 'notice', title: 'Yay',
      text: 'Okun kalmadı! (1 Sopa + 1 Taş + 1 Tüy = 4 Ok)', durationMs: 3200
    };
    this.eventBanner.push({ ...def });
  }

  // Elde tutulan melee silahına göre menzil/bekleme/enerji/hasar profili.
  _meleeProfile() {
    const combat = getCombatDefs().player || {};
    const attack = combat.attack || {};
    const energyCfg = combat.energy || (this.player && this.player.energyConfig) || {};
    const heldId = this.player && this.player.heldItemId;
    const heldDef = heldId ? getGameItemDef(heldId) : null;
    return meleeAttackProfile(attack, heldDef, energyCfg);
  }

  _punchEnergyCost() {
    return this._meleeProfile().energyCost;
  }

  _punchCooldownMs() {
    return this._meleeProfile().cooldownMs;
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

  // Tıklanan noktadaki en yakın uzak oyuncu (PvP hedefi).
  _pickRemotePlayerAt(worldX, worldY) {
    const remotes = this.network && this.network.remotePlayers;
    if (!remotes || !remotes.size) return null;
    const rx = 46;
    const ry = 62;
    let best = null;
    let bestScore = Infinity;
    for (const remote of remotes.values()) {
      if (!remote || !remote.sprite) continue;
      if (Number(remote.health) <= 0) continue;
      const nx = (worldX - remote.sprite.x) / rx;
      const ny = (worldY - remote.sprite.y) / ry;
      const score = nx * nx + ny * ny;
      if (score <= 1 && score < bestScore) {
        bestScore = score;
        best = remote;
      }
    }
    return best;
  }

  _attackRemotePlayer(remote) {
    if (!remote || !this.player || !this.network || !this.network.sendAttackPlayer) return false;
    const attack = (getCombatDefs().player || {}).attack || {};
    const range = this._meleeProfile().range;
    const now = this.time.now;
    const tx = remote.sprite ? remote.sprite.x : remote.x;
    const ty = remote.sprite ? remote.sprite.y : remote.y;
    this.player.faceToward(tx);
    if (Math.hypot(tx - this.player.x, ty - this.player.y) > range) return false;
    if (now - this.lastAttackAt < this._punchCooldownMs()) return false;
    const cost = this._punchEnergyCost();
    if (!this.player.canSpendEnergy(cost)) return false;
    if (!this.player.spendEnergy(cost)) return false;
    this.lastAttackAt = now;
    this.player.triggerAttack(attack.animationDurationMs);
    this.network.sendAttackPlayer(remote.id);
    return true;
  }

  // Tıklanan düşmana yakın mesafedeyse yumruk animasyonu + sunucu isteği.
  _attackEnemy(enemy) {
    if (!enemy || !this.player) return false;
    const attack = (getCombatDefs().player || {}).attack || {};
    const range = this._meleeProfile().range;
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

  // Av vuruşu: düşmanla aynı menzil/bekleme/enerji kuralları, istek sunucuya
  // "animalAttack" olarak gider (hasarı sunucu hesaplar).
  _attackAnimal(animal) {
    if (!animal || !this.player) return false;
    const attack = (getCombatDefs().player || {}).attack || {};
    const range = this._meleeProfile().range;
    const now = this.time.now;
    this.player.faceToward(animal.x);
    const distance = Math.hypot(animal.x - this.player.x, animal.y - this.player.y);
    if (distance > range) return false;
    if (now - this.lastAttackAt < this._punchCooldownMs()) return false;
    const cost = this._punchEnergyCost();
    if (!this.player.canSpendEnergy(cost)) return false;
    if (!this.player.spendEnergy(cost)) return false;
    this.lastAttackAt = now;
    this.player.triggerAttack(attack.animationDurationMs);
    if (this.network && this.network.sendAttackAnimal) {
      this.network.sendAttackAnimal(animal.id);
    }
    return true;
  }

  // Yerel oyuncunun canı değiştiğinde (sunucu hasarı veya yerel güncelleme):
  // can sıfıra düşerse ölüm ekranını açar.
  onLocalHealthChanged(health, maxHealth, cause) {
    if (!this.isStarted) return;
    if (Number(health) <= 0) {
      this._triggerDeath(cause);
      return;
    }
    // Sunucu canı yeniden yükselttiyse (örn. debug komutu) ölüm ekranını kapat.
    if (this.dead && this.deathScreen && this.deathScreen.isOpen) {
      this.dead = false;
      this.deathScreen.destroy();
      if (this.player && this.player.playRespawn && !this.player.isRespawning?.()) {
        this.player.playRespawn();
      }
      this.sendViewport();
    }
  }

  _triggerDeath(cause = null) {
    if (this.dead) return;
    this.dead = true;
    this.lastDeathCause = cause && typeof cause === 'object' ? cause : { kind: 'unknown' };
    if (this.player) {
      this.player.chopAnim = false;
      if (this.player.playDeath) this.player.playDeath();
    }
    if (this.interactions && this.interactions.holdTarget) this.interactions.cancel();
    if (this.chatBox && this.chatBox.isOpen) this.chatBox.close();
    if (this.inventoryView && this.inventoryView.isOpen) {
      this.inventoryView.close();
      if (this.craftingView) this.craftingView.close();
      this.inventoryOpen = false;
    }
    if (this.achievementsPanel && this.achievementsPanel.isOpen) this.toggleAchievements();
    if (this.bestiaryPanel && this.bestiaryPanel.isOpen) this.toggleBestiary();
    if (this.chestPanel && this.chestPanel.isOpen) this.chestPanel.close();
    if (this.helpPanel && this.helpPanel.isOpen) this.helpPanel.close();
    if (this.shopPanel && this.shopPanel.isOpen) this.shopPanel.close();
    if (this.tradePanel && this.tradePanel.isOpen) this.tradePanel.close();
    if (this.settingsPanel && this.settingsPanel.open) {
      // Ayarlar pause menüsünden açıldıysa geri dönüş pause menüyü tekrar
      // açmasın: önce geri çağrıyı kaldır, sonra kapat.
      this.settingsPanel.onBack = null;
      this.settingsPanel.closePanel();
    }
    if (this.pauseMenu && this.pauseMenu.isOpen) this.pauseMenu.close();
    const deathDef = (getEventsDefs() || {}).death;
    if (deathDef && this.eventBanner) {
      this.eventBanner.push({
        id: deathDef.id,
        kind: deathDef.kind || 'notice',
        title: deathDef.title || '',
        text: deathDef.text || '',
        durationMs: deathDef.durationMs || 7000
      });
    }
    // Sunucu/yerel sunucu envanterin yarısını yere düşürsün (çift ölüm
    // bildirimi sunucuda engellenir, yerel modda da güvenli).
    if (this.network && this.network.sendDeath && this.player) {
      this.network.sendDeath(this.player.x, this.player.y);
    }
    // Ölüm animasyonu (#9) karşı tarafa hemen bildirilir (oyun döngüsü ölüyken
    // hareket senkronunu çalıştırmaz).
    if (this.movementSync) this.movementSync.update();
    if (this.cameras && this.cameras.main && this.cameras.main.flash) {
      this.cameras.main.flash(320, 150, 0, 0);
    }
    if (!this.deathScreen) {
      this.deathScreen = new DeathScreen(this, {
        onMainMenu: () => this.returnToMainMenu(),
        onRespawn: () => this.respawnPlayer()
      });
    }
    this.deathScreen.show(this.lastDeathCause);
  }

  // Sunucudan ölüm nedeni sonradan gelirse (örn. kendi ölümünü bildiren
  // istemci) açık ölüm ekranının alt başlığını günceller.
  onPlayerDied(info) {
    const cause = info && info.cause;
    if (!cause) return;
    this.lastDeathCause = cause;
    if (this.deathScreen && this.deathScreen.isOpen) this.deathScreen.setCause(cause);
  }

  // Sunucunun atadığı görünen adı (örn. Oyuncu4685) tüm arayüze yansıtır.
  applyLocalName(name) {
    if (!name) return;
    this.playerName = name;
    if (this.network) this.network.name = name;
    if (this.playerNameText) this.playerNameText.setText(name);
    if (this.chat) this.chat.setPlayerName(name);
  }

  // Ölüm ekranındaki "Tekrar Doğma": canı doldur, sunucuya bildir, ekranı kapat.
  respawnPlayer() {
    if (!this.dead) return;
    this.dead = false;
    if (this.deathScreen) this.deathScreen.destroy();
    if (this.player) {
      const max = this.player.maxHealth > 0 ? this.player.maxHealth : 100;
      // Doğuş animasyonu (#10); sunucu rastgele doğuş noktasını playerTeleport
      // ile gönderince konum da oraya taşınır.
      if (this.player.playRespawn) this.player.playRespawn();
      this.player.setHealth(max, max);
      this.player.setEnergy(this.player.maxEnergy, this.player.maxEnergy);
    }
    this.lastAttackAt = -Infinity;
    if (this.movementSync) this.movementSync.reset();
    this._syncNetwork();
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

  // Orta fare: sunucuya/çevrimdışı sunucuya harita işaretçisi isteği gönder.
  // Menzil, bekleme süresi ve isim doğrulaması sunucudadır.
  _sendMapPing(worldX, worldY) {
    const x = Number(worldX);
    const y = Number(worldY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cfg = getPingDefs();
    if (!cfg.enabled) return;
    if (this.network && typeof this.network.sendPing === 'function') {
      this.network.sendPing(x, y);
    }
  }

  // Sunucudan/çevrimdışı sunucudan gelen işaretçi: dünyada ve mini haritada
  // süresi dolana kadar parlar. Konum ve renk yalnızca doğrulanmış veriyle
  // kullanılır; bozuk yükler sessizce yok sayılır.
  onMapPing(data) {
    if (!data) return;
    const x = Number(data.x);
    const y = Number(data.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const now = Date.now();
    const durationMs = Math.max(1200, Math.min(15000, Number(data.durationMs) || 4500));
    const rawColor = Number(data.color);
    const color = Number.isFinite(rawColor) ? (rawColor >>> 0) : 0xffe066;
    const name = String(data.name || 'Oyuncu').slice(0, 24);
    const ping = {
      id: String(data.id || 'ping').slice(0, 64),
      name,
      x,
      y,
      at: now,
      durationMs,
      expiresAt: now + durationMs,
      color
    };
    this.mapPings = (Array.isArray(this.mapPings) ? this.mapPings : [])
      .filter((entry) => entry && Number(entry.expiresAt) > now);
    this.mapPings.push(ping);
    if (this.mapPings.length > 12) this.mapPings.splice(0, this.mapPings.length - 12);
    if (this.eventBanner) {
      const own = Boolean(this.playerName && name === this.playerName);
      this.eventBanner.push({
        id: `mapPing:${ping.id}:${now}`,
        kind: 'notice',
        title: own ? 'İşaret Bırakıldı' : 'Harita İşareti',
        text: own ? 'İşaretçi dünyada ve mini haritada görünüyor.' : `${name} haritada bir noktayı işaretledi.`,
        durationMs: Math.min(2400, durationMs)
      });
    }
  }

  // Aktif harita işaretçilerini dünya katmanında çizer: iç içe dalga halkası,
  // baklava ucu ve yukarı bakan kısa ışın. Süresi dolanlar her karede atılır.
  _updateMapPings() {
    const now = Date.now();
    if (Array.isArray(this.mapPings) && this.mapPings.length) {
      this.mapPings = this.mapPings.filter((ping) => ping && Number(ping.expiresAt) > now);
    }
    if (!Array.isArray(this.mapPings) || !this.mapPings.length) {
      if (this.mapPingGraphics) this.mapPingGraphics.clear();
      return;
    }
    if (!this.mapPingGraphics) {
      this.mapPingGraphics = this.add.graphics().setDepth(8990);
    }
    const g = this.mapPingGraphics;
    g.clear();
    for (const ping of this.mapPings) {
      const elapsed = Math.max(0, now - ping.at);
      const life = Math.max(0.2, 1 - elapsed / Math.max(1, ping.durationMs));
      const phase = (elapsed % 900) / 900;
      const color = Number.isFinite(Number(ping.color)) ? Number(ping.color) : 0xffe066;
      g.lineStyle(2.5, color, 0.7 * life);
      g.strokeCircle(ping.x, ping.y, 12 + phase * 40);
      g.lineStyle(2, color, 0.95 * life);
      g.strokeCircle(ping.x, ping.y, 11);
      g.fillStyle(color, 0.95 * life);
      g.fillTriangle(ping.x, ping.y - 8, ping.x + 8, ping.y, ping.x - 8, ping.y);
      g.fillTriangle(ping.x, ping.y + 8, ping.x + 8, ping.y, ping.x - 8, ping.y);
      g.lineStyle(2, color, 0.7 * life);
      g.lineBetween(ping.x, ping.y - 18, ping.x, ping.y - 54);
      g.lineBetween(ping.x - 7, ping.y - 46, ping.x, ping.y - 54);
      g.lineBetween(ping.x + 7, ping.y - 46, ping.x, ping.y - 54);
    }
  }

  _pointerMove(pointer) {
    const point = this._worldPoint(pointer);
    this.chopCursor = { x: point.x + CURSOR_TIP_OFFSET_X, y: point.y + CURSOR_TIP_OFFSET_Y };
    if (this.player && this.player.isDrawingBow && this.player.isDrawingBow()) {
      this.player.updateBowAim(point.x, point.y);
    }
    this.interactions.pointerMove(this.chopCursor.x, this.chopCursor.y);
  }

  // Oyuncu adı ve karakteri menüden gelir; ağ bağlantısı burada kurulur.
  // session: hesap katmanından gelen oturum nesnesi (misafir/kayıtlı/çevrimdışı).
  // Sahne bu nesnenin TÜRÜNÜ bilmez; yalnızca displayName ve economy okur.
  startGame(name, char, session, serverAddress) {
    if (this.isStarted) return;
    this.isStarted = true;
    if (this.menuBackdrop) {
      this.menuBackdrop.clear();
      this.menuBackdrop = null;
    }
    const cam = this.cameras.main;
    if (cam.stopFollow) cam.stopFollow();
    if (cam.startFollow) cam.startFollow(this.player, true, 1, 1);
    if (typeof cam.centerOn === 'function') cam.centerOn(this.player.x, this.player.y);
    else if (typeof cam.setScroll === 'function') {
      cam.setScroll(this.player.x - cam.width / 2, this.player.y - cam.height / 2);
    }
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
    if (this.minimap) this.minimap.restore();
    // İlk ağaç ipucu yalnızca ilk giriş bildirimiyle (onWelcome) planlanır;
    // ölüm/doğuş ve sayfa yenilemede tekrar gösterilmez.
    this._hintScheduled = false;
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

  // 15 saniye içinde ağaç kesilmediyse üstte kalıcı görev şeridi göster.
  // Ağaç kesilince (inventoryState.stats.chopped > 0) şerit tamamlanır.
  _scheduleHintEvent() {
    if (this._hintScheduled) return;
    const defs = getEventsDefs() || {};
    const hint = defs.firstChopHint;
    if (!hint) return;
    this._hintScheduled = true;
    this._hasChoppedTree = false;
    this.stats = this.stats || {};
    const delay = Math.max(0, Number(hint.delayMs) || 15000);
    const show = () => {
      if (!this.isStarted || this.dead) return;
      if (this._hasChoppedTree || (Number(this.stats.chopped) || 0) > 0) return;
      if (this.eventBanner) {
        this.eventBanner.push({
          id: hint.id || 'firstChopHint',
          kind: hint.kind || 'goal',
          title: hint.title || '',
          text: hint.text || '',
          durationMs: hint.durationMs
        });
      }
    };
    if (this.time && typeof this.time.delayedCall === 'function') {
      this.time.delayedCall(delay, show);
    } else {
      setTimeout(show, delay);
    }
  }

  // Canavar Günlüğü: türlerin saat pencereleri, felsefeleri ve ganimetleri;
  // oyunu durdurur, N/ESC veya tekrar çağrı ile kapanır.
  toggleBestiary() {
    if (!this.bestiaryPanel) return;
    if (this.bestiaryPanel.isOpen) {
      this.bestiaryPanel.close();
      this.bestiaryOpen = false;
      return;
    }
    if (this.achievementsPanel && this.achievementsPanel.isOpen) this.toggleAchievements();
    this.bestiaryPanel.setKills(this.bestiaryKills);
    this.bestiaryPanel.setWildlifeKills(this.wildlifeKills);
    this.bestiaryPanel.show();
    this.bestiaryOpen = true;
  }

  // Başarımlar paneli: oyunu durdurur, K/ESC veya tekrar çağrı ile kapanır.
  toggleAchievements() {
    if (!this.achievementsPanel) return;
    if (this.achievementsPanel.isOpen) {
      this.achievementsPanel.close();
      this.achievementsOpen = false;
      return;
    }
    if (this.inventoryOpen) this.toggleInventory();
    if (this.menuOpen) this.closeMenu();
    this.achievementsPanel.setUnlocked(Array.from(this.unlockedAchievements));
    this.achievementsPanel.show();
    this.achievementsOpen = true;
    this.requestAchievementProgress();
  }

  // Başarımlar paneli için sunucudan/çevrimdışı motordan ilerleme sayaçlarını ister.
  requestAchievementProgress() {
    if (this.network && typeof this.network.sendAchievementsProgress === 'function') {
      this.network.sendAchievementsProgress();
    }
  }

  // Sunucudan gelen ilerleme sayaçlarını panele iletir.
  onAchievementProgress(data) {
    this.achievementProgress = Array.isArray(data && data.entries) ? data.entries : [];
    if (this.achievementsPanel) {
      this.achievementsPanel.setProgress(this.achievementProgress);
    }
  }

  // Yere konan sandığı açar (E): panel sunucudan gelen içerikle dolar.
  openChest(id) {
    if (!this.chestPanel || !id) return;
    if (this.menuOpen) this.closeMenu();
    if (this.inventoryOpen) this.toggleInventory();
    if (this.achievementsPanel && this.achievementsPanel.isOpen) this.toggleAchievements();
    this.chestPanel.open(id);
  }

  closeChest() {
    if (this.chestPanel && this.chestPanel.isOpen) this.chestPanel.close();
  }

  // Dükkan paneli: B tuşu ya da duraklatma menüsünden açılır.
  openShop(fromPause = false) {
    if (!this.shopPanel) return;
    if (this.menuOpen) this.closeMenu();
    if (this.inventoryOpen) this.toggleInventory();
    if (this.achievementsPanel && this.achievementsPanel.isOpen) this.toggleAchievements();
    if (this.chestPanel && this.chestPanel.isOpen) this.chestPanel.close();
    this.shopPanel.onClose = fromPause
      ? () => { if (this.pauseMenu && !this.dead) this.pauseMenu.open(); }
      : null;
    this.shopPanel.show();
  }

  closeShop() {
    if (this.shopPanel && this.shopPanel.isOpen) this.shopPanel.close();
  }

  onShopResult(data) {
    if (this.shopPanel && this.shopPanel.isOpen) this.shopPanel.handleResult(data);
  }

  // "Nasıl Oynanır?" paneli: duraklatma menüsünden açılır, kapanınca menüye döner.
  openHelp() {
    if (!this.helpPanel) return;
    if (this.inventoryOpen) this.toggleInventory();
    if (this.achievementsPanel && this.achievementsPanel.isOpen) this.toggleAchievements();
    this.helpPanel.onClose = () => {
      if (this.pauseMenu && !this.dead) this.pauseMenu.open();
    };
    this.helpPanel.show();
  }

  // Sunucudan ilk giriş bildirimi geldiğinde kontrolleri anlatan şeridi
  // yalnızca oyuncu ilk kez başlıyorsa göster (yerel depolama + sunucu bayrağı).
  onWelcome(data) {
    if (!data || data.firstJoin === false) return;
    if (hasSeenTutorial(this.session, this.playerName)) return;
    markTutorialSeen(this.session, this.playerName);
    const defs = getEventsDefs() || {};
    const join = defs.firstJoin;
    if (join && this.eventBanner) {
      const push = () => {
        if (!this.eventBanner) return;
        this.eventBanner.push({
          id: join.id || 'controls',
          kind: join.kind || 'notice',
          title: join.title || '',
          text: join.text || '',
          durationMs: join.durationMs || 8000
        });
      };
      const delay = Math.max(0, Number(join.delayMs) || 0);
      if (delay > 0 && this.time && typeof this.time.delayedCall === 'function') {
        this.time.delayedCall(delay, push);
      } else {
        push();
      }
    }
    this._scheduleHintEvent();
  }

  // Başarım açıldı: üstte şerit + arpej sesi + HUD ekonomisi.
  showAchievement(data) {
    if (!data || !data.id) return;
    this.unlockedAchievements.add(data.id);
    if (this.achievementsPanel) {
      this.achievementsPanel.setUnlocked(Array.from(this.unlockedAchievements));
      if (this.achievementsPanel.isOpen) this.requestAchievementProgress();
    }
    const defs = getEventsDefs() || {};
    const notice = defs.achievementNotice || {};
    const gold = Number(data.gold) || 0;
    const name = data.name || data.id;
    const desc = String(data.desc || '').trim();
    if (this.eventBanner) {
      this.eventBanner.push({
        id: `ach:${data.id}`,
        kind: 'achievement',
        title: `Başarım Kazanıldı! - ${name}`,
        text: desc,
        reward: gold > 0 ? `+${gold} altın` : '',
        durationMs: notice.durationMs || 7500
      });
    }
    if (this.sfx && this.sfx.achievement) this.sfx.achievement();
    if (data.economy) {
      if (this.session && typeof this.session.applyState === 'function') {
        this.session.applyState({ economy: data.economy });
      }
      if (this.hud) {
        this.hud.setSession(this.session || { economy: data.economy });
      }
    }
  }

  // Seviye atlandı: üst şerit + ses + HUD/oturum tazeleme.
  showLevelUp(data) {
    if (!data) return;
    const defs = getEventsDefs() || {};
    const def = defs.levelUp || { kind: 'notice', title: 'Seviye Atladın!', text: 'Yeni seviye: {level}', durationMs: 6000 };
    const level = Number(data.level) || 1;
    if (this.eventBanner) {
      this.eventBanner.push({
        id: `level:${level}`,
        kind: def.kind || 'notice',
        title: def.title || '',
        text: String(def.text || 'Yeni seviye: {level}').replace('{level}', String(level)),
        durationMs: def.durationMs || 6000
      });
    }
    if (this.sfx && this.sfx.levelUp) this.sfx.levelUp();
    else if (this.sfx && this.sfx.achievement) this.sfx.achievement();
    // Seviye ödülü: can tavanı playerHealthUpdate ile gelir; enerji tavanı burada.
    if (this.player && Number(data.maxEnergy) > 0) {
      const nextMax = Number(data.maxEnergy);
      const diff = Math.max(0, nextMax - Number(this.player.maxEnergy || 0));
      this.player.maxEnergy = nextMax;
      if (this.player.setEnergy) {
        this.player.setEnergy(Math.min(nextMax, Number(this.player.energy || 0) + diff), nextMax);
      }
    }
    if (data.economy) {
      if (this.session && typeof this.session.applyState === 'function') {
        this.session.applyState({ economy: data.economy });
      }
      if (this.hud) this.hud.setSession(this.session || { economy: data.economy });
    }
  }

  // Hasar sayısı: dünya üzerinde yükselip kaybolan kısa bir yazı.
  spawnDamageText(x, y, amount, kind = 'enemy') {
    const value = Math.round(Number(amount) || 0);
    if (value <= 0) return;
    const effects = (getCombatDefs() || {}).effects || {};
    const cfg = effects.damageText || {};
    if (cfg.enabled === false) return;
    if (!this.add || !this.tweens) return;
    const text = this.add.text(x, y, kind === 'crit' ? `-${value}!` : `-${value}`, {
      fontFamily: 'Monocraft',
      fontSize: kind === 'crit' ? '19px' : (cfg.fontSize || '16px'),
      fontStyle: 'bold',
      color: kind === 'player'
        ? (cfg.playerColor || '#ff6b6b')
        : (kind === 'crit' ? '#9cff8f' : (cfg.enemyColor || '#ffe066')),
      stroke: '#000000',
      strokeThickness: 3
    }).setOrigin(0.5).setDepth(9000);
    this.tweens.add({
      targets: text,
      y: y - (Number(cfg.risePx) || 34),
      alpha: 0,
      duration: Math.max(150, Number(cfg.durationMs) || 650),
      ease: 'Cubic.easeOut',
      onComplete: () => { if (text && text.destroy) text.destroy(); }
    });
  }

  // Gündüz/gece geçişlerinde kısa ortam bildirimi gösterir.
  _updateEnvironmentBanners() {
    if (!this.isStarted || !this.dayNight || !this.eventBanner) return;
    const isNight = this.dayNight.nightness > 0.55;
    if (this._wasNight === null || this._wasNight === undefined) {
      this._wasNight = isNight;
      return;
    }
    if (isNight === this._wasNight) return;
    this._wasNight = isNight;
    const defs = getEventsDefs() || {};
    const def = isNight ? defs.nightFalls : defs.dayBreaks;
    if (def) this.eventBanner.push({ ...def });
  }

  // Can %30'un altındayken düzenli kalp atışı sesi çalar ve ekran kenarları
  // nabız gibi kırmızı vinyetle uyarır.
  _updateLowHealthWarning(delta) {
    const active = Boolean(this.isStarted && !this.dead && this.player);
    const max = this.player && Number(this.player.maxHealth) > 0
      ? Number(this.player.maxHealth) : 100;
    const health = this.player ? (Number(this.player.health) || 0) : 0;
    if (this.lowHealthOverlay) {
      const now = this.time && Number.isFinite(this.time.now) ? this.time.now : Date.now();
      this.lowHealthOverlay.update(health, max, now, active);
    }
    if (!active) return;
    if (health > 0 && health / max < 0.3) {
      this._heartbeatTimer = (this._heartbeatTimer || 0) + (Number(delta) || 0);
      if (this._heartbeatTimer >= 1100) {
        this._heartbeatTimer = 0;
        if (this.sfx && this.sfx.heartbeat) this.sfx.heartbeat();
      }
    } else {
      this._heartbeatTimer = 0;
    }
  }

  // Hız/zırh gibi geçici etkilerin kalan süresini HUD'da gösterir.
  _updateBuffDisplay() {
    if (!this.hud || !this.hud.setBuffs || !this.player) return;
    const now = this.time && Number.isFinite(this.time.now) ? this.time.now : Date.now();
    // Süreler saniye cinsinden gösterilir: her karede metin/dizi üretme.
    if (now - (this._lastBuffUiAt || -Infinity) < 200) return;
    this._lastBuffUiAt = now;
    const effects = [];
    if (this.player.speedBoostUntil > now) {
      const sec = Math.ceil((this.player.speedBoostUntil - now) / 1000);
      effects.push(`Hız x${Number(this.player.speedBoostMultiplier || 1).toFixed(1)} (${sec} sn)`);
    }
    if (this.player.slowUntil > now) {
      const sec = Math.ceil((this.player.slowUntil - now) / 1000);
      effects.push(`Yavaş %${Math.round((1 - Number(this.player.slowMultiplier || 1)) * 100)} (${sec} sn)`);
    }
    const wallNow = Date.now();
    if (this.player.armorUntil > wallNow) {
      const sec = Math.ceil((this.player.armorUntil - wallNow) / 1000);
      effects.push(`Zırh %${Math.round((1 - Number(this.player.armorMultiplier || 1)) * 100)} (${sec} sn)`);
    }
    if (this.player.damageBoostUntil > wallNow) {
      const sec = Math.ceil((this.player.damageBoostUntil - wallNow) / 1000);
      effects.push(`Hasar x${Number(this.player.damageBoostMultiplier || 1).toFixed(2).replace(/0$/, '')} (${sec} sn)`);
    }
    if (this.weather && this.weather.state === 'rain') effects.push('Yağmur');
    else if (this.weather && this.weather.state === 'snow') effects.push('Kar');
    this.hud.setBuffs(effects);
  }

  // Açık sandık uzaklaşınca kendiliğinden kapanır.
  _updateChestDistance() {
    if (!this.chestPanel || !this.chestPanel.isOpen || !this.player || !this.placed) return;
    const id = this.chestPanel.id;
    const record = this.placed.records.get(id);
    if (!record) {
      this.chestPanel.close();
      return;
    }
    if (Math.hypot(this.player.x - record.x, this.player.y - record.y) > 130) {
      this.chestPanel.close();
    }
  }

  // /reset-server: dünyayı baştan kur (kesilen nesneler ve düşenler temizlenir).
  applyWorldReset() {
    this.removedByKind = {};
    if (this.layer && typeof this.layer.reset === 'function') this.layer.reset();
    if (this.ground && typeof this.ground.reset === 'function') this.ground.reset();
    if (this.chestPanel && this.chestPanel.isOpen) this.chestPanel.close();
    if (this.drops) this.drops.applyState([]);
    if (this.placed) this.placed.clear();
    if (this.enemySystem) this.enemySystem.clear();
    if (this.animals) this.animals.clear();
    if (this.minimap) this.minimap.redraw();
    const defs = getEventsDefs() || {};
    const resetDef = defs.worldReset || {
      id: 'worldReset',
      kind: 'notice',
      title: 'Dünya Sıfırlandı',
      text: 'Sunucu yeniden başlatıldı; her şey baştan.',
      durationMs: 6000
    };
    if (this.eventBanner) {
      this.eventBanner.push({
        id: resetDef.id,
        kind: resetDef.kind || 'notice',
        title: resetDef.title || '',
        text: resetDef.text || '',
        durationMs: resetDef.durationMs || 6000
      });
    }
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
      if (state.displayName) this.applyLocalName(state.displayName);
    }
    if (Array.isArray(state.achievements)) {
      this.unlockedAchievements = new Set(state.achievements);
      if (this.achievementsPanel) {
        this.achievementsPanel.setUnlocked(state.achievements);
      }
    }
    if (this.hud) this.hud.setSession(state.economy ? state : this.session);
    if (this.shopPanel && this.shopPanel.isOpen) this.shopPanel.refresh();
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
        if (!this.isStarted || this.dead) return;
        if (this.craftingView && this.craftingView.isSearchFocused) return;
        if (this.inventoryView.isOpen) {
          this.toggleInventory();
          return;
        }
        if (this._isWorldInputBlocked()) return;
        this.toggleInventory();
      },
      pickup: () => {
        if (this._isWorldInputBlocked()) return;
        this.interactions.pickUpNearby(this.drops);
      },
      dropItem: () => {
        if (this.craftingView && this.craftingView.isSearchFocused) return;
        if (!this.inventoryView.isOpen || this.dead) return;
        const entry = this.inventoryView.selectedEntry;
        if (entry) this.dropItem(entry.slot.itemId, 1);
      },
      placeItem: () => {
        if (this._isWorldInputBlocked()) return;
        this.placeSelectedItem();
      },
      useItem: () => {
        if (this._isWorldInputBlocked()) return;
        this.useSelectedItem();
      },
      shop: () => {
        if (!this.isStarted || this.dead) return;
        if (this.shopOpen) {
          this.closeShop();
          return;
        }
        if (this._isWorldInputBlocked()) return;
        this.openShop(false);
      }
    };
    this._attachAllKeys();
    // Hotbar hızlı seçimi: 1-5 rakamları her zaman aynı slota atlar.
    if (!this._hotbarKeyAttached && this.input && this.input.keyboard) {
      this._hotbarKeyAttached = true;
      this.input.keyboard.on('keydown', (event) => this._handleHotbarKey(event));
    }
    // Ayar değişince tuşları yeniden bağla (panel kapandığında temizlenir).
    this._settingsUnsubscribe = onSettingsChange(() => this._rebindKeys());
  }

  // 1..5 tuşları: hotbar slotunu seçer, elindeki eşyayı günceller.
  _handleHotbarKey(event) {
    if (!event || !event.code) return;
    const match = /^(?:Digit|Numpad)([1-5])$/.exec(event.code);
    if (!match) return;
    if (this._isWorldInputBlocked()) return;
    if (this.chatBox && this.chatBox.isOpen) return;
    if (!this.inventoryView || !this.inventoryView.hotbar) return;
    const index = Number(match[1]) - 1;
    this.inventoryView.selectHotbar(index);
    if (this.player) this.player.setHeldItem(this.inventoryView.selectedHotbarItem);
  }

  // Tuş event adları Phaser'da 'keydown-<KeyCodes adı>' biçimindedir.
  _attachAllKeys() {
    this._attached = {};
    const settings = getSettings();
    for (const [action, handler] of Object.entries(this._keyHandlers)) {
      const name = settings.keys[action];
      const eventName = 'keydown-' + name;
      this.input.keyboard.on(eventName, handler);
      this._attached[action] = { eventName, handler };
    }
    this._boundKeysKey = Object.keys(settings.keys)
      .map((action) => `${action}:${settings.keys[action]}`).join('|');
  }

  _rebindKeys() {
    const settings = getSettings();
    const nextKey = Object.keys(settings.keys)
      .map((action) => `${action}:${settings.keys[action]}`).join('|');
    // Ses/görüntü ayarı değiştiğinde tuş dinleyicilerini boşuna yeniden bağlama.
    if (nextKey === this._boundKeysKey) return;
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

  // Seçili hotbar eşyası yerleştirilebilirse (ör. kamp ateşi) oyuncunun
  // önüne koyar. Su üstüne konamaz. Doğrulama sunucuda da yapılır.
  placeSelectedItem() {
    if (!this.player) return false;
    const itemId = (this.inventoryView && this.inventoryView.selectedHotbarItem)
      || (this.inventoryView && this.inventoryView.selectedEntry && this.inventoryView.selectedEntry.slot.itemId);
    if (!itemId) return false;
    const itemDef = this.inventoryDefOf(itemId);
    // F: seçili eşya yiyecek/iksir ise tüket, yerleştirilebilirse yere koy.
    if (itemDef && itemDef.consume) return this.useSelectedItem();
    if (!this.network || !this.network.sendPlace) return false;
    if (!itemDef || !itemDef.placeable) return false;
    const side = this.player.facingLeft ? -48 : 48;
    const x = Math.round(this.player.x + side);
    const y = Math.round(this.player.y + 10);
    if (this.terrain && this.terrain.isWaterAt(x, y)) {
      this._spawnWaterRipple(x, y);
      if (this.eventBanner) {
        const msg = (getEventsDefs() || {}).placeWater || {
          id: 'placeWater', kind: 'notice', text: 'Suyun üstüne bir şey koyamazsın.', durationMs: 3500
        };
        this.eventBanner.push({ ...msg });
      }
      return false;
    }
    this.network.sendPlace(itemId, x, y);
    return true;
  }

  // Seçili hotbar eşyası tüketilebilir ya da aletse (olta) kullanır; seçim
  // yoksa envanterdeki ilk tüketilebilir eşyayı, o da yoksa olta arar.
  useSelectedItem() {
    if (!this.player) return false;
    if (Number(this.player.health) <= 0) return false;
    const defOf = (itemId) => this.inventoryDefOf(itemId);
    const isConsumable = (itemId) => Boolean(defOf(itemId) && defOf(itemId).consume);
    const isFishingRod = (itemId) => {
      const def = defOf(itemId);
      return Boolean(def && def.tool && def.tool.action === 'fish');
    };
    let itemId = (this.inventoryView && this.inventoryView.selectedHotbarItem) || null;
    if (itemId && isFishingRod(itemId)) return this.tryFish();
    if (!itemId || !isConsumable(itemId)) {
      const entries = this.inventoryItems();
      const first = entries.find((entry) => entry && entry.slot && isConsumable(entry.slot.itemId));
      itemId = first ? first.slot.itemId : null;
      if (!itemId) {
        const rodEntry = entries.find((entry) => entry && entry.slot && isFishingRod(entry.slot.itemId));
        if (rodEntry) return this.tryFish();
        return false;
      }
    }
    if (!this.network || !this.network.sendConsume) return false;
    this.network.sendConsume(itemId);
    return true;
  }

  // Su kenarında olta at: yakında su yoksa kısa bir uyarı gösterilir.
  tryFish() {
    if (!this.player || !this.network || !this.network.sendFish) return false;
    if (Number(this.player.health) <= 0) return false;
    const now = this.time && Number.isFinite(this.time.now) ? this.time.now : Date.now();
    if (now - (this._lastFishCastAt || 0) < 900) return false;
    const defs = getFishingDefs ? getFishingDefs() : {};
    const range = Number(defs.range) > 0 ? Number(defs.range) : 96;
    const terrain = this.terrain;
    let nearWater = false;
    let waterPoint = null;
    if (terrain && typeof terrain.isWaterAt === 'function') {
      for (let r = 1; r <= 2 && !nearWater; r++) {
        const dist = range * (r === 1 ? 0.55 : 1);
        for (let i = 0; i < 12 && !nearWater; i++) {
          const angle = (i / 12) * Math.PI * 2 + (r - 1) * 0.26;
          const wx = this.player.x + Math.cos(angle) * dist;
          const wy = this.player.y + Math.sin(angle) * dist;
          if (terrain.isWaterAt(wx, wy)) {
            nearWater = true;
            waterPoint = { x: wx, y: wy };
          }
        }
      }
    }
    if (!nearWater) {
      const defs2 = getEventsDefs() || {};
      const msg = defs2.fishNoWater || {
        id: 'fishNoWater', kind: 'notice', title: 'Olta',
        text: 'Balık tutmak için su kenarına yaklaş.', durationMs: 3000
      };
      if (this.eventBanner) this.eventBanner.push({ ...msg });
      return false;
    }
    this._lastFishCastAt = now;
    if (waterPoint) this._spawnWaterRipple(waterPoint.x, waterPoint.y);
    if (this.sfx && this.sfx.fishCast) this.sfx.fishCast();
    this.network.sendFish();
    return true;
  }

  // Su kenarında olta atınca suda genişleyen halka dalgası.
  _spawnWaterRipple(x, y) {
    if (!this.add || typeof this.add.circle !== 'function') return;
    const ring = this.add.circle(x, y, 7, 0x000000, 0)
      .setStrokeStyle(2, 0xd9f0f7, 0.9)
      .setDepth(2);
    this.waterRipples.push({ ring, t: 0, dur: 750 });
  }

  _updateWaterRipples(delta) {
    if (!this.waterRipples || !this.waterRipples.length) return;
    const dt = Math.max(0, Number(delta) || 16);
    for (let i = this.waterRipples.length - 1; i >= 0; i--) {
      const ripple = this.waterRipples[i];
      ripple.t += dt;
      const k = Math.min(1, ripple.t / ripple.dur);
      ripple.ring.setScale(1 + k * 2.2);
      ripple.ring.setAlpha(Math.max(0, 0.9 * (1 - k)));
      if (k >= 1) {
        ripple.ring.destroy();
        this.waterRipples.splice(i, 1);
      }
    }
  }

  // Düşman ödülü altını: kısa bildirim şeridi + toplama sesi.
  onGoldGained(data) {
    if (!data || !(Number(data.amount) > 0)) return;
    const defs = getEventsDefs() || {};
    const template = defs.goldGained || {
      id: 'goldGained', kind: 'notice', title: 'Altın Kazandın!',
      text: '+{amount} altın', durationMs: 2400
    };
    if (this.eventBanner) {
      this.eventBanner.push({
        id: template.id || 'goldGained',
        kind: template.kind || 'notice',
        title: template.title || 'Altın Kazandın!',
        text: String(template.text || '+{amount} altın').replace('{amount}', String(Math.floor(Number(data.amount)))),
        durationMs: template.durationMs || 2400
      });
    }
    if (this.sfx && this.sfx.pickup) this.sfx.pickup();
    if (this.hud && this.session && data.economy && typeof this.session.applyState === 'function') {
      this.session.applyState({ economy: data.economy });
      this.hud.setSession(this.session);
    }
  }

  // Sunucudan balık tutuldu bildirimi: kısa bildirim şeridi.
  onFishCaught(data) {
    if (!data) return;
    const defs = getEventsDefs() || {};
    const template = (data.itemId === 'golden_fish' && defs.goldenFish)
      || defs.fishCaught || {
      id: 'fishCaught', kind: 'notice', title: 'Balık Tuttun!',
      text: '{item} yakaladın.', durationMs: 3500
    };
    const name = data.name || data.itemId || 'Balık';
    if (this.eventBanner) {
      this.eventBanner.push({
        id: template.id || 'fishCaught',
        kind: template.kind || 'notice',
        title: template.title || 'Balık Tuttun!',
        text: String(template.text || '{item} yakaladın.').replace('{item}', name),
        durationMs: template.durationMs || 3500
      });
    }
    if (data.lureUsed) {
      const lureDef = this.inventoryDefOf ? this.inventoryDefOf(data.lureUsed) : null;
      const lureName = (lureDef && lureDef.name) || data.lureUsed;
      const lureTemplate = defs.lureUsed || {
        id: 'lureUsed', kind: 'notice', title: 'Yem Harcandı',
        text: '{item} nadir av şansını artırdı ve harcandı.', durationMs: 2600
      };
      if (this.eventBanner) {
        this.eventBanner.push({
          id: lureTemplate.id || 'lureUsed',
          kind: lureTemplate.kind || 'notice',
          title: lureTemplate.title || 'Yem Harcandı',
          text: String(lureTemplate.text || '{item} harcandı.').replace('{item}', lureName),
          durationMs: lureTemplate.durationMs || 2600
        });
      }
    }
  }

  // Alet/silah dayanıklılığı kritik seviyeye düşünce veya kırılınca bir kez
  // Türkçe uyarı gösterir; tamir edilince yeniden silahlanır.
  _checkToolDurabilityWarnings() {
    if (!this.eventBanner || !this.inventory) return;
    if (!this._durabilityStates) {
      this._durabilityStates = new Map();
      this._durabilityInitialized = false;
    }
    const warnings = collectDurabilityWarnings(
      this.inventory.slots,
      this._durabilityStates,
      (itemId) => this.inventoryDefOf(itemId)
    );
    // İlk envanter yüklemesi yalnızca başlangıç durumunu kaydeder; mevcut
    // hasarlı eşya için yeniden bağlanınca uyarı yağmaz.
    if (!this._durabilityInitialized) {
      this._durabilityInitialized = true;
      return;
    }
    if (!warnings.length) return;
    const defs = getEventsDefs() || {};
    for (const warning of warnings) {
      const template = warning.state === 'broken' ? defs.toolBroken : defs.toolLow;
      if (!template) continue;
      this.eventBanner.push({
        id: `${template.id || 'toolWarning'}:${warning.itemId}`,
        kind: template.kind || 'warning',
        title: template.title || '',
        text: String(template.text || '{item}').replace('{item}', warning.name),
        durationMs: template.durationMs || 3200
      });
    }
  }

  // Tüketim reddi: bekleme süresi veya eşyanın bitmesi Türkçe bildirimle söylenir.
  onConsumeFailed(data) {
    if (!data || !this.eventBanner) return;
    const defs = getEventsDefs() || {};
    if (data.reason === 'cooldown') {
      const template = defs.consumeCooldown || {
        id: 'consumeCooldown', kind: 'notice', title: 'Acele Etme',
        text: 'Bu eşyayı hemen tekrar kullanamazsın; {seconds} sn bekle.',
        durationMs: 2200
      };
      const seconds = Math.max(1, Math.ceil((Number(data.remainingMs) || 0) / 1000));
      this.eventBanner.push({
        ...template,
        text: String(template.text || '{seconds} sn bekle').replace('{seconds}', String(seconds))
      });
      return;
    }
    if (data.reason === 'empty') {
      const template = defs.consumeEmpty || {
        id: 'consumeEmpty', kind: 'notice', title: 'Envanter',
        text: 'Bu eşyadan envanterinde kalmamış.', durationMs: 2500
      };
      this.eventBanner.push({ ...template });
    }
  }

  // Alan etkili tüketilebilir (ör. Kırağı Bombası): oyuncunun çevresinde
  // genişleyip sönen buz halkası gösterir.
  onItemConsumed(data) {
    if (!data || !data.areaSlow || !this.player) return;
    if (!this.add || typeof this.add.circle !== 'function') return;
    const cfg = data.areaSlow;
    const radius = Math.max(16, Number(cfg.radius) || 0);
    if (!(radius > 0)) return;
    try {
      const ring = this.add.circle(this.player.x, this.player.y, radius, 0x9fe4ff, 0.16)
        .setDepth(9000);
      if (ring.setStrokeStyle) ring.setStrokeStyle(2, 0xcfeeff, 0.85);
      ring.setScale(0.2);
      const cleanup = () => {
        if (this._frostRings) {
          const index = this._frostRings.indexOf(ring);
          if (index >= 0) this._frostRings.splice(index, 1);
        }
        if (ring && ring.destroy) ring.destroy();
      };
      this._frostRings = this._frostRings || [];
      this._frostRings.push(ring);
      if (this.tweens && typeof this.tweens.add === 'function') {
        this.tweens.add({
          targets: ring,
          scale: 1,
          alpha: 0,
          duration: Math.max(220, Number(cfg.durationMs) || 420),
          ease: 'Cubic.easeOut',
          onComplete: cleanup
        });
      } else {
        cleanup();
      }
    } catch (error) { /* görsel efekt oyunu durdurmasın */ }
  }

  inventoryDefOf(itemId) {
    // ObjectDefs'ten nesne tanımını al (döngüsel import olmadan).
    try {
      return getGameItemDef(itemId);
    } catch (error) {
      return null;
    }
  }

  // --- Sunucu yetkili envanter taşıma köprüsü ---------------------------
  inventoryLift(index, half = false) {
    if (!this.network || !this.network.sendInventoryLift) return;
    this.network.sendInventoryLift(index, Boolean(half));
  }

  inventoryPlace(index, one = false) {
    if (!this.network || !this.network.sendInventoryPlace) return;
    this.network.sendInventoryPlace(index, Boolean(one));
  }

  inventoryCancelDrag() {
    if (!this.network || !this.network.sendInventoryCancel) return;
    this.network.sendInventoryCancel();
  }

  inventoryDropDrag() {
    if (!this.network || !this.network.sendInventoryDrop) return;
    const x = this.player ? this.player.x : 0;
    const y = this.player ? this.player.y : 0;
    this.network.sendInventoryDrop(x, y);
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
    // Üretim ve Sırala düğmeleri envanterin altına yan yana eklenir.
    this.inventoryView.addSortButton(() => {
      if (this.network && this.network.sendSortInventory) this.network.sendSortInventory();
    });
    this.inventoryView.addCraftButton(() => this.toggleCrafting());
  }

  // Envanterin altındaki Üretim düğmesi: envanter sola kayar, sağdaki
  // boşalan alanı tarif + üretim panelleri doldurur.
  toggleCrafting() {
    if (!this.inventoryView.isOpen) return;
    if (this.craftingView.isOpen) {
      this.craftingView.close();
      if (this.inventoryView.setCraftingMode) this.inventoryView.setCraftingMode(false);
      return;
    }
    if (this.inventoryView.setCraftingMode) this.inventoryView.setCraftingMode(true);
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

  // Sunucu/çevrimdışı mod üretimi reddettiğinde üretim panelinde nedenini göster
  // ve bekleyen isteği temizle (başarısızlıkta inventoryState gelmez).
  onCraftResult(data) {
    this._pendingCraft = null;
    if (this.craftingView && this.craftingView.isOpen) {
      this.craftingView.onCraftFailed(data || {});
    }
  }

  // Hotbar/envanter çizimi için sıralı liste (dolu slotlar).
  inventoryItems() {
    return this.inventoryUi.items();
  }

  // --- Sunucu olayları ---

  applyInventoryState(state) {
    if (!state) return;
    const hasCursor = Object.prototype.hasOwnProperty.call(state, 'cursor');
    // Envanter taşıma kipi tamamen sunucu yetkili: sunucu cursor alanı
    // gönderiyorsa hayalet ikon sunucudaki imleçle eşitlenir. Eski sunucu
    // yanıtlarında (cursor alanı yoksa) yarım kalmış sürüklemeyi bırak.
    if (hasCursor) {
      if (state.cursor) {
        this.inventory.applyState(state.slots);
        if (this.inventoryView) this.inventoryView.syncCursor(state.cursor);
      } else {
        if (this.inventoryView && this.inventoryView.isDragging) {
          this.inventoryView._cancelDrag(false);
        }
        this.inventory.applyState(state.slots);
      }
    } else {
      if (this.inventoryView && this.inventoryView.isDragging) {
        this.inventoryView._cancelDrag(false);
      }
      this.inventory.applyState(state.slots);
    }
    this._checkToolDurabilityWarnings();
    this.stats = state.stats || {};
    if ((Number(this.stats.chopped) || 0) > 0) {
      this._hasChoppedTree = true;
      const hint = (getEventsDefs() || {}).firstChopHint;
      if (hint && this.eventBanner) {
        this.eventBanner.completeGoal(hint.id || 'firstChopHint');
      }
    }
    if (state.drops) this.drops.applyState(state.drops);
    if (this.chestPanel && this.chestPanel.isOpen) this.chestPanel.refresh();
    if (this.shopPanel && this.shopPanel.isOpen) this.shopPanel.onInventoryChange();
    this.refreshUi();
    // Üretim sonucu geldi: bekleyen üretim varsa slotları boşalt.
    if (this._pendingCraft) {
      if (this.craftingView && this.craftingView.isOpen) this.craftingView.onCrafted();
      if (this.sfx && this.sfx.craft) this.sfx.craft();
    }
    this._pendingCraft = null;
  }

  applyWorldState(state) {
    if (!state) return;
    for (const item of state.removed || []) this.handleRemoteObjectRemoved(item.kind, item.id);
    if (state.drops) this.drops.applyState(state.drops);
    if (state.placed && this.placed) this.placed.applyState(state.placed);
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

  // Düşman öldürüldü (sunucu genel yayını veya offline): kısa dağılma
  // efekti, tıklama halkası ve özel yenilme sesi.
  onEnemyKilled(data) {
    if (!data) return;
    const x = Number(data.x) || 0;
    const y = Number(data.y) || 0;
    if (data.name) {
      this.bestiaryKills[data.name] = (Number(this.bestiaryKills[data.name]) || 0) + 1;
    }
    if (this.sfx && this.sfx.enemyDown) this.sfx.enemyDown();
    this.spawnClickEffect(x, y);
    this.spawnKillBurst(x, y);
  }

  // Canavar saat penceresi açılıp kapanırken oyuncuyu bilgilendirir. Kanlı ay
  // sırasında tüm doğal türler zaten uyanık olduğundan ayrı ayrı duyuru
  // yapılmaz; kanlı ayın kendi bildirimi vardır.
  _syncEnemyWindowAnnouncements() {
    if (!this.isStarted || !this.dayNight) return;
    const minutes = typeof this.dayNight.currentMinutes === 'function'
      ? this.dayNight.currentMinutes()
      : null;
    if (!Number.isFinite(minutes)) return;
    const bloodMoon = Boolean(this.dayNight.bloodMoon);
    const defs = getEnemyDefs() || {};
    const events = getEventsDefs() || {};
    const canAnnounce = !this._isWorldInputBlocked() && this.eventBanner;
    for (const [name, def] of Object.entries(defs)) {
      const spawn = def && def.spawn;
      if (!spawn || spawn.ruinGuardian) continue;
      const active = isEnemyWindowActive(spawn, minutes, { bloodMoon: false });
      const previous = this._enemyWindowState.get(name);
      this._enemyWindowState.set(name, active);
      if (!this._enemyWindowsReady || previous === undefined || previous === active) continue;
      if (bloodMoon || !canAnnounce) continue;
      const philosophy = philosophyOf(def);
      const template = active ? events.enemyWindowOpen : events.enemyWindowClose;
      if (!template) continue;
      const vars = {
        name,
        philosophy: philosophy.label || philosophy.id,
        description: philosophy.description || '',
        window: enemyWindowText(spawn)
      };
      const fill = (text) => String(text || '').replace(/\{(\w+)\}/g, (match, key) =>
        (vars[key] !== undefined ? vars[key] : match));
      this.eventBanner.push({
        id: `${template.id || 'enemyWindow'}:${name}:${active ? 'open' : 'close'}:${Date.now()}`,
        kind: template.kind || 'notice',
        title: fill(template.title),
        text: fill(template.text),
        durationMs: Number(template.durationMs) || 4200
      });
    }
    this._enemyWindowsReady = true;
  }

  spawnKillBurst(x, y) {
    if (!this.add || typeof this.add.circle !== 'function') return;
    try {
      const ring = this.add.circle(x, y, 10, 0x000000, 0).setDepth(9000);
      if (ring.setStrokeStyle) ring.setStrokeStyle(2, 0xffd166, 0.9);
      const cleanup = () => {
        if (ring && ring.destroy) ring.destroy();
      };
      if (this.tweens && typeof this.tweens.add === 'function') {
        this.tweens.add({
          targets: ring,
          scale: 2.8,
          alpha: 0,
          duration: 420,
          ease: 'Cubic.easeOut',
          onComplete: cleanup
        });
      } else {
        cleanup();
      }
    } catch (error) { /* görsel efekt oyunu durdurmasın */ }
  }

  // Vahşi hayat karesi (sunucu veya offline moddan).
  applyAnimalsUpdate(payload) {
    if (this.animals) this.animals.sync(payload || { animals: [] });
  }

  // İlk av: tek seferlik pişirme/takas ipucu (localStorage ile kalıcı).
  onAnimalHit(payload) {
    if (!payload || !payload.killed) return;
    if (payload.name) {
      this.wildlifeKills[payload.name] = (Number(this.wildlifeKills[payload.name]) || 0) + 1;
      if (this.bestiaryPanel && this.bestiaryPanel.isOpen) {
        this.bestiaryPanel.setWildlifeKills(this.wildlifeKills);
      }
    }
    if (hasSeenHint('hunt', this.session, this.playerName)) return;
    markHintSeen('hunt', this.session, this.playerName);
    const hint = (getEventsDefs() || {}).firstHuntHint;
    if (!hint || !this.eventBanner) return;
    this.eventBanner.push({
      id: hint.id || 'firstHuntHint',
      kind: hint.kind || 'notice',
      title: hint.title || '',
      text: hint.text || '',
      durationMs: hint.durationMs
    });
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
    if (this.isStarted && this.player && !this.dead && !this.menuOpen && !this.inventoryOpen && !this.settingsOpen && !this.achievementsOpen && !this.bestiaryOpen) {
      if (this._isWorldInputBlocked() && this.player.isDrawingBow && this.player.isDrawingBow()) {
        this.player.cancelBowDraw();
      }
      // Katmanlar önce tazelenir: çarpışma çözümü güncel collider'larla yapılmalı.
      this._updateLayers();
      this.player.update(delta);
      this.interactions.resolveCollisions();
      this.interactions.update(delta);
      this._syncNetwork();
      this._updateDepth();
    } else if (this.player && this.player.isDrawingBow && this.player.isDrawingBow()) {
      this.player.cancelBowDraw();
    }
    if (this.network && this.network.socket && typeof this.network.socket.tick === 'function') {
      this.network.socket.tick(delta);
    }
    if (this.enemySystem) this.enemySystem.update(delta);
    if (this.animals) this.animals.update(delta);
    this.interactions.updateHover(this.drops, delta);
    this.updateClickEffects(delta);
    this._updateWaterRipples(delta);
    this.ground.updateWater(time);
    this.dayNight.update(delta);
    this._syncEnemyWindowAnnouncements();
    this._updateMapPings();
    if (!this.isStarted) this._updateMenuBackground(delta);
    this._updateEnvironmentBanners();
    this._updateLowHealthWarning(delta);
    this._updateChestDistance();
    this._updateBuffDisplay();
    this.ambience.update(delta);
    if (this.weather) this.weather.update(delta);
    if (this.minimap && this.isStarted) this.minimap.update(delta);
    if (this.eventBanner) this.eventBanner.update();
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
    if (this._lastPlayerDepth !== feetDepth) {
      this._lastPlayerDepth = feetDepth;
      this.player.setDepth(feetDepth);
      if (this.playerNameText) this.playerNameText.setDepth(feetDepth);
    }
    this.layer.refreshDepths();
  }

  _sortDepth(feetY) {
    return sortedDepth(feetY, this.cameras.main.scrollY);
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

  updateClickEffects(deltaMs) {
    if (!this.clickEffects.length) return;
    // Gerçek kare süresi: düşük FPS'te de efekt aynı hızda bitsin.
    const dt = Math.max(0, Math.min(0.1, (Number(deltaMs) || 16.7) / 1000));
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