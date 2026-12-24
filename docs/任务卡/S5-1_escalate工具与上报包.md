# S5-1 · escalate 工具与上报包

- **层**：Host
- **阶段**：S5
- **依赖**：S4-1（`spawn.ts`/`node-tools.ts` 的注册与观察机制）
- **状态**：⬜

> **⚠ 前提变更（2026-12-24，S0-2）**：`escalate` 有两种实现，**优先 (a)**：(a) 不注册自定义工具，把上报纳入 `outputSchema`（`outcome: 'escalate'` + `reason/attempted/partial`），子代理用内置 `structured_output` 一次性提交，runner 从 `result.structured` 读；(b) 注册自定义 `escalate` 工具（U3 已验证可注册）用于"子代理想在继续工作前先上报"的场景。MVP 只做 (a)。另：`stopReason` 非 `completed` 也视为自动上报。详见 `docs/02` §5–§6。

## 目标

给 runner 子代理注册第二个工具 `escalate(reason, attempted, partial_output)`，子代理自述搞不定时调用；runner 收到后组装**上报包**（`EscalationPacket`），节点进入 `escalated` 并记录到 `node.escalations[]`。本卡**不做决策**：记录后按"无可用上层"处理为 `failed`，S5-2 接入监督层后替换为链式处理。

## 必读

- `docs/01` D5、§3「上报包」；`docs/02` §3（`EscalationPacket`/`Decision`）、§6（冒泡协议）
- S4-1 产出记录（工具注册实际方式）

## 产出

```
packages/ai-node/src/host/
  node-tools.ts        + makeEscalate(runId, nodeId, onEscalate)
  escalation.ts        buildPacket(run, node, { reason, attempted, partialOutput }): EscalationPacket
                       recordEscalation(run, node, packet): 推入 node.escalations，status='escalated'
  prompts.ts           「产出要求」追加：无法完成时调用 escalate 并写清 原因 / 已尝试 / 部分产出
  runner.ts            onEscalate 回调：S5-2 之前 → recordEscalation 后 status='failed', error='需上层决策（监督层未接入）'
```

## 实现要点

1. **工具定义**（按 `docs/03` tool-design 原则：行为不写实现、规则放参数）：
   ```
   escalate(reason: string, attempted: string, partial_output?: string)
     reason: 为什么无法完成（具体阻塞点，一句话）
     attempted: 已经尝试过什么（简述）
     partial_output: 已有但不完整的产出（可空）
   ```
   返回：「已上报，等待上层决策」。
2. **观察**：与 `submit_output` 同一路径（U3 记录的方式）；调用后 resolve 终结 Promise，并带上 `kind:'escalate'`。
3. **上报包**：`buildPacket` 从 Run 取 `role/task/upstream(已完成上游 output)/budget(used 从 node.steps、elapsed、token 若有)/layer = node.escalations.length`。**截断**：每个 upstream.output ≤ 4000 字、partial ≤ 4000 字，超出保留头尾并标注「…（已截断 N 字）」。
4. **`escalated` → 终态（本卡临时）**：`recordEscalation` 后 `node.status='failed'`、`node.error='需上层决策（监督层未接入）'`；下游 skipped。S5-2 会在此处接入。
5. **提示词**：「产出要求」段改为：
   > 完成后调用 `submit_output(content)` 提交产出。若确实无法完成（缺信息、缺权限、反复失败、超出能力范围），调用 `escalate(reason, attempted, partial_output)` 如实说明，不要编造结果。
6. 子代理在调用 `escalate` 后若继续输出，忽略（以工具调用为准）。

## 验收

- [ ] 提示词让子代理"故意上报"（如任务写「请立即 escalate，原因写"测试"」）→ 节点 `escalated` 角标出现，随后 `failed`，error 文案正确。
- [ ] `run.get` 返回的 `node.escalations[0]` 含 `layer:0`、`reason`、`at`，且 Run 里能找到上报包（临时挂在 `escalations[0].packet`，S6-2 决定是否持久化）。
- [ ] 上报包含上游产出且按长度截断。
- [ ] 正常任务不受影响（`submit_output` 仍正常）。
- [ ] 子代理既不调 `submit_output` 也不调 `escalate` 就结束 → 仍是 `no_submit` 路径。

## 风险与退路

- 模型滥用 `escalate`（遇到一点困难就上报）：S5-3 加预算与计数护栏；提示词里强调"确实无法完成"。

## 产出记录（完成后填）

- 工具参数最终形态：
- 上报包挂载位置：
- 给下游卡的提醒（S5-2 的接入点函数名）：
