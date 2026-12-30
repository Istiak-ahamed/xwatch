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
import { codeReportFrom, codeGapLine, codeHasNews, changedCodeChecks, codeJson, codeMcpView, codeDetectedLine, COVERAGE_OK } from "../src/mcp/code-checks.ts";
import { fileSinkKinds, jsClientSide } from "../src/mapper/sinks.ts";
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
  assert.match(line, /1 changed code file\(s\) with a sink call that no checked route reaches/);
  assert.match(line, /Findings cover only what was read; this does not mean the rest is clean\.$/);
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

// ---- 4. review 30 Dec 2026 (H1): noise. The reviewer's 12 sample repos as the acceptance table ----

const EXEC_HELPER = `import { exec } from "node:child_process";\nexport function run(x) { exec("ls " + x); }\n`;
const NO_SERVER_PKG = JSON.stringify({ name: "lib", type: "module" });

test("H1 table: frontend, library, config, types, scripts and migrations PRs stay ok; reached sinks are found; unreached and dynamic stay incomplete", async () => {
  const rows: { id: string; base: Record<string, string>; change: Record<string, string>; want: "ok" | "incomplete"; found?: number }[] = [
    { id: "A", base: { "src/server.js": SERVER, "web/src/App.tsx": "export default function App() { return <div/>; }\n" },
      change: { "web/src/App.tsx": "export default function App() { return <main><h1>Hi</h1></main>; }\n" }, want: "ok" },
    { id: "A2", base: { "src/server.js": SERVER, "web/src/api.ts": "export const x = 1;\n" },
      change: { "web/src/api.ts": "export async function load(id: string) { return (await fetch('/api/notes/' + id)).json(); }\n" }, want: "ok" },
    { id: "A3-server-fetch", base: { "src/server.js": SERVER, "src/lib/fetcher.ts": "export const x = 1;\n" },
      change: { "src/lib/fetcher.ts": "export async function getUrl(u: string) { return fetch(u); }\n" }, want: "incomplete" },
    { id: "B", base: { "package.json": NO_SERVER_PKG, "src/index.ts": "export const a = 1;\n" },
      change: { "src/index.ts": EXEC_HELPER }, want: "ok" },
    { id: "C", base: { "src/server.js": ROUTE, "src/export.js": SAFE_HELPER }, change: { "src/export.js": BAD_HELPER }, want: "ok", found: 1 },
    { id: "D", base: { "src/server.js": SERVER, "vite.config.ts": "export default {};\n", "eslint.config.js": "export default [];\n" },
      change: { "vite.config.ts": "import { defineConfig } from 'vite';\nexport default defineConfig({ server: { port: 5173 } });\n", "eslint.config.js": "export default [{ rules: {} }];\n" }, want: "ok" },
    { id: "F", base: { "src/server.js": SERVER, "src/types.ts": "export type A = string;\n" },
      change: { "src/types.ts": "export type A = string;\nexport interface Note { id: string; body: string }\n" }, want: "ok" },
    { id: "G", base: { "src/server.js": ROUTE.replace("./export.js", "./mid.js"), "src/mid.js": `import { run } from "./run.js";\nexport function runExport(n) { return run(n); }\n`, "src/run.js": `import { execFile } from "node:child_process";\nexport function run(n) { execFile("pandoc", [n]); }\n` },
      change: { "src/run.js": `import { exec } from "node:child_process";\nexport function run(n) { exec("pandoc " + n); }\n` }, want: "ok", found: 1 },
    { id: "H", base: { "package.json": JSON.stringify({ name: "cjs", dependencies: { express: "^4.19.0" } }), "src/server.js": `const express = require("express");\nconst { runExport } = require("./export.js");\nconst app = express();\napp.get("/e", (req, res) => { runExport(req.query.name); res.json({}); });\napp.listen(3000);\n`, "src/export.js": `const { execFile } = require("child_process");\nexports.runExport = (n) => execFile("pandoc", [n]);\n` },
      change: { "src/export.js": `const { exec } = require("child_process");\nexports.runExport = (n) => exec("pandoc " + n);\n` }, want: "ok", found: 1 },
    { id: "I", base: { "src/server.js": SERVER, "scripts/seed.js": "console.log(1);\n" },
      change: { "scripts/seed.js": `import { execSync } from "node:child_process";\nimport { db } from "../src/db.js";\nexecSync("node build.js");\nawait db.query("insert into notes values (1)");\n` }, want: "ok" },
    { id: "J", base: { "src/server.js": SERVER },
      change: { "migrations/001.js": "export async function up(knex) { await knex.raw('create table notes (id int)'); }\n" }, want: "ok" },
    { id: "K", base: { "src/server.js": SERVER, "src/util.js": "export const a = 1;\n" }, change: { "src/util.js": EXEC_HELPER }, want: "incomplete" },
    { id: "L", base: { "src/server.js": `import express from "express";\nconst app = express();\napp.get("/d", async (req, res) => { const m = await import("./dyn.js"); m.run(req.query.a); res.json({}); });\napp.listen(3000);\n`, "src/dyn.js": "export function run(x) { return x; }\n" },
      change: { "src/dyn.js": EXEC_HELPER }, want: "incomplete" },
  ];
  for (const row of rows) {
    const r = await run(makeRepo(`h1-${row.id}`, row.base, row.change));
    assert.equal(r.state, row.want, `${row.id}: ${JSON.stringify({ h: r.helpersNotChecked, n: r.notRead, c: r.routesNotChecked, f: r.filesNotRead })}`);
    if (row.found !== undefined) {
      assert.equal(r.findings.length, row.found, row.id);
      assert.equal(r.findings[0].kind, "cmd_injection", row.id);
    }
    if (row.want === "ok") assert.equal(codeGapLine(r), undefined, row.id);
  }
});

