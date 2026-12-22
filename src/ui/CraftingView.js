// Üretim (crafting) arayüzü: tarif listesi (üst) + 4 girdi slotu ve çıktı (alt).
// Saf çizim katmanıdır: tarif verisi Crafting.js'ten, envanter/üretim kararı
// sahneden gelir. Sunucu yetkili akış: oyuncu slotları doldurur → eşleşen
// tarif + önizleme görünür → Üret düğmesi → sahne.craftItem → sunucu doğrular.
import {
  craftingRecipes,
  getRecipe,
  matchRecipe,
  craftingOutputName,
  craftingOutputIcon,
} from "../core/Crafting.js";
import { craftingStationNearby } from "../core/SharedRules.js";
import { UI_DEPTH } from "./uiDepth.js";
import {
  handleTextEditKey,
  insertText,
  selectionRange,
  readClipboardFallback
} from "./TextInputHelper.js";

const CRAFT_SLOTS = 4;

export class CraftingView {
  constructor(scene, inventoryView) {
    this.scene = scene;
    this.inventoryView = inventoryView;
    this.open = false;
    this.group = null;
    this.recipeList = [];
    this.selectedRecipeId = null;
    this.slots = [null, null, null, null];
    this.slotCells = [];
    this.recipeRows = [];
    this.recipePage = 0;
    this.recipeScroll = 0;
    this.recipeNav = null;
    this.searchText = '';
    this.searchFocused = false;
    this.searchBox = null;
    this.searchBg = null;
    this.searchTextObj = null;
    this.searchBounds = null;
    this.panelBounds = null;
    this.titleText = null;
    this.resultIcon = null;
    this.resultText = null;
    this.craftButton = null;
    this.craftButtonText = null;
    this.infoText = null;
    this.onCraft = null;
  }

  get isOpen() {
    return this.open;
  }

  get isSearchFocused() {
    return Boolean(this.searchFocused);
  }

  _fitTextWidth(textObj, maxWidth) {
    if (!textObj || !(maxWidth > 0)) return;
    const width = Number(textObj.width);
    if (Number.isFinite(width) && width > maxWidth && typeof textObj.setScale === 'function') {
      textObj.setScale(Math.max(0.5, maxWidth / width));
    }
  }

  openPanel(anchor) {
    if (this.open) return;
    this.open = true;
    this.slots = [null, null, null, null];
    this.selectedRecipeId = null;
    this.recipePage = 0;
    this.recipeScroll = 0;
    this.searchText = '';
    this.searchFocused = false;
    try {
      this.recipeList = craftingRecipes();
    } catch (error) {
      this.recipeList = [];
    }
    const cam = this.scene.cameras.main;
    const d = UI_DEPTH + 1;
    const group = this.scene.add.group();
    this.group = group;
    const margin = 16;
    const gap = 12;
    let invTop;
    let invH;
    let panelW;
    let cx;
    const craftBounds = anchor && anchor.craftBounds ? anchor.craftBounds : null;
    if (craftBounds) {
      // Envanter + üretim bütünü ortalandığında üretim alanı envanterin
      // sağında, kenardan güvenli boşlukla ayrılmış çerçevedir.
      invTop = craftBounds.y;
      invH = craftBounds.h;
      panelW = Math.max(120, craftBounds.w);
      cx = craftBounds.x + panelW / 2;
    } else {
      const invRight = anchor ? anchor.x + anchor.w : cam.width / 2 + 280;
      invTop = anchor ? anchor.y : cam.height / 2 - 220;
      invH = anchor ? anchor.h : Math.min(440, cam.height - 40);
      const edgeInset = Math.min(115, Math.max(margin, Math.round(cam.width * 0.09)));
      const availableRight = cam.width - invRight - gap - edgeInset;
      panelW = Math.max(140, Math.min(620, availableRight > 0 ? availableRight : Math.min(220, cam.width * 0.35)));
      cx = invRight + gap + panelW / 2;
    }
    // Üretim paneli tek sayfada 4 tarif gösterecek kadar yüksek tutulur;
    // alt üretim alanına en az 150px ayrılır, küçük ekranlarda orantılı daralır.
    const totalH = Math.max(160, invH - gap);
    const desiredUpper = Math.floor(totalH * 0.58);
    const maxUpper = Math.max(120, totalH - 150);
    const upperH = Math.max(72, Math.min(maxUpper, desiredUpper));
    const lowerH = Math.max(88, invH - upperH - gap);
    const upperY = invTop + upperH / 2;
    const lowerY = invTop + upperH + gap + lowerH / 2;
    const left = cx - panelW / 2;
    this.panelBounds = { x: left, y: invTop, w: panelW, h: invH };

    group.add(
      this.scene.add
        .rectangle(cx, upperY, panelW, upperH, 0x2b2118, 0.97)
        .setDepth(d)
        .setScrollFactor(0),
    );
    group.add(
      this.scene.add
        .rectangle(cx, upperY, panelW, upperH)
        .setStrokeStyle(2, 0x8a5a2b, 1)
        .setDepth(d)
        .setScrollFactor(0),
    );
    this.titleText = this.scene.add
      .text(left + 14, upperY - upperH / 2 + 21, "Tarifler", {
        fontFamily: "Monocraft",
        fontSize: "19px",
        fontStyle: "bold",
        color: "#ffe9b0",
        stroke: "#000000",
        strokeThickness: 3,
      })
      .setOrigin(0, 0.5)
      .setDepth(d)
      .setScrollFactor(0);
    group.add(this.titleText);
    group.add(
      this.scene.add
        .rectangle(cx, lowerY, panelW, lowerH, 0x2b2118, 0.97)
        .setDepth(d)
        .setScrollFactor(0),
    );
    group.add(
      this.scene.add
        .rectangle(cx, lowerY, panelW, lowerH)
        .setStrokeStyle(2, 0x8a5a2b, 1)
        .setDepth(d)
        .setScrollFactor(0),
    );
    group.add(
      this.scene.add
        .text(left + 14, lowerY - lowerH / 2 + 19, "Üretim", {
          fontFamily: "Monocraft",
          fontSize: "18px",
          fontStyle: "bold",
          color: "#ffe9b0",
          stroke: "#000000",
          strokeThickness: 3,
        })
        .setOrigin(0, 0.5)
        .setDepth(d)
        .setScrollFactor(0),
    );
    this._buildRecipeRows(group, cx, upperY, panelW, upperH, d);
    this._buildCraftArea(group, cx, lowerY, panelW, lowerH, d);
    this.refresh();
  }

