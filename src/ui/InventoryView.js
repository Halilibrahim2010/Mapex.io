// Envanter/hotbar çizimi: slot içeriği tamamen Inventory'den gelir,
// ikonlar JSON'daki nesne tanımından okunur. Yeni nesne eklenince UI
// kendiliğinden gösterir — burada tür adı geçmez.
import { getObjectDef } from "../core/ObjectDefs.js";
import { craftingRecipes } from "../core/Crafting.js";
import { UI_DEPTH } from "./uiDepth.js";

const SLOT_SRC = 16;
const SLOT_SRC_X0 = 16;
const SLOT_SRC_Y = 48;
const SLOT_SCALE = 3;

// Slot ikonları: boş texture key'i Phaser'da __MISSING'e düşer ve görünmez
// kalır; bu yüzden ikonlar geçerli bir dokuyla (ilk tanımlı nesne) yaratılır,
// içerik gelince setTexture ile değiştirilir.
const ICON_PLACEHOLDER = "__ICON_EMPTY__";
const ICON_MAX_SIZE = 40;

function ensureIconPlaceholder(scene) {
  if (scene.textures.exists(ICON_PLACEHOLDER)) return;
  const g = scene.make.graphics({ x: 0, y: 0, add: false });
  g.fillStyle(0x000000, 0);
  g.fillRect(0, 0, 2, 2);
  g.generateTexture(ICON_PLACEHOLDER, 2, 2);
  g.destroy();
}

// Dayanıklılık çubuğu rengi: yeşil → turuncu → kırmızı; kırıkta boş.
export function durabilityBarColor(ratio) {
  if (ratio <= 0) return 0x6b6b6b;
  if (ratio <= 0.25) return 0xff5c5c;
  if (ratio <= 0.5) return 0xffb347;
  return 0x7ee081;
}

export class InventoryView {
  constructor(scene) {
    this.scene = scene;
    this.hotbar = null;
    this.window = null;
    this.isOpen = false;
    this.selectedIndex = null;
    this.selectedHotbarIndex = null;
    this.dropBuffer = "";
    this._hoverText = null;
    this._byIndex = new Map();
    this._dragSourceIndex = null;
    this._dragItem = null;
    this._ghostIcon = null;
    this._onPointerMove = null;
    this._onPointerUp = null;
    this._onPointerDown = null;
    this._lastPointer = { x: 0, y: 0 };
    ensureIconPlaceholder(scene);
  }

  // Üretim sahnesinde taşıma işlemleri sunucuya iletilir; saf UI testlerinde
  // (scene.inventoryLift yoksa) yerel geri dönüş davranışı korunur.
  _authoritative() {
    return Boolean(this.scene && typeof this.scene.inventoryLift === 'function');
  }

  // Sunucudan gelen imleç (cursor) durumunu hayalet ikona yansıtır.
  syncCursor(cursor) {
    if (!cursor || !cursor.itemId || !(Number(cursor.count) > 0)) {
      if (this._dragItem) this._cancelDrag(false);
      return;
    }
    this._dragItem = { itemId: cursor.itemId, count: Math.max(1, Math.floor(Number(cursor.count) || 1)) };
    if (cursor.durability !== undefined) this._dragItem.durability = Number(cursor.durability) || 0;
    this._dragSourceIndex = null;
    const p = this._lastPointer || { x: 0, y: 0 };
    this._createGhost(this._dragItem.itemId, p.x, p.y);
    if (this.scene.input && this.scene.input.setDefaultCursor) {
      this.scene.input.setDefaultCursor("grabbing");
    }
  }

  // Nesnenin envanterde gösterilecek ikon anahtarı (JSON'daki ilk texture).
  iconOf(itemId) {
    const def = getObjectDef(itemId);
    if (!def || !def.textures.length) return null;
    const key = def.textures[0];
    return this.scene.textures.exists(key) ? key : null;
  }

  labelOf(itemId) {
    const def = getObjectDef(itemId);
    return def ? def.name : itemId;
  }

  stackLabelOf(itemId, count) {
    const def = getObjectDef(itemId);
    const base = def && def.stackLabel ? def.stackLabel : this.labelOf(itemId);
    return `${base} (x${count})`;
  }

