# AI node graph (ai-node)

Orchestrate tool-using AI agents on a node graph inside a DSH session. Every AI node is a full subagent conversation; nodes pass outputs along a DAG; a stuck node escalates — through supervisor AIs when enabled, finally to you — and re-runs with your answer.

## What it does

- **Author**: input / AI agent / output / note nodes, drag to wire, property panel for role, task (`{{nX}}` references upstream), model, toolset, budget, parallel safety.
- **Run and watch**: nodes run in order (read-only-safe ones in parallel); card states, flowing wires, steps / time / tokens, status-bar progress; double-click a node to open its conversation in the right sidebar.
- **Escalate to you**: a node reports → supervisor AI (optional, per node) → a dialog asks you → the node re-runs with your answer. Budget exhaustion and transient model errors take the same road instead of failing outright.
- **Recoverable**: pause / resume / stop; after a DSH restart the run shows as paused and can be resumed.
- **AI-authored graphs**: let the session's agent write one with the `ai_node_graph` tool, or paste JSON to import; one-click tidy layout.

## How to use

1. Open the "Node graph" tab in any session. The first graph is blank; the dropdown at the top opens the bundled "示例：需求分析 → 方案".
2. Pick a node type on the left, click the canvas to place it; drag from a node's right dot to another node's left dot to wire; select a node to fill in its role and task on the right.
3. Press "运行" (Run) → fill the input values → "开始". Pause / Stop live in the status bar; when the run ends a result window pops up and the right panel expands every node's output and escalation history.
4. When a node shows "待决策" (decision needed) a dialog appears: write your answer → "答复并继续". "稍后再答" only closes the dialog; the badge stays.

### Configuring the escalation chain

- **No supervisor by default**: escalations come straight to you.
- To let an AI filter first: node properties → "监督者" → switch on (optionally pick a supervisor model and write notes, e.g. "hand every requirement trade-off to me").
- Multiple layers: toolbar "冒泡链" adds AI layers per graph, picks each layer's model, sets the max escalations; the last layer must be "人" (human). "恢复全局默认" returns to the deployment config.
- Deployment default in the plugin's `config:` block of `cordis.patch.yml`: `escalationChain: { maxEscalations: 3, layers: [{ kind: ai, model: "", role: "…" }, { kind: human }], autoAnswerMinutes: 20 }`, `parallelCap: 3`. `autoAnswerMinutes`: with a recommendation on the table, how many minutes to wait for the human before answering with it (`null` = wait forever, `0` = at once); each graph's chain and each node can override it. `maxEscalations` (2026-01-01): past it an escalation skips the AI layers and goes to the human; neither it nor the layer count ever fails a node — past the last layer the human is asked again (stop the run to end it).

## Limits

- **Single process, shared working directory**: parallel nodes share one checkout; do not mark writing nodes "read-only safe".
- **Resume is a re-run, not a continuation**: an interrupted node is re-run as a fresh subagent (carrying what it had produced); finished nodes are kept.
- **Supervisors are opt-in** (decision D11); only nodes with the switch on pass through AI layers, whatever the chain holds.
- **Needs DSH's subagent capability** (`subagents` service); without it the Run button reports the agent service is unavailable.
- The token cap in a node's budget is a **per-request** limit (≤ 65536), not a node total; token usage is not available yet, so budget guards cover steps / repeated calls / time only.
- The graph stays editable while a run is live (the run uses its start-time snapshot).

## Known issues

1. Card summary (9.5px) and badges (9px) get dense for CJK at small zoom; the badge is the only text signal for "decision needed" / "paused".
2. Default node titles ("输入", "AI 代理"…), the default input placeholder, the copy-name suffix and some validation messages are Chinese data and stay Chinese in the English UI.
3. Stop / Pause / Resume are small text buttons inside the status bar.
4. Keyboard can select nodes, place nodes and open conversations; **wiring still needs the mouse**.
5. Deleting a node has no confirmation beyond undo.
6. Layouts of graphs with dozens of nodes may still cross wires.