test("H1 (b): per language, a file with no sink call has no sink kinds (the lexer did not throw); a sink call is seen", () => {
  const none: [string, string][] = [
    ["a.ts", "// exec(x) in a comment\nexport const s = \"fetch(\" + 'readFile(';\nexport const f = (x: number) => x + 1;\n"],
    ["a.py", "def f(x):\n    return x + 1  # os.system(x)\n"],
    ["a.go", "package a\n\nfunc F(x int) int { return x + 1 }\n"],
    ["a.php", "<?php\nfunction f($x) { return $x + 1; }\n"],
    ["a.rb", "def f(x)\n  x + 1\nend\n"],
    ["A.java", "class A { int f(int x) { return x + 1; } }\n"],
    ["a.kt", "fun f(x: Int) = x + 1\n"],
    ["A.cs", "class A { int F(int x) { return x + 1; } }\n"],
    ["a.rs", "fn f(x: i32) -> i32 { x + 1 }\n"],
  ];
  for (const [p, t] of none) assert.deepEqual([...fileSinkKinds(p, t)], [], p);
  const some: [string, string, string][] = [
    ["a.ts", "import { exec } from 'node:child_process';\nexport function f(x) { exec('ls ' + x); }\n", "cmd_injection"],
    ["b.ts", "export async function f(db, x) { return db.query('select * from t where id=' + x); }\n", "sql_concat"],
    ["a.py", "import os\ndef f(x):\n    os.system(x)\n", "cmd_injection"],
    ["a.go", "package a\nimport \"os/exec\"\nfunc F(x string) { exec.Command(\"sh\", \"-c\", x).Run() }\n", "cmd_injection"],
    ["a.php", "<?php\nfunction f($x) { return shell_exec($x); }\n", "cmd_injection"],
    ["a.rb", "def f(x)\n  system(\"ls \" + x)\nend\n", "cmd_injection"],
    ["A.java", "class A { void f(String x) throws Exception { Runtime.getRuntime().exec(x); } }\n", "cmd_injection"],
    ["a.kt", "fun f(x: String) { Runtime.getRuntime().exec(x) }\n", "cmd_injection"],
    ["A.cs", "class A { void F(string x) { Process.Start(\"cmd\", x); } }\n", "cmd_injection"],
    ["a.rs", "fn f(x: &str) { std::process::Command::new(\"sh\").arg(x); }\n", "cmd_injection"],
  ];
  for (const [p, t, k] of some) assert.ok(fileSinkKinds(p, t).has(k as never), `${p} ${k}`);
  // the same file twice gives the same answer (the g-flag patterns keep no state between files)
  assert.ok(fileSinkKinds("c.ts", "exec(x)\n").has("cmd_injection"));
  assert.ok(fileSinkKinds("c.ts", "exec(x)\n").has("cmd_injection"));
  // an extension the checks do not know: every kind (fail closed)
  assert.equal(fileSinkKinds("a.zig", "pub fn f() void {}").size, 4);
});

test("H1 (c): browser signs for a fetch-only JS/TS file", () => {
  assert.equal(jsClientSide("src/a.ts", "'use client';\nexport const f = () => fetch('/x');\n"), true);
  assert.equal(jsClientSide("src/a.tsx", "export const f = () => fetch('/x');\n"), true);
  assert.equal(jsClientSide("src/a.tsx", "'use server';\nexport async function act() { return fetch('/x'); }\n"), false);
  assert.equal(jsClientSide("src/a.ts", "import { useState } from 'react';\nexport const f = () => fetch('/x');\n"), true);
  assert.equal(jsClientSide("src/a.ts", "import { Component } from '@angular/core';\n"), true);
  assert.equal(jsClientSide("src/components/a.ts", "export const f = () => fetch('/x');\n"), true);
  assert.equal(jsClientSide("src/app/api/a.ts", "export const f = () => fetch('/x');\n"), false);
  assert.equal(jsClientSide("web/pages/api/a.ts", "export const f = () => fetch('/x');\n"), false);
  assert.equal(jsClientSide("src/lib/fetcher.ts", "export const f = (u) => fetch(u);\n"), false);
});

test("M1: the detected line counts distinct routes, not findings", () => {
  const h = (kind: "cmd_injection" | "ssrf", line: number) => ({ kind, method: "GET", path: "/x", file: "src/a.js", line });
  const r = codeReportFrom("", { paths: ["src/a.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false },
    { allRoutes: [], localChecks: [h("cmd_injection", 3), h("ssrf", 3)], localSkipped: [], coverage: [] });
  assert.match(codeDetectedLine(r)!, /flagged 2 finding\(s\) on 1 route\(s\) touched by the change \(CWE-78 x1, CWE-918 x1\)/);
  const two = codeReportFrom("", { paths: ["src/a.js"], truncated: false, dropped: 0 }, { skipped: [], listTruncated: false },
    { allRoutes: [], localChecks: [h("cmd_injection", 3), h("cmd_injection", 9)], localSkipped: [], coverage: [] });
  assert.match(codeDetectedLine(two)!, /flagged 2 finding\(s\) on 2 route\(s\)/);
});
