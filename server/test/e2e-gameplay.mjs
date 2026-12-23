// Uçtan uca oyun mekaniği testi: başarım + altın, ölümde envanter düşürme (PvP)
// ve sunucu terminalinden iki adımlı /reset-server. Sunucuyu kendisi başlatır.
// Çalıştır: node test/e2e-gameplay.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 12191;
const URL = `http://localhost:${PORT}`;
const ADMIN_FILE = path.join(os.tmpdir(), `mapex-e2e-admin-${process.pid}.json`);
const WORLD_FILE = path.join(os.tmpdir(), `mapex-e2e-world-${process.pid}.json`);
const ACCOUNT_FILE = path.join(os.tmpdir(), `mapex-e2e-accounts-${process.pid}.json`);
try { fs.unlinkSync(ACCOUNT_FILE); } catch (error) { /* yoksay */ }
try { fs.unlinkSync(WORLD_FILE); } catch (error) { /* yoksay */ }
fs.writeFileSync(ADMIN_FILE, JSON.stringify({ admins: ['Ahmet'], blocked: [] }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : ''));
}

function connect(name) {
  return new Promise((resolve) => {
    const socket = io(URL, { auth: { version: '1.3.0' }, forceNew: true, reconnection: false });
    const events = {
      chatMessage: [], inventoryState: [], achievementUnlocked: [], sessionState: [],
      dropsSpawned: [], playerTeleport: [], playerHealthUpdate: [], welcome: [],
      worldReset: [], worldState: [], levelUp: [], objectPlaced: [], placedRemoved: [],
      chestState: [], fishCaught: [], shopResult: [], craftFailed: [],
      achievementProgress: [], consumeFailed: []
    };
    for (const key of Object.keys(events)) socket.on(key, (d) => events[key].push(d));
    socket.on('connect', () => {
      socket.emit('hello', { name, char: 1 });
      setTimeout(() => resolve({ socket, events, name }), 450);
    });
  });
}

