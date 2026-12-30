/**
 * Automated review 30 Dec 2026 14:22 on the detect-gap work (engine/src/mcp/code-checks.ts, watch.ts), three MEDIUMs:
 *   1. fail closed on coverage: every coverage entry in a changed file is a route not checked, except COVERAGE_OK
 *      (framework_owned, over_route_cap, over_size_cap).
 *   2. changed helper-file sinks: a hit / skip carries the files its handler body and sinks were read from, and is kept
 *      when ANY of them changed; a changed code file no checked route reads is a gap ("not checked through callers").
 *   3. a total time and byte budget for the read + map; on exhaustion the state is incomplete, never ok.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeReportFrom, codeGapLine, codeHasNews, changedCodeChecks, codeJson, codeMcpView, COVERAGE_OK } from "../src/mcp/code-checks.ts";
import { resolveRepo, changedFiles } from "../src/mcp/repo.ts";
import { mapFiles } from "../src/mapper/map.ts";
import { COVERAGE_REASONS, type CoverageReason } from "../src/mapper/types.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "xwatch-code-gaps-")));
after(() => { rmSync(tmp, { recursive: true, force: true }); });

function g(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", cwd, ...args], { encoding: "utf8" });
}
/** main holds `base`; branch feature applies `change` (path -> text) and commits it. */
function makeRepo(name: string, base: Record<string, string>, change: Record<string, string>): string {
  const r = join(tmp, name);
  const put = (files: Record<string, string>) => { for (const [p, t] of Object.entries(files)) { mkdirSync(join(r, p, ".."), { recursive: true }); writeFileSync(join(r, p), t); } };
  mkdirSync(r, { recursive: true });
  put({ "package.json": JSON.stringify({ name: "fixture", type: "module", dependencies: { express: "^4.19.0" } }), ...base });
  g(r, "init", "-q", "-b", "main"); g(r, "add", "."); g(r, "commit", "-q", "-m", "init");
  g(r, "checkout", "-q", "-b", "feature");
  put(change); g(r, "add", "."); g(r, "commit", "-q", "-m", "change");
  return r;
}
async function run(r: string, budget?: { ms?: number; bytes?: number }) {
  const repo = await resolveRepo(r);
  const cs = await changedFiles(repo, "main");
  return changedCodeChecks(repo, cs, cs.paths, budget);
}

const SERVER = `import express from "express";
const app = express();
app.get("/notes/:id", (req, res) => { res.json({ id: req.params.id }); });
app.listen(3000);
`;

// ---- 1. fail closed on coverage ----

test("fail closed: a changed file with a dynamic-path handler makes the run incomplete (end to end)", async () => {
  const dyn = `import express from "express";
const app = express();
const prefix = process.env.PREFIX;
app.get(prefix + "/x", (req, res) => { res.json({}); });
app.listen(3000);
`;
  const r = await run(makeRepo("dyn", { "src/server.js": SERVER }, { "src/server.js": dyn }));
  assert.equal(r.state, "incomplete");
  assert.ok(r.routesNotChecked.some((x) => x.reason === "dynamic_path"), JSON.stringify(r.routesNotChecked));
  assert.match(codeGapLine(r)!, /changed route\(s\) the checks could not follow/);
  assert.equal(codeHasNews(r), true);
});

