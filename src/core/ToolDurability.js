// Alet/silah dayanıklılık uyarı yardımcıları: envanter güncellendikçe her
// dayanıklı eşyanın durumu ('ok' | 'low' | 'broken') hesaplanır ve yalnızca
// durum kötüleşince (ör. ok → low veya low → broken) oyuncuya bir kez bildirim
// gösterilir. Tamir edilince durum yeniden ok'a döner ve uyarı tekrar kurulur.
const LOW_THRESHOLD = 0.2;

function ratioOf(def, slot) {
  const dur = def && def.durability;
  const max = dur ? Number(dur.max) : 0;
  if (!(max > 0)) return null;
  const raw = slot && slot.durability !== undefined ? Number(slot.durability) : max;
  if (!Number.isFinite(raw)) return max > 0 ? 1 : null;
  return Math.max(0, Math.min(1, raw / max));
}

// Bir envanter slotunun dayanıklılık uyarı durumu; dayanıklılığı olmayan
// eşyada null döner.
export function durabilityWarnState(def, slot) {
  const ratio = ratioOf(def, slot);
  if (ratio === null) return null;
  if (ratio <= 0) return 'broken';
  if (ratio <= LOW_THRESHOLD) return 'low';
  return 'ok';
}

// Önceki durumdan yeni duruma geçişte hangi uyarı gösterilmeli?
// 'low' | 'broken' | null. Yalnızca kötüleşme bildirim üretir.
export function durabilityWarningFor(previous, next) {
  if (!next || next === 'ok') return null;
  if (next === 'broken') {
    return previous === 'broken' ? null : 'broken';
  }
  if (next === 'low') {
    return previous === 'low' || previous === 'broken' ? null : 'low';
  }
  return null;
}

// Envanter slotlarından { itemId, state } listesi + geçiş uyarıları üretir.
// stateMap: itemId → son durum (çağıran tarafından korunur ve güncellenir).
export function collectDurabilityWarnings(slots, stateMap, getDef) {
  const warnings = [];
  const seen = new Set();
  for (const slot of slots || []) {
    if (!slot || !slot.itemId) continue;
    const def = typeof getDef === 'function' ? getDef(slot.itemId) : null;
    const state = durabilityWarnState(def, slot);
    if (!state) continue;
    seen.add(slot.itemId);
    const previous = stateMap && stateMap.has(slot.itemId) ? stateMap.get(slot.itemId) : null;
    const warning = durabilityWarningFor(previous, state);
    if (stateMap) stateMap.set(slot.itemId, state);
    if (warning) warnings.push({ itemId: slot.itemId, name: (def && def.name) || slot.itemId, state: warning });
  }
  // Envanterden tamamen çıkan eşyaların kaydını temizle (yeniden alınınca uyarı çalışsın).
  if (stateMap) {
    for (const itemId of Array.from(stateMap.keys())) {
      if (!seen.has(itemId)) stateMap.delete(itemId);
    }
  }
  return warnings;
}

export const DURABILITY_LOW_THRESHOLD = LOW_THRESHOLD;
