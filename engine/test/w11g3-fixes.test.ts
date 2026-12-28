/**
 * CARD WAVE11 W11G-3 (28 Dec 2026), second round: XWATCH-0.2.10-LIST items 51 and 8, and the automatic security review of
 * the item-50 push (AUTO-SEC-W11G-WIP items 7-10). Each case failed before its fix (silent or over budget), with quiet
 * twins. Names stay exact-case everywhere (list item 52 / item 16 stay parked).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";
import { makeLinker } from "../src/mapper/xfile.ts";
import type { HelperFile } from "../src/mapper/sinks.ts";
import { preparePhp } from "../src/mapper/lang/php/source.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const HIT = { kinds: ["cmd_injection"], skipped: [] };
const QUIET = { kinds: [], skipped: [] };
const LISTED = { kinds: [], skipped: ["calls_unread"] };

const PSR4 = { "psr-4": { "App\\": "app/" } };
const comp = (autoload: unknown = PSR4, path = "composer.json"): F => ({ path, text: JSON.stringify({ require: { "laravel/framework": "^11.0" }, autoload }) });
const route = (uses: string, call: string, ns = "", path = "routes/web.php"): F => ({ path, text: `<?php\n${ns}use Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${uses}\nRoute::get('/x', function (Request $request) {\n    $h = $request->query('h');\n    return ${call};\n});\n` });
const php = (path: string, ns: string, body: string): F => ({ path, text: `<?php\n${ns ? `namespace ${ns};\n` : ""}${body}\n` });
const BAD = `class Pinger {\n  public function __construct($h) { system("ping " . $h); }\n  public static function run($h) { system("ping " . $h); }\n}`;
const SAFE = `class Pinger {\n  public function __construct($h) { $this->h = strlen($h); }\n  public static function run($h) { return strlen($h); }\n}`;
const pinger = (body = BAD, path = "app/Pinger.php", ns = "App") => php(path, ns, body);

/* ---------------------------------------------------------------- item 51: PHP keywords in the route mapper ignore case */
const ctl = (kw: (s: string) => string, sink: string): F => ({ path: "app/Http/Controllers/PingController.php", text: `<?php\n${kw("namespace")} App\\Http\\Controllers;\n${kw("use")} Illuminate\\Http\\Request;\n${kw("class")} PingController ${kw("extends")} Controller {\n  public ${kw("function")} show(Request $request) {\n    $h = $request->query('h');\n    ${sink}\n    return 1;\n  }\n}\n` });
const ctlRoute: F = { path: "routes/web.php", text: `<?php\nuse Illuminate\\Support\\Facades\\Route;\nuse App\\Http\\Controllers\\PingController;\nRoute::get('/x', [PingController::class, 'show']);\n` };
test("W11G-3 (b) item 51: a controller written with upper-case keywords is read like the lower-case one (it was silent)", async (t) => {
  const up = (s: string) => s.toUpperCase(), mixed = (s: string) => s[0].toUpperCase() + s.slice(1);
  for (const [n, kw] of [["UPPER", up], ["Mixed", mixed]] as const) {
    await t.test(`${n}: sink`, () => assert.deepEqual(at(mapFiles([comp(), ctlRoute, ctl(kw, `system("ping " . $h);`)])), HIT));
    await t.test(`${n}: quiet twin`, () => assert.deepEqual(at(mapFiles([comp(), ctlRoute, ctl(kw, `$n = strlen($h);`)])), QUIET));
  }
  await t.test("lower-case baseline", () => assert.deepEqual(at(mapFiles([comp(), ctlRoute, ctl((s) => s, `system("ping " . $h);`)])), HIT));
});