  _hasIngredients(recipe) {
    const inventory = this.scene.inventory;
    if (!inventory || !recipe || !Array.isArray(recipe.inputs)) return false;
    return recipe.inputs.every((input) => {
      if (!input || !input.itemId) return true;
      return inventory.count(input.itemId) >= Math.max(1, Number(input.count) || 1);
    });
  }

  _itemLabel(itemId) {
    if (!itemId) return "";
    const label = this.inventoryView && this.inventoryView.labelOf
      ? this.inventoryView.labelOf(itemId)
      : "";
    if (label && label !== itemId) return label;
    if (itemId === "campfire") return "Kamp Ateşi";
    return label || itemId;
  }

  // Tarif bir istasyon istiyorsa (ör. kamp ateşi) oyuncunun yakınında
  // yerleştirilmiş ilgili nesne var mı? Sunucu/çevrimdışı ile aynı kural.
  _stationAvailable(recipe) {
    if (!recipe || !recipe.station) return true;
    const player = this.scene && this.scene.player;
    if (!player) return false;
    const records = this.scene && this.scene.placed && this.scene.placed.records;
    const placedList = [];
    if (records && typeof records.values === "function") {
      for (const record of records.values()) {
        if (!record) continue;
        placedList.push({
          itemId: record.itemId || (record.def && record.def.id),
          x: record.x,
          y: record.y
        });
      }
    }
    return craftingStationNearby(recipe, placedList, player.x, player.y);
  }

  _canCraft(recipe) {
    if (!this._hasIngredients(recipe)) return false;
    return this._stationAvailable(recipe);
  }

