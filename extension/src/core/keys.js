// Fractional position keys. Siblings sort by (key, id) with plain string
// comparison, so one bookmark can move without renumbering its neighbours.

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const WIDTH = 4;
const LIMIT = 62 ** WIDTH;
export const TOO_LONG = 100;

const toNumber = (key) =>
  [...key.slice(0, WIDTH).padEnd(WIDTH, "0")].reduce((n, c) => n * 62 + DIGITS.indexOf(c), 0);

export function counter(n) {
  let out = "";
  for (let i = 0; i < WIDTH; i++) {
    out = DIGITS[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out + "V";
}

function middle(a, b) {
  if (b !== null) {
    let n = 0;
    while (n < b.length && (a[n] || "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + middle(a.slice(n), b.slice(n));
  }
  const lo = a ? DIGITS.indexOf(a[0]) : 0;
  const hi = b !== null ? DIGITS.indexOf(b[0]) : 62;
  if (hi - lo > 1) return DIGITS[(lo + hi) >> 1];
  if (b !== null && b.length > 1) return b[0];
  return DIGITS[lo] + middle(a.slice(1), null);
}

/** A key strictly between a and b. "" and null mean the start and the end. */
export function between(a, b) {
  if (a === "" && b === null) return counter(LIMIT / 2);
  if (b === null) {
    const n = toNumber(a) + 1;
    return n < LIMIT ? counter(n) : middle(a, null);
  }
  if (a === "") {
    const n = toNumber(b);
    return n > 0 ? counter(n - 1) : middle("", b);
  }
  return middle(a, b);
}

/** n ascending keys between a and b. */
export function manyBetween(a, b, n) {
  if (n === 0) return [];
  if (b === null || a === "") {
    const out = [];
    if (b === null) for (let i = 0, k = a; i < n; i++) out.push((k = between(k, null)));
    else for (let i = 0, k = b; i < n; i++) out.unshift((k = between("", k)));
    return out;
  }
  const mid = Math.floor(n / 2);
  const key = between(a, b);
  return [...manyBetween(a, key, mid), key, ...manyBetween(key, b, n - mid - 1)];
}

/** Indexes of a longest strictly increasing subsequence. */
export function longestIncreasing(list, less) {
  const tails = [], prev = new Array(list.length).fill(-1);
  for (let i = 0; i < list.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (less(list[tails[m]], list[i])) lo = m + 1;
      else hi = m;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
  return out;
}

/**
 * Position keys for one folder's children in their current order.
 * entries: [{id, key}] where key is null for items that need one.
 * Returns {keys: Map id -> key, fresh: Set of ids whose key is new}.
 */
export function assignKeys(entries) {
  const kept = entries.filter((e) => e.key);
  const less = (x, y) => x.key < y.key;
  const stable = longestIncreasing(kept, less);
  const fixed = new Set([...stable].map((i) => kept[i].id));
  // Equal keys with ordered ids are already in agreed order: keep them too.
  for (let i = 1; i < kept.length; i++) {
    const p = kept[i - 1], e = kept[i];
    if (fixed.has(p.id) !== fixed.has(e.id) && p.key === e.key && p.id < e.id) { fixed.add(p.id); fixed.add(e.id); }
  }
  const keys = new Map(), fresh = new Set();
  let left = "", i = 0;
  while (i < entries.length) {
    if (fixed.has(entries[i].id)) {
      keys.set(entries[i].id, entries[i].key);
      left = entries[i++].key;
      continue;
    }
    let j = i;
    while (j < entries.length && (!fixed.has(entries[j].id) || entries[j].key <= left)) j++;
    const made = manyBetween(left, j < entries.length ? entries[j].key : null, j - i);
    for (let k = i; k < j; k++) {
      keys.set(entries[k].id, made[k - i]);
      fresh.add(entries[k].id);
    }
    left = made[made.length - 1];
    i = j;
  }
  if ([...fresh].some((id) => keys.get(id).length > TOO_LONG)) {
    const made = manyBetween("", null, entries.length);
    entries.forEach((e, n) => { keys.set(e.id, made[n]); fresh.add(e.id); });
  }
  return { keys, fresh };
}
