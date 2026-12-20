// Metin kutusu yardimcisi: imlec hareketi, Shift ile secim, Ctrl+A/C/X/V
// (tumunu sec, kopyala, kes, yapistir) ve pano (clipboard) destegi.
// ChatBox ve CraftingView arama kutusu ayni kurallari paylasir.

let measureCtx = null;
let lastCopiedMemory = '';

export function sanitizePaste(raw) {
  return String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '');
}

export function measureTextWidth(text, font = '16px Monocraft') {
  const value = String(text || '');
  if (!value) return 0;
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      if (!measureCtx) {
        const canvas = document.createElement('canvas');
        measureCtx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      }
      if (measureCtx) {
        measureCtx.font = font;
        const w = measureCtx.measureText(value).width;
        if (Number.isFinite(w) && w >= 0) return w;
      }
    }
  } catch (error) { /* basliksiz test ortami */ }
  return value.length * 9;
}

export function writeClipboard(text) {
  const value = String(text || '');
  lastCopiedMemory = value;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      const p = navigator.clipboard.writeText(value);
      if (p && typeof p.catch === 'function') p.catch(() => fallbackExecCopy(value));
      return true;
    }
  } catch (error) { /* yedek yonteme dus */ }
  return fallbackExecCopy(value);
}

function fallbackExecCopy(value) {
  try {
    if (typeof document === 'undefined' || !document.body) return false;
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    document.body.removeChild(area);
    return Boolean(ok);
  } catch (error) {
    return false;
  }
}

export function readClipboardFallback(onText) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      navigator.clipboard.readText()
        .then((text) => { if (text) onText(text); })
        .catch(() => { if (lastCopiedMemory) onText(lastCopiedMemory); });
      return true;
    }
  } catch (error) { /* yoksay */ }
  if (lastCopiedMemory) {
    onText(lastCopiedMemory);
    return true;
  }
  return false;
}

export function getLastCopied() {
  return lastCopiedMemory;
}

export function selectionRange(state) {
  if (!state || state.anchor === null || state.anchor === undefined) return null;
  const len = String(state.text || '').length;
  const a = Math.max(0, Math.min(len, Number(state.anchor) || 0));
  const c = Math.max(0, Math.min(len, Number(state.cursor) || 0));
  if (a === c) return null;
  return { start: Math.min(a, c), end: Math.max(a, c) };
}

export function prevWordBoundary(text, pos) {
  let i = Math.max(0, Math.min(text.length, pos));
  while (i > 0 && /\s/.test(text[i - 1])) i--;
  while (i > 0 && !/\s/.test(text[i - 1])) i--;
  return i;
}

export function nextWordBoundary(text, pos) {
  const len = text.length;
  let i = Math.max(0, Math.min(len, pos));
  while (i < len && !/\s/.test(text[i])) i++;
  while (i < len && /\s/.test(text[i])) i++;
  return i;
}

// Secili araligi (yoksa imlec noktasini) verilen metinle degistirir.
export function insertText(state, rawText, maxLength = 140) {
  const text = String(state.text || '');
  const len = text.length;
  const cur = Math.max(0, Math.min(len, Number.isInteger(state.cursor) ? state.cursor : len));
  const sel = selectionRange({ text, cursor: cur, anchor: state.anchor });
  const start = sel ? sel.start : cur;
  const end = sel ? sel.end : cur;
  const clean = sanitizePaste(rawText);
  const available = Math.max(0, maxLength - (len - (end - start)));
  const chunk = clean.slice(0, available);
  const nextText = text.slice(0, start) + chunk + text.slice(end);
  return {
    text: nextText,
    cursor: start + chunk.length,
    anchor: null
  };
}

// Secili araligi siler; secim yoksa degisiklik yapmaz.
export function deleteSelection(state) {
  const sel = selectionRange(state);
  if (!sel) return null;
  const text = String(state.text || '');
  return {
    text: text.slice(0, sel.start) + text.slice(sel.end),
    cursor: sel.start,
    anchor: null
  };
}

