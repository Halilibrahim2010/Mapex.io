// Sohbet otomatik tamamlama (Tab): komutlar (/give, /spawn, /time...),
// komut argumanlari (esya kimlikleri, yaratik adlari, on/off, oyuncu adlari),
// @bahsetme, #ozel mesaj ve onceki/oyun ici kelimeleri tamamlar.
// Saf veri modulu: Phaser'a bagimli degildir (birim testlerde dogrudan calisir).
import { commandNames, TIME_PRESETS } from '../../shared/commands.js';
import { MAX_MESSAGE_LENGTH } from './ChatTypes.js';

const TOGGLE_COMMANDS = new Set(['hitbox', 'grid', 'ray', 'ai']);
const PLAYER_ARG_COMMANDS = new Set(['tp', 'hp', 'heal', 'where', 'stats', 'achievements']);
const TIME_ARGS = Object.keys(TIME_PRESETS || { day: 1, noon: 1, night: 1 });
const TOGGLE_ARGS = ['on', 'off'];

function norm(value) {
  const text = String(value || '');
  try {
    return text.toLocaleLowerCase('tr-TR');
  } catch (error) {
    return text.toLowerCase();
  }
}

// Turkce harflerde arama kolayligi (or. "ates" -> "Ateş Canavarı" eslessin).
function fold(value) {
  return norm(value)
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

function matchesPrefix(candidate, query) {
  if (!query) return true;
  const cNorm = norm(candidate);
  const qNorm = norm(query);
  if (cNorm.startsWith(qNorm)) return true;
  return fold(candidate).startsWith(fold(query));
}

function uniqueSorted(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'string') continue;
    const key = norm(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// Imlecin solundaki aktif kelime/token araligini bulur (tirnakli argumanlari destekler).
function tokenBeforeCursor(text, cursor) {
  const before = text.slice(0, cursor);
  let i = before.length;
  // Eger acik cift tirnak icindeysek tirnak baslangicina kadar al (or. /spawn "Ate).
  const lastQuote = before.lastIndexOf('"');
  if (lastQuote >= 0) {
    const quotesBefore = (before.slice(0, lastQuote).match(/"/g) || []).length;
    if (quotesBefore % 2 === 0) {
      return {
        start: lastQuote,
        end: cursor,
        raw: before.slice(lastQuote),
        quoted: true
      };
    }
  }
  while (i > 0 && !/\s/.test(before[i - 1])) i--;
  return {
    start: i,
    end: cursor,
    raw: before.slice(i),
    quoted: false
  };
}

// Verilen metin ve imlec konumunda Tab ile tamamlanabilecek adaylari uretir.
// Donus: { replaceStart, replaceEnd, candidates: [{ insert, label, appendSpace }] } | null
export function completeAtCursor(text, cursor, sources = {}) {
  const value = String(text || '');
  const pos = Math.max(0, Math.min(value.length, Number.isInteger(cursor) ? cursor : value.length));
  const players = uniqueSorted(Array.isArray(sources.players) ? sources.players : []);
  const items = uniqueSorted(Array.isArray(sources.items) ? sources.items : []);
  const enemies = uniqueSorted(Array.isArray(sources.enemies) ? sources.enemies : []);
  const itemNames = uniqueSorted(Array.isArray(sources.itemNames) ? sources.itemNames : []);
  const history = Array.isArray(sources.history) ? sources.history : [];
  const commands = Array.isArray(sources.commands) && sources.commands.length
    ? sources.commands
    : commandNames('client');

  const tok = tokenBeforeCursor(value, pos);
  const beforeToken = value.slice(0, tok.start);

  // 1. Komut tamamlama ("/" ile baslayan satirlar).
  if (value.startsWith('/')) {
    // Ilk token: komut adi (/gi -> /give)
    if (tok.start === 0) {
      const query = tok.raw.slice(1);
      const matches = commands
        .filter((cmd) => matchesPrefix(cmd, query))
        .map((cmd) => ({ insert: '/' + cmd, label: '/' + cmd, appendSpace: true }));
      if (!matches.length) return null;
      return { replaceStart: 0, replaceEnd: pos, candidates: matches };
    }

    // Komut argumanlari: komutu ve kacinci argumanda oldugumuzu belirle.
    const headMatch = /^\/([^\s]+)\s+/.exec(beforeToken);
    if (!headMatch) return null;
    const cmd = headMatch[1].toLowerCase();
    const argsBefore = beforeToken.slice(headMatch[0].length).trim();
    const argParts = argsBefore ? argsBefore.split(/\s+/) : [];
    const argIndex = argParts.length; // 0 = ilk arguman, 1 = ikinci arguman
    const query = tok.quoted ? tok.raw.slice(1) : tok.raw;

    let pool = [];
    if (cmd === 'give') {
      if (argIndex === 0) {
        pool = [...items, ...players].map((entry) => ({
          insert: entry, label: entry, appendSpace: true
        }));
      } else if (argIndex === 1) {
        const firstIsPlayer = players.some((p) => norm(p) === norm(argParts[0]));
        if (firstIsPlayer) {
          pool = items.map((id) => ({ insert: id, label: id, appendSpace: true }));
        }
      }
    } else if (cmd === 'spawn' && argIndex === 0) {
      pool = enemies.map((name) => {
        const formatted = /\s/.test(name) ? `"${name}"` : name;
        return { insert: formatted, label: name, appendSpace: true };
      });
    } else if (cmd === 'time' && argIndex === 0) {
      pool = TIME_ARGS.map((t) => ({ insert: t, label: t, appendSpace: false }));
    } else if (TOGGLE_COMMANDS.has(cmd) && argIndex === 0) {
      pool = TOGGLE_ARGS.map((t) => ({ insert: t, label: t, appendSpace: false }));
    } else if (cmd === 'invincible') {
      if (argIndex === 0) {
        pool = [...TOGGLE_ARGS, ...players].map((v) => ({
          insert: v, label: v, appendSpace: !TOGGLE_ARGS.includes(v)
        }));
      } else if (argIndex === 1) {
        pool = TOGGLE_ARGS.map((t) => ({ insert: t, label: t, appendSpace: false }));
      }
    } else if (PLAYER_ARG_COMMANDS.has(cmd)) {
      if (argIndex === 0 || (cmd === 'tp' && argIndex === 1)) {
        pool = players.map((p) => ({ insert: p, label: p, appendSpace: true }));
      }
    }

    const matches = pool.filter((entry) => matchesPrefix(entry.label, query) || matchesPrefix(entry.insert, query));
    if (!matches.length) return null;
    return { replaceStart: tok.start, replaceEnd: pos, candidates: matches };
  }

  // 2. @bahsetme veya #ozel mesaj: oyuncu adi tamamla.
  if (tok.raw.startsWith('@') || tok.raw.startsWith('#')) {
    const sigil = tok.raw[0];
    const query = tok.raw.slice(1);
    const matches = players
      .filter((name) => matchesPrefix(name, query))
      .map((name) => ({ insert: sigil + name, label: sigil + name, appendSpace: true }));
    if (!matches.length) return null;
    return { replaceStart: tok.start, replaceEnd: pos, candidates: matches };
  }

  // 3. Normal mesaj: onceki gonderilen cumlelerle tam satir tamamlama (imlec sondayken)
  //    veya aktif kelimeyi oyuncu / oyun ici isim / gecmis kelimelerle tamamlama.
  const candidates = [];
  const seen = new Set();
  const push = (entry) => {
    const key = norm(entry.insert);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push(entry);
  };

  // Tam cumle gecmisinden tamamlama (en az 2 karakter yazildiysa ve imlec sondayken).
  const trimmedFull = value.trimStart();
  if (pos === value.length && trimmedFull.length >= 2) {
    for (let i = history.length - 1; i >= 0; i--) {
      const prev = String(history[i] || '').trim();
      if (!prev || prev.startsWith('/')) continue;
      if (norm(prev) === norm(trimmedFull)) continue;
      if (matchesPrefix(prev, trimmedFull)) {
        push({ insert: prev, label: prev, appendSpace: false, fullLine: true });
      }
    }
    if (candidates.length) {
      return { replaceStart: 0, replaceEnd: pos, candidates };
    }
  }

  // Kelime bazli tamamlama (en az 1 harf yazildiysa).
  const query = tok.raw;
  if (!query) return null;

  const historyWords = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const line = String(history[i] || '');
    if (line.startsWith('/')) continue;
    for (const word of line.split(/\s+/)) {
      if (word.length >= 3) historyWords.push(word);
    }
  }

  const wordPool = uniqueSorted([...players, ...enemies, ...itemNames, ...historyWords]);
  for (const word of wordPool) {
    if (norm(word) === norm(query)) continue;
    if (matchesPrefix(word, query)) {
      push({ insert: word, label: word, appendSpace: true });
    }
  }
  if (!candidates.length) return null;
  return { replaceStart: tok.start, replaceEnd: pos, candidates };
}

// Secilen adayi metne uygular ve yeni imlec konumunu dondurur.
export function applyCompletion(text, replaceStart, replaceEnd, candidate) {
  const value = String(text || '');
  const before = value.slice(0, replaceStart);
  const after = value.slice(replaceEnd);
  const needsSpace = Boolean(candidate && candidate.appendSpace) && (!after || !/^\s/.test(after));
  const inserted = String((candidate && candidate.insert) || '') + (needsSpace ? ' ' : '');
  const merged = (before + inserted + after).slice(0, MAX_MESSAGE_LENGTH);
  const nextCursor = Math.min(merged.length, before.length + inserted.length);
  return { text: merged, cursor: nextCursor };
}
