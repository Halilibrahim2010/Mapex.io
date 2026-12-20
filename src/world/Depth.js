// Y-sort derinlik yardımcıları: dünya nesneleri ve varlıklar aynı kova
// ofsetini kullanır. Böylece kamera her kare kayarken yüzlerce nesnenin
// depth değerini yeniden yazmak gerekmez; ofset yalnızca 512px sınırında
// değişir ve görünür dünya hâlâ gece katmanının (5000) altında kalır.
export const SORT_DEPTH_BASE = 3000;
export const SORT_DEPTH_BUCKET = 512;

export function depthOffsetForScroll(scrollY) {
  const y = Number(scrollY) || 0;
  return Math.floor(y / SORT_DEPTH_BUCKET) * SORT_DEPTH_BUCKET;
}

export function sortedDepth(feetY, scrollY) {
  const y = Number(feetY) || 0;
  return SORT_DEPTH_BASE + Math.round(y) - depthOffsetForScroll(scrollY);
}