  // Eşyanın kısa etki açıklaması (hover ipucu için, JSON tanımından türetilir).
  describeOf(itemId, slotData = null) {
    const def = getObjectDef(itemId);
    if (!def) return '';
    const parts = [];
    if (def.durability && Number(def.durability.max) > 0) {
      const max = Number(def.durability.max);
      const current = slotData && slotData.durability !== undefined
        ? Number(slotData.durability) : max;
      if (current <= 0) parts.push('Körelmiş (onarım gerek)');
      else parts.push(`Dayanıklılık: ${Math.round(current)}/${max}`);
      if (def.durability.repairItem) parts.push('onarım tarifiyle tamir et');
    }
    if (def.consume) {
      if (Number(def.consume.health) > 0) parts.push(`+${Number(def.consume.health)} can`);
      if (Number(def.consume.energy) > 0) parts.push(`+${Number(def.consume.energy)} enerji`);
      if (def.consume.speedBoost) {
        const sec = Math.round((Number(def.consume.speedBoost.durationMs) || 0) / 1000);
        parts.push(`hız x${Number(def.consume.speedBoost.multiplier || 1).toFixed(1)} (${sec} sn)`);
      }
      if (def.consume.damageReduction) {
        const sec = Math.round((Number(def.consume.damageReduction.durationMs) || 0) / 1000);
        parts.push(`hasar -%${Math.round((1 - Number(def.consume.damageReduction.multiplier || 1)) * 100)} (${sec} sn)`);
      }
      if (def.consume.damageBoost) {
        const sec = Math.round((Number(def.consume.damageBoost.durationMs) || 0) / 1000);
        const pct = Math.round((Number(def.consume.damageBoost.multiplier || 1) - 1) * 100);
        parts.push(`hasar +%${pct} (${sec} sn)`);
      }
      if (def.consume.areaSlow) {
        const area = def.consume.areaSlow;
        const sec = Math.max(1, Math.round((Number(area.durationMs) || 0) / 1000));
        const pct = Math.round((1 - Number(area.multiplier || 1)) * 100);
        parts.push(`çevredeki düşmanları %${pct} yavaşlatır (${sec} sn, ${Math.round(Number(area.radius) || 0)}px)`);
      }
    }
    if (def.weapon) {
      if (def.weapon.type === 'ranged') {
        const proj = def.weapon.projectile || {};
        const minDmg = Math.round(Number(proj.baseDamageMin) || 16);
        const maxDmg = Math.round(Number(proj.baseDamageMax) || 42);
        parts.push(`${minDmg}-${maxDmg} ok hasarı (mesafeye bağlı)`);
        parts.push('sol tıkı basılı tut, bırakınca at');
      } else {
        if (Number(def.weapon.damageBonus) > 0) {
          parts.push(`+${Number(def.weapon.damageBonus)} hasar`);
        }
        if (Number(def.weapon.rangeBonus) > 0) {
          parts.push(`menzil +${Number(def.weapon.rangeBonus)}`);
        }
        if (Number(def.weapon.cooldownMs) > 0) {
          parts.push(`${(Number(def.weapon.cooldownMs) / 1000).toFixed(2)} sn vuruş aralığı`);
        }
        if (def.weapon.energyCost !== undefined && Number(def.weapon.energyCost) >= 0) {
          parts.push(`${Number(def.weapon.energyCost)} enerji`);
        }
        if (def.weapon.slow && Number(def.weapon.slow.durationMs) > 0) {
          const sec = (Number(def.weapon.slow.durationMs) / 1000).toFixed(1);
          parts.push(`vuruşta ${sec} sn yavaşlatır (x${Number(def.weapon.slow.multiplier || 1).toFixed(2)})`);
        }
        if (Number(def.weapon.knockback) > 0) {
          parts.push(`vuruşta ${Math.round(Number(def.weapon.knockback))}px geri iter`);
        }
      }
    }
    if (def.ammo) parts.push('yay mühimmatı');
    if (def.lure && Number(def.lure.rareMultiplier) > 1) {
      parts.push(`nadir balık şansı x${Number(def.lure.rareMultiplier).toFixed(1)} (balık tutarken 1 adet harcanır)`);
    }
    if (def.tool && def.tool.action === 'chop' && Number(def.tool.speedMultiplier) > 1) {
      parts.push(`kesme x${Number(def.tool.speedMultiplier).toFixed(1)}`);
    }
    if (def.tool && def.tool.action === 'fish') parts.push('su kenarında G ile balık tut');
    if (def.placeable) {
      if (Number(def.placeable.healPerSecond) > 0) {
        parts.push(`yakındaki oyuncuları iyileştirir (+${Number(def.placeable.healPerSecond)}/sn)`);
      }
      if (def.placeable.respawnAnchor) parts.push('ölünce burada yeniden doğarsın');
      if (def.placeable.aura && def.placeable.aura.kind === 'slowEnemies') {
        const pct = Math.round((1 - Number(def.placeable.aura.slow && def.placeable.aura.slow.multiplier || 1)) * 100);
        parts.push(`çevresindeki düşmanları %${pct} yavaşlatır (${Math.round(Number(def.placeable.aura.radius) || 0)}px)`);
      }
      if (def.placeable.aura && def.placeable.aura.kind === 'damageEnemies') {
        const dps = Number(def.placeable.aura.damagePerSecond) || 0;
        if (dps > 0) {
          parts.push(`çevresindeki düşmanlara saniyede ${dps} hasar verir (${Math.round(Number(def.placeable.aura.radius) || 0)}px)`);
        }
      }
      if (def.light && Number(def.light.radius) > 0) {
        parts.push(`ışık yarıçapı ${Math.round(Number(def.light.radius))}px`);
      }
      parts.push('F ile yerleştir');
    }
    // İstasyon isteyen tariflerin çıktısı için hangi istasyonun gerektiğini söyle.
    const station = this._craftStationOf(itemId);
    if (station) {
      const stationDef = getObjectDef(station);
      const stationName = stationDef && stationDef.name ? stationDef.name : station;
      parts.push(`${stationName} yakınında üretilir`);
    }
    return parts.join(', ');
  }

  // Eşya kamptaki bir istasyon tarifinin çıktısıysa istasyon kimliğini döndürür.
  _craftStationOf(itemId) {
    if (!itemId) return null;
    let recipes = [];
    try {
      recipes = craftingRecipes() || [];
    } catch (error) {
      return null;
    }
    for (const recipe of recipes) {
      if (!recipe || !recipe.station || recipe.repair) continue;
      if (recipe.output && recipe.output.itemId === itemId) return recipe.station;
    }
    return null;
  }

  _createHoverText(depth) {
    if (this._hoverText && this._hoverText.active) return this._hoverText;
    this._hoverText = this.scene.add
      .text(0, 0, "", {
        fontFamily: "Monocraft",
        fontSize: "13px",
        color: "#ffe9b0",
        stroke: "#000000",
        strokeThickness: 2,
      })
      .setOrigin(0.5)
      .setDepth(depth)
      .setScrollFactor(0)
      .setVisible(false);
    return this._hoverText;
  }

  // --- Hotbar (ekranın alt ortası) ---

