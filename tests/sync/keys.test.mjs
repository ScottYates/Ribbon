import assert from "node:assert/strict";
import { test } from "node:test";
import { assignKeys, between, manyBetween } from "../../extension/src/core/keys.js";
import { rng } from "./random.mjs";

test("a key can always be made between two others", () => {
  const r = rng(1);
  const list = [between("", null)];
  for (let i = 0; i < 5000; i++) {
    const at = r.int(list.length + 1);
    const a = list[at - 1] ?? "", b = list[at] ?? null;
    const k = between(a, b);
    assert.ok(a < k && (b === null || k < b), `${a} < ${k} < ${b}`);
    assert.match(k, /^[0-9A-Za-z]*[1-9A-Za-z]$/);
    list.splice(at, 0, k);
  }
});

test("adding one at a time to either end keeps keys short", () => {
  for (const end of [true, false]) {
    let k = between("", null);
    for (let i = 0; i < 20000; i++) k = end ? between(k, null) : between("", k);
    assert.ok(k.length <= 5, k);
  }
});

test("bulk keys ascend and stay inside their gap", () => {
  for (const [a, b] of [["", null], ["", "0000V"], ["V000V", null], ["V000V", "V001V"], ["zzzzV", null], ["A", "A1"]]) {
    const ks = manyBetween(a, b, 500);
    assert.equal(ks.length, 500);
    [a, ...ks].reduce((p, k) => { assert.ok(p < k); return k; });
    if (b) assert.ok(ks.at(-1) < b);
  }
});

test("moving one item gives only that item a new key", () => {
  const ks = manyBetween("", null, 50);
  const list = ks.map((key, i) => ({ id: `i${String(i).padStart(2, "0")}`, key }));
  const [x] = list.splice(3, 1);
  list.push(x);
  assert.deepEqual([...assignKeys(list).fresh], ["i03"]);
});

test("any order with duplicate and missing keys comes out sorted", () => {
  const r = rng(7);
  for (let t = 0; t < 2000; t++) {
    const list = Array.from({ length: r.int(12) }, (_, i) => ({ id: `n${r.int(1e6)}-${i}`, key: r.chance(0.2) ? null : r.pick(["A", "B", "B1", "C", "V000V", "V001V"]) }));
    const { keys, fresh } = assignKeys(list);
    for (let i = 1; i < list.length; i++) {
      const p = list[i - 1], e = list[i], a = keys.get(p.id), b = keys.get(e.id);
      assert.ok(a < b || (a === b && p.id < e.id), JSON.stringify([list, [...keys]]));
    }
    for (const e of list) if (!fresh.has(e.id)) assert.equal(keys.get(e.id), e.key);
  }
});

test("an over-long gap is renumbered instead of growing forever", () => {
  let list = [{ id: "a", key: "A" }, { id: "z", key: "B" }];
  for (let i = 0; i < 2000; i++) {
    list.splice(1, 0, { id: `m${i}`, key: null });
    const { keys } = assignKeys(list);
    list = list.map((e) => ({ id: e.id, key: keys.get(e.id) }));
  }
  assert.ok(Math.max(...list.map((e) => e.key.length)) <= 100);
});
