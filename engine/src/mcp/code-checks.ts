/**
 * The local code checks of `xwatch check` (engine/src/mapper: command injection, SSRF, path traversal, SQL built from
 * request input) on the routes whose handler file is in a change. ONE function for both doors: XtarwallWatch.scan
 * (the MCP `xtarwall_scan_changes` tool) runs it and returns it, and `xwatch scan` (cli/scan.ts, the GitHub Action and
 * the CI templates) renders that same result, so the two cannot drift.
 *
 * Rules (same as the IaC notes): "detected, not proven", never part of the exit code, read on this machine only (the
 * brain is not called, nothing is sent).
 *
 * No silent "0" (automated review 30 Dec 2026, fail-open): the result always carries a state.
 *   ok          every changed file the reader wanted was read and the change list was complete.
 *   incomplete  something in the change was not read (a file too large, past the file cap, a symlink, unreadable, a
 *               route file not understood, a route body not read), or the change list was cut (cs.truncated), or paths
 *               were dropped (cs.dropped), or git listed more files than the reader takes (listTruncated).
 *   failed      the checks threw: findings are 0 because nothing ran, never because the code is clean.
 * "Not read" is only what the reader SAYS it skipped. A changed test file, README, manifest or deleted file is not a
 * code file the checks wanted, so it never makes a run incomplete.
 */
import type { ChangeSet, ResolvedRepo } from "./repo.ts";
import { readRepoFiles, type SkippedFile } from "../mapper/files.ts";
import { mapFiles, type LocalCheckHit, type LocalSkip, type MapResult } from "../mapper/map.ts";
import type { CoverageReason } from "../mapper/types.ts";
import { LOCAL_TEXT } from "../app/check-app.ts";
import type { DetectedNoteIn } from "../report/sarif.ts";

export type CodeCheckState = "ok" | "incomplete" | "failed";
export type FileNotReadReason = SkippedFile["reason"] | "unparsed";

/** coverage reasons that mean a changed route file was not understood, so its routes were never checked. */
const UNPARSED: ReadonlySet<CoverageReason> = new Set<CoverageReason>(["unparsed_export", "mount_unresolved"]);
const FILE_REASONS: readonly FileNotReadReason[] = ["file_too_large", "file_cap", "symlink", "unreadable", "unparsed"];

export interface CodeReport {
  state: CodeCheckState;
  /** routes whose handler file is in the change. */
  routesInChange: number;
  findings: LocalCheckHit[];
  /** routes in the change the checks could not read (body too large, unreadable, in another file): never passed as clean. */
  notRead: LocalSkip[];
  /** changed files the reader skipped, one entry per file (scan-root relative). */
  filesNotRead: { file: string; reason: FileNotReadReason }[];
  /** the change list was cut at MAX_CHANGED paths. */
  changeTruncated: boolean;
  /** changed paths dropped (outside the scan root through a symlink, or too long). */
  changeDropped: number;
  /** git listed more files than the reader takes: a changed file may never have been listed. */
  listTruncated: boolean;
  /** the scan-root path relative to the git top ("" or "sub/dir/"), for SARIF URIs. */
  rootRel: string;
}

const rootRelOf = (repo: ResolvedRepo) => (repo.root === repo.top ? "" : repo.root.slice(repo.top.length + 1) + "/");