function total(state, itemId) {
  return (state?.slots || []).filter((s) => s && s.itemId === itemId).reduce((a, s) => a + s.count, 0);
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), MAPEX_ADMIN_FILE: ADMIN_FILE, MAPEX_WORLD_FILE: WORLD_FILE, MAPEX_ACCOUNT_FILE: ACCOUNT_FILE },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  await sleep(1800);

  const ahmet = await connect('Ahmet');
  const mehmet = await connect('Mehmet');

  // --- 1. İlk giriş etkinliği ----------------------------------------------
  check('ilk girişte welcome(firstJoin=true)', ahmet.events.welcome[0]?.firstJoin === true,
    JSON.stringify(ahmet.events.welcome));
  const again = await connect('Ahmet');
  check('aynı oyuncunun tekrar girişinde firstJoin=false', again.events.welcome[0]?.firstJoin === false,
    JSON.stringify(again.events.welcome));
  again.socket.close();

  // --- 2. İlk ağaç başarımı + altın ----------------------------------------
  const beforeGold = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy?.gold || 0;
  ahmet.events.achievementUnlocked.length = 0;
  ahmet.socket.emit('harvest', { kind: 'tree', id: 'tree:0,0:91', x: 100, y: 100 });
  await sleep(350);
  const ach = ahmet.events.achievementUnlocked.find((a) => a.id === 'first_tree');
  check('ilk ağaç başarımı istemciye duyuruldu', Boolean(ach), JSON.stringify(ahmet.events.achievementUnlocked));
  check('başarım ödülü 20 altın', ach && ach.gold === 20, ach && ach.gold);
  const lastEconomy = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy;
  check('oturum ekonomisi +20 altın güncellendi',
    lastEconomy && Number(lastEconomy.gold) === Number(beforeGold) + 20,
    `${beforeGold} -> ${lastEconomy && lastEconomy.gold}`);
  ahmet.events.achievementProgress.length = 0;
  ahmet.socket.emit('achievementsProgress', {});
  await sleep(250);
  const progressEntries = ahmet.events.achievementProgress[0]?.entries || [];
  const firstTreeNode = progressEntries.find((entry) => entry.id === 'first_tree');
  const veteranNode = progressEntries.find((entry) => entry.id === 'veteran');
  check('başarım ilerleme sayaçları istemciye gönderilir',
    Boolean(firstTreeNode && firstTreeNode.done === true
      && veteranNode && veteranNode.target === 25 && veteranNode.current === 0),
    JSON.stringify({ count: progressEntries.length, firstTreeNode, veteranNode }));

  // --- 2a2. Dükkan: altınla eşya satın alma (kazık fiyatlar) ---------------
  const goldBeforeShop = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy?.gold || 0;
  ahmet.events.shopResult.length = 0;
  ahmet.socket.emit('shopBuy', { id: 'berry_bundle' });
  await sleep(350);
  const shopOk = ahmet.events.shopResult[0];
  check('dükkandan çilek paketi satın alındı',
    Boolean(shopOk && shopOk.ok && shopOk.itemId === 'berry' && shopOk.count === 3),
    JSON.stringify(shopOk));
  const goldAfterShop = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy?.gold;
  check('dükkan altını fiyat kadar düştü (18)',
    Number(goldAfterShop) === Number(goldBeforeShop) - 18,
    `${goldBeforeShop} -> ${goldAfterShop}`);
  // Satış: envanterdeki 1 çileği 1 altına sat (kazık satış fiyatı).
  ahmet.events.shopResult.length = 0;
  const goldBeforeSell = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy?.gold || 0;
  ahmet.socket.emit('shopSell', { itemId: 'berry', count: 1 });
  await sleep(350);
  const sold = ahmet.events.shopResult[0];
  check('dükkana 1 çilek satıldı (1 altın)',
    Boolean(sold && sold.ok && sold.action === 'sell' && sold.itemId === 'berry'
      && sold.goldEarned === 1), JSON.stringify(sold));
  const goldAfterSell = ahmet.events.sessionState[ahmet.events.sessionState.length - 1]?.economy?.gold;
  check('satış altını 1 arttırdı',
    Number(goldAfterSell) === Number(goldBeforeSell) + 1,
    `${goldBeforeSell} -> ${goldAfterSell}`);

  // --- 2a3. Sunucu yetkili envanter taşıma (lift/place/cursor) -------------
  await sleep(200);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet wood 3' });
  await sleep(350);
  const moveInv = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  const moveIndex = (moveInv?.slots || []).findIndex((s) => s && s.itemId === 'wood');
  check('taşıma testi için odun slottan bulundu', moveIndex >= 0, moveIndex);
  ahmet.events.inventoryState.length = 0;
  if (moveIndex >= 0) ahmet.socket.emit('inventoryLift', { index: moveIndex, half: false });
  await sleep(300);
  const lifted = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('envanter lift: yığın sunucu imlecine geçti',
    Boolean(lifted && lifted.cursor && lifted.cursor.itemId === 'wood' && lifted.cursor.count === 3
      && total(lifted, 'wood') === 0), JSON.stringify(lifted && { cursor: lifted.cursor, wood: total(lifted, 'wood') }));
  const targetIndex = (lifted?.slots || []).findIndex((s) => !s);
  ahmet.events.inventoryState.length = 0;
  ahmet.socket.emit('inventoryPlace', { index: targetIndex, one: false });
  await sleep(300);
  const placedMove = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('envanter place: yığın hedef slota bırakıldı, imleç boşaldı',
    Boolean(placedMove && placedMove.cursor === null && total(placedMove, 'wood') === 3
      && placedMove.slots[targetIndex] && placedMove.slots[targetIndex].itemId === 'wood'),
    JSON.stringify(placedMove && { cursor: placedMove.cursor, wood: total(placedMove, 'wood') }));
  ahmet.events.shopResult.length = 0;
  ahmet.socket.emit('shopSell', { itemId: 'olmayan_esya', count: 1 });
  await sleep(250);
  check('satılamayan eşya reddedilir',
    Boolean(ahmet.events.shopResult[0] && !ahmet.events.shopResult[0].ok));

  ahmet.events.shopResult.length = 0;
  ahmet.socket.emit('shopBuy', { id: 'olmayan_urun' });
  await sleep(250);
  check('olmayan ürün satın alınamaz',
    Boolean(ahmet.events.shopResult[0] && !ahmet.events.shopResult[0].ok));

  // --- 2b. Deneyim / seviye atlama -----------------------------------------
  ahmet.events.levelUp.length = 0;
  for (let i = 0; i < 22 && !ahmet.events.levelUp.length; i++) {
    ahmet.socket.emit('harvest', { kind: 'tree', id: `tree:0,1:${100 + i}`, x: 100, y: 100 });
    await sleep(60);
  }
  await sleep(250);
  const levelUp = ahmet.events.levelUp[0];
  check('yeterli XP sonrası levelUp yayınlandı', Boolean(levelUp) && levelUp.level >= 2,
    JSON.stringify(levelUp));
  check('seviye atlayınca can tavanı arttı (100 -> 105+)',
    Boolean(levelUp) && Number(levelUp.maxHealth) >= 105, levelUp && levelUp.maxHealth);
  check('seviye atlayınca enerji tavanı arttı (100 -> 104+)',
    Boolean(levelUp) && Number(levelUp.maxEnergy) >= 104, levelUp && levelUp.maxEnergy);

  // --- 2c. Yeni üretim tarifi + silah bonusu -------------------------------
  await sleep(300);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet wood 2' });
  await sleep(350);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet stone 2' });
  await sleep(350);
  ahmet.events.inventoryState.length = 0;
  ahmet.socket.emit('craft', {
    recipeId: 'stone_axe',
    slots: [{ itemId: 'wood', count: 2 }, { itemId: 'stone', count: 2 }, null, null]
  });
  await sleep(350);
  const crafted = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('taş balta tarifi üretildi', total(crafted, 'stone_axe') === 1, total(crafted, 'stone_axe'));

  // --- 2d. Kamp ateşi yerleştirme + geri alma -------------------------------
  await sleep(250);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet campfire 1' });
  await sleep(350);
  const invCamp = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('kamp ateşi envantere verildi', total(invCamp, 'campfire') === 1, total(invCamp, 'campfire'));
  ahmet.events.objectPlaced.length = 0;
  ahmet.socket.emit('place', { itemId: 'campfire', x: 20, y: 0 });
  await sleep(350);
  const placed = ahmet.events.objectPlaced[0];
  const invAfterPlace = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('kamp ateşi yere kondu ve envanterden düştü',
    Boolean(placed) && placed.itemId === 'campfire' && total(invAfterPlace, 'campfire') === 0,
    JSON.stringify(placed));

  // --- 2d2. Kamp ateşi istasyonlu yemek tarifi (sunucu yetkili) -------------
  const give = async (itemId, count) => {
    ahmet.socket.emit('chatSend', { kind: 'chat', text: `/give Ahmet ${itemId} ${count}` });
    await sleep(300);
  };
  await give('fish', 2);
  await give('berry', 1);
  await give('stick', 1);
  ahmet.events.craftFailed.length = 0;
  ahmet.events.inventoryState.length = 0;
  ahmet.socket.emit('craft', {
    recipeId: 'fish_soup',
    slots: [
      { itemId: 'fish', count: 2 },
      { itemId: 'berry', count: 1 },
      { itemId: 'stick', count: 1 },
      null
    ]
  });
  await sleep(350);
  const invAfterSoup = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('kamp ateşi yanında Balık Çorbası sunucuda üretildi',
    total(invAfterSoup, 'fish_soup') === 1 && ahmet.events.craftFailed.length === 0,
    JSON.stringify({ soup: total(invAfterSoup, 'fish_soup'), failed: ahmet.events.craftFailed }));

  // Aynı tarifi ikinci kez dene: malzeme yok -> failed geri bildirimi gelir.
  ahmet.events.craftFailed.length = 0;
  ahmet.socket.emit('craft', {
    recipeId: 'fish_soup',
    slots: [
      { itemId: 'fish', count: 2 },
      { itemId: 'berry', count: 1 },
      { itemId: 'stick', count: 1 },
      null
    ]
  });
  await sleep(350);
  check('yetersiz malzemede üretim reddi istemciye bildirilir',
    ahmet.events.craftFailed.some((entry) => entry.recipeId === 'fish_soup'
      && entry.reason === 'failed'),
    JSON.stringify(ahmet.events.craftFailed));

  ahmet.events.placedRemoved.length = 0;
  if (placed) ahmet.socket.emit('removePlaced', { id: placed.id });
  await sleep(350);
  const invAfterPick = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('kamp ateşi E ile geri alındı',
    ahmet.events.placedRemoved.length === 1 && total(invAfterPick, 'campfire') === 1,
    total(invAfterPick, 'campfire'));

  // Kamp ateşi artık yokken tarif istasyon reddiyle döner.
  await give('fish', 2);
  await give('berry', 1);
  await give('stick', 1);
  ahmet.events.craftFailed.length = 0;
  ahmet.socket.emit('craft', {
    recipeId: 'fish_soup',
    slots: [
      { itemId: 'fish', count: 2 },
      { itemId: 'berry', count: 1 },
      { itemId: 'stick', count: 1 },
      null
    ]
  });
  await sleep(350);
  const invAfterFarCraft = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('kamp ateşi yokken sunucu istasyon reddi gönderir ve malzeme harcanmaz',
    ahmet.events.craftFailed.some((entry) => entry.recipeId === 'fish_soup'
      && entry.reason === 'station' && entry.station === 'campfire')
      && total(invAfterFarCraft, 'fish') === 2
      && total(invAfterFarCraft, 'fish_soup') === 1,
    JSON.stringify({ failed: ahmet.events.craftFailed, fish: total(invAfterFarCraft, 'fish') }));

  // --- 2e. Çilek yeme: can yenilenir, envanterden düşer ---------------------
  await sleep(250);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet berry 2' });
  await sleep(350);
  const invBeforeEat = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  const berryBeforeEat = total(invBeforeEat, 'berry');
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/hp Ahmet 40' });
  await sleep(350);
  ahmet.events.playerHealthUpdate.length = 0;
  ahmet.events.itemConsumed = [];
  ahmet.socket.on('itemConsumed', (d) => ahmet.events.itemConsumed.push(d));
  ahmet.socket.emit('consume', { itemId: 'berry' });
  await sleep(350);
  const invAfterEat = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  const healUpdate = ahmet.events.playerHealthUpdate[ahmet.events.playerHealthUpdate.length - 1];
  const consumed = ahmet.events.itemConsumed[0];
  check('çilek yendi ve envanterden düştü',
    total(invAfterEat, 'berry') === berryBeforeEat - 1,
    `${berryBeforeEat} -> ${total(invAfterEat, 'berry')}`);
  check('çilek canı 15 yeniledi (40 -> 55)',
    Boolean(consumed) && healUpdate && healUpdate.health === 55, JSON.stringify(healUpdate));
  check('itemConsumed enerji kazancı bildirdi',
    Boolean(consumed) && consumed.energy === 12, JSON.stringify(consumed));
  // Bekleme süresi (600 ms) dolmadan ikinci çilek reddedilir ve bildirilir.
  ahmet.events.consumeFailed.length = 0;
  const berryAfterFirst = total(invAfterEat, 'berry');
  ahmet.socket.emit('consume', { itemId: 'berry' });
  await sleep(120);
  const invAfterFastEat = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('bekleme süresi dolmadan tüketim reddedilir ve consumeFailed gelir',
    ahmet.events.consumeFailed.some((entry) => entry.itemId === 'berry'
      && entry.reason === 'cooldown' && Number(entry.remainingMs) > 0)
      && total(invAfterFastEat, 'berry') === berryAfterFirst,
    JSON.stringify({ failed: ahmet.events.consumeFailed,
      berry: total(invAfterFastEat, 'berry') }));
  await sleep(650);
  ahmet.socket.emit('consume', { itemId: 'berry' });
  await sleep(250);
  const invAfterSecondEat = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('bekleme süresi dolunca ikinci çilek yenir',
    total(invAfterSecondEat, 'berry') === berryAfterFirst - 1,
    { before: berryAfterFirst, after: total(invAfterSecondEat, 'berry') });

  // --- 2f. Sandık: yere koy, eşya aktar, geri al ----------------------------
  await sleep(200);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet wood 2' });
  await sleep(300);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet chest 1' });
  await sleep(300);
  ahmet.events.objectPlaced.length = 0;
  ahmet.socket.emit('place', { itemId: 'chest', x: -20, y: 0 });
  await sleep(300);
  const placedChest = ahmet.events.objectPlaced[0];
  check('sandık yere kondu', Boolean(placedChest) && placedChest.itemId === 'chest', JSON.stringify(placedChest));
  ahmet.events.chestState.length = 0;
  if (placedChest) ahmet.socket.emit('chestOpen', { id: placedChest.id });
  await sleep(300);
  const chestOpened = ahmet.events.chestState[0];
  check('sandık açıldı ve 15 slot bildirildi',
    Boolean(chestOpened) && chestOpened.capacity === 15 && Array.isArray(chestOpened.slots),
    JSON.stringify(chestOpened && chestOpened.capacity));
  const invWood = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  const woodBeforeChest = total(invWood, 'wood');
  const woodSlotIndex = (invWood?.slots || []).findIndex((s) => s && s.itemId === 'wood');
  check('sandığa taşınacak odun envanterde bulundu', woodSlotIndex >= 0, woodSlotIndex);
  if (placedChest && woodSlotIndex >= 0) {
    ahmet.socket.emit('chestStore', { id: placedChest.id, slotIndex: woodSlotIndex });
  }
  await sleep(300);
  const chestAfterStore = ahmet.events.chestState[ahmet.events.chestState.length - 1];
  const storedIndex = (chestAfterStore?.slots || []).findIndex((s) => s && s.itemId === 'wood');
  const invAfterStore = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('odun sandığa taşındı',
    storedIndex >= 0 && total(invAfterStore, 'wood') === 0,
    JSON.stringify(chestAfterStore && chestAfterStore.slots));
  if (placedChest && storedIndex >= 0) {
    ahmet.socket.emit('chestTake', { id: placedChest.id, slotIndex: storedIndex });
  }
  await sleep(300);
  const invAfterTake = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  const chestAfterTake = ahmet.events.chestState[ahmet.events.chestState.length - 1];
  check('odun sandıktan geri alındı',
    total(invAfterTake, 'wood') === woodBeforeChest
      && (chestAfterTake?.slots || []).every((s) => !s || s.itemId !== 'wood'),
    total(invAfterTake, 'wood'));

  // --- 2g. Balık tutma: olta ile havuzdan av ---------------------------------
  await sleep(200);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet fishing_rod 1' });
  await sleep(300);
  ahmet.events.fishCaught.length = 0;
  ahmet.socket.emit('fish', {});
  await sleep(350);
  const caughtFish = ahmet.events.fishCaught[0];
  check('olta ile balık tutuldu ve istemciye bildirildi',
    Boolean(caughtFish) && typeof caughtFish.itemId === 'string',
    JSON.stringify(caughtFish));

  // Tüy Yem: sunucu yemi tüketir ve fishCaught yükünde bildirir.
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Ahmet feather_lure 1' });
  await sleep(300);
  ahmet.events.fishCaught.length = 0;
  await sleep(3600);
  ahmet.socket.emit('fish', {});
  await sleep(400);
  const luredCatch = ahmet.events.fishCaught[0];
  const lastInvAfterLure = ahmet.events.inventoryState[ahmet.events.inventoryState.length - 1];
  check('tüy yemli av lureUsed bildirir ve yemi tüketir',
    Boolean(luredCatch && luredCatch.lureUsed === 'feather_lure')
      && total(lastInvAfterLure, 'feather_lure') === 0,
    JSON.stringify({ caught: luredCatch, lureLeft: total(lastInvAfterLure, 'feather_lure') }));

  // --- 3. Ölümde envanterin yarısı düşer -----------------------------------
  ahmet.socket.emit('give', {});
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/give Mehmet wood 5' });
  await sleep(300);
  const invBefore = mehmet.events.inventoryState[mehmet.events.inventoryState.length - 1];
  check('Mehmet 5 odun aldı', total(invBefore, 'wood') >= 5, total(invBefore, 'wood'));
  mehmet.events.dropsSpawned.length = 0;
  mehmet.socket.emit('chatSend', { kind: 'chat', text: '/tp 0 0' });
  await sleep(250);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Mehmet 0 0' });
  await sleep(250);
  mehmet.socket.emit('playerDeath', { x: 0, y: 0 });
  await sleep(350);
  const invAfter = mehmet.events.inventoryState[mehmet.events.inventoryState.length - 1];
  check('ölümde envanter boşaldı', total(invAfter, 'wood') === 0, total(invAfter, 'wood'));
  const deadDrops = mehmet.events.dropsSpawned.flatMap((e) => e.drops || []);
  check('5 odunun yarısı (2 veya 3) yere düştü',
    deadDrops.length >= 2 && deadDrops.length <= 3, deadDrops.length);

  // --- 4. PvP: oyuncu öldürme başarımı -------------------------------------
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Ahmet 0 0' });
  await sleep(400);
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Mehmet 1 0' });
  await sleep(400);
  ahmet.events.achievementUnlocked.length = 0;
  mehmet.events.playerTeleport.length = 0;
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/hp Mehmet 10' });
  await sleep(400);
  // Önceki ölümden sonra Mehmet hâlâ "ölü" sayılıyor olabilir: canı 10 yapınca
  // rastgele [-100, 100] karo → [-3200, 3200] piksel noktasına doğar.
  const respawnTp = mehmet.events.playerTeleport[mehmet.events.playerTeleport.length - 1];
  check('ölümden dönüş rastgele [-100, 100] karo → piksel noktasına ışınlandı',
    Boolean(respawnTp) && respawnTp.id === mehmet.socket.id && respawnTp.respawn === true
      && respawnTp.x % 32 === 0 && respawnTp.y % 32 === 0
      && respawnTp.x >= -3200 && respawnTp.x <= 3200
      && respawnTp.y >= -3200 && respawnTp.y <= 3200,
    JSON.stringify(respawnTp));
  ahmet.socket.emit('chatSend', { kind: 'chat', text: '/tp Mehmet 1 0' });
  await sleep(400);
  ahmet.socket.emit('playerAttackPlayer', { targetId: mehmet.socket.id });
  await sleep(350);
  const pvp = ahmet.events.achievementUnlocked.find((a) => a.id === 'first_pvp');
  check('oyuncu öldürme başarımı açıldı', Boolean(pvp), JSON.stringify(ahmet.events.achievementUnlocked));

  // --- 5. Sunucu terminalinden iki adımlı /reset-server --------------------
  const resetBefore = ahmet.events.worldState.length;
  ahmet.events.worldReset.length = 0;
  child.stdin.write('/reset-server\n');
  await sleep(400);
  check('ilk /reset-server onay ister', output.includes('15 saniye icinde tekrar /reset-server'));
  check('ilk komut dünyayı silmedi', ahmet.events.worldReset.length === 0);
  child.stdin.write('/reset-server\n');
  await sleep(600);
  check('ikinci /reset-server sunucuyu sıfırladı', output.includes('Sunucu sifirlandi'));
  check('istemciye worldReset yayınlandı', ahmet.events.worldReset.length >= 1);
  const afterResetEvents = ahmet.events.worldState.slice(resetBefore);
  const lastWorld = afterResetEvents[afterResetEvents.length - 1];
  check('sıfırlama sonrası dünya boş',
    lastWorld && lastWorld.removed.length === 0 && lastWorld.drops.length === 0
      && (!lastWorld.placed || lastWorld.placed.length === 0),
    JSON.stringify(lastWorld && { r: lastWorld.removed.length, d: lastWorld.drops.length, p: (lastWorld.placed || []).length }));
  const adminFile = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'));
  check('adminSettings.json yetki listesi temizlendi', adminFile.admins.length === 0, adminFile.admins);
  const adminState = ahmet.events.sessionState.length > 0;
  await sleep(150);
  check('istemci bağlantısı sürüyor', adminState && ahmet.socket.connected);

  ahmet.socket.close();
  mehmet.socket.close();
  child.kill('SIGTERM');
  try { fs.unlinkSync(ADMIN_FILE); } catch (error) { /* yoksay */ }
  try { fs.unlinkSync(WORLD_FILE); } catch (error) { /* yoksay */ }
  try { fs.unlinkSync(ACCOUNT_FILE); } catch (error) { /* yoksay */ }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} oyun mekaniği e2e kontrolü geçti`);
  if (failed.length) {
    console.log('BAŞARISIZ: ' + failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
