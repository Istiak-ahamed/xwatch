/**
 * No silent "0" (automated review 30 Dec 2026): the code checks on a change always carry a state (ok | incomplete |
 * failed), and `xwatch scan` prints a fixed, count-only line in the terminal, --json and the PR comment whenever
 * something in the change was not read, the change list was cut, or the checks failed. Plus: the MCP
 * `xtarwall_scan_changes` tool runs the SAME checks (one function, mcp/code-checks.ts) and reports them as detected,
 * not proven, honouring `paths`.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScan } from "../src/cli/scan.ts";
import { codeReportFrom, codeGapLine, changedCodeChecks, failedCodeReport, notReadCounts, codeJson } from "../src/mcp/code-checks.ts";
import { loadWatchConfig, XtarwallWatch } from "../src/mcp/watch.ts";
import type { MapResult } from "../src/mapper/map.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "xwatch-code-state-")));
const out = realpathSync(mkdtempSync(join(tmpdir(), "xwatch-code-state-out-")));
after(() => { rmSync(tmp, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); });

function g(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", cwd, ...args], { encoding: "utf8" });
}
function io(cwd: string) {
  const o: string[] = [], e: string[] = [];
  return { io: { stdout: (s: string) => { o.push(s); }, stderr: (s: string) => { e.push(s); }, cwd }, out: o, err: e };
}

const SERVER = `import express from "express";
import { exec } from "node:child_process";
const app = express();
app.get("/notes/:id", (req, res) => { res.json({ id: req.params.id }); });
app.listen(3000);
`;
const CMDI = `import express from "express";
import { exec } from "node:child_process";
const app = express();
app.get("/notes/:id/export", (req, res) => { exec("pandoc " + req.query.name, () => res.json({ ok: true })); });
app.listen(3000);
`;
const OTHER = `import express from "express";
const r = express.Router();
r.get("/other", (req, res) => res.json({}));
export default r;
`;

/** main: server.js + other.js; then `change` edits the work tree and commits it on branch feature. */
function makeRepo(name: string, change: (r: string) => void): string {
  const r = join(tmp, name);
  mkdirSync(join(r, "src"), { recursive: true });
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "fixture", type: "module", dependencies: { express: "^4.19.0" } }));
  writeFileSync(join(r, "src", "server.js"), SERVER);
  writeFileSync(join(r, "src", "other.js"), OTHER);
  g(r, "init", "-q", "-b", "main");
  g(r, "add", ".");
  g(r, "commit", "-q", "-m", "init");
  g(r, "checkout", "-q", "-b", "feature");
  change(r);
  g(r, "add", "-A");
  g(r, "commit", "-q", "-m", "feature");
  return r;
}

const route = (file: string) => ({ method: "GET", path: "/x", file, line: 1, facts: {} as MapResult["allRoutes"][number]["facts"] });
const MAP = (over: Partial<Pick<MapResult, "allRoutes" | "localChecks" | "localSkipped" | "coverage">> = {}) =>
  ({ allRoutes: [route("src/a.js")], localChecks: [], localSkipped: [], coverage: [], ...over });
const CHANGE = (paths: string[], o: { truncated?: boolean; dropped?: number } = {}) => ({ paths, truncated: o.truncated ?? false, dropped: o.dropped ?? 0 });
const NOREAD = { skipped: [], listTruncated: false };

// ---- the pure core: one test per state and per reason ----

test("ok: every changed code file read, change list complete: no gap line", () => {
  const r = codeReportFrom("", CHANGE(["src/a.js"]), NOREAD, MAP());
  assert.equal(r.state, "ok");
  assert.equal(r.routesInChange, 1);
  assert.equal(codeGapLine(r), undefined);
});

