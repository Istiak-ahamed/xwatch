/**
 * When the signed ledger fails verification during `xwatch scan --json`, the exitCode field
 * emitted on stdout must match the process exit code (2).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XtarwallWatch } from "../src/mcp/watch.ts";
import { runScan } from "../src/cli/scan.ts";

test("xwatch scan --json emits exitCode 2 when the signed ledger fails verification", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-ledger-ec-")));
  const origScan = XtarwallWatch.prototype.scan;
  try {
    writeFileSync(join(dir, "README.md"), "hello\n");
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", dir, ...a], { encoding: "utf8" });
    g("init", "-q", "-b", "main");
    g("add", ".");
    g("commit", "-q", "-m", "init");

    XtarwallWatch.prototype.scan = async function () {
      return {
        mode: "passive",
        against: "HEAD",
        changed: { count: 1, paths: ["README.md"], dropped: 0, truncated: false },
        affectedCandidates: 0,
        findings: [],
        counts: { confirmed: 0, suspected: 0, no_issue: 0, not_assessed: 0 },
        ledger: { events: 1, valid: false, headHash: "0".repeat(64) },
      } as never;
    };

    let out = "";
    let err = "";
    const rc = await runScan(["--repo", dir, "--json"], {}, {
      cwd: dir,
      stdout: (s) => { out += s; },
      stderr: (s) => { err += s; },
    });
    assert.equal(rc, 2);
    assert.equal(JSON.parse(out).exitCode, 2);
    assert.match(err, /signed ledger did not verify/);
  } finally {
    XtarwallWatch.prototype.scan = origScan;
    rmSync(dir, { recursive: true, force: true });
  }
});
