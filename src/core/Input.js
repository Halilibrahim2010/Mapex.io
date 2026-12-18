// Oyuncu hareketi: fiziksel tuş kodları (event.code) üzerinden bağımsız bir
// basılı tuş kümesi tutulur. Phaser'ın Key nesnelerine bağlı kalmamak, aynı
// anda birden çok tuşa basıldığında (örn. W+A+Shift) girişin takılmamasını ve
// Shift gibi değiştirici tuşların hareketi kilitlememesini sağlar.
const MOVE_KEYS = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight']
};

const KEY_TO_DIR = {};
for (const [dir, codes] of Object.entries(MOVE_KEYS)) {
  for (const code of codes) KEY_TO_DIR[code] = dir;
}

// Koşma tuşu: yalnızca sol Shift. Sağ Shift hareketi kilitlemez.
const SPRINT_CODE = 'ShiftLeft';

export class PlayerInput {
  constructor(scene) {
    this.scene = scene;
    this.active = false;
    this.pressed = new Set();
    this._onKeyDown = (event) => this._handleKeyDown(event);
    this._onKeyUp = (event) => this._handleKeyUp(event);
    this._onBlur = () => this.pressed.clear();
    this._onVisibility = () => {
      if (document.hidden) this.pressed.clear();
    };
  }

  activate() {
    if (this.active) return;
    this.active = true;
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  _isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  _codeOf(event) {
    if (event.code) return event.code;
    // Eski tarayıcılar için yedek: keyCode -> fiziksel tuş.
    const legacy = {
      87: 'KeyW', 83: 'KeyS', 65: 'KeyA', 68: 'KeyD',
      38: 'ArrowUp', 40: 'ArrowDown', 37: 'ArrowLeft', 39: 'ArrowRight',
      16: SPRINT_CODE
    };
    return legacy[event.keyCode] || '';
  }

  _handleKeyDown(event) {
    if (this._isTypingTarget(event.target)) return;
    const code = this._codeOf(event);
    if (KEY_TO_DIR[code] || code === SPRINT_CODE) this.pressed.add(code);
  }

  _handleKeyUp(event) {
    const code = this._codeOf(event);
    if (code) this.pressed.delete(code);
  }

  _isDown(dir) {
    return MOVE_KEYS[dir].some((code) => this.pressed.has(code));
  }

  isSprintDown() {
    return this.pressed.has(SPRINT_CODE);
  }

  getVector() {
    if (!this.active || this.scene.chatOpen || (this.scene.chatBox && this.scene.chatBox.isOpen) || this.scene.menuOpen || this.scene.inventoryOpen || this.scene.settingsOpen || this.scene.achievementsOpen || this.scene.helpOpen || this.scene.chestOpen || this.scene.shopOpen || this.scene.dead) {
      return { moveX: 0, moveY: 0, sprint: false };
    }

    let moveX = 0;
    let moveY = 0;

    if (this._isDown('left')) moveX -= 1;
    if (this._isDown('right')) moveX += 1;
    if (this._isDown('up')) moveY -= 1;
    if (this._isDown('down')) moveY += 1;

    return { moveX, moveY, sprint: this.isSprintDown() };
  }
}
