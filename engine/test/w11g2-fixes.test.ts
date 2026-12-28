/**
 * CARD WAVE11 W11G-2 (28 Dec 2026): fix round for PR #45 (REVIEW-XW-PR45.md + AUTO-SEC-W11G-WIP items 1-3). Each case was
 * silent on a0ee4909 (fail-open), with a quiet twin. Fixtures are the reviewer's repro cases.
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

/* ---------------- (a) AUTO-SEC 1: an inert local Python class never hides an import of the same name ---------------- */
const req = (t = "flask\n"): F => ({ path: "requirements.txt", text: t });
const init: F = { path: "app/__init__.py", text: "" };
const pyPinger: F = { path: "app/pinger.py", text: `import os\nclass Pinger:\n    def __init__(self, h):\n        os.system("ping " + h)\n` };
const pyView = (head: string, call = "Pinger(h)"): F => ({ path: "app/views.py", text: `from flask import Flask, request\n${head}\napp = Flask(__name__)\n\n@app.get("/x")\ndef x():\n    h = request.args.get("h")\n    return str(${call})\n` });
test("W11G-2 (a): Python: a local class of the same name as an import never hides the imported class (it was silent)", async (t) => {
  await t.test("baseline: import only", () => assert.deepEqual(at(mapFiles([req(), init, pyPinger, pyView("from app.pinger import Pinger")])), HIT));
  await t.test("try/except ImportError fallback class", () => assert.deepEqual(at(mapFiles([req(), init, pyPinger, pyView("try:\n    from app.pinger import Pinger\nexcept ImportError:\n    class Pinger:\n        pass")])), HIT));
  await t.test("nested class sharing the imported name", () => assert.deepEqual(at(mapFiles([req(), init, pyPinger, pyView("from app.pinger import Pinger\nclass Holder:\n    class Pinger:\n        pass")])), HIT));
  await t.test("fallback class that only stores values", () => assert.deepEqual(at(mapFiles([req(), init, pyPinger, pyView("try:\n    from app.pinger import Pinger\nexcept ImportError:\n    class Pinger:\n        def __init__(self, h):\n            self.h = h")])), HIT));
  // an import that cannot be read beside an inert local class: listed, never silent
  await t.test("unreadable import + inert fallback", () => assert.deepEqual(at(mapFiles([req(), init, pyView("try:\n    from app.gone import Pinger\nexcept ImportError:\n    class Pinger:\n        pass")])), LISTED));
  // quiet twins: an inert local class with no import, the same with a constant argument, and a library import
  await t.test("inert local class, no import", () => assert.deepEqual(at(mapFiles([req(), init, pyView("class Pinger:\n    pass")])), QUIET));
  await t.test("constant argument", () => assert.deepEqual(at(mapFiles([req(), init, pyPinger, pyView("try:\n    from app.pinger import Pinger\nexcept ImportError:\n    class Pinger:\n        pass", `Pinger("x")`)])), QUIET));
  await t.test("declared library import", () => assert.deepEqual(at(mapFiles([req("flask\nlibping\n"), init, pyView("try:\n    from libping import Pinger\nexcept ImportError:\n    class Pinger:\n        pass")])), QUIET));
});
