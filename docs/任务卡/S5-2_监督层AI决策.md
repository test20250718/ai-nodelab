# S5-2 · 监督层 AI 决策

- **层**：Host
- **阶段**：S5
- **依赖**：S5-1（`onEscalate` 接入点、上报包）、S0-2（U1/U2 的续聊/生成签名）
- **状态**：⬜

> **⚠ 前提变更（2026-12-24，S0-2）**：`supervisorDecide` 用 `ctx.subagents.startActivation({ provider:'spawn', delivery:'caller', outputSchema: <Decision 的 JSON Schema>, parent: rootAgent, … })`，`result.structured` 即 Decision（不再需要自定义 `decide` 工具）。`guide` → `ctx.subagents.sendMessage(rootAgent, childId, [{type:'text',text}], {signal})`，然后等下一次 `subagent/end`(childId) 取产出；`reassign` → `ctx.subagents.interrupt(childId, { kind:'user' })` 后重生。`docs/02` §6 已更新。

## 目标

接入冒泡链的 **AI 层**：节点上报后，把上报包交给"监督者"（一次性 AI 调用），监督者只能通过 `decide` 工具作答；runner 按决定执行 **指导重试 / 换配置重生 / 继续上冒**。本卡用硬编码默认链 `[ {ai}, {human} ]`，`human` 层暂按 `failed` 处理（S6-1 接入）；链可配置在 S6-2。

## 必读

- `docs/02` §6（冒泡协议）、§3（`Decision`、`EscalationChain`）
- S5-1 产出记录；S0-2 产出记录（`subagents/prompt` 续聊、生成参数）
- `$DOC/tool-design.md`

## 产出

```
packages/ai-node/src/host/
  escalation.ts      + onEscalate(run, node, packet)：按 docs/02 §6 的伪码实现链
  supervisor.ts      supervisorDecide(layer, packet): Promise<Decision>
                     —— 一次性子代理或 ctx.llm 调用；工具 decide(action, guidance?, model?, role?, task?, reason?)
  chain.ts           DEFAULT_CHAIN = { maxEscalations: 3, layers: [{kind:'ai', model:'', role: 默认监督者角色}, {kind:'human'}] }
  runner.ts          用 onEscalate 替换 S5-1 的临时终态；实现 applyDecision 的三分支
```

## 实现要点

1. **监督者调用**：优先用与 runner 子代理相同的生成机制（一次性、不续聊、最便宜可用模型；`layer.model` 为空则继承）；若 U1/U2 显示一次性生成代价大，退路为 `ctx.llm` 直接请求（inspect `ctx.llm` 的 API）。
2. **监督者提示词**：
   ```
   [system] {layer.role || 默认：你是 AI 工作流的第 {L+1} 级监督者。你只拿到下属的上报包，看不到完整对话。你的职责是给出可立即执行的下一步；信息不足时选择 give_up。只能通过 decide 工具作答。}
   [user] 上报包（JSON 或分节文本）+ 可选项说明
   ```
3. **`decide` 工具**参数：`action: 'guide'|'reassign'|'give_up'`；`guide` 需 `guidance`（给下属的具体指导，≤ 2000 字）；`reassign` 可带 `model/role/task`（空 = 不变）；`give_up` 需 `reason`。监督者调用后结束；未调用 → 视为 `give_up`（reason: 监督者未决策）。
4. **applyDecision**：
   - `guide` → `subagents/prompt(child, guidance)`（续聊，子代理保留上下文）；`node.status='running'`；`node.escalations[L].decision = decision`；重新等待终结信号。
   - `reassign` → 中断旧子代理；`node.args` 按传入字段覆盖到 **Run 的 graphSnapshot**（不改原图）；重新 `spawnChild`；`status='running'`。
   - `give_up` → `recordEscalation` 下一层：`layer+1 >= chain.layers.length` 或 `escalations.length > maxEscalations` → `status='failed'`, `error='冒泡链耗尽：{reason}'`；否则递归 `onEscalate(packet.layer+1, reason 合并)`。
   - `layer.kind==='human'`（本卡）→ `status='failed'`, `error='需人工决策（人工层未接入）'`。
5. **状态**：决策期间 `node.status='escalated'`，角标「冒泡 L{L+1}」。
6. 决策与指导全文写进 `node.escalations[L]`，供结果面板回看。

## 验收

- [ ] 场景 A（指导重试）：子代理上报"缺少输入格式要求" → 监督者 `guide` → 子代理续聊后 `submit_output` → 节点 `done`；`escalations[0].decision.action==='guide'`。
- [ ] 场景 B（重生）：监督者 `reassign(role=…)` → 旧子代理中断、新子代理生成（新 `childSessionId`，旧的保留在 `escalations[0].previousChildSessionId`）→ `done`。
- [ ] 场景 C（上冒到人）：监督者 `give_up` → 进入 human 层 → 节点 `failed`，error「需人工决策」。
- [ ] 场景 D（链耗尽）：连续 4 次上报（maxEscalations=3）→ `failed`「冒泡链耗尽」。
- [ ] 决策期间卡片显示「冒泡 L1」角标。
- [ ] 监督者未调用 `decide` → 按 give_up 处理，不挂起。

## 风险与退路

- 监督者调用成本/时延：包已截断；默认选最便宜模型；一次决策 < 30 s。超时 60 s → give_up（reason: 监督者超时）。
- `subagents/prompt` 续聊对 one-shot 子代理不可用（U1 结论）：`guide` 退化为 `reassign(task = 原 task + '\n\n上级指导：' + guidance)`。

## 产出记录（完成后填）

- 监督者调用方式：
- 续聊 API：
- 给下游卡的提醒（S6-1 替换 human 层分支的位置、S6-2 读取 chain 的位置）：
