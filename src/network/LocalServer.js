// Sunucu yoksa devreye giren yerel (offline) mod. Aynı olay sözleşmesini
// taklit eder: envanter, düşen eşya ve dünya durumu bellekte tutulur.
// Böylece oyun backend olmadan da tek kişilik oynanabilir.
import { getObjectDef, getGameData, emptyStats, statsList, getEnemyDefs, getAdminSettings, getCombatDefs } from '../core/ObjectDefs.js';
import { getRecipe } from '../core/Crafting.js';
import {
  parseCommand,
  helpText,
  usageError,
  clockPartsFromMs,
  formatClock,
  timePeriod,
  TELEPORT_BESIDE_OFFSET
} from '../../shared/commands.js';

const ADMIN_DENIED = 'Yönetici olmayanlar için bu komut engellendi.';
const ADMIN_COMMANDS = new Set(['hitbox', 'grid', 'ray', 'ai', 'hp', 'heal', 'invincible', 'give', 'tp', 'spawn']);

export class LocalServer {
  constructor(scene) {
    this.scene = scene;
    // LocalServer da bir "oyuncu kimliği" tasinir: istemci kodu socket.id
    // yerine bu degeri gorebilir (tek kisilikte tek oyuncu = 'local').
    this.id = 'local';
    this.handlers = new Map();
    this.inventory = new Array(getGameData().inventorySlots).fill(null);
    this.stats = emptyStats();
    this.drops = [];
    this.dropSeq = 0;
    this.startedAt = Date.now();
    // Tek kişilik modda sohbet: mesajlar yalnızca bu istemcide tutulur.
    this.chatLog = [];
    this._skipMs = 0;
    this.debugState = { hitbox: false, grid: false, ray: false, ai: false };
    this.localEnemies = [];
    this.localEnemySeq = 0;
  }

  _playerName() {
    const name = this.scene && this.scene.playerName;
    return (name && String(name).trim()) || 'Oyuncu';
  }

  // Sunucu tarafiyle ayni yonetici kurali: shared/adminSettings.json'daki
  // admins listesinde olup blocked listesinde olmayan isimler yetkilidir.
  _normalizeName(value) {
    let text = String(value || '').trim();
    try {
      text = text.toLocaleLowerCase('tr-TR');
    } catch (error) {
      text = text.toLowerCase();
    }
    return text;
  }

  _isAdmin(name) {
    const key = this._normalizeName(name);
    if (!key) return false;
    const settings = getAdminSettings();
    const admins = new Set(settings.admins.map((n) => this._normalizeName(n)));
    const blocked = new Set(settings.blocked.map((n) => this._normalizeName(n)));
    return admins.has(key) && !blocked.has(key);
  }

  _requiresAdmin(parsed) {
    if (parsed.name === 'time' && parsed.action === 'get') return false;
    if (parsed.name === 'help') return false;
    if (parsed.name === 'time') return true;
    return ADMIN_COMMANDS.has(parsed.name);
  }

