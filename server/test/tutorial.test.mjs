// İlk giriş eğitim bildirimleri: yalnızca ilk oyuncuya gösterilir ve
// yenileme/yeniden giriş sonrası hatırlanır (istemci localStorage + hesap bayrağı).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else { console.log(`FAIL  ${label}`, detail === undefined ? '' : detail); failed++; }
}

const store = new Map();
const memoryStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); }
};
globalThis.localStorage = memoryStorage;

const {
  tutorialKey, hasSeenTutorial, markTutorialSeen
} = await import(new URL('../../src/core/TutorialStorage.js', import.meta.url).href);

const guest = { isAuthenticated: false, displayName: 'Misafir' };
check('misafir eğitimi ilk başta görülmemiş', hasSeenTutorial(guest, 'Ali') === false);
markTutorialSeen(guest, 'Ali');
check('misafir eğitimi işaretlendikten sonra görülmüş sayılır',
  hasSeenTutorial(guest, 'Ali') === true);
check('farklı oyuncu adı kendi eğitimini görür', hasSeenTutorial(guest, 'Veli') === false);
const account1 = { isAuthenticated: true, storageKey: 'user:abc' };
const account2 = { isAuthenticated: true, storageKey: 'user:abc' };
markTutorialSeen(account1, 'Ali');
check('hesap eğitimi storageKey ile kalıcı işaretlenir',
  tutorialKey(account1, 'Ali') === tutorialKey(account2, 'Ali')
    && hasSeenTutorial(account2, 'Ali') === true);
check('eğitim anahtarı hesap ve misafir için ayrı', tutorialKey(account1, 'Ali') !== tutorialKey(guest, 'Ali'));

const { MemoryUserRepository } = require('../auth/MemoryUserRepository.js');
const { AccountSession } = require('../auth/AccountSession.js');
const repo = new MemoryUserRepository();
const user = await repo.createUser({ email: 't@test.com', username: 'Tt', passwordHash: 'x' });
const first = new AccountSession({ userId: user.id, username: 'Tt', provider: { economy: repo, inventory: repo, player: repo } });
await first.refresh();
check('yeni hesapta eğitim görülmemiş', first.tutorialSeen === false);
await first.markTutorialSeen();
const second = new AccountSession({ userId: user.id, username: 'Tt', provider: { economy: repo, inventory: repo, player: repo } });
await second.refresh();
check('hesap eğitimi yeniden girişte kalıcı görülmüş gelir', second.tutorialSeen === true);

console.log(failed === 0 ? 'İlk giriş eğitimi testi geçti' : `İlk giriş eğitimi testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
