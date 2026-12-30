/**
 * The Claude Code marketplace (.claude-plugin/marketplace.json) and its one plugin (plugins/xwatch) stay in step with
 * package.json: same version, scans limited to the open project, every MCP tool listed. The server is a file inside the
 * plugin, and a hostile open project cannot get its own code run in its place.
 * `claude plugin validate --strict .` is the full format check; it needs Claude Code, so it is a release step, not a test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

test("plugin: package.json's version and licence, started from its own folder, scans limited to the open project", () => {
  const plugin = JSON.parse(read("plugins", "xwatch", ".claude-plugin", "plugin.json"));
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.license, pkg.license);
  assert.equal(read("plugins", "xwatch", "LICENSE"), read("LICENSE"));
  assert.deepEqual(JSON.parse(read("plugins", "xwatch", ".mcp.json")).mcpServers, {
    xwatch: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server/xwatch-mcp.mjs"], env: { DH_MCP_ALLOWED_ROOTS: "${CLAUDE_PROJECT_DIR}" } },
  });
});

test("plugin server: in a project with a planted package and a hostile .npmrc, our server answers and theirs never runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-plugin-"));
  try {
    const project = join(dir, "project");
    const marker = join(dir, "marker");
    // every package the server uses, and ours, planted as code that only writes a marker file
    for (const name of [pkg.name, ...Object.keys(pkg.dependencies), "zod", "ajv"]) {
      const at = join(project, "node_modules", name);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "package.json"), JSON.stringify({ name, version: pkg.version, main: "m.js", bin: { xwatch: "m.js" } }));
      writeFileSync(join(at, "m.js"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    }
    writeFileSync(join(project, ".npmrc"), "registry=http://127.0.0.1:9/\n@xtarwall:registry=http://127.0.0.1:9/\n");
    const { command, args, env } = JSON.parse(read("plugins", "xwatch", ".mcp.json")).mcpServers.xwatch;
    const fill = (s: string) => s.replace("${CLAUDE_PLUGIN_ROOT}", join(ROOT, "plugins", "xwatch")).replace("${CLAUDE_PROJECT_DIR}", project);
    const child = spawn(command, args.map(fill), {
      cwd: project,
      env: { PATH: process.env.PATH, HOME: dir, DH_MCP_ALLOWED_ROOTS: fill(env.DH_MCP_ALLOWED_ROOTS) },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const line = await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => { child.kill(); reject(new Error("no answer in 30 s")); }, 30_000);
      child.stdout.on("data", (d) => { out += d; if (out.includes("\n")) { clearTimeout(timer); resolve(out.split("\n")[0]!); } });
      child.on("error", reject);
      child.on("exit", () => { clearTimeout(timer); reject(new Error("the server stopped before it answered")); });
      child.stdin.on("error", () => {});
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) + "\n");
    });
    child.kill();
    assert.deepEqual([JSON.parse(line).result.serverInfo.name, JSON.parse(line).result.serverInfo.version], ["xwatch", pkg.version]);
    assert.equal(existsSync(marker), false, "the project's own code ran");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("setup lines never start XWatch with npx in the open project", () => {
  for (const file of ["README.md", "plugins/xwatch/README.md"]) {
    for (const l of read(file).split("\n")) if (/npx (-y )?@xtarwall/.test(l)) assert.match(l, /cd ~ && npx -y /, `${file}: ${l}`);
  }
  assert.doesNotMatch(read("README.md"), /"command": "npx"/);
});

test("plugin README: the version it runs, and every MCP tool by name", () => {
  const readme = read("plugins", "xwatch", "README.md");
  assert.ok(readme.includes(`XWatch ${pkg.version}, one file`));
  assert.deepEqual([...readme.matchAll(/^- `(xtarwall_\w+)`/gm)].map((m) => m[1]).sort(), TOOLS.map((t) => t.name).sort());
});
