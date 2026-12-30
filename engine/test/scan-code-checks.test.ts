/**
 * `xwatch scan` runs the local code checks of `xwatch check` on the routes whose handler file is in the change
 * (XWATCH-DETECT-GAP-1230: a static scan used to print "0 affected candidate(s); confirmed 0" over a changed Express
 * route that builds a shell command from the request). Detected, not proven: never the exit code, SARIF only with
 * --include-detected, gone with --only-proven. Plus the command-injection sink forms (positive and safe twins).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScan } from "../src/cli/scan.ts";
import { mapFiles } from "../src/mapper/map.ts";
import type { RepoFile } from "../src/mapper/files.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "xwatch-scan-code-")));
const out = realpathSync(mkdtempSync(join(tmpdir(), "xwatch-scan-code-out-")));
after(() => { rmSync(tmp, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); });

function g(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", cwd, ...args], { encoding: "utf8" });
}

const BASE = `import express from "express";
import { exec } from "node:child_process";
const app = express();
app.get("/notes/:id", (req, res) => { res.json({ id: req.params.id }); });
`;
const EXPORT_ROUTE = `app.get("/notes/:id/export", (req, res) => {
  const name = req.query.name;
  exec("pandoc /tmp/notes/" + req.params.id + ".md -o /tmp/out/" + name + ".pdf", (err) => {
    if (err) return res.status(500).json({ error: "export failed" });
    res.json({ ok: true });
  });
});
`;
const LISTEN = "app.listen(3000);\n";

/** main: an Express app with no shell call; feature: adds the export route (the Lumaquill sample's change). */
function makeRepo(name: string, feature: string): string {
  const r = join(tmp, name);
  mkdirSync(join(r, "src"), { recursive: true });
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "fixture", type: "module", dependencies: { express: "^4.19.0" } }));
  writeFileSync(join(r, "src", "server.js"), BASE + LISTEN);
  g(r, "init", "-q", "-b", "main");
  g(r, "add", ".");
  g(r, "commit", "-q", "-m", "init");
  g(r, "checkout", "-q", "-b", "feature");
  writeFileSync(join(r, "src", "server.js"), BASE + feature + LISTEN);
  g(r, "commit", "-qam", "feature");
  return r;
}

function io(cwd: string) {
  const o: string[] = [], e: string[] = [];
  return { io: { stdout: (s: string) => { o.push(s); }, stderr: (s: string) => { e.push(s); }, cwd }, out: o, err: e };
}

test("static scan of a changed route that builds a shell command from the request: 1 detected, exit 0, no file names in the terminal", async () => {
  const repo = makeRepo("cmdi", EXPORT_ROUTE);
  const t = io(repo);
  const code = await runScan(["--base", "main"], {}, t.io);
  assert.equal(code, 0, t.err.join(""));
  const text = t.out.join("");
  assert.match(text, /0 affected candidate\(s\); confirmed 0/);
  assert.match(text, /Code checks on the changed routes: 1 detected, not proven/);
  assert.match(text, /CWE-78 x1: .*command injection/);
  assert.doesNotMatch(text, /server\.js|\/notes\//, "the CI log carries no repo text");

  const j = io(repo);
  assert.equal(await runScan(["--base", "main", "--json"], {}, j.io), 0);
  const r = JSON.parse(j.out.join(""));
  assert.equal(r.exitCode, 0);
  assert.equal(r.code.detectedNotProven, true);
  assert.equal(r.code.findings.length, 1);
  assert.equal(r.code.findings[0].kind, "cmd_injection");
  assert.equal(r.code.findings[0].cwe, "CWE-78");
  assert.equal(r.code.findings[0].file, "src/server.js");
  assert.equal(r.code.findings[0].path, "/notes/:id/export");
});

test("SARIF stays proven-only by default; --include-detected adds one note; --only-proven drops them everywhere", async () => {
  const repo = makeRepo("sarif", EXPORT_ROUTE);
  const plain = join(out, "plain.sarif"), withNotes = join(out, "notes.sarif"), comment = join(out, "c.md");
  assert.equal(await runScan(["--base", "main", "--sarif", plain, "--comment", comment], {}, io(repo).io), 0);
  assert.deepEqual(JSON.parse(readFileSync(plain, "utf8")).runs[0].results, []);
  const md = readFileSync(comment, "utf8");
  assert.match(md, /Detected, not proven: the local code checks flagged 1 finding\(s\) on 1 route\(s\) touched by the change \(CWE-78 x1\)/);
  assert.doesNotMatch(md, /nothing was assessed/, "a comment with a detected note does not say nothing was assessed");

  assert.equal(await runScan(["--base", "main", "--sarif", withNotes, "--include-detected"], {}, io(repo).io), 0);
  const run = JSON.parse(readFileSync(withNotes, "utf8")).runs[0];
  assert.equal(run.results.length, 1);
  assert.equal(run.results[0].level, "note");
  assert.equal(run.results[0].ruleId, "xwatch-code/cmd_injection");
  assert.equal(run.results[0].locations[0].physicalLocation.artifactLocation.uri, "src/server.js");
  assert.ok(run.tool.driver.rules.some((x: { id: string; properties: { tags: string[] } }) => x.id === "xwatch-code/cmd_injection" && x.properties.tags.includes("local-code-check")));

  const p = io(repo);
  assert.equal(await runScan(["--base", "main", "--json", "--only-proven"], {}, p.io), 0);
  assert.equal(JSON.parse(p.out.join("")).code, undefined);
});

test("an unchanged route is not reported by a change scan (the change set decides)", async () => {
  const r = join(tmp, "unchanged");
  mkdirSync(join(r, "src"), { recursive: true });
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "fixture", type: "module", dependencies: { express: "^4.19.0" } }));
  writeFileSync(join(r, "src", "server.js"), BASE + EXPORT_ROUTE + LISTEN);
  writeFileSync(join(r, "README.md"), "a\n");
  g(r, "init", "-q", "-b", "main"); g(r, "add", "."); g(r, "commit", "-q", "-m", "init");
  g(r, "checkout", "-q", "-b", "feature"); writeFileSync(join(r, "README.md"), "b\n"); g(r, "commit", "-qam", "docs");
  const t = io(r);
  assert.equal(await runScan(["--base", "main", "--json"], {}, t.io), 0);
  assert.equal(JSON.parse(t.out.join("")).code, undefined);
});

