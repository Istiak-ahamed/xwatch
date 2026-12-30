/**
 * The Claude Code marketplace (.claude-plugin/marketplace.json) and its one plugin (plugins/xwatch) stay in step with
 * package.json: same version, the npm package pinned to it, scans limited to the open project, every MCP tool listed.
 * `claude plugin validate --strict .` is the full format check; it needs Claude Code, so it is a release step, not a test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../src/mcp/server.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");
const pkg = JSON.parse(read("package.json"));
const market = JSON.parse(read(".claude-plugin", "marketplace.json"));

test("marketplace: one entry whose name and folder match the plugin's own manifest", () => {
  assert.equal(market.name, "xtarwall");
  assert.equal(market.plugins.length, 1);
  const [entry] = market.plugins;
  assert.equal(entry.source, "./plugins/xwatch");
  assert.ok(existsSync(join(ROOT, entry.source, ".claude-plugin", "plugin.json")));
  assert.equal(JSON.parse(read("plugins", "xwatch", ".claude-plugin", "plugin.json")).name, entry.name);
  assert.equal(entry.version, undefined, "plugin.json is the one place that carries the version");
});

test("plugin: package.json's version and licence, the npm package pinned to it, scans limited to the open project", () => {
  const plugin = JSON.parse(read("plugins", "xwatch", ".claude-plugin", "plugin.json"));
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.license, pkg.license);
  assert.equal(read("plugins", "xwatch", "LICENSE"), read("LICENSE"));
  assert.deepEqual(JSON.parse(read("plugins", "xwatch", ".mcp.json")).mcpServers, {
    xwatch: { command: "npx", args: ["-y", `${pkg.name}@${pkg.version}`, "mcp"], env: { DH_MCP_ALLOWED_ROOTS: "${CLAUDE_PROJECT_DIR}" } },
  });
});

test("plugin README: the version it runs, and every MCP tool by name", () => {
  const readme = read("plugins", "xwatch", "README.md");
  assert.ok(readme.includes(`${pkg.name}@${pkg.version} mcp`));
  assert.deepEqual([...readme.matchAll(/^- `(xtarwall_\w+)`/gm)].map((m) => m[1]).sort(), TOOLS.map((t) => t.name).sort());
});
