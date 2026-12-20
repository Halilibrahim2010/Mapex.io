// Ağ senkronu: oyuncunun konumu, animasyon durumu ve kesme ilerlemesi
// değiştiğinde sunucuya bildirir. Pozisyon sabitken (durma, kesme) animasyon ve
// progress değişebildiği için hepsi izlenir; aksi halde karşı taraf eski
// animasyonda kalır ve kesme barı görünmez.
// Konum paketleri ~30 Hz yeterlidir: uzak oyuncular zaten interpolasyonla
// yumuşatılır. Animasyon/yön/kesme gibi durum değişimleri ise beklemeden gider.
const SEND_INTERVAL_MS = 33;

export class MovementSync {
  constructor(scene) {
    this.scene = scene;
    this.lastX = null;
    this.lastY = null;
    this.lastAnim = null;
    this.lastFacing = null;
    this.hold = { id: null, progress: 0, x: 0, y: 0 }; // kesme hedefi + ilerleme
    this.lastHoldKey = null;
    this.lastHeldItem = null;
    this.lastBowKey = null;
    this.lastEnergy = null;
    this.lastSentAt = -Infinity;
  }

  reset() {
    this.lastX = null;
    this.lastY = null;
    this.lastAnim = null;
    this.lastFacing = null;
    this.hold = { id: null, progress: 0, x: 0, y: 0 };
    this.lastHoldKey = null;
    this.lastHeldItem = null;
    this.lastBowKey = null;
    this.lastEnergy = null;
    this.lastSentAt = -Infinity;
  }

  // InteractionSystem kesme durumu değiştikçe bunu çağırır.
  setHold(hold) {
    this.hold = hold;
  }

  update() {
    const scene = this.scene;
    const network = scene.network;
    if (!network) return;

    const player = scene.player;
    const x = Math.round(player.x);
    const y = Math.round(player.y);
    const anim = player.animState;
    const facing = player.facingLeft;
    // Kesme barı %5'lik adımlarla gönderilir: gereksiz paket üretmeden akıcı görünür.
    const holdProgress = this.hold.id ? Math.round(this.hold.progress * 20) / 20 : 0;
    const holdKey = `${this.hold.id}|${holdProgress}`;
    const heldItem = player.heldItemId || null;
    const bowState = player.isDrawingBow && player.isDrawingBow()
      ? {
        drawing: true,
        charge: Math.round((Number(player.bowDraw.charge) || 0) * 20) / 20,
        angle: Math.round((Number(player.bowDraw.aimAngle) || 0) * 20) / 20
      }
      : null;
    const bowKey = bowState ? `${bowState.charge}|${bowState.angle}` : '';
    const energy = Math.round((Number(player.energy) || 0) * 10) / 10;

    const stateChanged = anim !== this.lastAnim || facing !== this.lastFacing ||
      holdKey !== this.lastHoldKey || heldItem !== this.lastHeldItem ||
      bowKey !== this.lastBowKey || energy !== this.lastEnergy;
    const positionChanged = x !== this.lastX || y !== this.lastY;
    const now = typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();
    const due = now - this.lastSentAt >= SEND_INTERVAL_MS;
    if (stateChanged || (positionChanged && due)) {
      network.sendMove(x, y, facing, anim, {
        id: this.hold.id,
        progress: holdProgress,
        x: this.hold.x,
        y: this.hold.y
      }, heldItem, energy, bowState);
      this.lastSentAt = now;
      this.lastX = x;
      this.lastY = y;
      this.lastAnim = anim;
      this.lastFacing = facing;
      this.lastHoldKey = holdKey;
      this.lastHeldItem = heldItem;
      this.lastBowKey = bowKey;
      this.lastEnergy = energy;
    }

    if (scene.playerNameText) {
      scene.playerNameText.setPosition(player.x, player.y - 44);
    }
    network.update();
  }
}