  createHotbar(columns = 5) {
    this._hotbarColumns = columns;
    const cam = this.scene.cameras.main;
    const group = this.scene.add.group();
    const depth = UI_DEPTH - 1;
    const slot = SLOT_SRC * SLOT_SCALE;
    const gap = 8;
    const totalWidth = columns * slot + (columns - 1) * gap;
    const startX = cam.width / 2 - totalWidth / 2 + slot / 2;
    const startY = cam.height - 30;
    const panel = this.scene.textures.get("action_panel");
    const slots = [];

    for (let i = 0; i < columns; i++) {
      const frameKey = `hotbar_cell_${i}`;
      if (!panel.has(frameKey)) {
        panel.add(
          frameKey,
          0,
          SLOT_SRC_X0 + i * SLOT_SRC,
          SLOT_SRC_Y,
          SLOT_SRC,
          SLOT_SRC,
        );
      }
      const x = startX + i * (slot + gap);
      const bg = this.scene.add
        .image(x, startY, "action_panel", frameKey)
        .setScale(SLOT_SCALE)
        .setDepth(depth)
        .setScrollFactor(0)
        .setInteractive();
      group.add(bg);
      const icon = this.scene.add
        .image(x, startY - 4, ICON_PLACEHOLDER)
        .setScale(1.2)
        .setDepth(depth)
        .setScrollFactor(0)
        .setVisible(false);
      group.add(icon);
      const countText = this.scene.add
        .text(x + slot / 2 - 4, startY + slot / 2 - 6, "", {
          fontFamily: "Monocraft",
          fontSize: "16px",
          fontStyle: "bold",
          color: "#ffffff",
          stroke: "#000000",
          strokeThickness: 2,
        })
        .setOrigin(1, 1)
        .setDepth(depth)
        .setScrollFactor(0);
      group.add(countText);
      bg.on("pointerover", () => { if (this.selectedHotbarIndex !== i) bg.setTint(0x9fe8a8); });
      bg.on("pointerout", () => { if (this.selectedHotbarIndex !== i) bg.clearTint(); });
      const keyText = this.scene.add
        .text(x - slot / 2 + 5, startY - slot / 2 + 4, String(i + 1), {
          fontFamily: "Monocraft",
          fontSize: "12px",
          fontStyle: "bold",
          color: "#ffe9a8",
          stroke: "#000000",
          strokeThickness: 2,
        })
        .setOrigin(0, 0)
        .setDepth(depth + 1)
        .setScrollFactor(0);
      group.add(keyText);
      bg.on("pointerdown", () => {
        this.selectHotbar(i);
        if (this.scene.player) {
          this.scene.player.setHeldItem(this.selectedHotbarItem);
        }
      });
      // Mini dayanıklılık çubuğu (slotu üst kenarı): yalnızca dayanıklılığı
      // olan alet/silahlarda görünür, azalınca turuncu/kırmızıya döner.
      const barW = slot - 18;
      const barBg = this.scene.add
        .rectangle(x - barW / 2, startY - slot / 2 + 5, barW, 4, 0x14100c, 0.92)
        .setOrigin(0, 0.5)
        .setDepth(depth + 1)
        .setScrollFactor(0)
        .setVisible(false);
      const barFill = this.scene.add
        .rectangle(x - barW / 2, startY - slot / 2 + 5, barW, 3, 0x7ee081, 1)
        .setOrigin(0, 0.5)
        .setDepth(depth + 2)
        .setScrollFactor(0)
        .setVisible(false);
      group.add(barBg);
      group.add(barFill);
      slots.push({ bg, icon, countText, keyText, durabilityBg: barBg, durabilityFill: barFill, barW });
    }

    group.add(this._createHoverText(depth + 1));
    // Hotbar arka planı: slotların arkasında duran onlyhotbar.png (106x26).
    // Slot dizisini kapsayacak boyuta ölçeklenir, depth ile en arkada tutulur.
    const bgPaddingX = 10;
    const bgPaddingY = 8;
    const bgTargetW = totalWidth + bgPaddingX * 2;
    const bgTargetH = slot + bgPaddingY * 2;
    const hotbarBg = this.scene.add
      .image(cam.width / 2, startY, "hotbar_bg")
      .setDepth(depth - 1)
      .setScrollFactor(0);
    hotbarBg.setDisplaySize(bgTargetW, bgTargetH);
    group.add(hotbarBg);
    this.hotbar = { group, slots, startX, startY, slot, gap, bg: hotbarBg };
    // Ana menüde arka planda sadece harita görünsün: hotbar oyun başlayana dek gizli.
    group.setVisible(false);

    return this.hotbar;
  }

  // Ana menü önizlemesi ↔ oyun geçişinde hotbar görünürlüğü.
  setHotbarVisible(visible) {
    if (!this.hotbar) return;
    this.hotbar.group.setVisible(Boolean(visible));
  }

  // Hotbar elemanlarını güncel ekran boyutuna göre yeniden konumlandırır.
  layoutHotbar(width, height) {
    if (!this.hotbar) return;
    const w =
      width !== undefined
        ? width
        : this.scene.scale
          ? this.scene.scale.width
          : this.scene.cameras.main.width;
    const h =
      height !== undefined
        ? height
        : this.scene.scale
          ? this.scene.scale.height
          : this.scene.cameras.main.height;
    const columns = this._hotbarColumns || 5;
    const { slots, slot, gap } = this.hotbar;
    const totalWidth = columns * slot + (columns - 1) * gap;
    const startX = w / 2 - totalWidth / 2 + slot / 2;
    const startY = h - 30;

    this.hotbar.startX = startX;
    this.hotbar.startY = startY;

    for (let i = 0; i < slots.length; i++) {
      const x = startX + i * (slot + gap);
      const s = slots[i];
      if (s.bg) s.bg.setPosition(x, startY);
      if (s.icon) s.icon.setPosition(x, startY - 4);
      if (s.countText)
        s.countText.setPosition(x + slot / 2 - 4, startY + slot / 2 - 6);
      if (s.keyText)
        s.keyText.setPosition(x - slot / 2 + 5, startY - slot / 2 + 4);
      if (s.durabilityBg)
        s.durabilityBg.setPosition(x - s.barW / 2, startY - slot / 2 + 5);
      if (s.durabilityFill)
        s.durabilityFill.setPosition(x - s.barW / 2, startY - slot / 2 + 5);
    }
    // Arka plan her zaman slot dizisinin ortasında durur.
    if (this.hotbar.bg) this.hotbar.bg.setPosition(w / 2, startY);
  }

  _repositionHotbar() {
    this.layoutHotbar();
  }

  // İkonu slota sığacak şekilde ölçekler (pixel art oranı korunur).
  _fitIcon(icon, maxSize = ICON_MAX_SIZE) {
    icon.setScale(1);
    const src = icon.getSourceImage ? icon.getSourceImage() : null;
    const w = src ? src.width : icon.width;
    const h = src ? src.height : icon.height;
    if (!w || !h) return;
    const scale = Math.min(maxSize / w, maxSize / h);
    icon.setScale(scale);
  }

  refreshHotbar(items) {
    if (!this.hotbar) return;
    const { slots, startX, startY, slot, gap } = this.hotbar;
    // Önce tüm slotları temizle
    for (let i = 0; i < slots.length; i++) {
      slots[i].icon.setVisible(false);
      slots[i].countText.setVisible(false);
      if (slots[i].durabilityBg) slots[i].durabilityBg.setVisible(false);
      if (slots[i].durabilityFill) slots[i].durabilityFill.setVisible(false);
    }
    // Dolu slotları yerleştir
    for (const entry of items) {
      const i = entry.index;
      if (i >= slots.length) continue;
      const slotData = entry.slot;
      const icon = this.iconOf(slotData.itemId);
      if (!icon) continue;
      const s = slots[i];
      s.icon.setTexture(icon);
      this._fitIcon(s.icon, slot * 0.7);
      s.icon.setVisible(true);
      s.countText.setText(String(slotData.count)).setVisible(true);
      s.icon.setPosition(startX + i * (slot + gap), startY - 4);
      this._updateDurabilityBar(s, slotData);
    }
  }