/** Pure core: the report from a change (top-relative paths), the reader's skips and the map. Tests call it directly. */
export function codeReportFrom(
  rootRel: string,
  change: { paths: readonly string[]; truncated: boolean; dropped: number },
  read: { skipped: readonly SkippedFile[]; listTruncated: boolean },
  m: Pick<MapResult, "allRoutes" | "localChecks" | "localSkipped" | "coverage"> | null,
): CodeReport {
  const changed = new Set(change.paths.filter((p) => p.startsWith(rootRel)).map((p) => p.slice(rootRel.length)));
  const files = new Map<string, FileNotReadReason>();
  for (const s of read.skipped) if (changed.has(s.path) && !files.has(s.path)) files.set(s.path, s.reason);
  for (const c of m?.coverage ?? []) if (UNPARSED.has(c.reason) && changed.has(c.file) && !files.has(c.file)) files.set(c.file, "unparsed");
  const r: CodeReport = {
    state: "ok",
    routesInChange: m ? m.allRoutes.filter((x) => changed.has(x.file)).length : 0,
    findings: m ? m.localChecks.filter((h) => h.kind in LOCAL_TEXT && changed.has(h.file)) : [],
    notRead: m ? m.localSkipped.filter((s) => changed.has(s.file)) : [],
    filesNotRead: [...files].map(([file, reason]) => ({ file, reason })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
    changeTruncated: change.truncated === true,
    changeDropped: Math.max(0, Number(change.dropped) | 0),
    listTruncated: changed.size > 0 && read.listTruncated === true,
    rootRel,
  };
  if (r.filesNotRead.length || r.notRead.length || r.changeTruncated || r.changeDropped || r.listTruncated) r.state = "incomplete";
  return r;
}

/** A run that threw: state failed, nothing claimed. */
export function failedCodeReport(rootRel: string, change?: { truncated: boolean; dropped: number }): CodeReport {
  return {
    state: "failed", routesInChange: 0, findings: [], notRead: [], filesNotRead: [],
    changeTruncated: change?.truncated === true, changeDropped: Math.max(0, Number(change?.dropped ?? 0) | 0), listTruncated: false, rootRel,
  };
}

/** Run the checks on `changedPaths` (top-relative, already scoped by the caller) of an ALREADY RESOLVED repo (so the
 *  MCP server's allowed roots hold: nothing is resolved again). Never throws: a failure is state "failed". */
export async function changedCodeChecks(repo: ResolvedRepo, cs: Pick<ChangeSet, "truncated" | "dropped">, changedPaths: readonly string[]): Promise<CodeReport> {
  const rootRel = rootRelOf(repo);
  try {
    const change = { paths: changedPaths, truncated: cs.truncated, dropped: cs.dropped };
    if (!changedPaths.some((p) => p.startsWith(rootRel))) return codeReportFrom(rootRel, change, { skipped: [], listTruncated: false }, null);
    const { files, skipped, listTruncated } = await readRepoFiles(repo);
    return codeReportFrom(rootRel, change, { skipped, listTruncated }, mapFiles(files, skipped, listTruncated));
  } catch {
    return failedCodeReport(rootRel, cs);
  }
}

/** counts of what was not read, by reason (fixed keys, numbers only). */
export function notReadCounts(r: CodeReport): Record<FileNotReadReason, number> {
  const out = Object.fromEntries(FILE_REASONS.map((k) => [k, 0])) as Record<FileNotReadReason, number>;
  for (const f of r.filesNotRead) out[f.reason]++;
  return out;
}

/** counts per CWE, in a stable order (our own words only: no repo text). */
export function codeCounts(findings: readonly LocalCheckHit[]): [string, number, LocalCheckHit["kind"]][] {
  const m = new Map<LocalCheckHit["kind"], number>();
  for (const f of findings) m.set(f.kind, (m.get(f.kind) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => [LOCAL_TEXT[k].cwe, n, k]);
}

/** Fixed text, counts only (never a file name or other repo text: a CI log or a public PR comment). Undefined when the
 *  run was complete. */
export function codeGapLine(r: CodeReport): string | undefined {
  if (r.state === "failed") {
    return "Code checks on the changed routes did not run (they failed), so a count of 0 here does not mean the changed code is clean. Run `xwatch check` to check the app.";
  }
  if (r.state !== "incomplete") return undefined;
  const parts: string[] = [];
  if (r.filesNotRead.length) parts.push(`${r.filesNotRead.length} changed file(s) not read`);
  if (r.notRead.length) parts.push(`${r.notRead.length} changed route(s) not read`);
  if (r.changeTruncated) parts.push("the change list was cut short");
  if (r.changeDropped) parts.push(`${r.changeDropped} changed path(s) skipped (outside the scan folder or too long)`);
  if (r.listTruncated) parts.push("the repo has more files than one run reads");
  return `Code checks on the changed routes are incomplete: ${parts.join("; ")}. The count above covers only what was read; it does not mean the rest is clean.`;
}

/** The "detected, not proven" line (terminal and PR comment), counts only. Undefined with no findings. */
export function codeDetectedLine(r: CodeReport): string | undefined {
  if (!r.findings.length) return undefined;
  return `Detected, not proven: the local code checks flagged ${r.findings.length} route(s) in the changed files (${codeCounts(r.findings).map(([cwe, n]) => `${cwe} x${n}`).join(", ")}). Nothing was attacked; \`xwatch check\` shows file, line and the fix.`;
}

/** true when the report has anything to show (it ran on a changed route, found something, or did not read something). */
export function codeHasNews(r: CodeReport): boolean {
  return r.routesInChange > 0 || r.findings.length > 0 || r.state !== "ok";
}

export function codeDetectedNotes(r: CodeReport): DetectedNoteIn[] {
  return r.findings.map((h) => {
    const t = LOCAL_TEXT[h.kind];
    return {
      ruleId: `xwatch-code/${h.kind}`, title: t.title, cwe: t.cwe, fix: [...t.fix], uri: r.rootRel + h.file, startLine: h.line,
      resource: `${h.method} ${h.path}`, tag: "local-code-check", ...(h.weak ? { detail: "Possible: a check was seen in this handler" } : {}),
    };
  });
}

/** The --json block of `xwatch scan` (local output: file and line included). */
export function codeJson(r: CodeReport) {
  return {
    detectedNotProven: true,
    state: r.state,
    routesInChange: r.routesInChange,
    findings: r.findings.map((h) => ({ ...h, cwe: LOCAL_TEXT[h.kind].cwe, title: LOCAL_TEXT[h.kind].title, fix: [...LOCAL_TEXT[h.kind].fix] })),
    notRead: r.notRead,
    filesNotRead: r.filesNotRead,
    notReadCounts: notReadCounts(r),
    changeTruncated: r.changeTruncated,
    changeDropped: r.changeDropped,
    listTruncated: r.listTruncated,
    ...(codeGapLine(r) ? { gap: codeGapLine(r) } : {}),
  };
}

/** The MCP view: repo-controlled text (method, path, file) cleaned and capped like `changed.files`. */
export function codeMcpView(r: CodeReport, clean: (s: unknown, max?: number) => string, maxList: number) {
  return {
    detectedNotProven: true,
    state: r.state,
    routesInChange: r.routesInChange,
    detected: r.findings.length,
    findings: r.findings.slice(0, maxList).map((h) => ({
      kind: h.kind, cwe: LOCAL_TEXT[h.kind].cwe, title: LOCAL_TEXT[h.kind].title, fix: [...LOCAL_TEXT[h.kind].fix],
      method: clean(h.method, 10), path: clean(h.path, 200), file: clean(r.rootRel + h.file, 200), line: Number(h.line) | 0, ...(h.weak ? { weak: true } : {}),
    })),
    more: Math.max(0, r.findings.length - maxList),
    routesNotRead: r.notRead.length,
    notReadCounts: notReadCounts(r),
    changeTruncated: r.changeTruncated,
    changeDropped: r.changeDropped,
    listTruncated: r.listTruncated,
    ...(codeGapLine(r) ? { gap: codeGapLine(r) } : {}),
  };
}
