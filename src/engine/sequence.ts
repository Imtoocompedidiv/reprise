/**
 * Heaviest increasing subsequence of `values[1..]`, ignoring zeros. Returns a mark per item.
 * What is outside it has moved: this is the cheapest way to explain a new order by moves.
 * O(n log n), with a Fenwick tree of maxima.
 */
export function longestIncreasing(values: Int32Array, weights?: Float64Array): Uint8Array {
  const n = values.length - 1;
  const marks = new Uint8Array(n + 1);
  let top = 0, increasing = true, last = 0;
  for (let i = 1; i <= n; i++) {
    if (!values[i]) continue;
    if (values[i] < last) increasing = false;
    last = values[i];
    top = Math.max(top, last);
  }
  if (increasing) {
    for (let i = 1; i <= n; i++) marks[i] = values[i] ? 1 : 0;
    return marks;
  }
  const best = new Float64Array(top + 1), by = new Int32Array(top + 1);
  const previous = new Int32Array(n + 1);
  let end = 0, endWeight = 0;
  for (let i = 1; i <= n; i++) {
    const v = values[i];
    if (!v) continue;
    let weight = 0, before = 0;
    for (let k = v - 1; k > 0; k &= k - 1)
      if (best[k] > weight) {
        weight = best[k];
        before = by[k];
      }
    weight += weights ? weights[i] : 1;
    previous[i] = before;
    for (let k = v; k <= top; k += k & -k)
      if (weight > best[k]) {
        best[k] = weight;
        by[k] = i;
      }
    if (weight > endWeight) {
      endWeight = weight;
      end = i;
    }
  }
  for (let i = end; i; i = previous[i]) marks[i] = 1;
  return marks;
}
