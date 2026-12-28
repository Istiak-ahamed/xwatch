/** W13A-3: the growth check must FAIL on a quadratic stand-in and PASS on a linear one (proof it was not loosened). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { growth } from "./helpers/linear.ts";

let sink = 0;
const linear = (n: number) => () => { let s = 0; for (let i = 0; i < n; i++) s += i % 7; sink += s; };
const data = (n: number) => { const a = new Float64Array(n); let x = 12345; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) % 2147483648; a[i] = x; } return a; };
// all-pairs count: n*n data-dependent comparisons (cannot be folded away)
const quadratic = (n: number) => { const a = data(n); return () => { let c = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (a[j]! < a[i]!) c++; sink += c; }; };

test("W13A-3 selftest: a quadratic stand-in FAILS the growth check at 2x and 4x, a linear one passes", () => {
  quadratic(500)(); linear(1_000_000)(); // warm-up: JIT tiering must not skew the base
  for (const g of [2, 4]) {
    const q = growth(quadratic(2_500), quadratic(2_500 * g), g, 3);
    assert.ok(!q.ok, `quadratic must fail: ${q.msg}`);
    const l = growth(linear(8_000_000), linear(8_000_000 * g), g, 3);
    assert.ok(l.ok, `linear must pass: ${l.msg}`);
  }
  assert.ok(sink >= 0);
});
