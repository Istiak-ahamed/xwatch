# XWatch by Xtarwall

XWatch is a free, open-source security check for your app and every change you make to it. It maps the app on your
machine, lists the weak spots it suspects and gives your coding agent the steps to fix them. It raises an alert only
when a test reproduced the problem: no exploit, no alert.

This plugin adds the XWatch MCP server to Claude Code. The server runs on your machine and Claude Code starts it with
`npx -y @xtarwall/xwatch@0.2.13 mcp`.

## Install

You need Node.js 22.6 or newer. In your shell:

```bash
claude plugin marketplace add xtarwall/xwatch
claude plugin install xwatch@xtarwall
```

There is nothing to configure. Start a session in your project and ask: "Check this app with XWatch."

## What it may read

XWatch scans only the folder you opened Claude Code in, and that folder must be a git repository. If you open a
subfolder of a repository, the app check refuses, because it reads the whole repository. Open the repository's top
folder instead.

## What it runs and connects to

- **Runs:** the npm package `@xtarwall/xwatch` (AGPL-3.0-only, source at https://github.com/xtarwall/xwatch). `npx`
  downloads it from npm the first time.
- **Xtarwall's free brain:** off until you say yes once. After that, the app check sends a coded summary of your app:
  no code, no file names and no route names. `npx @xtarwall/xwatch brain off` takes the yes back. What is received and
  kept: https://xtarwall.com/privacy/ (section 3.2A).
- **AI providers:** none unless you set your own key and a run budget. XWatch then calls that provider from your machine.
- **Active tests:** off. They run only against one target you name, with a written scope grant
  ([CONSENT.md](https://github.com/xtarwall/xwatch/blob/main/CONSENT.md)).

## Tools

- `xtarwall_check_app`: maps the app and returns the suspected weak spots with fixes and what was not assessed.
- `xtarwall_scan_changes`: checks what changed in the repository before you push.
- `xtarwall_add_xdefend`: the steps to add XDefend, the free in-app request guard. It edits nothing itself.
- `xtarwall_get_findings`: the last scan's findings, redacted.
- `xtarwall_explain_finding`: what one finding's state means and what to do next.
- `xtarwall_status`: model mode, budget, grants, ledger state and the brain's state.

Questions and bugs: https://github.com/xtarwall/xwatch/issues
