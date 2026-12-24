# @local/ai-node

DeepSeek Harness bundle: **AI node graph** — orchestrate tool-using AI agents on a DAG with tiered escalation (supervisor AIs, then the human). Workspace docs: [`AGENTS.md`](../../AGENTS.md), `docs/`.

## Status

S0-1 — skeleton and installation probe. The Host half appends a marker line on activation (`.spike/host-apply.log` in the workspace, probe only); the Client half registers a small SVG probe under the composer (`conversation.composer.dock`).

## Develop

```powershell
node packages/ai-node/build.mjs      # rebuild index.js (Host, ESM) and client.js (Client, loader envelope)
```

Then reinstall the linked bundle with `plugin_manager` `install_bundle` (target: this directory). React is supplied by the browser module table — never install or bundle it.
