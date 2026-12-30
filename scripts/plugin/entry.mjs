// Entry of the Claude Code plugin's server (see build-plugin.mjs): the same code as `xwatch mcp`, with the `yaml`
// package inside the file, so nothing is looked up in a node_modules folder when it runs.
import * as yaml from "yaml";
import { useBundledYaml } from "../../engine/src/iac/yaml.ts";
import { startMcp } from "../../engine/src/mcp/entry.ts";

useBundledYaml(yaml);
await startMcp();
