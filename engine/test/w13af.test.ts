/**
 * W13A-F (REVIEW-XW-PR51): the fix round for the case-only PHP names of PR #51. Each block failed on f0a3221.
 * A3 (HIGH): the case-only pool walk spent the shared work budget, so a later exact zero-argument helper went quiet
 * where main reports. A2 / A5 / A4 (MEDIUM): case variants by kind, in the same file, in a method name, and with a
 * constant argument when the found declaration reads the request itself, are listed (never quiet).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const HIT = { kinds: ["cmd_injection"], skipped: [] };
const QUIET = { kinds: [], skipped: [] };
const LISTED = { kinds: [], skipped: ["calls_unread"] };
const comp: F = { path: "composer.json", text: JSON.stringify({ require: { "laravel/framework": "^11.0" }, autoload: { "psr-4": { "App\\": "app/" } } }) };
const route = (pre: string, call: string, body = ""): F => ({ path: "routes/web.php", text: `<?php\nuse Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${pre}\nRoute::get('/x', function (Request $request) {\n    $h = $request->input('h');\n    return ${call};\n});\n${body}\n` });
const php = (path: string, ns: string, body: string): F => ({ path, text: `<?php\n${ns ? `namespace ${ns};\n` : ""}${body}\n` });
const RQH = "require_once __DIR__ . '/../lib/h.php';";

/** the review's A3 repro: `n` required files of `size` bytes, then a zero-argument helper that reads $_GET itself */
export const bigPool = (n: number, size: number): F[] => {
  const out: F[] = [comp];
  for (let i = 0; i < n; i++) out.push({ path: `lib/big${i}.php`, text: `<?php\nfunction big_${i}() { return 1; }\n` + `$v${i} = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';\n`.repeat(Math.ceil(size / 80)) });
  out.push(php("lib/h.php", "", "function run_ping() { system('ping ' . $_GET['h']); }"));
  const reqs = Array.from({ length: n }, (_, i) => `require_once __DIR__ . '/../lib/big${i}.php';`).join("\n");
  out.push({ path: "routes/web.php", text: `<?php\nuse Illuminate\\Support\\Facades\\Route;\n${reqs}\n${RQH}\nRoute::get('/x', function () {\n    \\Foo\\Bar::x(); Carbon::now(); new DateTime();\n    return run_ping();\n});\n` });
  return out;
};

test("W13A-F A3 (HIGH): ~12 MB of required PHP no longer starves a later exact zero-arg helper (main HIT, f0a3221 QUIET)", () => {
  assert.deepEqual(at(mapFiles(bigPool(20, 600_000))), HIT);
});
