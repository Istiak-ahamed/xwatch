/**
 * CARD WAVE11 W11G (28 Dec 2026): XWATCH list items 8, 14-18 (PHP + Python + general readers). Principle (Rules.md 1):
 * never silent. Each case failed on main (silent) unless marked "regression" (already listed on main), with a quiet twin.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";
import type { SkippedFile } from "../src/mapper/files.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const HIT = { kinds: ["cmd_injection"], skipped: [] };
const QUIET = { kinds: [], skipped: [] };
const LISTED = { kinds: [], skipped: ["calls_unread"] };
const skip = (...paths: string[]): SkippedFile[] => paths.map((path) => ({ path, reason: "file_too_large" }));
const req = (t = "flask\n"): F => ({ path: "requirements.txt", text: t });
const init: F = { path: "app/__init__.py", text: "" };

/* ---------------- item 17: a class in the handler's own file whose base cannot be read is listed ---------------- */
test("W11G-17: Python: a class defined in the handler file with an unknown / unreadable base is listed (it was silent)", () => {
  const view = (head: string, cls = `class Pinger(Base):\n    kind = "p"\n`, arg = "h"): F => ({ path: "app/views.py", text: `from flask import Flask, request\n${head}\napp = Flask(__name__)\n\n${cls}\n@app.get("/x")\ndef x():\n    h = request.args.get("h")\n    return str(Pinger(${arg}))\n` });
  assert.deepEqual(at(mapFiles([req(), init, view("from mystery.views import Base")])), LISTED, "undeclared module");
  assert.deepEqual(at(mapFiles([req(), init, view("from app.gone import Base")])), LISTED, "project module not found");
  assert.deepEqual(at(mapFiles([req(), init, view("from app.gone import Base")], skip("app/gone.py"))), LISTED, "project module skipped");
  // a same-file class whose own __init__ runs a command is followed like a helper
  assert.deepEqual(at(mapFiles([req(), init, view("import os", `class Pinger:\n    def __init__(self, h):\n        os.system("ping " + h)\n`)])), HIT, "own __init__");
  // quiet twins: a standard-library or declared base, a class that only stores values, and no input
  assert.deepEqual(at(mapFiles([req(), init, view("from collections import OrderedDict as Base")])), QUIET);
  assert.deepEqual(at(mapFiles([req("flask\nmystery\n"), init, view("from mystery.views import Base")])), QUIET);
  assert.deepEqual(at(mapFiles([req(), init, view("", `class Pinger:\n    def __init__(self, h):\n        self.h = h\n`)])), QUIET);
  assert.deepEqual(at(mapFiles([req(), init, view("from mystery.views import Base", undefined, `"x"`)])), QUIET);
});

test("W11G-17: JS twin: a class in the handler file with a base from an unreadable project module is listed", () => {
  const pkg: F = { path: "package.json", text: JSON.stringify({ dependencies: { express: "^4" } }) };
  const app = (head: string, arg = "req.query.h"): F => ({ path: "app.js", text: `const express = require("express");\n${head}\nclass Pinger extends Base {}\nconst app = express();\napp.get("/x", (req, res) => { res.send(String(new Pinger(${arg}))); });\n` });
  assert.ok(at(mapFiles([pkg, app(`const { Base } = require("./gone");`)])).skipped.includes("calls_unread"));
  assert.deepEqual(at(mapFiles([pkg, app(`const { Base } = require("./gone");`, `"x"`)])), QUIET);
});