test("incomplete: each reader skip on a changed file (file_too_large, file_cap, symlink, unreadable) is counted; an unchanged skip is not", () => {
  const skipped = [
    { path: "src/big.js", reason: "file_too_large" as const }, { path: "src/late.js", reason: "file_cap" as const },
    { path: "src/link.js", reason: "symlink" as const }, { path: "src/locked.js", reason: "unreadable" as const },
    { path: "src/untouched.js", reason: "file_too_large" as const },
  ];
  const r = codeReportFrom("", CHANGE(["src/a.js", "src/big.js", "src/late.js", "src/link.js", "src/locked.js"]), { skipped, listTruncated: false }, MAP());
  assert.equal(r.state, "incomplete");
  assert.deepEqual(notReadCounts(r), { file_too_large: 1, file_cap: 1, symlink: 1, unreadable: 1 });
  const line = codeGapLine(r)!;
  assert.match(line, /^Code checks on the changed routes are incomplete: 4 changed file\(s\) not read\. /);
  assert.doesNotMatch(line, /big|late|link|locked|src\//, "count only: no file names");
});

// detect-gap 30 Dec (automated review 14:22, fail closed): this test used to let the dynamic_path entry pass as checked;
// now EVERY coverage reason outside COVERAGE_OK in a changed file is a route not checked (one per entry, not per file)
test("incomplete: changed routes not understood are counted per entry (unparsed_export and dynamic_path alike); a changed route body not read is counted as a route", () => {
  const m = MAP({
    coverage: [{ file: "src/routes.js", line: 3, reason: "unparsed_export" }, { file: "src/a.js", line: 9, reason: "dynamic_path" }],
    localSkipped: [{ method: "GET", path: "/x", file: "src/a.js", line: 1, reason: "body_not_read" }],
  });
  const r = codeReportFrom("", CHANGE(["src/a.js", "src/routes.js"]), NOREAD, m);
  assert.equal(r.state, "incomplete");
  assert.deepEqual(r.filesNotRead, []);
  assert.deepEqual(r.routesNotChecked.map((x) => x.reason), ["unparsed_export", "dynamic_path"]);
  assert.match(codeGapLine(r)!, /1 changed route\(s\) not read; 2 changed route\(s\) the checks could not follow\./);
});

test("incomplete: a truncated change list, dropped paths and a truncated repo listing each make the run incomplete, even with 0 findings", () => {
  const t = codeReportFrom("", CHANGE(["src/a.js"], { truncated: true }), NOREAD, MAP());
  assert.equal(t.state, "incomplete");
  assert.match(codeGapLine(t)!, /the change list was cut short/);
  const d = codeReportFrom("", CHANGE([], { dropped: 2 }), NOREAD, null);
  assert.equal(d.state, "incomplete");
  assert.match(codeGapLine(d)!, /2 changed path\(s\) skipped \(outside the scan folder or too long\)/);
  const l = codeReportFrom("", CHANGE(["src/a.js"]), { skipped: [], listTruncated: true }, MAP());
  assert.equal(l.state, "incomplete");
  assert.match(codeGapLine(l)!, /the repo has more files than one run reads/);
  assert.equal(codeJson(t).state, "incomplete");
  assert.equal(codeJson(t).changeTruncated, true);
});

test("ok: a changed README, test file, manifest or deleted file is not a code file the reader wanted, so it never reads as incomplete", () => {
  const r = codeReportFrom("", CHANGE(["README.md", "src/a.test.js", "package.json", "src/gone.js", "src/a.js"]), NOREAD, MAP());
  assert.equal(r.state, "ok");
});

test("failed: a run that throws is state failed with its own line, never a silent 0; changedCodeChecks never throws", async () => {
  const f = failedCodeReport("", { truncated: false, dropped: 0 });
  assert.equal(f.state, "failed");
  assert.match(codeGapLine(f)!, /^Code checks on the changed routes did not run \(they failed\), so a count of 0 here does not mean the changed code is clean\./);
  const notARepo = realpathSync(mkdtempSync(join(tmp, "plain-")));
  const r = await changedCodeChecks({ top: notARepo, root: notARepo } as never, { truncated: false, dropped: 0 }, ["src/a.js"]);
  assert.equal(r.state, "failed");
  assert.equal(r.findings.length, 0);
});

// ---- xwatch scan end to end: terminal, --json and the PR comment ----

async function scanAll(repo: string, name: string) {
  const t = io(repo);
  const code = await runScan(["--base", "main"], {}, t.io);
  const j = io(repo);
  const jcode = await runScan(["--base", "main", "--json"], {}, j.io);
  const comment = join(out, `${name}.md`);
  await runScan(["--base", "main", "--comment", comment], {}, io(repo).io);
  return { code, jcode, text: t.out.join(""), err: t.err.join(""), json: JSON.parse(j.out.join("")), md: readFileSync(comment, "utf8") };
}

test("scan: a changed source file over the size cap is reported as not read (terminal, --json, PR comment); exit 0; no file name", async () => {
  const repo = makeRepo("big", (r) => writeFileSync(join(r, "src", "big.js"), "// x\n".repeat(140 * 1024)));
  const s = await scanAll(repo, "big");
  assert.equal(s.code, 0, s.err);
  assert.equal(s.jcode, 0);
  assert.match(s.text, /Code checks on the changed routes are incomplete: 1 changed file\(s\) not read\./);
  assert.doesNotMatch(s.text, /big\.js/);
  assert.equal(s.json.code.state, "incomplete");
  assert.deepEqual(s.json.code.filesNotRead, [{ file: "src/big.js", reason: "file_too_large" }]);
  assert.equal(s.json.code.notReadCounts.file_too_large, 1);
  assert.match(s.json.code.gap, /incomplete: 1 changed file\(s\) not read/);
  assert.match(s.md, /⚠️ Code checks on the changed routes are incomplete: 1 changed file\(s\) not read\./);
  assert.doesNotMatch(s.md, /big\.js/);
  assert.doesNotMatch(s.md, /nothing was assessed/);
});

test("scan: a changed symlinked source file is reported as not read", async () => {
  const repo = makeRepo("link", (r) => symlinkSync("server.js", join(r, "src", "link.js")));
  const s = await scanAll(repo, "link");
  assert.equal(s.code, 0, s.err);
  assert.equal(s.json.code.state, "incomplete");
  assert.deepEqual(s.json.code.filesNotRead, [{ file: "src/link.js", reason: "symlink" }]);
  assert.match(s.text, /incomplete: 1 changed file\(s\) not read/);
});

test("scan: more than 500 changed paths: the change list was cut short (shown even with 0 findings)", async () => {
  const repo = makeRepo("many", (r) => { mkdirSync(join(r, "docs")); for (let i = 0; i < 501; i++) writeFileSync(join(r, "docs", `n${i}.txt`), String(i)); });
  const s = await scanAll(repo, "many");
  assert.equal(s.code, 0, s.err);
  assert.equal(s.json.code.state, "incomplete");
  assert.equal(s.json.code.changeTruncated, true);
  assert.equal(s.json.code.findings.length, 0);
  assert.match(s.text, /incomplete: the change list was cut short\./);
  assert.match(s.md, /the change list was cut short/);
});

test("scan: a deleted route file and a changed README stay ok: no gap line anywhere", async () => {
  const repo = makeRepo("deleted", (r) => { unlinkSync(join(r, "src", "other.js")); writeFileSync(join(r, "README.md"), "hi\n"); });
  const s = await scanAll(repo, "deleted");
  assert.equal(s.code, 0, s.err);
  assert.doesNotMatch(s.text, /incomplete|did not run/);
  assert.equal(s.json.code, undefined, "nothing to say: no code block");
  assert.doesNotMatch(s.md, /incomplete|did not run/);
});

test("scan --only-proven: no code block and no gap line, never 'failed'", async () => {
  const repo = makeRepo("strict", (r) => writeFileSync(join(r, "src", "big.js"), "// x\n".repeat(140 * 1024)));
  const t = io(repo);
  assert.equal(await runScan(["--base", "main", "--only-proven"], {}, t.io), 0);
  assert.doesNotMatch(t.out.join(""), /Code checks|incomplete|did not run/);
  const j = io(repo);
  assert.equal(await runScan(["--base", "main", "--only-proven", "--json"], {}, j.io), 0);
  assert.equal(JSON.parse(j.out.join("")).code, undefined);
});

// ---- the MCP tool: the same function ----

test("MCP scan_changes runs the same code checks: detected, not proven, cleaned; honours paths; state carried", async () => {
  const repo = makeRepo("mcp", (r) => { writeFileSync(join(r, "src", "server.js"), CMDI); writeFileSync(join(r, "src", "big.js"), "// x\n".repeat(140 * 1024)); });
  const watch = new XtarwallWatch(await loadWatchConfig({}));
  const r = await watch.scan({ repoPath: repo, baseRef: "main" });
  assert.equal(r.mode, "static");
  assert.equal(r.counts.confirmed, 0, "a code-check hit is never a Confirmed finding");
  assert.equal(r.code.detectedNotProven, true);
  assert.equal(r.code.state, "incomplete");
  assert.equal(r.code.detected, 1);
  assert.equal(r.code.findings[0].cwe, "CWE-78");
  assert.equal(r.code.findings[0].file, "src/server.js");
  assert.equal(r.code.findings[0].path, "/notes/:id/export");
  assert.equal(r.code.notReadCounts.file_too_large, 1);
  assert.match(r.code.gap!, /incomplete: 1 changed file\(s\) not read/);
  assert.ok(r.notes.some((n: string) => /local code checks still read the changed routes/.test(n)));
  assert.equal(watch.rawCodeReport()!.findings.length, 1, "the CLI renders this same report");

  const scoped = await watch.scan({ repoPath: repo, baseRef: "main", paths: ["src/big.js"] });
  assert.equal(scoped.code.detected, 0, "paths narrows the code checks too");
  assert.equal(scoped.code.state, "incomplete");
});

test("scan: a failed code-check run prints its own line in the terminal, --json and the PR comment; exit 0; no detected line", async () => {
  const repo = makeRepo("failed", (r) => writeFileSync(join(r, "src", "server.js"), CMDI));
  const orig = XtarwallWatch.prototype.rawCodeReport;
  XtarwallWatch.prototype.rawCodeReport = () => failedCodeReport("");
  try {
    const s = await scanAll(repo, "failed");
    assert.equal(s.code, 0, s.err);
    assert.equal(s.jcode, 0);
    assert.match(s.text, /Code checks on the changed routes did not run \(they failed\), so a count of 0 here does not mean the changed code is clean\./);
    assert.doesNotMatch(s.text, /Code checks on the changed routes: \d+ detected/);
    assert.equal(s.json.code.state, "failed");
    assert.match(s.json.code.gap, /did not run \(they failed\)/);
    assert.match(s.md, /⚠️ Code checks on the changed routes did not run \(they failed\)/);
    assert.doesNotMatch(s.md, /nothing was assessed/);
  } finally {
    XtarwallWatch.prototype.rawCodeReport = orig;
  }
});