  // Dayanıklılık çubuğunu günceller: alet/silah dışında gizler.
  _updateDurabilityBar(slotObj, slotData) {
    if (!slotObj || !slotObj.durabilityBg || !slotObj.durabilityFill) return null;
    const def = slotData && getObjectDef(slotData.itemId);
    const dur = def && def.durability;
    const max = dur ? Number(dur.max) : 0;
    if (!(max > 0)) {
      slotObj.durabilityBg.setVisible(false);
      slotObj.durabilityFill.setVisible(false);
      return null;
    }
    const raw = slotData.durability !== undefined ? Number(slotData.durability) : max;
    const current = Number.isFinite(raw) ? Math.max(0, Math.min(max, raw)) : max;
    const ratio = max > 0 ? current / max : 0;
    slotObj.durabilityBg.setVisible(true);
    if (ratio <= 0) {
      slotObj.durabilityFill.setVisible(false);
    } else {
      slotObj.durabilityFill.setVisible(true);
      slotObj.durabilityFill.setFillStyle(durabilityBarColor(ratio));
      slotObj.durabilityFill.setScale(Math.max(0.04, ratio), 1);
    }
    return { ratio, current, max };
  }

  selectHotbar(index) {
    if (!this.hotbar) return;
    if (this.selectedHotbarIndex !== null) {
      const prev = this.hotbar.slots[this.selectedHotbarIndex];
      if (prev && prev.bg) prev.bg.clearTint();
    }
    this.selectedHotbarIndex = index;
    const curr = this.hotbar.slots[index];
    if (curr && curr.bg) curr.bg.setTint(0xffd700);
  }

  get selectedHotbarItem() {
    if (!this.hotbar || this.selectedHotbarIndex === null) return null;
    const slot = this.scene.inventory ? this.scene.inventory.slots[this.selectedHotbarIndex] : null;
    return slot ? slot.itemId : null;
  }

  // --- Tam envanter penceresi (I tuşu) ---

  _computeGeometry(shifted) {
    const cam = this.scene.cameras.main;
    const margin = 16;
    const gap = 12;
    let pw;
    let ph;
    let px;
    let py;
    let craftBounds = null;
    if (!shifted) {
      pw = Math.min(560, cam.width - 40);
      ph = Math.min(440, cam.height - 40);
      px = cam.width / 2;
      py = cam.height / 2;
    } else {
      // Üretim açıkken envanter + üretim paneli tek bir bütün olarak ekranın
      // ortasına hizalanır (sola yapışmaz). Panele ~100px daraltılmış genişlik
      // ve kenarlarda güvenli boşluk verilir.
      const maxTotal = Math.max(320, cam.width - margin * 2 - gap);
      let invW = Math.min(560, Math.max(220, Math.floor(cam.width * 0.42)));
      let craftW = Math.min(480, Math.max(170, Math.floor(cam.width * 0.36)));
      if (invW + craftW > maxTotal) {
        const k = maxTotal / (invW + craftW);
        invW = Math.max(200, Math.floor(invW * k));
        craftW = Math.max(120, Math.floor(craftW * k));
        if (invW + craftW > maxTotal) craftW = Math.max(110, maxTotal - invW);
      }
      const total = invW + gap + craftW;
      const startX = Math.max(margin, Math.round((cam.width - total) / 2));
      pw = invW;
      ph = Math.min(440, cam.height - 40);
      px = startX + invW / 2;
      py = cam.height / 2;
      craftBounds = {
        x: startX + invW + gap,
        y: py - ph / 2,
        w: craftW,
        h: ph
      };
    }
    const grid = { cols: 5, rows: 3, slot: 64, gap: 32 };
    const maxGridW = Math.max(120, pw - 28);
    const baseW = grid.cols * grid.slot + (grid.cols - 1) * grid.gap;
    if (baseW > maxGridW) {
      const k = maxGridW / baseW;
      grid.slot = Math.max(34, Math.floor(grid.slot * k));
      grid.gap = Math.max(6, Math.floor(grid.gap * k));
    }
    return {
      px,
      py,
      pw,
      ph,
      bounds: { x: px - pw / 2, y: py - ph / 2, w: pw, h: ph },
      craftBounds,
      grid
    };
  }

  _bindWindowInput() {
    if (this._onPointerMove) return;
    this._onPointerMove = (pointer) => {
      if (!pointer) return;
      this._lastPointer = { x: pointer.x, y: pointer.y };
      if (this._ghostIcon) {
        this._ghostIcon.setPosition(pointer.x, pointer.y);
      }
    };
    // Panel dışına tıklama: taşınan yığının tamamı yere bırakılır. Hücre ve
    // üretim slotu tıklamaları kendi pointerdown işleyicilerinde ele alınır.
    this._onPointerDown = (pointer) => {
      if (pointer) this._lastPointer = { x: pointer.x, y: pointer.y };
      this._handleGlobalPointerDown(pointer);
    };
    this.scene.input.on("pointermove", this._onPointerMove);
    this.scene.input.on("pointerdown", this._onPointerDown);
  }

  get isDragging() {
    return Boolean(this._dragItem && this._dragItem.itemId && this._dragItem.count > 0);
  }

  _isRightPointer(pointer, event) {
    if (event && Number(event.button) === 2) return true;
    if (!pointer) return false;
    if (Number(pointer.button) === 2) return true;
    if (typeof pointer.rightButtonDown === 'function') return Boolean(pointer.rightButtonDown());
    return false;
  }

  _stackLimit(itemId) {
    if (this.scene.inventory && typeof this.scene.inventory.stackLimit === 'function') {
      return this.scene.inventory.stackLimit(itemId);
    }
    const def = getObjectDef(itemId);
    return (def && def.maxStack) || (this.scene.inventory && this.scene.inventory.maxStack) || 99;
  }

  _pointerOnCell(pointer) {
    if (!this.window || !pointer) return false;
    return this._targetCellAt(pointer.x, pointer.y) !== null;
  }

  _targetCellAt(x, y) {
    if (!this.window || !Array.isArray(this.window.cells)) return null;
    const slotSize = this.window.slotSize || 64;
    const half = slotSize / 2;
    for (let i = 0; i < this.window.cells.length; i++) {
      const cell = this.window.cells[i];
      const bg = cell && cell.bg;
      if (!bg) continue;
      if (x >= bg.x - half && x <= bg.x + half && y >= bg.y - half && y <= bg.y + half) {
        return i;
      }
    }
    return null;
  }