  _buildRecipeRows(group, cx, upperY, panelW, upperH, d) {
    this.recipeRows = [];
    this._recipeRowObjects = [];
    this._recipeGroup = group;
    this._recipeLayout = { cx, upperY, panelW, upperH, d };
    this.recipeNav = group;

    const rowH = 42;
    // Başlık ve arama kutusu aynı satırda; liste hemen altındaki satırlardan
    // başlar. Böylece 4 tarif tek sayfaya rahat sığar.
    const listTopGap = 48;
    this._listTopGap = listTopGap;
    const maxRows = Math.max(1, Math.floor((upperH - listTopGap - 8) / rowH));
    const pageCount = Math.max(1, Math.ceil(this.recipeList.length / maxRows));
    this.recipePage = Math.max(0, Math.min(pageCount - 1, this.recipePage || 0));
    this.recipeScroll = Math.max(
      0,
      Math.min(Math.max(0, this.recipeList.length - maxRows), this.recipeScroll || 0)
    );
    this.recipePageMaxRows = maxRows;

    // Tarif arama kutusu: başlığın ("Tarifler") HEMEN SAĞINDA, sayfa
    // oklarıyla çakışmadan uzanır. Tıklanınca odaklanır, klavye girişi
    // MainScene'den gelir.
    const panelTop = upperY - upperH / 2;
    const left = cx - panelW / 2;
    const panelRight = cx + panelW / 2;
    const titleLeft = left + 14;
    // Başlığın gerçek genişliği ölçülür: sabit tahmin, dar panellerde arama
    // kutusunun "Tarifler" yazısının üstüne binmesine yol açıyordu.
    const measuredTitle = this.titleText && Number(this.titleText.width);
    const titleWidth = Math.max(70, Number.isFinite(measuredTitle) ? measuredTitle : 0) + 10;
    const navLeft = panelRight - 74;
    const searchLeft = titleLeft + titleWidth + 8;
    const searchRight = Math.max(searchLeft + 40, navLeft - 8);
    const searchW = Math.max(36, Math.min(panelW - titleWidth - 30, searchRight - searchLeft));
    const searchX = searchLeft + searchW / 2;
    const searchY = panelTop + 21;
    const searchBg = this.scene.add
      .rectangle(searchX, searchY, searchW, 24, 0x1a120b)
      .setDepth(d)
      .setScrollFactor(0)
      .setInteractive();
    group.add(searchBg);
    const searchTextObj = this.scene.add
      .text(searchLeft + 8, searchY, '', {
        fontFamily: 'Monocraft',
        fontSize: '12px',
        color: '#8a846b',
      })
      .setOrigin(0, 0.5)
      .setDepth(d + 0.1)
      .setScrollFactor(0);
    group.add(searchTextObj);
    searchBg.on('pointerdown', (pointer, localX, localY, event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      this.focusSearch();
    });
    this.searchBg = searchBg;
    this.searchBox = searchBg;
    this.searchTextObj = searchTextObj;
    this.searchBounds = {
      x: searchX, y: searchY, w: searchW, h: 24,
      left: searchLeft, right: searchLeft + searchW,
      top: searchY - 12, bottom: searchY + 12
    };
    this._updateSearchDisplay();

    // Sayfa gezinme düğmeleri (tarif listesi uzunsa): ‹ sayfa/toplam ›
    const navY = panelTop + 21;
    const prev = this.scene.add
      .text(cx + panelW / 2 - 66, navY, '‹', {
        fontFamily: 'Monocraft', fontSize: '21px', fontStyle: 'bold', color: '#ffe9b0'
      })
      .setOrigin(0.5).setDepth(d).setScrollFactor(0).setInteractive({ useHandCursor: true });
    const next = this.scene.add
      .text(cx + panelW / 2 - 18, navY, '›', {
        fontFamily: 'Monocraft', fontSize: '21px', fontStyle: 'bold', color: '#ffe9b0'
      })
      .setOrigin(0.5).setDepth(d).setScrollFactor(0).setInteractive({ useHandCursor: true });
    const pageText = this.scene.add
      .text(cx + panelW / 2 - 42, navY, '', {
        fontFamily: 'Monocraft', fontSize: '11px', color: '#c1c19d'
      })
      .setOrigin(0.5).setDepth(d).setScrollFactor(0);
    group.add(prev);
    group.add(next);
    group.add(pageText);
    prev.on('pointerdown', () => this._changeRecipePage(-1));
    next.on('pointerdown', () => this._changeRecipePage(1));
    this._recipeNav = { prev, next, pageText, pageCount, maxRows };

    // Fare tekerleği listeyi tek satır kaydırır (dört satırlık sayfa atlamaz).
    this._onWheel = (pointer, gameObjects, deltaX, deltaY) => {
      if (!this.open || !(Number(deltaY) !== 0)) return;
      if (pointer && pointer.x !== undefined) {
        const insideX = pointer.x >= cx - panelW / 2 && pointer.x <= cx + panelW / 2;
        const top = panelTop;
        const insideY = pointer.y >= top && pointer.y <= top + upperH;
        if (insideX && insideY) this._scrollRecipeRows(deltaY > 0 ? 1 : -1);
      }
    };
    this.scene.input.on('wheel', this._onWheel);

    this._renderRecipeRows();
  }

