Build the Smithery bundle (tested 31 Dec 2026 for 0.2.13). The server is one file, `plugins/xwatch/server/xwatch-mcp.mjs`.

    S=$(mktemp -d)
    cp mcpb/manifest.json plugins/xwatch/.claude-plugin/icon.png plugins/xwatch/server/xwatch-mcp.mjs \
       plugins/xwatch/server/THIRD-PARTY-LICENSES.txt plugins/xwatch/LICENSE "$S"/
    npx -y @anthropic-ai/mcpb validate "$S/manifest.json"
    npx -y @anthropic-ai/mcpb pack "$S" xwatch.mcpb

Bump `version` here with every release, with the plugin. Publish (needs a Smithery sign-in, done by the owner):
`npx -y @smithery/cli auth login` then `npx -y @smithery/cli mcp publish ./xwatch.mcpb -n xtarwall/xwatch`.
