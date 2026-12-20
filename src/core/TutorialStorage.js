// İlk giriş eğitimi bildirimleri (kontroller + ilk ağaç ipucu) yalnızca bir
// kez gösterilir. Hesap için sunucu bayrağı esastır; istemci tarafında da
// localStorage ile (misafir/çevrimdışı ve yenileme sonrası) kalıcı korunur.
const PREFIX = 'mapex.tutorial.v1:';

export function tutorialKey(session, playerName) {
  const authenticated = Boolean(session && session.isAuthenticated && session.storageKey);
  if (authenticated) return PREFIX + 'user:' + String(session.storageKey);
  const name = String(playerName || (session && session.displayName) || 'oyuncu')
    .trim()
    .toLocaleLowerCase('tr-TR');
  return PREFIX + 'name:' + name;
}

function storage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (error) { /* erişim engelli olabilir */ }
  return null;
}

export function hasSeenTutorial(session, playerName) {
  const store = storage();
  if (!store) return false;
  try {
    return store.getItem(tutorialKey(session, playerName)) === '1';
  } catch (error) {
    return false;
  }
}

export function markTutorialSeen(session, playerName) {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(tutorialKey(session, playerName), '1');
  } catch (error) { /* depolama dolu/engelli olsa da oyun devam eder */ }
}

// Tek seferlik oyun içi ipuçları (ör. ilk av) aynı depolamayı kullanır;
// anahtar başına ayrı bayrak tutulur ki eğitimden bağımsız kalsınlar.
export function hintStorageKey(name, session, playerName) {
  return tutorialKey(session, playerName) + ':hint:' + String(name || '').replace(/[^a-z0-9_]/gi, '');
}

export function hasSeenHint(name, session, playerName) {
  const store = storage();
  if (!store) return false;
  try {
    return store.getItem(hintStorageKey(name, session, playerName)) === '1';
  } catch (error) {
    return false;
  }
}

export function markHintSeen(name, session, playerName) {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(hintStorageKey(name, session, playerName), '1');
  } catch (error) { /* depolama engelli olabilir */ }
}
