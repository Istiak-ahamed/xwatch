/**
 * W13A-F3 (AUTO-SEC-W13A A12-A14): the PHP case-only exception is strict. A case-only call stays quiet only when the walk
 * saw the whole required / included pool (A12), and the file that declares the variant is fully read, reads no request
 * and reaches no other project code (A14). Each "listed" assertion below failed (was quiet) on 15b5e74.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const QUIET = { kinds: [], skipped: [] };
const LISTED = { kinds: [], skipped: ["calls_unread"] };
const comp: F = { path: "composer.json", text: JSON.stringify({ require: { "laravel/framework": "^11.0" }, autoload: { "psr-4": { "App\\": "app/" } } }) };
const route = (pre: string, call: string): F => ({ path: "routes/web.php", text: `<?php\nuse Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${pre}\nRoute::get('/x', function (Request $request) {\n    $h = $request->input('h');\n    return ${call};\n});\n` });
const php = (path: string, body: string): F => ({ path, text: `<?php\n${body}\n` });
const RQH = "require_once __DIR__ . '/../lib/h.php';";
const map = (files: F[], skipped?: { path: string; reason: string }[]) => at(skipped ? mapFiles(files, skipped as never) : mapFiles(files));

const SKIP = [{ path: "lib/big.php", reason: "file_too_large" }];
for (const call of ["RUN_PING()", "RUN_PING('x')"]) {
  test(`W13A-F3 A12: ${call} with a required file that is skipped (too large), direct or nested, is listed`, () => {
    assert.deepEqual(map([comp, route("require_once __DIR__ . '/../lib/big.php';", call)], SKIP), LISTED);
    assert.deepEqual(map([comp, route(RQH, call), php("lib/h.php", "require_once __DIR__ . '/big.php';\nfunction helper() { return 1; }")], SKIP), LISTED);
  });
  test(`W13A-F3 A12: ${call} with a required file that does not exist, direct or nested, is listed`, () => {
    assert.deepEqual(map([comp, route("require_once __DIR__ . '/../lib/missing.php';", call)]), LISTED);
    assert.deepEqual(map([comp, route(RQH, call), php("lib/h.php", "require_once __DIR__ . '/missing.php';\nfunction helper() { return 1; }")]), LISTED);
  });
}

test("W13A-F3 A12: a required file over 1 MiB (not fully read) cannot prove a zero-arg RUN_PING() harmless: listed", () => {
  const big = php("lib/big.php", "function z() { return 1; }\n" + `$v = '${"a".repeat(73)}';\n`.repeat(15000));
  assert.deepEqual(map([comp, route(RQH, "RUN_PING()"), php("lib/h.php", "require_once __DIR__ . '/big.php';\nfunction helper() { return 1; }"), big]), LISTED);
});

test("W13A-F3 A12: a complete pool with no variant anywhere is unchanged (exact twin followed, built-in quiet)", () => {
  assert.deepEqual(map([comp, route(RQH, "STRLEN('a')"), php("lib/h.php", "function helper() { return 1; }")]), QUIET);
  assert.deepEqual(map([comp, route(RQH, "run_ping('x')"), php("lib/h.php", "function run_ping($h) { return strlen($h); }")]), QUIET);
});

const R2 = php("lib/r.php", `function helper2($a) { system("ping " . $_GET['h']); }`);
test("W13A-F3 A14: a constant-arg case variant whose file reads no request but calls a project function that reads $_GET is listed", () => {
  // through its own require
  assert.deepEqual(map([comp, route(RQH, "RUN_PING('x')"), php("lib/h.php", "require_once __DIR__ . '/r.php';\nfunction run_ping($a) { return helper2($a); }"), R2]), LISTED);
  // through a function the route's other require declares (h.php has no require of its own)
  assert.deepEqual(map([comp, route(`${RQH}\nrequire_once __DIR__ . '/../lib/r.php';`, "RUN_PING('x')"), php("lib/h.php", "function run_ping($a) { return helper2($a); }"), R2]), LISTED);
});

test("W13A-F3 A14: a variant file that reaches other project code (method, new, base class, trait, dynamic call, callback) is listed", () => {
  const v = (body: string, call = "RUN_PING('x')", pre = RQH) => map([comp, route(pre, call), php("lib/h.php", body), R2]);
  assert.deepEqual(v("function run_ping($a) { return \\App\\Q::go($a); }"), LISTED);
  assert.deepEqual(v("function run_ping($a) { return (new Q())->go($a); }"), LISTED);
  assert.deepEqual(v("function run_ping($a) { return $a->go(); }"), LISTED);
  assert.deepEqual(v("function run_ping($a) { $f = 'helper2'; return $f($a); }"), LISTED);
  assert.deepEqual(v("function run_ping($a) { return call_user_func('helper2', $a); }"), LISTED);
  assert.deepEqual(v("function run_ping($a) { return array_map('helper2', [$a]); }"), LISTED);
  const REQ = "require_once __DIR__ . '/../lib/h.php';";
  assert.deepEqual(v("class Pinger extends Base {\n  public function __construct($h) { $this->h = strlen($h); }\n}", "(new pinger('x'))", REQ), LISTED);
  assert.deepEqual(v("class Pinger {\n  use Pings;\n  public function __construct($h) { $this->h = strlen($h); }\n}", "(new pinger('x'))", REQ), LISTED);
});

test("W13A-F3 A14: quiet twins stay quiet (built-ins only, same-file helpers and methods, library base class)", () => {
  const v = (body: string, call = "RUN_PING('x')") => map([comp, route(RQH, call), php("lib/h.php", body)]);
  assert.deepEqual(v(`function run_ping($h) { system("ping " . $h); }`), QUIET);
  assert.deepEqual(v("function run_ping($a) { return inner($a); }\nfunction inner($a) { return strlen(trim($a)); }"), QUIET);
  assert.deepEqual(v("class Pinger {\n  public function __construct($h) { $this->h = $this->norm($h); }\n  private function norm($h) { return strtolower($h); }\n}", "(new pinger('x'))"), QUIET);
  assert.deepEqual(v("class Pinger extends \\Exception {\n  public function __construct($h) { parent::__construct(strlen($h)); }\n}", "(new pinger('x'))"), QUIET);
});
