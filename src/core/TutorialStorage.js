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