  _filteredRecipes() {
    const q = String(this.searchText || '').trim().toLowerCase();
    if (!q) return this.recipeList;
    const terms = q.split(/\s+/).filter(Boolean);
    return this.recipeList.filter((recipe) => {
      if (!recipe) return false;
      const label = craftingOutputName(recipe, (id) => this.inventoryView.labelOf(id)) || '';
      const parts = [
        recipe.id,
        label,
        recipe.output && recipe.output.itemId,
      ];
      for (const input of recipe.inputs || []) {
        if (!input) continue;
        parts.push(input.itemId, this.inventoryView.labelOf(input.itemId));
      }
      // İstasyon şartı (ör. "kamp ateşi") aramada da bulunabilsin.
      if (recipe.station) parts.push(recipe.station, this._itemLabel(recipe.station));
      const hay = parts.filter(Boolean).join(' ').toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  }

  _updateSearchDisplay() {
    const focused = Boolean(this.searchFocused);
    if (this.searchBg && typeof this.searchBg.setStrokeStyle === 'function') {
      this.searchBg.setStrokeStyle(focused ? 2 : 1, focused ? 0x4cd964 : 0x8a5a2b, 1);
    }
    if (!this.searchTextObj) return;
    const hasText = Boolean(this.searchText);
    const pos = Math.max(0, Math.min(this.searchText.length, Number.isInteger(this.searchCursor) ? this.searchCursor : this.searchText.length));
    this.searchCursor = pos;
    const sel = focused
      ? selectionRange({ text: this.searchText, cursor: pos, anchor: this.searchAnchor })
      : null;
    this.searchTextObj.setText(
      hasText
        ? (sel
          ? this.searchText
          : (focused
            ? this.searchText.slice(0, pos) + '|' + this.searchText.slice(pos)
            : this.searchText))
        : (focused ? '|' : 'Tarif ara...')
    );
    if (typeof this.searchTextObj.setColor === 'function') {
      this.searchTextObj.setColor(sel ? '#9fe8ff' : (hasText ? '#ffffff' : '#8a846b'));
    }
  }

  focusSearch() {
    if (!this.open) return;
    this.searchFocused = true;
    this.searchCursor = (this.searchText || '').length;
    this.searchAnchor = null;
    this._attachSearchPaste();
    this._updateSearchDisplay();
  }

  blurSearch() {
    if (!this.searchFocused) return;
    this.searchFocused = false;
    this.searchAnchor = null;
    this._detachSearchPaste();
    this._updateSearchDisplay();
  }

  _attachSearchPaste() {
    if (this._onSearchPaste || typeof window === 'undefined' || !window.addEventListener) return;
    this._onSearchPaste = (event) => {
      if (!this.open || !this.searchFocused) return;
      const raw = event && event.clipboardData ? event.clipboardData.getData('text/plain') : '';
      if (!raw) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      this._lastSearchPasteAt = Date.now();
      const next = insertText(
        { text: this.searchText, cursor: this.searchCursor, anchor: this.searchAnchor },
        raw,
        40
      );
      this.searchAnchor = next.anchor;
      this.setSearchText(next.text, next.cursor);
    };
    window.addEventListener('paste', this._onSearchPaste);
  }

  _detachSearchPaste() {
    if (!this._onSearchPaste || typeof window === 'undefined' || !window.removeEventListener) return;
    window.removeEventListener('paste', this._onSearchPaste);
    this._onSearchPaste = null;
  }

  setSearchText(text, cursorPos = null) {
    this.searchText = String(text === undefined || text === null ? '' : text).slice(0, 40);
    this.searchCursor = cursorPos === null || cursorPos === undefined
      ? this.searchText.length
      : Math.max(0, Math.min(this.searchText.length, cursorPos));
    this.recipePage = 0;
    this.recipeScroll = 0;
    this._updateSearchDisplay();
    if (this.open && this._recipeLayout) this._renderRecipeRows();
  }

  setSearchQuery(text) {
    this.searchAnchor = null;
    this.setSearchText(text);
  }

  handleKeydown(event) {
    if (!this.open || !this.searchFocused || !event) return false;
    const key = event.key;
    if (key === 'Escape') {
      this.blurSearch();
      return true;
    }
    if (key === 'Tab') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      this.searchAnchor = null;
      const matches = this._filteredRecipes();
      if (matches && matches.length > 0 && this.inventoryView) {
        const label = craftingOutputName(matches[0], (id) => this.inventoryView.labelOf(id));
        if (label) this.setSearchText(label);
      }
      return true;
    }
    const pos = Math.max(0, Math.min(this.searchText.length, Number.isInteger(this.searchCursor) ? this.searchCursor : this.searchText.length));
    const edited = handleTextEditKey(
      { text: this.searchText, cursor: pos, anchor: this.searchAnchor },
      event,
      { maxLength: 40 }
    );
    if (edited.handled) {
      const changed = edited.text !== this.searchText;
      this.searchAnchor = edited.anchor;
      if (edited.needsPasteFallback) {
        const triggeredAt = Date.now();
        setTimeout(() => {
          if (!this.open || !this.searchFocused || (this._lastSearchPasteAt || 0) >= triggeredAt) return;
          readClipboardFallback((pasted) => {
            const next = insertText(
              { text: this.searchText, cursor: this.searchCursor, anchor: this.searchAnchor },
              pasted,
              40
            );
            this.searchAnchor = next.anchor;
            this.setSearchText(next.text, next.cursor);
          });
        }, 20);
      }
      if (changed) {
        this.setSearchText(edited.text, edited.cursor);
      } else {
        this.searchCursor = edited.cursor;
        this._updateSearchDisplay();
      }
      return true;
    }
    return key === 'Enter';
  }

  _changeRecipePage(step) {
    const nav = this._recipeNav;
    if (!nav || nav.pageCount <= 1) return;
    const maxRows = nav.maxRows;
    const filtered = this._filteredRecipes();
    const maxScroll = Math.max(0, filtered.length - maxRows);
    const currentPage = Math.floor((this.recipeScroll || 0) / maxRows);
    const nextPage = Math.max(0, Math.min(nav.pageCount - 1, currentPage + step));
    const nextScroll = Math.min(maxScroll, nextPage * maxRows);
    if (nextScroll === this.recipeScroll) return;
    this.recipePage = nextPage;
    this.recipeScroll = nextScroll;
    this._renderRecipeRows();
  }

  // Tekerlek ile satır satır kaydırma: görünür pencere 4 satır kalır.
  _scrollRecipeRows(step) {
    const nav = this._recipeNav;
    if (!nav) return;
    const maxRows = nav.maxRows;
    const filtered = this._filteredRecipes();
    const maxScroll = Math.max(0, filtered.length - maxRows);
    const nextScroll = Math.max(0, Math.min(maxScroll, (this.recipeScroll || 0) + (Number(step) || 0)));
    if (nextScroll === (this.recipeScroll || 0)) return;
    this.recipeScroll = nextScroll;
    this.recipePage = Math.max(0, Math.floor(nextScroll / maxRows));
    this._renderRecipeRows();
  }

  // Üretilebilir tarif koyu yeşil-zeytin, üretilemeyen koyu kırmızı zeminle
  // gösterilir; malzemesi tamam olup istasyonu eksik olan tarif kehribar olur.
  _rowColor(recipe, craftable, hover = false) {
    const stationMissing = Boolean(recipe && recipe.station)
      && !craftable && this._hasIngredients(recipe) && !this._stationAvailable(recipe);
    if (recipe && recipe.id === this.selectedRecipeId) {
      if (craftable) return 0x435d2d;
      return stationMissing ? (hover ? 0x6a4d1c : 0x5a3f18) : 0x5e2424;
    }
    if (craftable) return hover ? 0x344828 : 0x2a3b20;
    if (stationMissing) return hover ? 0x6a4d1c : 0x5a3f18;
    return hover ? 0x5c2424 : 0x4a1c1c;
  }

  _rowColorFor(recipeId, hover = false) {
    const recipe = this.recipeList.find((entry) => entry && entry.id === recipeId) || null;
    const craftable = recipe ? this._canCraft(recipe) : false;
    return this._rowColor(recipe, craftable, hover);
  }

  _renderRecipeRows() {
    const layout = this._recipeLayout;
    if (!layout) return;
    const { cx, upperY, panelW, upperH, d } = layout;
    const group = this._recipeGroup;
    for (const obj of this._recipeRowObjects || []) {
      if (obj && obj.destroy) obj.destroy();
    }
    this._recipeRowObjects = [];
    this.recipeRows = [];

    const listTop = upperY - upperH / 2 + (this._listTopGap || 48);
    const rowH = 42;
    const left = cx - panelW / 2;
    const maxRows = this._recipeNav ? this._recipeNav.maxRows : 4;
    const filtered = this._filteredRecipes();
    const pageCount = Math.max(1, Math.ceil(filtered.length / maxRows));
    const maxScroll = Math.max(0, filtered.length - maxRows);
    this.recipeScroll = Math.max(0, Math.min(maxScroll, this.recipeScroll || 0));
    this.recipePage = Math.max(0, Math.min(pageCount - 1, Math.floor(this.recipeScroll / maxRows)));
    if (this._recipeNav) {
      this._recipeNav.pageCount = pageCount;
      this._recipeNav.maxScroll = maxScroll;
      this._recipeNav.pageText.setText(`${this.recipePage + 1}/${pageCount}`);
      this._recipeNav.prev.setAlpha(this.recipeScroll > 0 ? 1 : 0.3);
      this._recipeNav.next.setAlpha(this.recipeScroll < maxScroll ? 1 : 0.3);
    }

    const start = this.recipeScroll;
    const rows = filtered.slice(start, start + maxRows);
    if (!rows.length) {
      const empty = this.scene.add
        .text(cx, listTop + 20, this.searchText ? "Eşleşen tarif yok" : "Tarif yok", {
          fontFamily: "Monocraft",
          fontSize: "16px",
          color: "#c1c19d",
        })
        .setOrigin(0.5)
        .setDepth(d)
        .setScrollFactor(0);
      group.add(empty);
      this._recipeRowObjects.push(empty);
      return;
    }
    rows.forEach((recipe, i) => {
      const y = listTop + i * rowH + rowH / 2;
      const craftable = this._canCraft(recipe);
      const stationMissing = Boolean(recipe.station) && !this._stationAvailable(recipe);
      const bg = this.scene.add
        .rectangle(cx, y, panelW - 16, rowH - 5, this._rowColor(recipe, craftable))
        .setDepth(d)
        .setScrollFactor(0)
        .setInteractive();
      group.add(bg);
      const iconKey = craftingOutputIcon(recipe, (id) =>
        this.inventoryView.iconOf(id),
      );
      const icon = this.scene.add
        .image(left + 26, y, iconKey || "__ICON_EMPTY__")
        .setDepth(d)
        .setScrollFactor(0)
        .setVisible(Boolean(iconKey));
      if (iconKey) this.inventoryView._fitIcon(icon, 26);
      group.add(icon);
      const textX = left + 46;
      const maxTextW = Math.max(40, panelW - 46 - 14);
      const label = this.scene.add
        .text(
          textX,
          y - 8,
          craftingOutputName(recipe, (id) => this.inventoryView.labelOf(id)),
          {
            fontFamily: "Monocraft",
            fontSize: "14px",
            color: craftable ? "#a8e06a" : "#ffe9b0",
          },
        )
        .setOrigin(0, 0.5)
        .setDepth(d)
        .setScrollFactor(0);
      this._fitTextWidth(label, maxTextW);
      group.add(label);
      const inputs = recipe.inputs
        .map(
          (input) =>
            `${this.inventoryView.labelOf(input.itemId)} x${input.count}`,
        )
        .join(" + ");
      const subLine = recipe.station
        ? `${inputs} • ${this._itemLabel(recipe.station)} gerekir`
        : inputs;
      const sub = this.scene.add
        .text(textX, y + 9, subLine, {
          fontFamily: "Monocraft",
          fontSize: "10px",
          color: stationMissing ? "#e0a95a" : "#c1c19d",
        })
        .setOrigin(0, 0.5)
        .setDepth(d)
        .setScrollFactor(0);
      this._fitTextWidth(sub, maxTextW);
      group.add(sub);
      bg.on("pointerover", () => {
        if (recipe.id !== this.selectedRecipeId) {
          bg.setFillStyle(this._rowColor(recipe, this._canCraft(recipe), true));
        }
      });
      bg.on("pointerout", () => {
        if (recipe.id !== this.selectedRecipeId) {
          bg.setFillStyle(this._rowColor(recipe, this._canCraft(recipe)));
        }
      });
      bg.on("pointerdown", () => this.selectRecipe(recipe.id));
      this.recipeRows.push({ bg, recipeId: recipe.id, craftable });
      this._recipeRowObjects.push(bg, icon, label, sub);
    });
  }

  _buildCraftArea(group, cx, lowerY, panelW, lowerH, d) {
    this.slotCells = [];
    const left = cx - panelW / 2;
    const top = lowerY - lowerH / 2;
    const bottom = lowerY + lowerH / 2;
    const right = cx + panelW / 2;

    const btnH = 32;
    const btnY = bottom - 12 - btnH / 2;
    const btnTop = btnY - btnH / 2;
    const infoY = btnTop - 12;
    const resultY = infoY - 22;
    const slotTop = top + 36;
    const slotBottomLimit = Math.max(slotTop + 24, resultY - 18);
    const slotGap = 6;
    let slotSize = Math.max(26, Math.min(48, Math.floor(slotBottomLimit - slotTop)));
    const maxByWidth = Math.floor((panelW - 20 - (CRAFT_SLOTS - 1) * slotGap) / CRAFT_SLOTS);
    if (slotSize > maxByWidth) slotSize = Math.max(20, maxByWidth);
    const totalW = CRAFT_SLOTS * slotSize + (CRAFT_SLOTS - 1) * slotGap;
    const y0 = Math.round((slotTop + slotBottomLimit) / 2);
    const x0 = cx - totalW / 2 + slotSize / 2;
    for (let i = 0; i < CRAFT_SLOTS; i++) {
      const x = x0 + i * (slotSize + slotGap);
      const bg = this.scene.add
        .rectangle(x, y0, slotSize, slotSize, 0x241a10)
        .setDepth(d)
        .setScrollFactor(0)
        .setInteractive();
      group.add(bg);
      const icon = this.scene.add
        .image(x, y0 - 2, "__ICON_EMPTY__")
        .setDepth(d)
        .setScrollFactor(0)
        .setVisible(false);
      group.add(icon);
      const countText = this.scene.add
        .text(x + slotSize / 2 - 3, y0 + slotSize / 2 - 2, "", {
          fontFamily: "Monocraft",
          fontSize: "13px",
          fontStyle: "bold",
          color: "#ffffff",
          stroke: "#000000",
          strokeThickness: 2,
        })
        .setOrigin(1, 1)
        .setDepth(d)
        .setScrollFactor(0);
      group.add(countText);
      bg.on("pointerdown", (pointer, localX, localY, event) => {
        if (this.inventoryView && this.inventoryView.isDragging
          && typeof this.inventoryView.dropOnCraftSlot === 'function') {
          this.inventoryView.dropOnCraftSlot(i, pointer, event);
          return;
        }
        this.clearSlot(i);
      });
      this.slotCells.push({ bg, icon, countText });
    }

    const resultIconX = left + 24;
    this.resultIcon = this.scene.add
      .image(resultIconX, resultY, "__ICON_EMPTY__")
      .setDepth(d)
      .setScrollFactor(0)
      .setVisible(false);
    group.add(this.resultIcon);
    const resultX = left + 46;
    const resultMaxW = Math.max(50, right - 14 - resultX);
    this._resultMaxWidth = resultMaxW;
    this.resultText = this.scene.add
      .text(resultX, resultY, "", {
        fontFamily: "Monocraft",
        fontSize: "13px",
        color: "#ffe9b0",
        stroke: "#000000",
        strokeThickness: 2,
      })
      .setOrigin(0, 0.5)
      .setDepth(d)
      .setScrollFactor(0);
    this._fitTextWidth(this.resultText, resultMaxW);
    group.add(this.resultText);

    this.craftButton = this.scene.add
      .rectangle(cx, btnY, panelW - 28, btnH, 0x435d2d)
      .setDepth(d)
      .setScrollFactor(0)
      .setInteractive();
    group.add(this.craftButton);
    this.craftButtonText = this.scene.add
      .text(cx, btnY, "Üret", {
        fontFamily: "Monocraft",
        fontSize: "17px",
        fontStyle: "bold",
        color: "#d8f2a5",
      })
      .setOrigin(0.5)
      .setDepth(d)
      .setScrollFactor(0);
    group.add(this.craftButtonText);
    this.craftButton.on("pointerover", () =>
      this.craftButton.setFillStyle(0x536f35),
    );
    this.craftButton.on("pointerout", () =>
      this.craftButton.setFillStyle(0x435d2d),
    );
    this.craftButton.on("pointerdown", () => this.tryCraft());
    this.infoText = this.scene.add
      .text(cx, infoY, "", {
        fontFamily: "Monocraft",
        fontSize: "11px",
        color: "#ff9d88",
      })
      .setOrigin(0.5)
      .setDepth(d)
      .setScrollFactor(0);
    this._fitTextWidth(this.infoText, Math.max(50, panelW - 20));
    group.add(this.infoText);
  }

  selectRecipe(recipeId) {
    let recipe = null;
    try {
      recipe = getRecipe(recipeId);
    } catch (error) {
      return;
    }
    if (!recipe) return;
    this.blurSearch();
    this.selectedRecipeId = recipeId;
    this.slots = [null, null, null, null];
    const inventory = this.scene.inventory;
    let missing = false;
    recipe.inputs.forEach((input, i) => {
      if (i >= CRAFT_SLOTS) return;
      const have = inventory ? inventory.count(input.itemId) : 0;
      if (have >= input.count) {
        this.slots[i] = { itemId: input.itemId, count: input.count };
      } else {
        missing = true;
      }
    });
    for (const row of this.recipeRows) {
      if (row.bg) {
        const recipeRow = this.recipeList.find((entry) => entry && entry.id === row.recipeId) || null;
        row.bg.setFillStyle(this._rowColor(recipeRow, this._canCraft(recipeRow)));
      }
    }
    if (this.infoText) {
      if (missing) this.infoText.setText("Envanterde yeterli malzeme yok");
      else if (recipe.station && !this._stationAvailable(recipe)) {
        this.infoText.setText(`${this._itemLabel(recipe.station)} yakınında üretmelisin`);
      } else this.infoText.setText("");
    }
    this.refresh();
  }

  setSlot(index, itemId, count) {
    if (index < 0 || index >= CRAFT_SLOTS) return;
    this.blurSearch();
    this.slots[index] = itemId
      ? { itemId, count: Math.max(1, Math.floor(count) || 1) }
      : null;
    this.selectedRecipeId = null;
    this.refresh();
  }

  clearSlot(index) {
    if (index < 0 || index >= CRAFT_SLOTS) return;
    this.blurSearch();
    if (this.slots[index]) {
      this.slots[index] = null;
      this.selectedRecipeId = null;
      this.refresh();
    }
  }

  clearSlots() {
    this.slots = [null, null, null, null];
    this.selectedRecipeId = null;
    this.refresh();
  }

  refresh() {
    if (!this.open || !this.group) return;
    let matched = null;
    try {
      matched = matchRecipe(this.slots);
    } catch (error) {
      matched = null;
    }
    if (matched) this.selectedRecipeId = matched.id;
    this.slotCells.forEach((cell, i) => {
      const slot = this.slots[i];
      const iconKey = slot ? this.inventoryView.iconOf(slot.itemId) : null;
      if (slot && iconKey) {
        cell.icon.setTexture(iconKey);
        this.inventoryView._fitIcon(cell.icon, 28);
        cell.icon.setVisible(true);
        cell.countText.setText(String(slot.count)).setVisible(true);
      } else if (slot) {
        cell.icon.setVisible(false);
        cell.countText.setText(String(slot.count)).setVisible(true);
      } else {
        cell.icon.setVisible(false);
        cell.countText.setText("").setVisible(false);
      }
      cell.bg.setStrokeStyle(matched ? 2 : 0, 0x4cd964, 1);
    });
    if (matched) {
      const iconKey = craftingOutputIcon(matched, (id) =>
        this.inventoryView.iconOf(id),
      );
      if (iconKey) {
        this.resultIcon.setTexture(iconKey);
        this.inventoryView._fitIcon(this.resultIcon, 26);
        this.resultIcon.setVisible(true);
      } else {
        this.resultIcon.setVisible(false);
      }
      const inText = matched.inputs
        .map(
          (input) =>
            `${input.count}x ${this.inventoryView.labelOf(input.itemId)}`,
        )
        .join(" + ");
      const stationOk = this._stationAvailable(matched);
      const stationHint = matched.station && !stationOk
        ? ` • ${this._itemLabel(matched.station)} gerekir`
        : "";
      this.resultText.setScale(1);
      this.resultText.setText(
        `${inText} -> ${matched.output.count}x ${craftingOutputName(matched, (id) => this.inventoryView.labelOf(id))}${stationHint}`,
      );
      this._fitTextWidth(this.resultText, this._resultMaxWidth || 160);
      this.craftButton.setFillStyle(stationOk ? 0x435d2d : 0x5a3f18);
      this.craftButtonText.setColor(stationOk ? "#d8f2a5" : "#ffe9b0");
    } else {
      this.resultIcon.setVisible(false);
      const anyInput = this.slots.some(Boolean);
      this.resultText.setScale(1);
      this.resultText.setText(
        anyInput ? "Tarif bulunamadı" : "Malzeme koy veya tarif seç",
      );
      this._fitTextWidth(this.resultText, this._resultMaxWidth || 160);
      this.craftButton.setFillStyle(0x434638);
      this.craftButtonText.setColor("#ddd8b7");
    }
    for (const row of this.recipeRows) {
      if (row.bg) {
        const recipeRow = this.recipeList.find((entry) => entry && entry.id === row.recipeId) || null;
        row.bg.setFillStyle(this._rowColor(recipeRow, this._canCraft(recipeRow)));
      }
    }
  }

  tryCraft() {
    this.blurSearch();
    let matched = null;
    try {
      matched = matchRecipe(this.slots);
    } catch (error) {
      matched = null;
    }
    if (!matched) {
      if (this.infoText)
        this.infoText.setText("Önce geçerli bir tarif oluştur");
      return;
    }
    if (matched.station && !this._stationAvailable(matched)) {
      this.setInfo(`${this._itemLabel(matched.station)} yakınında üretmelisin`);
      return;
    }
    if (this.infoText) this.infoText.setText("");
    if (this.onCraft)
      this.onCraft(
        matched.id,
        this.slots.map((s) => (s ? { ...s } : null)),
      );
  }

  onCrafted() {
    this.clearSlots();
    if (this.infoText) this.infoText.setText("");
  }

  // Sunucu/çevrimdışı mod üretimi reddettiğinde panelde Türkçe geri bildirim.
  onCraftFailed(data) {
    const reason = data && data.reason;
    if (reason === "station") {
      const label = this._itemLabel(data.station || "campfire");
      this.setInfo(`${label} yakınında üretmelisin`);
      if (this.open) this.refresh();
      return;
    }
    if (reason === "recipe") {
      this.setInfo("Tarif bulunamadı");
      return;
    }
    this.setInfo("Üretim yapılamadı: malzeme veya boş yer yok");
  }

  setInfo(text) {
    if (this.infoText) this.infoText.setText(text || "");
  }

  close() {
    if (!this.open) return;
    this.open = false;
    if (this.group) {
      this.group.destroy(true);
      this.group = null;
    }
    this.recipeRows = [];
    this._recipeRowObjects = [];
    this._recipeNav = null;
    this.recipeScroll = 0;
    if (this._onWheel) {
      this.scene.input.off('wheel', this._onWheel);
      this._onWheel = null;
    }
    this._detachSearchPaste();
    this.searchFocused = false;
    this.searchText = '';
    this.searchCursor = 0;
    this.searchAnchor = null;
    this.searchTextObj = null;
    this.searchBox = null;
    this.searchBg = null;
    this.searchBounds = null;
    this.panelBounds = null;
    this.slotCells = [];
    this.resultIcon = null;
    this.resultText = null;
    this.craftButton = null;
    this.craftButtonText = null;
    this.infoText = null;
    this._resultMaxWidth = 0;
    this.selectedRecipeId = null;
    this.slots = [null, null, null, null];
  }
}
