/**
 * DH_CANDIDATES accepts a local absolute path on every OS, including Windows drive-letter paths
 * that Node's ESM loader rejects unless converted with pathToFileURL().
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWatchConfig } from "../src/mcp/watch.ts";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "mcp-candidates.fixture.ts");

test("DH_CANDIDATES loads a valid module from an absolute path (including Windows drive paths)", async () => {
  const cfg = await loadWatchConfig({ DH_CANDIDATES: FIXTURE, DH_TARGET: "fixture.local" });
  assert.ok(cfg.candidates.length > 0);
});
