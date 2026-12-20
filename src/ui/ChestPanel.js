// Sandık paneli: yere konan sandığın 15 slotu ile oyuncunun envanterini
// yan yana gösterir. Bir eşyaya tıklamak yığını diğer tarafa aktarır.
// İçerik tamamen sunucudan gelen "chestState" + envanter durumundan gelir.
import { UI_DEPTH } from './uiDepth.js';
import { attachPressFeedback } from './ButtonFeedback.js';

const PANEL_W = 420;
const PANEL_H = 580;
const COLUMNS = 5;
const SLOT = 52;
const GAP = 8;
const ICON_MAX = 34;
const GRID_COLS = COLUMNS * SLOT + (COLUMNS - 1) * GAP;

export class ChestPanel {
  constructor(scene) {
    this.scene = scene;
    this.isOpen = false;
    this.id = null;
    this.slots = [];
    this.capacity = 15;
    this.group = null;
    this.chestCells = [];
    this.invCells = [];
    this._escHandler = null;
  }

  open(id) {
    if (!id || !this.scene) return;
    if (this.isOpen) this.close();
    this.isOpen = true;
    this.id = id;
    this.slots = [];
    this.scene.chestOpen = true;
    this._build();
    if (this.scene.network && this.scene.network.sendChestOpen) {
      this.scene.network.sendChestOpen(id);
    }
    this.refresh();
  }

