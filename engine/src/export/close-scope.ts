/**
 * May this `xwatch check --upload` run close fixed findings? (AUTO-SEC-W13H item 2, review PR #50 finding 1)
 *
 * Record Ids carry no branch, so a run on any branch other than the default one would close the default branch's real
 * findings just because that branch deleted or changed the file. So closing happens only:
 *   - on the DEFAULT branch, as the CI says it (GitHub Actions: GITHUB_REF vs the event's repository.default_branch;
 *     GitLab: CI_COMMIT_BRANCH vs CI_DEFAULT_BRANCH), or
 *   - when the caller passes `--close-fixed` (they promise this run is the default branch's full check).
 * NEVER on a pull-request / merge-request run, not even with `--close-fixed`. An unknown CI, an unknown ref or a run
 * outside CI closes nothing without the flag (fail closed: Rules.md 1).
 */
import { open } from "node:fs/promises";

export type Env = { [k: string]: string | undefined };
export type CloseScope = { ok: true } | { ok: false; why: string };

const HINT = "pass --close-fixed on your default branch's full run to close fixed findings";
const MAX_EVENT_BYTES = 8 * 1024 * 1024;

/** A pull-request / merge-request run on a CI we know, else undefined. */
export function pullRequestRun(env: Env): string | undefined {
  const ev = env.GITHUB_EVENT_NAME;
  if (env.GITHUB_ACTIONS === "true" && (ev === "pull_request" || ev === "pull_request_target")) return `a GitHub ${ev} run`;
  if (env.GITLAB_CI && (env.CI_PIPELINE_SOURCE === "merge_request_event" || env.CI_MERGE_REQUEST_IID)) return "a GitLab merge-request run";
  if (env.BITBUCKET_PR_ID) return "a Bitbucket pull-request run";
  if (env.TF_BUILD && (env.SYSTEM_PULLREQUEST_PULLREQUESTID || env.BUILD_REASON === "PullRequest")) return "an Azure Pipelines pull-request run";
  if (env.CIRCLE_PULL_REQUEST) return "a CircleCI pull-request run";
  if (env.BUILDKITE_PULL_REQUEST && env.BUILDKITE_PULL_REQUEST !== "false") return "a Buildkite pull-request run";
  if (env.CHANGE_ID && env.JENKINS_URL) return "a Jenkins pull-request run";
  return undefined;
}

async function githubDefaultBranch(path: string | undefined): Promise<string | undefined> {
  if (!path) return undefined;
  try {
    const fh = await open(path, "r");
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > MAX_EVENT_BYTES) return undefined;
      const j = JSON.parse(await fh.readFile({ encoding: "utf8" })) as { repository?: { default_branch?: unknown } };
      const b = j?.repository?.default_branch;
      return typeof b === "string" && b !== "" ? b : undefined;
    } finally { await fh.close(); }
  } catch { return undefined; }
}

export async function closeScope(env: Env, closeFixed: boolean): Promise<CloseScope> {
  const pr = pullRequestRun(env);
  if (pr) return { ok: false, why: `${pr} never closes findings (record Ids carry no branch, so it would close the default branch's)` };
  if (closeFixed) return { ok: true };
  if (env.GITHUB_ACTIONS === "true") {
    const def = await githubDefaultBranch(env.GITHUB_EVENT_PATH);
    if (def && env.GITHUB_REF === `refs/heads/${def}`) return { ok: true };
    return { ok: false, why: def ? `this run is not on the default branch (${def}), so nothing was closed` : `the default branch is unknown, so nothing was closed (${HINT})` };
  }
  if (env.GITLAB_CI) {
    if (env.CI_COMMIT_BRANCH && env.CI_DEFAULT_BRANCH && env.CI_COMMIT_BRANCH === env.CI_DEFAULT_BRANCH) return { ok: true };
    return { ok: false, why: env.CI_DEFAULT_BRANCH ? `this run is not on the default branch (${env.CI_DEFAULT_BRANCH}), so nothing was closed` : `the default branch is unknown, so nothing was closed (${HINT})` };
  }
  return { ok: false, why: `this run's branch is not known to be the default one, so nothing was closed (${HINT})` };
}
