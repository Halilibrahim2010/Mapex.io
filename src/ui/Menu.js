// Karakter ızgarası ve isim girişi. Karakter listesi shared/objectDefs.json'dan
// gelir; yeni karakter eklemek için bu dosyaya dokunmak gerekmez.
// PreloadScene veriyi zaten yüklediyse fetch yapılmaz (tek istek).
import { ensureGameData, getCharacters } from '../core/ObjectDefs.js';
import { getSession, onSessionChange } from '../account/index.js';
import { initAccountPanel, renderSessionBar } from './AccountPanel.js';
import { getServerAddress, setServerAddress } from '../account/ServerAddress.js';

const DEFAULT_CHARACTERS = {
    count: 15,
    files: [ "1.png", "2.png", "3.png", "4.png", "5.png", "6.png", "7.png", "8.png", "9.png", "10.png", "11.png", "12.png", "13.png", "14.png", "15.png" ],
    names: [ "Altın Saçlı Çocuk", "Yeşil Saçlı Çocuk", "Turuncu Saçlı Adam", "Yeşil Saçlı Adam", "Ninja", "Pembe Saçlı Kadın", "Yeşil Başlıklı Çocuk", "Mavi Saçlı Adam", "Korsan", "Romalı Savaşçı", "Zırhlı Savaşçı", "Gladyatör", "Zırhlı Ninja", "Zırhlı Savaşçı 2", "Böcek" ]
};

async function fetchCharacters() {
  try {
    await ensureGameData();
    return getCharacters();
  } catch (error) {
    return DEFAULT_CHARACTERS;
  }
}

export async function initMenu() {
  const characters = await fetchCharacters();
  const sheetUrl = (i) => `assets/Characters/Char ${i}/${characters.files[(i - 1) % characters.files.length]}`;
  const nameOf = (i) => (characters.names && characters.names[(i - 1) % characters.names.length]) || 'Karakter';

  let selectedChar = 1;
  const grid = document.getElementById('char-grid');
  const big = document.getElementById('char-big');
  const charName = document.getElementById('char-name');

  if (!grid || !big || !charName) return;

  // Izgarayı doldur
  for (let i = 1; i <= characters.count; i++) {
    const thumb = document.createElement('div');
    thumb.className = `char-thumb${i === 1 ? ' selected' : ''}`;
    thumb.style.backgroundImage = `url('${sheetUrl(i)}')`;
    thumb.title = `${nameOf(i)}`;
    thumb.addEventListener('click', () => selectChar(i, thumb));
    grid.appendChild(thumb);
  }

  function selectChar(i, el) {
    selectedChar = i;
    big.style.backgroundImage = `url('${sheetUrl(i)}')`;
    charName.textContent = `${nameOf(i)}`;

    document.querySelectorAll('.char-thumb').forEach((t) => t.classList.remove('selected'));
    el.classList.add('selected');
  }

  big.style.backgroundImage = `url('${sheetUrl(1)}')`;
  charName.textContent = `${nameOf(1)}`;

  // Oyun Başlatma Mantığı
  const overlay = document.getElementById('menu-overlay');
  const input = document.getElementById('name-input');
  const submitBtn = document.getElementById('name-submit');
  const serverInput = document.getElementById('server-address');

  // Sunucu adresi kutusu: bos birakilirsa varsayilan 127.0.0.1:12090.
  if (serverInput) {
    serverInput.value = getServerAddress();
    const syncAddress = () => {
      setServerAddress(serverInput.value);
    };
    serverInput.addEventListener('input', syncAddress);
    serverInput.addEventListener('change', () => {
      serverInput.value = setServerAddress(serverInput.value);
    });
  }

  function startGame() {
    const name = input.value.trim() || 'Oyuncu';
    const serverAddress = serverInput
      ? setServerAddress(serverInput.value)
      : getServerAddress();
    if (serverInput) serverInput.value = serverAddress;
    overlay.style.display = 'none';
    // Oturum da başlangıç isteğiyle taşınır: sahne hesabın ne olduğunu
    // sorgulamaz, yalnızca hazır oturumu kullanır (bağımlılık yönü tek yönlü).
    window.dispatchEvent(new CustomEvent('mapex:start', {
      detail: { name, char: selectedChar, session: getSession(), serverAddress }
    }));
  }

  submitBtn?.addEventListener('click', startGame);
  document.getElementById('multiplayer-submit')?.addEventListener('click', startGame);
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') startGame();
  });
  input?.focus();

  // Sağ tık menüsünü engelleme
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // Hesap paneli: sekmeler, giriş/kayıt formu ve oturum şeridi. Panel hiç
  // kullanılmasa da oyun "MİSAFİR" oturumuyla başlar.
  initAccountPanel();
  onSessionChange((session) => renderSessionBar(session));
  renderSessionBar(getSession());
}