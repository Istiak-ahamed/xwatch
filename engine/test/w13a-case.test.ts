/**
 * W13A (XWATCH list 56, item 52): a PHP name in another case than the `use` or the required file's declaration was QUIET
 * for a zero-argument call (a helper that reads $_GET itself), and with no `use` even with input. It is now listed; names
 * are never folded to follow a target (REVIEW-XW-PR45-R2), and exact-case calls read as before.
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
const route = (uses: string, call: string): F => ({ path: "routes/web.php", text: `<?php\nuse Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${uses}\nRoute::get('/x', function (Request $request) {\n    $h = $request->input('h');\n    return ${call};\n});\n` });
const php = (path: string, ns: string, body: string): F => ({ path, text: `<?php\n${ns ? `namespace ${ns};\n` : ""}${body}\n` });
const G = `class Pinger {\n  public static function run() { system("ping " . $_GET['h']); }\n  public function __construct() { system("ping " . $_GET['h']); }\n}`;
const B = `class Pinger {\n  public static function run($h) { system("ping " . $h); }\n  public function __construct($h) { system("ping " . $h); }\n}`;
const FG = `function run_ping() { system("ping " . $_GET['h']); }`;
const REQ = "require_once __DIR__ . '/../lib/Pinger.php';";
const RQH = "require_once __DIR__ . '/../lib/h.php';";

test("W13A list 56: a zero-arg call whose name matches a `use` only in another case is listed (was quiet)", () => {
  assert.deepEqual(at(mapFiles([comp, route("use App\\Pinger;", "PINGER::run()"), php("app/Pinger.php", "App", G)])), LISTED);
  assert.deepEqual(at(mapFiles([comp, route("use App\\Pinger;", "(new pinger())"), php("app/Pinger.php", "App", G)])), LISTED);
  assert.deepEqual(at(mapFiles([comp, route(`use function App\\run_ping;\n${RQH}`, "RUN_PING()"), php("lib/h.php", "App", FG)])), LISTED);
  assert.deepEqual(at(mapFiles([comp, route("use function App\\Run_Ping;", "run_ping()")])), LISTED);
});

test("W13A list 56: a call whose class matches a required file's class only in another case is listed, with or without input (was quiet)", () => {
  for (const [call, cls] of [["(new pinger())", G], ["PINGER::Run()", G], ["(new pinger($h))", B], ["PINGER::Run($h)", B], ["pinger::run($h)", B]] as const)
    assert.deepEqual(at(mapFiles([comp, route(REQ, call), php("lib/Pinger.php", "", cls)])), LISTED, call);
});

test("W13A list 56: exact-case twins are still followed; a constant call to a class with no case clash stays quiet", () => {
  assert.deepEqual(at(mapFiles([comp, route(REQ, "Pinger::run()"), php("lib/Pinger.php", "", G)])), HIT);
  assert.deepEqual(at(mapFiles([comp, route(REQ, "(new Pinger($h))"), php("lib/Pinger.php", "", B)])), HIT);
  assert.deepEqual(at(mapFiles([comp, route(REQ, "Other::run('x')"), php("lib/Pinger.php", "", B)])), QUIET);
});
