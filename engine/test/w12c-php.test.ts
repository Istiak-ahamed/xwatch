/**
 * CARD WAVE12 W12C (28 Dec 2026): XWATCH-0.2.10-LIST items 54, 55, 52, 51 (PHP reader). Principle (Rules.md 1): never
 * silent, and never quieter than origin/main: every case below is HIT or LISTED on the head, and a zero-argument helper
 * that reads $_GET itself (followed on main through a require) stays HIT.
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

const PSR4 = { "psr-4": { "App\\": "app/" } };
const comp = (autoload: unknown = PSR4): F => ({ path: "composer.json", text: JSON.stringify({ require: { "laravel/framework": "^11.0" }, autoload }) });
const route = (uses: string, call: string, ns = ""): F => ({ path: "routes/web.php", text: `<?php\n${ns}use Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${uses}\nRoute::get('/x', function (Request $request) {\n    $h = $request->query('h');\n    return ${call};\n});\n` });
const php = (path: string, ns: string, body: string): F => ({ path, text: `<?php\n${ns ? `namespace ${ns};\n` : ""}${body}\n` });
const BAD = `class Pinger {\n  public function __construct($h) { system("ping " . $h); }\n  public static function run($h) { system("ping " . $h); }\n}`;
const SAFE = `class Pinger {\n  public function __construct($h) { $this->h = strlen($h); }\n  public static function run($h) { return strlen($h); }\n}`;
/** G / GF: zero-argument helpers that read the request themselves */
const G = `class Pinger {\n  public static function run() { system("ping " . $_GET['h']); }\n  public static function go() { return 1; }\n  public function __construct() { system("ping " . $_GET['h']); }\n}`;
const G_SAFE = `class Pinger {\n  public static function run() { return strlen($_GET['h']); }\n  public static function go() { return 1; }\n  public function __construct() { $this->h = strlen($_GET['h']); }\n}`;

/* ---------------- item 54: an XLink result carries the targets it follows AND an unresolved marker ---------------- */
test("W12C-54: a require'd file declaring the short name in another namespace is followed, and the unplaceable FQCN is listed (was quiet)", async (t) => {
  // `use App\Pinger;` with no app/Pinger.php: the autoload map cannot place App\Pinger; lib/Pinger.php declares Other\Pinger
  const fx = (body: string, call = "(new Pinger($h))", ns = "Other") => [comp(), route("use App\\Pinger;\nrequire_once __DIR__ . '/../lib/Pinger.php';", call), php("lib/Pinger.php", ns, body)];
  await t.test("SAFE Other\\Pinger: listed (main: quiet)", () => assert.deepEqual(at(mapFiles(fx(SAFE))), LISTED));
  await t.test("static SAFE Other\\Pinger::run($h): listed (main: quiet)", () => assert.deepEqual(at(mapFiles(fx(SAFE, "Pinger::run($h)"))), LISTED));
  await t.test("BAD Other\\Pinger: followed and listed", () => assert.deepEqual(at(mapFiles(fx(BAD))), { kinds: ["cmd_injection"], skipped: ["calls_unread"] }));
  await t.test("zero-arg G in Other: still followed (as on main)", () => assert.deepEqual(at(mapFiles(fx(G, "Pinger::run()"))), HIT));
  // exact FQCN match in the required file clears the candidate (AUTO-SEC 11): nothing extra
  await t.test("SAFE App\\Pinger required: quiet (as on main)", () => assert.deepEqual(at(mapFiles(fx(SAFE, "(new Pinger($h))", "App"))), QUIET));
  await t.test("quiet twin: constant argument", () => assert.deepEqual(at(mapFiles(fx(SAFE, "(new Pinger('x'))"))), QUIET));
});
test("W12C-54: a required file that holds the name is followed even when another required file cannot be read", async (t) => {
  const fx = (call: string, body = G) => [route("require_once __DIR__ . '/../lib/gone.php';\nrequire_once __DIR__ . '/../lib/Pinger.php';", call), php("lib/Pinger.php", "", body)];
  const gone = [{ path: "lib/gone.php", reason: "file_too_large" as const }];
  await t.test("zero-arg G: followed (as on main)", () => assert.deepEqual(at(mapFiles(fx("Pinger::run()"), gone)), HIT));
  await t.test("SAFE with input: listed (main: quiet, the unreadable include was dropped)", () => assert.deepEqual(at(mapFiles(fx("Pinger::run($h)", SAFE), gone)), LISTED));
  await t.test("BAD with input: followed and listed", () => assert.deepEqual(at(mapFiles(fx("Pinger::run($h)", BAD), gone)), { kinds: ["cmd_injection"], skipped: ["calls_unread"] }));
  await t.test("quiet twin: G_SAFE", () => assert.deepEqual(at(mapFiles(fx("Pinger::run()", G_SAFE), gone)), QUIET));
});
