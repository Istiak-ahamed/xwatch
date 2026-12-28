/**
 * CARD WAVE12 W12C-2 (28 Dec 2026): fix round for XWatch PR #47 (REVIEW-XW-PR47.md, AUTO-SEC-W12C 3-5). Principle (Rules.md 1):
 * never silent, and never quieter than origin/main.
 * 1. A PHP base class whose link has more than one target: every target's constructor is followed (was: none, quiet).
 * 2. An autoload `files` entry / required file with only a METHOD of the name is no exact match for a function (was quiet).
 * 3. One anchored Composer vendor rule in the reader (files.ts) and the linker (xfile.ts): own PHP code in a folder named
 *    vendor elsewhere (`app/vendor/helpers.php`) is read, end to end through readRepoFiles (was never read, quiet).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";
import { readRepoFiles } from "../src/mapper/files.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const HIT = { kinds: ["cmd_injection"], skipped: [] };
const QUIET = { kinds: [], skipped: [] };
const LISTED = { kinds: [], skipped: ["calls_unread"] };
const notQuiet = (r: MapResult) => assert.notDeepEqual(at(r), QUIET);

const PSR4 = { "psr-4": { "App\\": "app/" } };
const comp = (autoload: unknown = PSR4): F => ({ path: "composer.json", text: JSON.stringify({ require: { "laravel/framework": "^11.0" }, autoload }) });
const route = (pre: string, call: string, ns = ""): F => ({ path: "routes/web.php", text: `<?php\n${ns}use Illuminate\\Support\\Facades\\Route;\nuse Illuminate\\Http\\Request;\n${pre}\nRoute::get('/x', function (Request $request) {\n    $h = $request->query('h');\n    return ${call};\n});\n` });
const php = (path: string, ns: string, body: string): F => ({ path, text: `<?php\n${ns ? `namespace ${ns};\n` : ""}${body}\n` });

/* ---------------- item 1: a base class with more than one link target ---------------- */
const BASE_BAD0 = `class Base { public function __construct() { system("ping " . $_GET['h']); } }`;
const BASE_BAD = `class Base { public function __construct($h) { system("ping " . $h); } }`;
const BASE_SAFE_CALL0 = `class Base { public function __construct() { $this->x = strlen('a'); } }`;
test("W12C-2 item 1: a base class resolving to several targets follows every target's constructor (REVIEW-XW-PR47 HIGH; head was quiet, main HIT)", async (t) => {
  const childNsApp = (call: string, files: string[]) => [comp({ ...PSR4, files }), route("require_once __DIR__ . '/../lib/Base.php';\nclass Child extends Base {}", call, "namespace App;\n")];
  await t.test("I4a: require'd BAD base (zero-arg) + a files entry declaring Other\\Base: HIT", () =>
    assert.deepEqual(at(mapFiles([...childNsApp("(new Child())", ["app/f.php"]), php("lib/Base.php", "App", BASE_BAD0), php("app/f.php", "Other", "class Base {}")])), HIT));
  await t.test("I4b: same with $h: HIT or listed, never quiet", () =>
    notQuiet(mapFiles([...childNsApp("(new Child($h))", ["app/f.php"]), php("lib/Base.php", "App", BASE_BAD), php("app/f.php", "Other", "class Base {}")])));
  await t.test("I4d: use App\\Base (PSR-4 BAD) + a files entry declaring Q\\Base whose constructor makes a harmless call: HIT", () =>
    assert.deepEqual(at(mapFiles([comp({ ...PSR4, files: ["lib/f.php"] }), route("use App\\Base;\nclass Child extends Base {}", "(new Child())"), php("app/Base.php", "App", BASE_BAD0), php("lib/f.php", "Q", BASE_SAFE_CALL0)])), HIT));
  await t.test("order flip: the harmless constructor's target comes first in link order, the BAD one second: HIT", () =>
    assert.deepEqual(at(mapFiles([comp({ ...PSR4, files: ["lib/f.php"] }), route("use App\\Base;\nclass Child extends Base {}", "(new Child())"), php("app/Base.php", "App", BASE_SAFE_CALL0), php("lib/f.php", "Q", BASE_BAD0)])), HIT));
  await t.test("I4c: PSR-4 BAD base + a require'd harmless base of the same name (zero-arg): not quiet (quiet on main too)", () =>
    notQuiet(mapFiles([comp(), route("require_once __DIR__ . '/../lib/Base.php';\nclass Child extends Base {}", "(new Child())", "namespace App;\n"), php("app/Base.php", "App", BASE_BAD0), php("lib/Base.php", "App", BASE_SAFE_CALL0)])));
  await t.test("quiet twin: both targets harmless", () =>
    assert.deepEqual(at(mapFiles([...childNsApp("(new Child())", ["app/f.php"]), php("lib/Base.php", "App", BASE_SAFE_CALL0), php("app/f.php", "Other", "class Base {}")])), QUIET));
});