  // NetworkManager ile aynı arayüz: olay dinleyicileri burada tutulur.
  on(event, callback) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(callback);
  }

  emit(event, data) {
    this._handle(event, data);
  }

  _fire(event, data) {
    for (const callback of this.handlers.get(event) || []) callback(data);
  }

  _handle(event, data) {
    switch (event) {
      case 'hello':
        this._fire('currentPlayers', {});
        this._fire('worldState', {
          removed: [],
          drops: this.drops,
          enemies: this.localEnemies.map((enemy) => ({ ...enemy })),
          projectiles: []
        });
        this._fire('timeState', this._timeState());
        this._fire('debugState', { ...this.debugState });
        this._fire('adminState', { isAdmin: this._isAdmin(this._playerName()) });
        this._fire('inventoryState', this._snapshot());
        break;
      case 'pick':
        this._add(data.itemId, 1);
        break;
      case 'drop':
        this._breakdown(data);
        break;
      case 'pickup':
        this._takeDrop(data.id);
        break;
      case 'craft':
        this._craft(data);
        break;
      case 'harvest':
        this._harvest(data);
        break;
      case 'playerAttack':
        this._playerAttack(data);
        break;
      case 'objectRemoved':
        this._fire('inventoryState', this._snapshot());
        break;
      case 'chatSend':
        this._chatSend(data);
        break;
      case 'chatRequest':
        this._fire('chatHistory', this.chatLog.slice());
        break;
      case 'timeSkip': {
        // Zaman hizlandirmasi yalnizca yonetici (op) icin; yetkisiz istek yok sayilir.
        if (!this._isAdmin(this._playerName())) break;
        const ms = Number(data && data.ms);
        if (!Number.isFinite(ms) || ms <= 0) break;
        this._skipMs = (this._skipMs || 0) + Math.min(ms, 30000);
        this._fire('timeState', this._timeState());
        break;
      }
      default:
        break;
    }
  }

  // Yerel modda sunucu yok: kendi mesajımızı yalnizca kendimize yayınlarız.
  // "/" ile baslayan metin komuttur: sohbete dusmez, ortak ayristiriciyla
  // yerelde calisir (sunucu terminaliyle ayni kurallar, "client" baglami).
  _chatSend(data) {
    if (!data || !data.text) return;
    const text = String(data.text).trim();
    if (text.startsWith('/')) {
      this._runCommand(text);
      return;
    }
    const ownName = this._playerName();
    const entry = {
      id: this.chatLog.length + 1,
      kind: data.kind === 'private' ? 'private' : 'chat',
      fromId: null,
      from: ownName,
      to: data.kind === 'private' ? (data.to || null) : null,
      text: String(data.text).slice(0, 140),
      at: Date.now()
    };
    this.chatLog.push(entry);
    if (this.chatLog.length > 50) this.chatLog.shift();
    this._fire('chatMessage', entry);
  }

  _dayLength() {
    return 15 * 60 * 1000;
  }

  _localNowMs() {
    const dayLength = this._dayLength();
    return Date.now() - this.startedAt + (10 / 24) * dayLength + (this._skipMs || 0);
  }

  _timeState() {
    return {
      serverNow: Math.floor(this._localNowMs()),
      dayLength: this._dayLength()
    };
  }

  _say(message) {
    const entry = {
      id: this.chatLog.length + 1, kind: 'system', fromId: null,
      from: 'Sistem', to: null, text: message, at: Date.now()
    };
    this.chatLog.push(entry);
    if (this.chatLog.length > 50) this.chatLog.shift();
    this._fire('chatMessage', entry);
  }

  _localPlayerTarget(targetName) {
    const player = this.scene && this.scene.player;
    if (!player) return { error: 'Oyuncu bulunamadi.' };
    if (!targetName) return { id: 'local', player, self: true };
    const wanted = String(targetName).trim().toLocaleLowerCase('tr-TR');
    const own = this._playerName().toLocaleLowerCase('tr-TR');
    if (wanted && own.startsWith(wanted)) return { id: 'local', player, self: true };
    return { error: `"${targetName}" adli oyuncu bulunamadi.` };
  }

  _setLocalTime(hour, minute) {
    const dayLength = this._dayLength();
    const current = this._localNowMs();
    const inDay = ((current % dayLength) + dayLength) % dayLength;
    const target = ((hour * 60 + minute) / (24 * 60)) * dayLength;
    let delta = target - inDay;
    if (delta < 0) delta += dayLength;
    this._skipMs = (this._skipMs || 0) + delta;
    this._fire('timeState', this._timeState());
  }

  _spawnLocalEnemy(enemyName, count, x, y) {
    const defs = getEnemyDefs() || {};
    const config = defs[enemyName];
    if (!config) return [];
    const total = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
    const baseX = Number(x) || 0;
    const baseY = Number(y) || 0;
    const health = Number(config.stats && config.stats.health) || 100;
    const created = [];
    for (let i = 0; i < total; i++) {
      let px = baseX;
      let py = baseY;
      if (total > 1) {
        const angle = (i / total) * Math.PI * 2;
        const radius = Math.min(96, 28 + total * 4);
        px += Math.cos(angle) * radius;
        py += Math.sin(angle) * radius;
      }
      const enemy = {
        id: `local_e${++this.localEnemySeq}`,
        name: enemyName,
        charKey: config.charKey || 'char1',
        x: px,
        y: py,
        vx: 0,
        vy: 0,
        facingLeft: false,
        anim: 'idle',
        attackSeq: 0,
        health,
        maxHealth: health,
        leaving: false,
        aiState: 'IDLE',
        targetId: null,
        targetName: null
      };
      this.localEnemies.push(enemy);
      created.push(enemy);
    }
    this._fire('enemiesUpdate', {
      t: Date.now(),
      enemies: this.localEnemies.map((enemy) => ({ ...enemy })),
      projectiles: []
    });
    return created;
  }

  // Tek oyunculu komutlar: ortak shared/commands.js ayristiricisi + yerel
  // durum isleyicileri. Cok oyunculuda ayni isi sunucu yapar
  // (server/game/DebugCommands.js).
  _runCommand(text) {
    const enemyNames = Object.keys(getEnemyDefs() || {});
    const player = this.scene && this.scene.player;
    const parsed = parseCommand(text, {
      context: 'client',
      enemyNames,
      issuer: player ? { x: player.x, y: player.y } : { x: 0, y: 0 }
    });
    if (!parsed.isCommand) return;
    if (!parsed.ok) {
      this._say(parsed.error);
      return;
    }
    if (this._requiresAdmin(parsed) && !this._isAdmin(this._playerName())) {
      this._say(ADMIN_DENIED);
      return;
    }
    const name = parsed.name;
    if (name === 'help') {
      this._say(helpText('client'));
      return;
    }
    if (name === 'hitbox' || name === 'grid' || name === 'ray' || name === 'ai') {
      const current = Boolean(this.debugState[name]);
      const next = parsed.mode === null ? !current : Boolean(parsed.mode);
      this.debugState[name] = next;
      this._fire('debugState', { ...this.debugState });
      const labels = {
        hitbox: 'Hitboxlar',
        grid: 'Chunk izgarasi',
        ray: 'Isin cizgileri',
        ai: 'AI durum etiketleri'
      };
      this._say(`${labels[name]} ${next ? 'acildi' : 'kapatildi'}.`);
      return;
    }
    if (name === 'time') {
      if (parsed.action === 'get') {
        const parts = clockPartsFromMs(this._localNowMs(), this._dayLength());
        this._say(`Saat: ${parts.text} (${timePeriod(parts.hour)}).`);
        return;
      }
      this._setLocalTime(parsed.hour, parsed.minute);
      const textOut = formatClock(parsed.hour, parsed.minute);
      this._say(`Saat ${textOut} (${timePeriod(parsed.hour)}) olarak ayarlandi.`);
      return;
    }
    if (name === 'hp') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const targetName = this._playerName();
      if (parsed.amount === null) {
        this._say(`${targetName} cani: ${Math.ceil(Number(p.health) || 0)}/${p.maxHealth}.`);
        return;
      }
      const max = Number(p.maxHealth) > 0 ? Number(p.maxHealth) : 100;
      const clamped = Math.max(0, Math.min(max, Math.floor(parsed.amount)));
      if (p.setHealth) p.setHealth(clamped, max);
      this._say(`${targetName} cani ${clamped} yapildi.`);
      return;
    }
    if (name === 'heal') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const max = Number(p.maxHealth) > 0 ? Number(p.maxHealth) : 100;
      if (p.setHealth) p.setHealth(max, max);
      this._say(`${this._playerName()} cani dolduruldu (${max}/${max}).`);
      return;
    }
    if (name === 'invincible') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const p = target.player;
      const current = Boolean(p.invincible);
      const next = parsed.mode === null ? !current : Boolean(parsed.mode);
      p.invincible = next;
      this._fire('playerInvincibleUpdate', { id: 'local', invincible: next });
      this._say(`${this._playerName()} dokunulmazligi ${next ? 'acildi' : 'kapatildi'}.`);
      return;
    }
    if (name === 'give') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      const itemId = String(parsed.itemId || '').trim();
      if (!getObjectDef(itemId)) {
        this._say(usageError('give', 'client', `Bilinmeyen esya: ${itemId}.`));
        return;
      }
      const added = this._add(itemId, parsed.count);
      if (!(added > 0)) {
        this._say(`Envanter dolu; ${itemId} eklenemedi.`);
        return;
      }
      const extra = added < parsed.count
        ? ` (istenen ${parsed.count}, envanter siniri)`
        : '';
      this._say(`${this._playerName()} envanterine ${itemId} x${added} eklendi${extra}.`);
      return;
    }
    if (name === 'tp') {
      const target = this._localPlayerTarget(parsed.targetName);
      if (target.error) { this._say(target.error); return; }
      let x;
      let y;
      if (parsed.mode === 'coords') {
        x = Number(parsed.x);
        y = Number(parsed.y);
      } else {
        const dest = this._localPlayerTarget(parsed.destName);
        if (dest.error) { this._say(dest.error); return; }
        x = (Number(dest.player.x) || 0) + TELEPORT_BESIDE_OFFSET;
        y = Number(dest.player.y) || 0;
      }
      const p = target.player;
      if (p.setPosition) p.setPosition(x, y);
      if (this.scene && this.scene.playerNameText) {
        this.scene.playerNameText.setPosition(x, y - 44);
      }
      if (this.scene && this.scene.movementSync) this.scene.movementSync.reset();
      this._say(`${this._playerName()} isinlandi: (${Math.round(x)}, ${Math.round(y)}).`);
      return;
    }
    if (name === 'spawn') {
      const defs = getEnemyDefs() || {};
      if (!defs[parsed.enemyName]) {
        this._say(usageError('spawn', 'client', `Bilinmeyen yaratik tipi: ${parsed.enemyName}.`));
        return;
      }
      const created = this._spawnLocalEnemy(parsed.enemyName, parsed.count, parsed.x, parsed.y);
      this._say(`${parsed.enemyName} x${created.length} doguruldu (${Math.round(parsed.x)}, ${Math.round(parsed.y)}).`);
      return;
    }
    this._say(usageError('help', 'client'));
  }

  _localClockParts() {
    return clockPartsFromMs(this._localNowMs(), this._dayLength());
  }

  _localClock() {
    return this._localClockParts().text;
  }

  _snapshot() {
    return { slots: this.inventory, stats: { ...this.stats }, drops: this.drops };
  }

  // Toplanan kaynağa bağlı sayaçları artırır (JSON'daki "stats" tanımından).
  // "source" alanı olan sayaçlar yalnızca ilgili nesne kırıldığında artar.
  _creditResource(itemId, amount) {
    for (const stat of statsList()) {
      if (stat.resource === itemId && !stat.source) {
        this.stats[stat.id] = (this.stats[stat.id] || 0) + amount;
      }
    }
  }

  // Kırılan nesne türüne bağlı sayaçlar (ağaç / kütük ayrımı).
  _creditSource(kind, amount = 1) {
    for (const stat of statsList()) {
      if (stat.source === kind) this.stats[stat.id] = (this.stats[stat.id] || 0) + amount;
    }
  }

  _add(itemId, count) {
    const def = getObjectDef(itemId);
    if (!def) return 0;
    const limit = def.maxStack || getGameData().inventoryMaxStack;
    let remaining = count;
    for (const slot of this.inventory) {
      if (remaining <= 0) break;
      if (slot && slot.itemId === itemId && slot.count < limit) {
        const take = Math.min(remaining, limit - slot.count);
        slot.count += take;
        remaining -= take;
      }
    }
    for (let i = 0; i < this.inventory.length && remaining > 0; i++) {
      if (this.inventory[i] !== null) continue;
      const take = Math.min(remaining, limit);
      this.inventory[i] = { itemId, count: take };
      remaining -= take;
    }
    const added = count - remaining;
    this._creditResource(itemId, added);
    this._fire('inventoryState', this._snapshot());
    return added;
  }

  _remove(itemId, count) {
    let remaining = count;
    for (let i = this.inventory.length - 1; i >= 0 && remaining > 0; i--) {
      const slot = this.inventory[i];
      if (!slot || slot.itemId !== itemId) continue;
      const take = Math.min(remaining, slot.count);
      slot.count -= take;
      remaining -= take;
      if (slot.count <= 0) this.inventory[i] = null;
    }
    return count - remaining;
  }

  // Tek oyunculu düşmana yumruk: mesafe/bekleme/hasar sunucuyla aynı kurallar.
  _playerAttack(data) {
    if (!data) return;
    const player = this.scene && this.scene.player;
    if (!player) return;
    const enemyId = data.enemyId || data.id;
    const index = this.localEnemies.findIndex((enemy) => enemy.id === enemyId);
    if (index === -1) return;
    const enemy = this.localEnemies[index];
    if ((Number(enemy.health) || 0) <= 0) return;
    const combat = getCombatDefs() || {};
    const attack = (combat.player && combat.player.attack) || {};
    const range = Number(attack.range) || 95;
    const cooldown = Number(attack.cooldownMs) || 420;
    const damage = Number(attack.damage) || 25;
    const now = Date.now();
    if (now - (this._lastAttackAt || 0) < cooldown) return;
    const distance = Math.hypot(enemy.x - player.x, enemy.y - player.y);
    if (distance > range) return;
    this._lastAttackAt = now;
    enemy.health = Math.max(0, (Number(enemy.health) || 0) - damage);
    if (enemy.health <= 0) this.localEnemies.splice(index, 1);
    this._fire('enemiesUpdate', {
      t: now,
      enemies: this.localEnemies.map((entry) => ({ ...entry })),
      projectiles: []
    });
  }

  // Kesme tamamlandı: tanımdaki drop eşyası 1..countMax arası rastgele adet
  // yere serilir (sunucudaki davranışın yerel eşdeğeri).
  _harvest(data) {
    if (!data) return;
    const def = getObjectDef(data.kind);
    const drop = def && def.drop;
    const drops = [];
    if (drop) {
      const min = Math.max(1, Math.floor(drop.count || 1));
      const max = Math.max(min, Math.floor(drop.countMax || min));
      const count = min + Math.floor(Math.random() * (max - min + 1));
      for (let i = 0; i < count; i++) {
        drops.push({ id: `d${++this.dropSeq}`, itemId: drop.itemId, x: data.x, y: data.y, at: Date.now() });
      }
      this.drops.push(...drops);
    }
    // Sayaç: ağaç ve kütük ayrı sayılır (JSON'daki "source" alanı).
    this._creditSource(data.kind, 1);
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
  }

  _breakdown(data) {
    const removed = this._remove(data.itemId, Math.max(0, Math.floor(data.n || 0)));
    const drops = [];
    for (let i = 0; i < removed; i++) {
      drops.push({ id: `d${++this.dropSeq}`, itemId: data.itemId, x: data.x, y: data.y, at: Date.now() });
    }
    this.drops.push(...drops);
    this._fire('inventoryState', this._snapshot());
    if (drops.length) this._fire('dropsSpawned', { drops });
  }

  _takeDrop(id) {
    const index = this.drops.findIndex((drop) => drop.id === id);
    if (index === -1) return;
    const drop = this.drops.splice(index, 1)[0];
    this._add(drop.itemId, 1);
    this._fire('dropRemoved', { id });
  }

  // Tek oyunculu üretim: tarif doğrulanır, girdiler düşer, çıktı eklenir.
  // (Çok oyunculuda aynı işi sunucu yapar; bkz. server/game/InventoryStore.craft)
  _craft(data) {
    if (!data || typeof data.recipeId !== 'string') return;
    const recipe = getRecipe(data.recipeId);
    if (!recipe) return;
    const norm = (data.slots || []).map((slot) =>
      slot && slot.itemId ? { itemId: slot.itemId, count: Math.floor(slot.count) || 0 } : null
    );
    while (norm.length < 4) norm.push(null);
    for (let i = 0; i < 4; i++) {
      const want = recipe.inputs[i] || null;
      const got = norm[i];
      if (!want && !got) continue;
      if (!want || !got) return;
      if (want.itemId !== got.itemId || got.count < want.count) return;
    }
    for (const input of recipe.inputs) {
      let total = 0;
      for (const slot of this.inventory) {
        if (slot && slot.itemId === input.itemId) total += slot.count;
      }
      if (total < input.count) return;
    }
    const removed = [];
    for (const input of recipe.inputs) {
      const got = this._remove(input.itemId, input.count);
      removed.push({ itemId: input.itemId, count: got });
      if (got < input.count) {
        for (const back of removed) {
          if (back.count > 0) this._addSilent(back.itemId, back.count);
        }
        this._fire('inventoryState', this._snapshot());
        return;
      }
    }
    const before = JSON.stringify(this.inventory);
    // Cikti objectDefs'te tanimli; normal ekleme yeterli.
    this._add(recipe.output.itemId, recipe.output.count);
    // Çıktı sığmadıysa (envanter dolu) işlemi geri al.
    if (JSON.stringify(this.inventory) === before) {
      for (const back of removed) {
        if (back.count > 0) this._addSilent(back.itemId, back.count);
      }
      this._fire('inventoryState', this._snapshot());
      return;
    }
    // _add zaten inventoryState yayinlar.
  }

  _addSilent(itemId, count) {
    const def = getObjectDef(itemId) || { maxStack: getGameData().inventoryMaxStack };
    const limit = def.maxStack || getGameData().inventoryMaxStack;
    let remaining = count;
    for (const slot of this.inventory) {
      if (remaining <= 0) break;
      if (slot && slot.itemId === itemId && slot.count < limit) {
        const take = Math.min(remaining, limit - slot.count);
        slot.count += take;
        remaining -= take;
      }
    }
    for (let i = 0; i < this.inventory.length && remaining > 0; i++) {
      if (this.inventory[i] !== null) continue;
      const take = Math.min(remaining, limit);
      this.inventory[i] = { itemId, count: take };
      remaining -= take;
    }
  }
}