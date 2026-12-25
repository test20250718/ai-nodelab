# S5-1 · escalate 工具与上报包

- **层**：Host
- **阶段**：S5
- **依赖**：S4-1（`spawn.ts`/`node-tools.ts` 的注册与观察机制）
- **状态**：✅ 2026-12-25（用户真实运行端到端跑通，见产出记录）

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

- **日期**：2026-12-25。**状态**：✅ 117/117（runner 新增 4 条：human 层挂起/答复/续聊完成、二次挂起与超限失败、stop 唤醒挂起节点 + 无 question 仍失败 + 续聊投递失败、上报包截断；graph-model `parseNodeOutput` 加 `question` 断言）；tsc 零错误；build；apply-smoke done；render-smoke 八态 ok（新增「待决策弹窗」）；重载 `applied`。**真实运行的弹窗与续聊由用户目视**。
- **触发背景**：用户实测「需求确认」节点卡住——子代理调 `ask_user_question` 被 DSH 拒（`DELEGATED_CALLER`，**F64**），转而 `send_message` 给根代理、`wait_agent` 等回复，永远等不到。**根因是 S6-1 卡的前提错了**（"子代理调 `ask_user_question`"在 DSH 里不可能），不是子代理的错。
- **工具参数最终形态**：按卡顶"前提变更 (a)"——**不注册自定义 `escalate` 工具**，走内置 `structured_output`：`NODE_OUTPUT_SCHEMA` 加 `question: string`；`parseNodeOutput`：`escalate` 时 `question` 兼作 `reason` 的缺省。**提示词**（`OUTPUT_REQUIREMENT`）新增两条：要确认就 `escalate` + `question` 然后结束本轮，答复会作为新消息发来；**不要**用 `ask_user_question`/`send_message`/`wait_agent` 等人。
- **上报包挂载位置**：`NodeRun.escalations[L].packet`（`EscalationPacket`，`host/escalation.ts buildPacket`）：runId/nodeId/nodeTitle/role/task/upstream[]（按入边，过滤空产出）/attempted/reason/**question**/partialOutput/layer；upstream 与 partial 经 `truncate`（头尾各半、≤4000 字、中间标「已截断 N 字」）。
- **冒泡链 human 层（本卡一并做了 S6-1 的 Host 半边，因为不做它弹窗无从谈起）**：`Runner.runAgent` 改成**尝试循环**——每次 `spawn` 一个新子代理等 `activation.result`；`escalate` 且 `question` 非空 → `parkForHuman`（`escalations.length >= maxEscalations` 则不挂、按失败结算；layer = 链里第一个 `human` 层，默认链为 1）→ 节点 `waiting_human`、立即持久化 → 挂在 `parked` Map 等 `Runner.answer(runId, nodeId, text)`。`answer`：记录 `decision {action:'answer', answer}` → 节点回 `running` → 唤醒循环 → **用新子代理重跑该节点**（F66）：prompt = `nodePrompt` + `continuationPrompt`（「上一轮请示与人的答复」：question / reason / partial / answer + 「不要再问同一个问题」），新 `childName`（旧子会话留在目录里），`NodeRun.childSessionId` 指向最新一次；新结果 `done` 则节点完成、下游继续，再带 `question` 则再挂（计入 `escalations`，超 `maxEscalations` 失败）；`stop()` 会唤醒挂起节点（`STOPPED`）。不带 `question` 的 `escalate` 保持原行为（`failed: ESCALATE: <reason>`）。**第一版试图 `sendMessage` 续聊同一子会话，实测被 `INPUT_CLOSED` 拒**（F65）——带 `outputSchema` 的子代理提交后输入永久关闭。`ChildObservers.onStructured`（`tools/result` 截获 `structured_output` 参数）保留为诊断。
- **Remote**：新增 `aiNode/runAnswer` `{ runId, nodeId, answer }` → `{ run }`（`NOT_WAITING`/`BAD_ANSWER`/`NOT_FOUND`/`UNAVAILABLE`）。
- **Client（S6-1 的弹窗）**：`panels/DecisionDialog.tsx`——`waiting_human` 节点自动弹（宽版 Modal，`‹ n/N ›` 翻页）：节点标题 + 「冒泡 L{n}」、**它想确认的事**（question，缺则 reason）、折叠的「为什么停下来 / 已经做了什么 / 目前的产出」、答复 Textarea、「答复并继续」（`runApi.answer` → `track` 返回的 run）/「稍后再说」（按 `escalations.length` 记住已关闭，新一次上报再弹）；失败红字。`runApi.answer`、`waitingNodes(run, graph)`、locale `decision.*`/`run.error.NOT_WAITING`。**人永远不直接跟子会话说话**（F20）。
- **用户真实运行（2026-12-25 14:38）→ ✅ 冒泡链端到端跑通**：run `r_my2mb8dzt0td` `done`，250 s，5 节点全 done。n2（需求确认）第 1 步即 `escalate`，`question` 571 字（结构化确认单：原文 / 详细需求 / 初稿 / 选项 A–E / 确认后动作）→ 弹窗 → 用户答「可以」→ `decision=answer` → **重跑 6 步完成**，产出首行「按已确认口径：七言古体、8 行、清新明快…」——**按决定执行、没有再问**；n3（需求分解）/n5（写作润色，9/9 验收）拿到确认后的产出，n4 output 汇总成 8 行七言。`escalations.length=1`，无 warning。**F66（重跑）真实验证**。
- **此前两次失败的真实记录**（保留供排查参考）：① 14:04 子代理调 `ask_user_question` 被拒 → `send_message` + `wait_agent` 空转（F64，提示词未改前）；② 14:23 冒泡/弹窗/答复都对，但 `sendMessage` 续聊被 `INPUT_CLOSED` 拒 → `START_FAILED: could not deliver the answer`（F65，改为重跑）。
- **给下游卡的提醒**：
  - **S5-2（监督层 AI）**：`parkForHuman` 现在**跳过 AI 层直接到 human**（注释标明）。接入点：在 `asked` 判断前先走 AI 层 `supervisorDecide`（`startActivation` + `DECISION_SCHEMA`）；`guide` 与 human 的 `answer` 同一机制——新子代理重跑 + prompt 追加「监督者的指导」（F66，不要用 `sendMessage`）；`reassign` 换 model/role/task 重跑；`give_up` 再 `parkForHuman`。
  - **S6-1**：卡顶加「⚠ 前提变更」——`ask_user_question` 路径作废（F64），弹窗与 `runAnswer` 已随 S5-1 落地；剩下：验收真实跑通、「进入对话回答」按钮（S4-3 的 `openChild`）、ResultPanel 里展示 `escalations` 历史。
  - **S6-2**：`EscalationRecord.question` 没单独存——在 `packet.question` 里；若要持久化到 chain 配置再决定。