  _build() {
    const scene = this.scene;
    const cw = scene.cameras.main.width;
    const ch = scene.cameras.main.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const w = Math.min(PANEL_W, cw - 40);
    const h = Math.min(PANEL_H, ch - 40);
    const group = scene.add.group();
    this.group = group;

    this.overlay = scene.add.rectangle(cx, cy, cw, ch, 0x000000, 0.6)
      .setDepth(UI_DEPTH).setScrollFactor(0).setInteractive();
    group.add(this.overlay);
    group.add(scene.add.rectangle(cx, cy, w, h, 0x1c241c)
      .setDepth(UI_DEPTH + 1).setScrollFactor(0).setInteractive().setStrokeStyle(2, 0x4cd964));
    group.add(scene.add.text(cx, cy - h / 2 + 30, 'SANDIK', {
      fontFamily: 'Monocraft', fontSize: '24px', fontStyle: 'bold', color: '#c8f7bf'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));

    const startX = cx - GRID_COLS / 2 + SLOT / 2;
    let y = cy - h / 2 + 78;
    group.add(scene.add.text(cx - GRID_COLS / 2, y - 12, 'Sandık', {
      fontFamily: 'Monocraft', fontSize: '16px', color: '#ffe9b0'
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    y += 8;
    this.chestCells = this._buildGrid(group, startX, y, 'chest');
    y += 3 * SLOT + 2 * GAP + 34;

    group.add(scene.add.text(cx - GRID_COLS / 2, y - 12, 'Envanter', {
      fontFamily: 'Monocraft', fontSize: '16px', color: '#ffe9b0'
    }).setOrigin(0, 0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));
    y += 8;
    this.invCells = this._buildGrid(group, startX, y, 'inventory');

    group.add(scene.add.text(cx, cy + h / 2 - 72, 'Eşyaya tıkla: diğer tarafa aktar', {
      fontFamily: 'Monocraft', fontSize: '14px', color: '#9fbf9f'
    }).setOrigin(0.5).setDepth(UI_DEPTH + 2).setScrollFactor(0));

    const makeButton = (bx, label, color, onPress) => {
      const bg = scene.add.rectangle(bx, cy + h / 2 - 34, 122, 34, color)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive();
      group.add(bg);
      const text = scene.add.text(bx, cy + h / 2 - 34, label, {
        fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#ffffff'
      }).setOrigin(0.5).setDepth(UI_DEPTH + 3).setScrollFactor(0);
      group.add(text);
      bg.on('pointerover', () => bg.setFillStyle(0x4cd964));
      bg.on('pointerout', () => bg.setFillStyle(color));
      bg.on('pointerup', onPress);
      attachPressFeedback(scene, bg, { partners: [text] });
    };
    makeButton(cx - 130, 'Hepsini Al', 0x3a4a5a, () => {
      if (this.scene.network) this.scene.network.sendChestTake(this.id, 'all');
    });
    makeButton(cx, 'Hepsini Koy', 0x4a3a2a, () => {
      if (this.scene.network) this.scene.network.sendChestStore(this.id, 'all');
    });
    makeButton(cx + 130, 'Kapat', 0x333333, () => this.close());

    this._escHandler = (event) => {
      if (!this.isOpen) return;
      if (event && event.keyCode === 27) {
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        this.close();
      }
    };
    window.addEventListener('keydown', this._escHandler, true);
  }

  _buildGrid(group, startX, startY, side) {
    const scene = this.scene;
    const cells = [];
    for (let i = 0; i < COLUMNS * 3; i++) {
      const col = i % COLUMNS;
      const row = Math.floor(i / COLUMNS);
      const x = startX + col * (SLOT + GAP);
      const y = startY + SLOT / 2 + row * (SLOT + GAP);
      const bg = scene.add.rectangle(x, y, SLOT, SLOT, 0x2a332a)
        .setDepth(UI_DEPTH + 2).setScrollFactor(0).setInteractive()
        .setStrokeStyle(2, 0x405440);
      group.add(bg);
      const icon = scene.add.image(x, y, '__ICON_EMPTY__')
        .setDepth(UI_DEPTH + 3).setScrollFactor(0).setVisible(false);
      group.add(icon);
      const countText = scene.add.text(x + SLOT / 2 - 4, y + SLOT / 2 - 6, '', {
        fontFamily: 'Monocraft', fontSize: '14px', fontStyle: 'bold', color: '#ffffff',
        stroke: '#000000', strokeThickness: 2
      }).setOrigin(1, 1).setDepth(UI_DEPTH + 4).setScrollFactor(0);
      group.add(countText);
      bg.on('pointerover', () => bg.setFillStyle(0x3a4a3a));
      bg.on('pointerout', () => bg.setFillStyle(0x2a332a));
      bg.on('pointerup', () => {
        if (!this.isOpen) return;
        const slot = side === 'chest' ? this.slots[i] : (scene.inventory && scene.inventory.slots[i]);
        if (!slot || !this.scene.network) return;
        if (side === 'chest') this.scene.network.sendChestTake(this.id, i);
        else this.scene.network.sendChestStore(this.id, i);
      });
      cells.push({ bg, icon, countText });
    }
    return cells;
  }

  handleState(data) {
    if (!this.isOpen || !data || data.id !== this.id) return;
    this.slots = Array.isArray(data.slots) ? data.slots : [];
    if (Number(data.capacity) > 0) this.capacity = Number(data.capacity);
    this.refresh();
  }

  _paintCell(cell, slot) {
    const scene = this.scene;
    if (!slot || !slot.itemId || !(Number(slot.count) > 0)) {
      cell.icon.setVisible(false);
      cell.countText.setText('');
      return;
    }
    const key = scene.inventoryView ? scene.inventoryView.iconOf(slot.itemId) : null;
    if (!key) {
      cell.icon.setVisible(false);
    } else {
      cell.icon.setTexture(key);
      cell.icon.setScale(1);
      const src = cell.icon.getSourceImage ? cell.icon.getSourceImage() : null;
      const w = src ? src.width : cell.icon.width;
      const h = src ? src.height : cell.icon.height;
      if (w && h) cell.icon.setScale(Math.min(ICON_MAX / w, ICON_MAX / h));
      cell.icon.setVisible(true);
    }
    cell.countText.setText(String(slot.count));
  }

  refresh() {
    if (!this.isOpen) return;
    const invSlots = (this.scene.inventory && this.scene.inventory.slots) || [];
    for (let i = 0; i < this.chestCells.length; i++) {
      this._paintCell(this.chestCells[i], this.slots[i]);
    }
    for (let i = 0; i < this.invCells.length; i++) {
      this._paintCell(this.invCells[i], invSlots[i]);
    }
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.id = null;
    this.scene.chestOpen = false;
    this.scene.escConsumedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.group) this.group.destroy(true);
    this.group = null;
    this.overlay = null;
    this.chestCells = [];
    this.invCells = [];
    if (this._escHandler) {
      window.removeEventListener('keydown', this._escHandler, true);
      this._escHandler = null;
    }
  }
}

// Not: '__ICON_EMPTY__' dokusu InventoryView tarafından oluşturulur; yoksa
// Phaser eksik doku gösterir ve simge zaten gizli olduğundan sorun çıkmaz.