// ---- the sink forms behind it (mapper, offline) ----

const cmdHits = (files: RepoFile[]) => mapFiles(files).localChecks.filter((h) => h.kind === "cmd_injection");
const expressApp = (route: string): RepoFile[] => [
  { path: "package.json", text: JSON.stringify({ name: "f", dependencies: { express: "^4.19.0" } }) },
  { path: "src/server.js", text: `const express = require("express");\nconst cp = require("node:child_process");\nconst { exec, execSync, spawn, execFile } = cp;\nconst app = express();\n${route}\napp.listen(3000);\n` },
];

test("command injection, positives: exec / execSync / spawn with shell: true on request input", () => {
  for (const route of [
    `app.get("/a/:id", (req, res) => { exec("pandoc /tmp/" + req.params.id + ".md", () => res.end()); });`,
    `app.get("/b", (req, res) => { const out = execSync(\`convert \${req.query.file} out.png\`); res.send(out); });`,
    `app.post("/c", (req, res) => { spawn("tar -czf out.tgz " + req.body.dir, { shell: true }); res.end(); });`,
    `app.post("/d", (req, res) => { const host = req.body.host; spawn("ping", ["-c", "1", host], { shell: true }); res.end(); });`,
  ]) {
    assert.equal(cmdHits(expressApp(route)).length, 1, route);
  }
});

test("command injection, negatives: execFile / spawn with an argument list, and a constant command", () => {
  for (const route of [
    `app.get("/a/:id", (req, res) => { execFile("pandoc", ["/tmp/" + req.params.id + ".md", "-o", "/tmp/out.pdf"], () => res.end()); });`,
    `app.get("/b", (req, res) => { spawn("ping", ["-c", "1", req.query.host]); res.end(); });`,
    `app.get("/c", (req, res) => { exec("ls /tmp/notes", (e, o) => res.send(o)); });`,
    `app.get("/d", (req, res) => { const out = execSync("uptime"); res.send(out); });`,
  ]) {
    assert.equal(cmdHits(expressApp(route)).length, 0, route);
  }
});

test("command injection, Python: subprocess with shell=True on request input; the argument-list twin is clean", () => {
  const flask = (body: string): RepoFile[] => [
    { path: "requirements.txt", text: "flask==3.0.0\n" },
    { path: "app.py", text: `import subprocess\nfrom flask import Flask, request\napp = Flask(__name__)\n\n@app.route("/export")\ndef export():\n${body}\n    return "ok"\n` },
  ];
  assert.equal(cmdHits(flask(`    name = request.args.get("name")\n    subprocess.run("pandoc in.md -o " + name + ".pdf", shell=True)`)).length, 1);
  assert.equal(cmdHits(flask(`    name = request.args.get("name")\n    subprocess.run(["pandoc", "in.md", "-o", name + ".pdf"])`)).length, 0);
  assert.equal(cmdHits(flask(`    subprocess.run("pandoc in.md -o out.pdf", shell=True)`)).length, 0);
});
