// Hesap yedeği testi: veritabanı yokken kullanıcılar, envanter, altın/XP,
// başarımlar, eğitim durumu ve oyuncu konumu diske yazılır ve yeniden
// başlatıldığında geri yüklenir. Sunucu gerektirmez:
// node test/accounts-file.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MemoryUserRepository } = require('../auth/MemoryUserRepository.js');

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}`);
  else {
    console.log(`FAIL  ${label}`, detail === undefined ? '' : detail);
    failed++;
  }
}

const file = path.join(os.tmpdir(), `mapex-accounts-test-${process.pid}.json`);
try { fs.unlinkSync(file); } catch (error) { /* yoksay */ }
const worldFile = file + '.world.json';

const repo = new MemoryUserRepository({ accountFile: file, worldFile });
const user = await repo.createUser({
  email: 'oya@example.com',
  username: 'Oya',
  passwordHash: 'hash-1',
  createdIp: '127.0.0.1'
});
await repo.credit(user.id, 'gold', 250, 'test');
await repo.trySpend(user.id, 'gold', 50, 'test');
await repo.addXp(user.id, 250);
await repo.syncInventory(user.id, [
  { itemId: 'wood', itemType: 'resource', count: 7 },
  { itemId: 'stone_axe', itemType: 'tool', count: 1 }
]);
await repo.saveAchievements(user.id, ['first_tree', 'alchemist']);
await repo.saveTutorialSeen(user.id, true);
await repo.savePlayerState(user.id, { x: 128, y: -64, health: 80, maxHealth: 100, char: 3 });
check('dosya yokken yedek yazılmadı (flush öncesi)', !fs.existsSync(file));
check('flush hesaplari diske yazdi', repo.flushAccounts() && fs.existsSync(file));

const restored = new MemoryUserRepository({ accountFile: file, worldFile });
const loaded = await restored.findByUsername('Oya');
check('kullanıcı geri yüklendi', loaded && loaded.id === user.id && loaded.email === 'oya@example.com', loaded);
const account = await restored.readAccount(user.id);
check('altın/XP/seviye korundu', account && account.gold === 200 && account.xp === 250 && account.level === 3, account);
const items = await restored.list(user.id);
const wood = items.find((item) => item.itemId === 'wood');
check('envanter geri yüklendi', wood && wood.count === 7 && items.length === 2, items);
check('başarımlar geri yüklendi', JSON.stringify(await restored.readAchievements(user.id)) === JSON.stringify(['first_tree', 'alchemist']));
check('eğitim durumu geri yüklendi', (await restored.readTutorialSeen(user.id)) === true);
const state = await restored.readPlayerState(user.id);
check('oyuncu konumu/canı geri yüklendi',
  state && state.x === 128 && state.y === -64 && state.health === 80 && state.char === 3, state);

// Yeni değişiklikler mevcut dosyanın üzerine atomik yazılır.
const spent = await restored.trySpend(user.id, 'gold', 100, 'test');
check('geri yüklenen hesapta harcama yapılabildi', spent.ok && spent.balance === 100, spent);
const overspend = await restored.trySpend(user.id, 'gold', 500, 'test');
check('bakiye aşımı reddedildi', !overspend.ok && overspend.balance === 100, overspend);
restored.flushAccounts();
const third = new MemoryUserRepository({ accountFile: file, worldFile });
const after = await third.readAccount(user.id);
check('yedek güncel bakiyeyi içeriyor', after && after.gold === 100, after);

// Dosyasız kullanım (testler) bozulmaz: flush no-op, hata fırlatmaz.
const plain = new MemoryUserRepository();
const plainUser = await plain.createUser({ email: 'x@y.z', username: 'X', passwordHash: 'h' });
await plain.credit(plainUser.id, 'gold', 5, 'test');
check('hesap dosyası yokken flush sessizce geçersiz', plain.flushAccounts() === false);

try { fs.unlinkSync(file); } catch (error) { /* yoksay */ }
try { fs.unlinkSync(worldFile); } catch (error) { /* yoksay */ }
console.log(failed === 0 ? '\nHesap yedeği testi geçti' : `\nHesap yedeği testi BAŞARISIZ (${failed})`);
process.exit(failed ? 1 : 0);