test("fail closed: every coverage reason outside the allowlist is a route not checked; the allowlist stays ok", () => {
  assert.deepEqual([...COVERAGE_OK].sort(), ["framework_owned", "over_route_cap", "over_size_cap"]);
  const reader = new Set(["file_too_large", "file_cap", "symlink", "unreadable"]);
  for (const reason of COVERAGE_REASONS as readonly CoverageReason[]) {
    const m = { allRoutes: [], localChecks: [], localSkipped: [], coverage: [{ file: "src/a.js", line: 2, reason }] };
    const r = codeReportFrom("", { paths: ["src/a.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false }, m);
    if (COVERAGE_OK.has(reason)) { assert.equal(r.state, "ok", reason); continue; }
    assert.equal(r.state, "incomplete", reason);
    assert.equal(codeHasNews(r), true, reason);
    if (reader.has(reason)) assert.deepEqual(r.filesNotRead, [{ file: "src/a.js", reason }]);
    else assert.deepEqual(r.routesNotChecked, [{ file: "src/a.js", line: 2, reason }]);
  }
  // an entry in an unchanged file never counts
  const quiet = codeReportFrom("", { paths: ["src/b.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false },
    { allRoutes: [], localChecks: [], localSkipped: [], coverage: [{ file: "src/a.js", line: 2, reason: "dynamic_path" }] });
  assert.equal(quiet.state, "ok");
});

// ---- 2. changed helper-file sinks ----

const ROUTE = `import express from "express";
import { runExport } from "./export.js";
const app = express();
app.get("/notes/:id/export", (req, res) => { runExport(req.query.name); res.json({ ok: true }); });
app.listen(3000);
`;
const SAFE_HELPER = `import { execFile } from "node:child_process";
export function runExport(name) { execFile("pandoc", [name]); }
`;
const BAD_HELPER = `import { exec } from "node:child_process";
export function runExport(name) { exec("pandoc /tmp/notes/" + name + ".md"); }
`;

test("helper sinks: route file unchanged, helper with exec() changed -> the hit is reported, carrying the helper file", async () => {
  const r = await run(makeRepo("helper", { "src/server.js": ROUTE, "src/export.js": SAFE_HELPER }, { "src/export.js": BAD_HELPER }));
  assert.equal(r.findings.length, 1, JSON.stringify(r));
  assert.equal(r.findings[0].kind, "cmd_injection");
  assert.equal(r.findings[0].file, "src/server.js");
  assert.deepEqual(r.findings[0].files, ["src/export.js", "src/server.js"]);
  assert.equal(r.routesInChange, 1);
  assert.equal(r.state, "ok");
  assert.deepEqual(codeJson(r).helpersNotChecked, []);
  // the MCP view never carries the helper file list
  const v = codeMcpView(r, (s) => String(s), 20);
  assert.equal("files" in v.findings[0], false);
});

test("helper sinks: a changed code file no checked route reads is a gap ('not checked through their callers')", async () => {
  const orphan = `import { exec } from "node:child_process";\nexport function later(x) { exec("ls " + x); }\n`;
  const r = await run(makeRepo("orphan", { "src/server.js": SERVER, "src/util.js": "export const a = 1;\n" }, { "src/util.js": orphan }));
  assert.equal(r.state, "incomplete");
  assert.deepEqual(r.helpersNotChecked, ["src/util.js"]);
  const line = codeGapLine(r)!;
  assert.match(line, /1 changed helper file\(s\) not checked through their callers/);
  assert.doesNotMatch(line, /util/, "count only");
  assert.equal(codeMcpView(r, (s) => String(s), 20).helpersNotChecked, 1);
});

test("helper sinks (pure): a hit or skip whose files include a changed path is kept", () => {
  const hit = { kind: "cmd_injection" as const, method: "GET", path: "/x", file: "src/a.js", line: 3, files: ["src/a.js", "src/h.js"] };
  const skip = { method: "GET", path: "/y", file: "src/a.js", line: 5, reason: "calls_unread" as const, files: ["src/a.js", "src/h.js"] };
  const m = { allRoutes: [], localChecks: [hit], localSkipped: [skip], coverage: [], localRead: [{ method: "GET", path: "/x", file: "src/a.js", line: 3, files: hit.files }] };
  const r = codeReportFrom("", { paths: ["src/h.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false, paths: ["src/a.js", "src/h.js"] }, m);
  assert.equal(r.findings.length, 1);
  assert.equal(r.notRead.length, 1);
  assert.equal(r.routesInChange, 1);
  assert.deepEqual(r.helpersNotChecked, []);
});

// ---- 3. time and byte budget ----

test("budget: a tiny byte or time budget makes the run incomplete, never ok; the default budget finishes", async () => {
  const repo = makeRepo("budget", { "src/server.js": SERVER }, { "src/server.js": SERVER.replace("/notes/:id", "/notes/:id/v2") });
  for (const b of [{ bytes: 0 }, { ms: 0 }]) {
    const r = await run(repo, b);
    assert.equal(r.state, "incomplete", JSON.stringify(b));
    assert.equal(r.budgetExhausted, true);
    assert.match(codeGapLine(r)!, /the time or size budget for one run ran out/);
    assert.equal(codeJson(r).budgetExhausted, true);
  }
  const ok = await run(repo);
  assert.equal(ok.state, "ok");
  assert.equal(ok.budgetExhausted, false);
  assert.equal(ok.routesInChange, 1);
});

test("budget: past the deadline the map lists every route not yet checked as over_budget", () => {
  const files = [
    { path: "package.json", text: JSON.stringify({ dependencies: { express: "^4.19.0" } }) },
    { path: "src/server.js", text: SERVER.replace("res.json", "require('child_process').exec('x ' + req.query.a); res.json") },
  ];
  const live = mapFiles(files, [], false);
  assert.equal(live.budgetExhausted, false);
  assert.ok(live.localRead.length >= 1);
  const m = mapFiles(files, [], false, { deadline: 0 });
  assert.equal(m.budgetExhausted, true);
  assert.equal(m.localChecks.length, 0);
  assert.equal(m.localSkipped.length, live.localRead.length);
  assert.ok(m.localSkipped.every((s) => s.reason === "over_budget"));
  const r = codeReportFrom("", { paths: ["src/server.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false, paths: files.map((f) => f.path) }, m);
  assert.equal(r.state, "incomplete");
  assert.equal(r.budgetExhausted, true);
});