// Klavye olayini metin/imlec/secim durumuna uygular.
// Donus: { handled, text, cursor, anchor, copied?, needsPasteFallback? }
export function handleTextEditKey(state, event, options = {}) {
  const maxLength = Math.max(1, Number(options.maxLength) || 140);
  const text = String(state.text || '');
  const len = text.length;
  const cursor = Math.max(0, Math.min(len, Number.isInteger(state.cursor) ? state.cursor : len));
  const anchor = state.anchor === null || state.anchor === undefined
    ? null
    : Math.max(0, Math.min(len, Number(state.anchor) || 0));
  const current = { text, cursor, anchor };
  const key = event && event.key;
  const mod = Boolean(event && (event.ctrlKey || event.metaKey));
  const shift = Boolean(event && event.shiftKey);
  const prevent = () => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
  };

  if (mod && !event.altKey) {
    const lower = typeof key === 'string' ? key.toLowerCase() : '';
    if (lower === 'a') {
      prevent();
      return { handled: true, text, cursor: len, anchor: len > 0 ? 0 : null };
    }
    if (lower === 'c') {
      prevent();
      const sel = selectionRange(current);
      const copied = sel ? text.slice(sel.start, sel.end) : '';
      if (copied) writeClipboard(copied);
      return { handled: true, text, cursor, anchor, copied };
    }
    if (lower === 'x') {
      prevent();
      const sel = selectionRange(current);
      if (!sel) return { handled: true, text, cursor, anchor };
      const copied = text.slice(sel.start, sel.end);
      writeClipboard(copied);
      const next = deleteSelection(current);
      return { handled: true, ...next, copied };
    }
    if (lower === 'v') {
      // Tarayicinin yerel 'paste' olayini engelleme (izin penceresi acilmadan calisir).
      if (event && typeof event.clipboardText === 'string') {
        prevent();
        const next = insertText(current, event.clipboardText, maxLength);
        return { handled: true, ...next };
      }
      return { handled: true, text, cursor, anchor, needsPasteFallback: true };
    }
    if (key === 'ArrowLeft') {
      prevent();
      const nextPos = prevWordBoundary(text, cursor);
      return {
        handled: true,
        text,
        cursor: nextPos,
        anchor: shift ? (anchor !== null ? anchor : cursor) : null
      };
    }
    if (key === 'ArrowRight') {
      prevent();
      const nextPos = nextWordBoundary(text, cursor);
      return {
        handled: true,
        text,
        cursor: nextPos,
        anchor: shift ? (anchor !== null ? anchor : cursor) : null
      };
    }
    if (key === 'Backspace') {
      prevent();
      const cutSel = deleteSelection(current);
      if (cutSel) return { handled: true, ...cutSel };
      const cutFrom = prevWordBoundary(text, cursor);
      return {
        handled: true,
        text: text.slice(0, cutFrom) + text.slice(cursor),
        cursor: cutFrom,
        anchor: null
      };
    }
    return { handled: false, text, cursor, anchor };
  }

  if (event && event.altKey) return { handled: false, text, cursor, anchor };

  if (key === 'ArrowLeft') {
    prevent();
    const sel = selectionRange(current);
    if (!shift && sel) return { handled: true, text, cursor: sel.start, anchor: null };
    const nextPos = Math.max(0, cursor - 1);
    return {
      handled: true,
      text,
      cursor: nextPos,
      anchor: shift ? (anchor !== null ? anchor : cursor) : null
    };
  }
  if (key === 'ArrowRight') {
    prevent();
    const sel = selectionRange(current);
    if (!shift && sel) return { handled: true, text, cursor: sel.end, anchor: null };
    const nextPos = Math.min(len, cursor + 1);
    return {
      handled: true,
      text,
      cursor: nextPos,
      anchor: shift ? (anchor !== null ? anchor : cursor) : null
    };
  }
  if (key === 'Home') {
    prevent();
    return {
      handled: true,
      text,
      cursor: 0,
      anchor: shift ? (anchor !== null ? anchor : cursor) : null
    };
  }
  if (key === 'End') {
    prevent();
    return {
      handled: true,
      text,
      cursor: len,
      anchor: shift ? (anchor !== null ? anchor : cursor) : null
    };
  }
  if (key === 'Backspace') {
    prevent();
    const cutSel = deleteSelection(current);
    if (cutSel) return { handled: true, ...cutSel };
    if (cursor <= 0) return { handled: true, text, cursor: 0, anchor: null };
    return {
      handled: true,
      text: text.slice(0, cursor - 1) + text.slice(cursor),
      cursor: cursor - 1,
      anchor: null
    };
  }
  if (key === 'Delete') {
    prevent();
    const cutSel = deleteSelection(current);
    if (cutSel) return { handled: true, ...cutSel };
    if (cursor >= len) return { handled: true, text, cursor, anchor: null };
    return {
      handled: true,
      text: text.slice(0, cursor) + text.slice(cursor + 1),
      cursor,
      anchor: null
    };
  }
  if (typeof key === 'string' && key.length === 1 && key >= ' ') {
    const next = insertText(current, key, maxLength);
    return { handled: true, ...next };
  }
  return { handled: false, text, cursor, anchor };
}