  _pointerOnCraftSlot(pointer) {
    if (!pointer || !this.craftingView || !this.craftingView.isOpen) return false;
    const cells = this.craftingView.slotCells || [];
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const bg = cell && cell.bg;
      if (!bg || !bg.active) continue;
      if (typeof bg.getBounds === 'function') {
        const b = bg.getBounds();
        if (pointer.x >= b.left && pointer.x <= b.right && pointer.y >= b.top && pointer.y <= b.bottom) return true;
      } else {
        const w = Number(bg.width) || 0;
        const h = Number(bg.height) || 0;
        if (pointer.x >= bg.x - w / 2 && pointer.x <= bg.x + w / 2
          && pointer.y >= bg.y - h / 2 && pointer.y <= bg.y + h / 2) return true;
      }
    }
    return false;
  }

  _insideUiAt(pointer) {
    if (!pointer) return false;
    const b = this.window && this.window.panelBounds;
    if (b && pointer.x >= b.x && pointer.x <= b.x + b.w
      && pointer.y >= b.y && pointer.y <= b.y + b.h) return true;
    const craft = this.craftingView && this.craftingView.isOpen
      ? this.craftingView.panelBounds : null;
    if (craft && pointer.x >= craft.x && pointer.x <= craft.x + craft.w
      && pointer.y >= craft.y && pointer.y <= craft.y + craft.h) return true;
    return false;
  }

  _handleGlobalPointerDown(pointer) {
    if (!this.isOpen || !this.isDragging || !pointer) return;
    // Hücre ve üretim slotu tıklamaları kendi işleyicilerinde çözülür.
    if (this._pointerOnCell(pointer) || this._pointerOnCraftSlot(pointer)) return;
    if (this._insideUiAt(pointer)) return;
    if (this._isRightPointer(pointer)) {
      this._cancelDrag(true);
      return;
    }
    const item = this._dragItem;
    if (!item) return;
    if (this._authoritative()) {
      this.inventoryDropToWorld();
      return;
    }
    this._cancelDrag(false);
    if (this.scene.dropItem) this.scene.dropItem(item.itemId, item.count);
    if (this.scene.inventoryUi) this.scene.inventoryUi.refresh();
  }

  _buildWindow(items, shifted) {
    const cam = this.scene.cameras.main;
    const geom = this._computeGeometry(shifted);
    const { px, py, pw, ph, bounds, grid } = geom;
    const group = this.scene.add.group();
    const d = UI_DEPTH;

    // Karartma katmanı her zaman ekranın TAM ortasına hizalanır; üretim
    // açılınca envanter sola kaydığından px kullanılırsa sağ taraf açıkta kalır.
    const backdrop = this.scene.add
      .rectangle(cam.width / 2, cam.height / 2, cam.width, cam.height, 0x000000, 0.55)
      .setDepth(d)
      .setScrollFactor(0)
      .setInteractive();
    group.add(backdrop);
    this._backdrop = backdrop;
    const panel = this.scene.add
      .rectangle(px, py, pw, ph, 0x2b2118, 0.97)
      .setDepth(d)
      .setScrollFactor(0)
      .setInteractive();
    group.add(panel);
    const border = this.scene.add
      .rectangle(px, py, pw, ph)
      .setStrokeStyle(2, 0x8a5a2b, 1)
      .setDepth(d)
      .setScrollFactor(0);
    group.add(border);
    const title = this.scene.add
      .text(px, py - ph / 2 + 34, "Envanter", {
        fontFamily: "Monocraft",
        fontSize: pw < 380 ? "26px" : "32px",
        fontStyle: "bold",
        color: "#ffe9b0",
        stroke: "#000000",
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(d)
      .setScrollFactor(0);
    group.add(title);
    const divider = this.scene.add
      .rectangle(px, py - ph / 2 + 68, pw - 90, 2, 0x8a5a2b, 0.9)
      .setDepth(d)
      .setScrollFactor(0);
    group.add(divider);

    const maxSlots = this.scene.inventory ? this.scene.inventory.maxSlots : 15;
    const totalSlots = Math.min(grid.cols * grid.rows, maxSlots);
    const gridW = grid.cols * grid.slot + (grid.cols - 1) * grid.gap;
    const gridH = grid.rows * grid.slot + (grid.rows - 1) * grid.gap;
    const gx0 = px - gridW / 2 + grid.slot / 2;
    const gy0 = py - 34 - gridH / 2 + grid.slot / 2;
    const cells = [];

    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.cols; c++) {
        const index = r * grid.cols + c;
        if (index >= totalSlots) break;
        const x = gx0 + c * (grid.slot + grid.gap);
        const y = gy0 + r * (grid.slot + grid.gap);
        cells.push(this._createCell(group, index, x, y + 40, grid.slot, d));
      }
    }

    this.window = {
      group,
      cells,
      items: [],
      panelBounds: { ...bounds },
      craftBounds: geom.craftBounds || null,
      slotSize: grid.slot,
      grid,
      shifted: Boolean(shifted),
      objects: { backdrop, panel, border, title, divider }
    };
    this._bindWindowInput();
    this.refresh(items || []);
    // Üretim/Sırala düğmeleri yeniden kurulan pencerede korunur.
    const craftHandler = this._craftHandler;
    const sortHandler = this._sortHandler;
    this._craftButton = null;
    this._sortButton = null;
    if (sortHandler) this.addSortButton(sortHandler);
    if (craftHandler) this.addCraftButton(craftHandler);

    // Sürükleme için fare olaylarını bağla
    this._bindWindowInput();
  }

  open(items) {
    if (this.isOpen) return;
    this.isOpen = true;
    this.selectedIndex = null;
    this.dropBuffer = "";
    this._craftHandler = null;
    this._sortHandler = null;
    this._buildWindow(items, false);
  }

  // Üretim paneli açılınca envanteri sola kaydırır; kapanınca ortalar.
  setCraftingMode(enabled) {
    if (!this.isOpen || !this.window) return;
    const next = Boolean(enabled);
    if (Boolean(this.window.shifted) === next) return;
    this._cancelDrag(true);
    const items = (this.window.items || []).slice();
    const craftHandler = this._craftHandler;
    const sortHandler = this._sortHandler;
    this._removeCraftButton();
    this._craftHandler = craftHandler;
    this._sortHandler = sortHandler;
    if (this.window.group) this.window.group.destroy(true);
    this.window = null;
    this._buildWindow(items, next);
  }

  get isCraftingMode() {
    return Boolean(this.window && this.window.shifted);
  }

  // Envanterin altına "Üretim" / "Sırala" düğmeleri: yan yana dururlar.
  // Sahne toggleInventory içinde bağlar; pencere kapanınca düğmeler de gider.
  _addActionButton(labelText, onPress, side) {
    if (!this.window) return null;
    const { group, panelBounds } = this.window;
    const d = UI_DEPTH + 1;
    const bw = Math.min(150, Math.max(84, Math.floor((panelBounds.w - 14) / 2)));
    const bh = 44;
    const separation = bw / 2 + 3;
    const bx = panelBounds.x + panelBounds.w / 2 + side * separation;
    const by = panelBounds.y + panelBounds.h + bh / 2 + 10;
    const bg = this.scene.add.rectangle(bx, by, bw, bh, 0x435d2d)
      .setDepth(d).setScrollFactor(0).setInteractive();
    group.add(bg);
    const label = this.scene.add.text(bx, by, labelText, {
      fontFamily: 'Monocraft', fontSize: bw < 120 ? '16px' : '20px', fontStyle: 'bold', color: '#d8f2a5'
    }).setOrigin(0.5).setDepth(d).setScrollFactor(0);
    group.add(label);
    bg.on('pointerover', () => bg.setFillStyle(0x536f35));
    bg.on('pointerout', () => bg.setFillStyle(0x435d2d));
    bg.on('pointerdown', () => { if (onPress) onPress(); });
    return { bg, label };
  }

  _removeOneButton(key) {
    const button = this[key];
    if (!button) return;
    if (button.bg) button.bg.destroy();
    if (button.label) button.label.destroy();
    this[key] = null;
  }

  addCraftButton(onPress) {
    if (!this.window) return;
    this._craftHandler = onPress;
    this._removeOneButton('_craftButton');
    this._craftButton = this._addActionButton('Üretim', onPress, -1);
  }

  addSortButton(onPress) {
    if (!this.window) return;
    this._sortHandler = onPress;
    this._removeOneButton('_sortButton');
    this._sortButton = this._addActionButton('Sırala', onPress, 1);
  }

  _removeCraftButton() {
    this._removeOneButton('_craftButton');
    this._removeOneButton('_sortButton');
  }

  _createCell(group, index, x, y, slot, d) {
    const bg = this.scene.add
      .rectangle(x, y, slot, slot, 0x241a10)
      .setDepth(d)
      .setScrollFactor(0)
      .setInteractive();
    group.add(bg);
    const icon = this.scene.add
      .image(x, y - 4, ICON_PLACEHOLDER)
      .setScale(1.5)
      .setDepth(d)
      .setScrollFactor(0)
      .setVisible(false);
    group.add(icon);
    const countText = this.scene.add
      .text(x + slot / 2 - 5, y + slot / 2 - 4, "", {
        fontFamily: "Monocraft",
        fontSize: "18px",
        fontStyle: "bold",
        color: "#ffe9b0",
        stroke: "#000000",
        strokeThickness: 3,
      })
      .setOrigin(1, 1)
      .setDepth(d)
      .setScrollFactor(0)
      .setVisible(false);
    group.add(countText);
    const label = this.scene.add
      .text(x, y + slot / 2 - 2, "", {
        fontFamily: "Monocraft",
        fontSize: "16px",
        color: "#e8c98a",
        stroke: "#000000",
        strokeThickness: 2,
      })
      .setOrigin(0.5, 0)
      .setDepth(d)
      .setScrollFactor(0)
      .setVisible(false);
    group.add(label);

    // Envanter hücresinde de ince dayanıklılık çubuğu (üst kenar).
    const barW = slot - 20;
    const durabilityBg = this.scene.add
      .rectangle(x - barW / 2, y - slot / 2 + 6, barW, 5, 0x14100c, 0.92)
      .setOrigin(0, 0.5)
      .setDepth(d + 1)
      .setScrollFactor(0)
      .setVisible(false);
    const durabilityFill = this.scene.add
      .rectangle(x - barW / 2, y - slot / 2 + 6, barW, 3, 0x7ee081, 1)
      .setOrigin(0, 0.5)
      .setDepth(d + 1)
      .setScrollFactor(0)
      .setVisible(false);
    group.add(durabilityBg);
    group.add(durabilityFill);

    bg.on("pointerdown", (pointer, localX, localY, event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      this._handleCellPointerDown(index, bg, pointer, event);
    });
    return { bg, icon, countText, label, durabilityBg, durabilityFill, barW };
  }

  // Panel dışına bırakma: sunucu yetkili modda imleçteki yığın yere düşer.
  inventoryDropToWorld() {
    if (!this._dragItem) return;
    if (this.scene.inventoryDropDrag) {
      this.scene.inventoryDropDrag();
    } else if (this.scene.network && this.scene.network.sendInventoryDrop) {
      const player = this.scene.player || { x: 0, y: 0 };
      this.scene.network.sendInventoryDrop(player.x, player.y);
    }
    // Sunucu yeni durumu yollar; hemen hayaleti kaldır.
    this._cancelDrag(false);
  }

  // Sol tık: yığının tamamını taşıma kipine alır. Sağ tık: yığının yarısını
  // (yukarı yuvarlanmış) taşıma kipine alır. Taşıma kipi fare bırakılınca
  // bitmez; sonraki tıklama hedefe bırakır.
  _handleCellPointerDown(index, bg, pointer, event) {
    const isRight = this._isRightPointer(pointer, event);
    if (pointer) this._lastPointer = { x: pointer.x, y: pointer.y };
    if (this.isDragging) {
      if (isRight) this._placeOneFromDrag(index);
      else this._placeAllToCell(index, pointer);
      return;
    }
    if (bg && bg.setStrokeStyle) this.select(index, bg);
    const entry = this._entryAt(index);
    if (!entry || !entry.slot) return;
    const total = Math.max(1, Math.floor(Number(entry.slot.count) || 1));
    const take = isRight ? Math.max(1, Math.ceil(total / 2)) : total;
    this._pickupFromSlot(index, take, pointer, isRight);
  }

  _pickupFromSlot(index, takeCount, pointer, isRight = false) {
    if (this._authoritative()) {
      // Sunucu yığını imlece taşır; sonuç inventoryState (cursor) ile döner.
      if (this.scene.inventoryLift) this.scene.inventoryLift(index, Boolean(isRight));
      return;
    }
    const slots = this.scene.inventory ? this.scene.inventory.slots : null;
    if (!slots || !slots[index]) return;
    const slot = slots[index];
    const total = Math.max(1, Math.floor(Number(slot.count) || 1));
    const take = Math.max(1, Math.min(total, Math.floor(Number(takeCount) || total)));
    const remaining = total - take;
    if (remaining > 0) slot.count = remaining;
    else slots[index] = null;
    const itemId = slot.itemId;
    this._dragSourceIndex = index;
    this._dragItem = { itemId, count: take };
    const px = pointer && Number.isFinite(pointer.x) ? pointer.x : 0;
    const py = pointer && Number.isFinite(pointer.y) ? pointer.y : 0;
    this._createGhost(itemId, px, py);
    this.scene.input.setDefaultCursor("grabbing");
    if (this.scene.inventoryUi) this.scene.inventoryUi.refresh();
  }

  _createGhost(itemId, x, y) {
    if (this._ghostIcon && this._ghostIcon.destroy) this._ghostIcon.destroy();
    const iconKey = this.iconOf(itemId);
    this._ghostIcon = this.scene.add
      .image(x, y, iconKey || ICON_PLACEHOLDER)
      .setScale(1.5)
      .setDepth(UI_DEPTH + 10)
      .setAlpha(0.85)
      .setScrollFactor(0);
    this._fitIcon(this._ghostIcon, 44);
  }

  _refreshAfterDragChange() {
    if (this.scene.inventoryUi) this.scene.inventoryUi.refresh();
  }

  _placeOneFromDrag(targetIndex) {
    if (!this.isDragging) return;
    if (this._authoritative()) {
      if (this.scene.inventoryPlace) this.scene.inventoryPlace(targetIndex, true);
      return;
    }
    const slots = this.scene.inventory ? this.scene.inventory.slots : null;
    if (!slots || targetIndex < 0 || targetIndex >= slots.length) return;
    const cursor = this._dragItem;
    const target = slots[targetIndex];
    if (target && target.itemId !== cursor.itemId) return;
    const limit = this._stackLimit(cursor.itemId);
    if (target && target.count >= limit) return;
    if (target) target.count += 1;
    else slots[targetIndex] = { itemId: cursor.itemId, count: 1 };
    cursor.count -= 1;
    if (cursor.count <= 0) this._cancelDrag(false);
    this._refreshAfterDragChange();
  }

  _placeAllToCell(targetIndex, pointer) {
    if (!this.isDragging) return;
    if (this._authoritative()) {
      if (this.scene.inventoryPlace) this.scene.inventoryPlace(targetIndex, false);
      return;
    }
    const slots = this.scene.inventory ? this.scene.inventory.slots : null;
    if (!slots || targetIndex === null || targetIndex === undefined
      || targetIndex < 0 || targetIndex >= slots.length) return;
    const cursor = this._dragItem;
    const target = slots[targetIndex];
    if (target && target.itemId === cursor.itemId) {
      const limit = this._stackLimit(cursor.itemId);
      const space = Math.max(0, limit - target.count);
      if (space <= 0) return;
      const moved = Math.min(space, cursor.count);
      target.count += moved;
      cursor.count -= moved;
      if (cursor.count <= 0) this._cancelDrag(false);
    } else if (!target) {
      slots[targetIndex] = { itemId: cursor.itemId, count: cursor.count };
      this._cancelDrag(false);
    } else {
      // Dolu farklı slota bırakma: içerik takas edilir, taşıma kipi sürer.
      slots[targetIndex] = { itemId: cursor.itemId, count: cursor.count };
      this._dragItem = { itemId: target.itemId, count: target.count };
      this._dragSourceIndex = targetIndex;
      const gx = pointer && Number.isFinite(pointer.x) ? pointer.x : 0;
      const gy = pointer && Number.isFinite(pointer.y) ? pointer.y : 0;
      this._createGhost(this._dragItem.itemId, gx, gy);
      this.scene.input.setDefaultCursor("grabbing");
    }
    this._refreshAfterDragChange();
  }

  // Üretim slotuna bırakma: sol tık yığının tamamını, sağ tık tek adet koyar.
  // Üretim slotları sanaldır: eşyalar gerçekten üretimde harcanana kadar
  // envanterde kalır (sunucu craft sırasında girdileri envanterden düşer).
  dropOnCraftSlot(craftSlot, pointer, event) {
    if (!this.isDragging || !this.craftingView || !this.craftingView.isOpen) return false;
    const isRight = this._isRightPointer(pointer, event);
    const cursor = this._dragItem;
    if (isRight) {
      const existing = this.craftingView.slots[craftSlot];
      if (existing && existing.itemId !== cursor.itemId) return false;
      const nextCount = (existing ? (Number(existing.count) || 0) : 0) + 1;
      this.craftingView.setSlot(craftSlot, cursor.itemId, nextCount);
    } else {
      this.craftingView.setSlot(craftSlot, cursor.itemId, cursor.count);
    }
    // Taşınan yığının tamamını envantere geri koy (görsel olarak üretim
    // slotunda da durur); böylece panel kapanınca eşya kaybolmaz.
    // Sunucu yetkili modda iptal isteği imleçteki yığını envantere iade eder.
    this._cancelDrag(true);
    return true;
  }

  _startDrag(index, pointer) {
    const entry = this._entryAt(index);
    if (!entry || !entry.slot) return;
    this._pickupFromSlot(index, Math.max(1, Math.floor(Number(entry.slot.count) || 1)), pointer);
  }

  // Üretim panelinin envanterin sağında açılabilmesi için panel konumu.
  // CraftingView bu çerçeveyi anchor olarak alır.
  get panelBounds() {
    if (!this.window) return null;
    const bounds = { ...this.window.panelBounds };
    if (this.window.craftBounds) bounds.craftBounds = { ...this.window.craftBounds };
    return bounds;
  }

  // Envanter hücresinden sürüklenen eşyayı üretim slotuna bırakma.
  // CraftingView açık ve hedef üretim slotuysa { craftSlot } döner.
  dropTargetAt(worldX, worldY) {
    if (this.craftingView && this.craftingView.isOpen && this.craftingView.slotCells) {
      for (let i = 0; i < this.craftingView.slotCells.length; i++) {
        const cell = this.craftingView.slotCells[i];
        const bg = cell && cell.bg;
        if (!bg || bg.active === false) continue;
        if (typeof bg.getBounds === 'function') {
          const b = bg.getBounds();
          if (worldX >= b.left && worldX <= b.right && worldY >= b.top && worldY <= b.bottom) {
            return { craftSlot: i };
          }
        } else {
          const w = Number(bg.width) || 0;
          const h = Number(bg.height) || 0;
          if (w > 0 && h > 0
            && worldX >= bg.x - w / 2 && worldX <= bg.x + w / 2
            && worldY >= bg.y - h / 2 && worldY <= bg.y + h / 2) {
            return { craftSlot: i };
          }
        }
      }
    }
    return null;
  }

  _returnDragStackToInventory() {
    if (!this._dragItem) return;
    const slots = this.scene.inventory ? this.scene.inventory.slots : null;
    if (!slots) return;
    let remaining = Math.max(0, Math.floor(Number(this._dragItem.count) || 0));
    const itemId = this._dragItem.itemId;
    if (!itemId || remaining <= 0) return;
    const limit = this._stackLimit(itemId);
    const tryMerge = (index) => {
      if (remaining <= 0 || index < 0 || index >= slots.length) return;
      const slot = slots[index];
      if (slot && slot.itemId === itemId && slot.count < limit) {
        const take = Math.min(remaining, limit - slot.count);
        slot.count += take;
        remaining -= take;
      }
    };
    // Önce eski kaynak slota, sonra aynı tür yığınlara, en son boş slotlara.
    tryMerge(this._dragSourceIndex);
    for (let i = 0; i < slots.length && remaining > 0; i++) tryMerge(i);
    for (let i = 0; i < slots.length && remaining > 0; i++) {
      if (slots[i]) continue;
      const take = Math.min(remaining, limit);
      slots[i] = { itemId, count: take };
      remaining -= take;
    }
    if (remaining > 0 && this.scene.dropItem) {
      this.scene.dropItem(itemId, remaining);
    }
  }

  _cancelDrag(restore = false) {
    if (restore) {
      if (this._authoritative()) {
        if (this.scene.inventoryCancelDrag) this.scene.inventoryCancelDrag();
      } else {
        const hadItem = Boolean(this._dragItem);
        this._returnDragStackToInventory();
        if (hadItem) this._refreshAfterDragChange();
      }
    }
    if (this._ghostIcon) {
      this._ghostIcon.destroy();
      this._ghostIcon = null;
    }
    this._dragSourceIndex = null;
    this._dragItem = null;
    this.scene.input.setDefaultCursor("url(assets/cross.png) 25 25, default");
  }

  _endDrag(pointer) {
    if (!this.isDragging) {
      this._cancelDrag();
      return;
    }
    const craftTarget = this.dropTargetAt(pointer.x, pointer.y);
    if (craftTarget && this.craftingView) {
      this.dropOnCraftSlot(craftTarget.craftSlot, pointer, null);
      return;
    }
    if (!this._insideUiAt(pointer)) {
      if (this._authoritative()) {
        this.inventoryDropToWorld();
        return;
      }
      const dropItem = this._dragItem;
      this._cancelDrag(false);
      if (this.scene.dropItem) this.scene.dropItem(dropItem.itemId, dropItem.count);
      this._refreshAfterDragChange();
      return;
    }
    const targetIndex = this._targetCellAt(pointer.x, pointer.y);
    if (targetIndex !== null) this._placeAllToCell(targetIndex, pointer);
  }

  // Slotlar envanterin yerleşik sırasını gösterir; seçili slot kare ile işaretlenir.
  select(index, bg) {
    if (this.window && this.selectedIndex !== null) {
      const previous = this.window.cells[this.selectedIndex];
      if (previous && previous.bg !== bg) previous.bg.setStrokeStyle(0);
    }
    this.selectedIndex = index;
    bg.setStrokeStyle(2, 0x4cd964, 1);
    this.dropBuffer = "";
  }

  _entryAt(absIndex) {
    if (!this.window) return null;
    return this._byIndex ? this._byIndex.get(absIndex) || null : null;
  }

  // Seçili slotun kaydı (dünya koordinatıyla eşleşmesi için items üzerinden).
  get selectedEntry() {
    if (!this.window || this.selectedIndex === null) return null;
    return this._entryAt(this.selectedIndex);
  }

  // Hover ve içerik yenileme: her açık frame'de çağrılır.
  refresh(items) {
    if (!this.window) return;
    this.window.items = items || [];
    const byIndex = new Map();
    for (const entry of this.window.items) {
      if (entry && entry.slot && Number.isFinite(entry.index)) {
        byIndex.set(entry.index, entry);
      }
    }
    this._byIndex = byIndex;

    const { cells } = this.window;
    for (let i = 0; i < cells.length; i++) {
      const entry = this._entryAt(i);
      const slotData = entry ? entry.slot : null;
      const cell = cells[i];
      const icon = slotData ? this.iconOf(slotData.itemId) : null;
      if (!slotData || !icon) {
        cell.icon.setVisible(false);
        cell.countText.setVisible(false);
        cell.label.setVisible(false);
        if (cell.durabilityBg) cell.durabilityBg.setVisible(false);
        if (cell.durabilityFill) cell.durabilityFill.setVisible(false);
        cell.bg.off("pointerover");
        cell.bg.off("pointerout");
        if (this.selectedIndex !== i) cell.bg.setStrokeStyle(0);
        continue;
      }
      cell.icon.setTexture(icon);
      this._fitIcon(cell.icon, 44);
      cell.icon.setVisible(true);
      cell.countText.setText(String(slotData.count)).setVisible(true);
      cell.label.setText(this.labelOf(slotData.itemId)).setVisible(true);
      this._updateDurabilityBar(cell, slotData);
      this._bindHover(cell, i, slotData);
    }
  }

  _bindHover(cell, index, slotData) {
    const bg = cell.bg;
    bg.off("pointerover");
    bg.off("pointerout");
    bg.on("pointerover", () => {
      if (this.selectedIndex !== index) bg.setStrokeStyle(2, 0x4cd964, 0.6);
      const hover = this._hoverText;
      if (!hover) return;
      const desc = this.describeOf(slotData.itemId, slotData);
      hover.setText(this.stackLabelOf(slotData.itemId, slotData.count) + (desc ? ` — ${desc}` : ''));
      hover.setPosition(bg.x, bg.y - 46).setVisible(true);
    });
    bg.on("pointerout", () => {
      if (this.selectedIndex !== index) bg.setStrokeStyle(0);
      if (this._hoverText) this._hoverText.setVisible(false);
    });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._removeCraftButton();
    this._craftHandler = null;
    this._sortHandler = null;
    if (this._onPointerMove) {
      this.scene.input.off("pointermove", this._onPointerMove);
      this._onPointerMove = null;
    }
    if (this._onPointerUp) {
      this.scene.input.off("pointerup", this._onPointerUp);
      this._onPointerUp = null;
    }
    if (this._onPointerDown) {
      this.scene.input.off("pointerdown", this._onPointerDown);
      this._onPointerDown = null;
    }
    this._cancelDrag(true);
    if (this.window) {
      this.window.group.destroy(true);
      this.window = null;
    }
    this.selectedIndex = null;
    this.dropBuffer = "";
    if (this._hoverText) this._hoverText.setVisible(false);
  }
}