/* ---------------- item 2: a method of the name is no exact top-level function match ---------------- */
const UTIL = `class Util { public static function run_ping($h) { return strlen($h); } }`;
test("W12C-2 item 2: a class / trait / interface method of the name never stands for the function (AUTO-SEC-W12C 3; was quiet)", async (t) => {
  const files = (call: string, pre: string, body: string) => mapFiles([comp({ ...PSR4, files: ["app/h.php"] }), route(pre, call), php("app/h.php", "App", body)]);
  await t.test("I3a: use function App\\run_ping + files entry with only a static METHOD run_ping: listed", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", UTIL)), LISTED));
  await t.test("I3b: \\App\\run_ping($h) + same: listed", () => assert.deepEqual(at(files("\\App\\run_ping($h)", "", UTIL)), LISTED));
  await t.test("I3c: a trait method: listed", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `trait T { function run_ping($h) { return 1; } }`)), LISTED));
  await t.test("an interface method: not quiet", () => notQuiet(files("run_ping($h)", "use function App\\run_ping;", `interface I { public function run_ping($h); }`)));
  await t.test("an enum method: listed", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `enum E { case A; public function run_ping($h) { return 1; } }`)), LISTED));
  await t.test("control: the files entry declares the BAD function: HIT", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `function run_ping($h) { system("ping " . $h); }`)), HIT));
  await t.test("a harmless function inside if (!function_exists(..)) { } is a real function: quiet (exact)", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `if (!function_exists('App\\\\run_ping')) {\n  function run_ping($h) { return strlen($h); }\n}`)), QUIET));
  await t.test("a harmless top-level function: quiet (exact, as before)", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `function run_ping($h) { return strlen($h); }`)), QUIET));
  await t.test("a method AND a BAD function after the class: HIT", () => assert.deepEqual(at(files("run_ping($h)", "use function App\\run_ping;", `${UTIL}\nfunction run_ping($h) { system("ping " . $h); }`)), HIT));
  await t.test("quiet twin: constant argument", () => assert.deepEqual(at(files("run_ping('x')", "use function App\\run_ping;", UTIL)), QUIET));
  // a REQUIRED file (the pool) with only a method of the name: it no longer clears the unplaceable candidate either
  await t.test("pool: a require'd file in ns App with only a METHOD run_ping: listed", () =>
    assert.deepEqual(at(mapFiles([comp(), route("use function App\\run_ping;\nrequire_once __DIR__ . '/../lib/h.php';", "run_ping($h)"), php("lib/h.php", "App", UTIL)])), LISTED));
  await t.test("pool control: a require'd file in ns App with the harmless function: quiet", () =>
    assert.deepEqual(at(mapFiles([comp(), route("use function App\\run_ping;\nrequire_once __DIR__ . '/../lib/h.php';", "run_ping($h)"), php("lib/h.php", "App", `function run_ping($h) { return strlen($h); }`)])), QUIET));
});
