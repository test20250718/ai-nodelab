# S5-2 · 监督层 AI 决策

- **层**：Host
- **阶段**：S5
- **依赖**：S5-1（`onEscalate` 接入点、上报包）、S0-2（U1/U2 的续聊/生成签名）
- **状态**：✅ 2026-12-25（真实监督者决策待用户目视，见产出记录）

> **⚠ 前提修订（2026-12-25，F65/F66）**：`guide` 不能 `sendMessage` 续聊（schema 子代理提交后 `INPUT_CLOSED`）——`guide`/`reassign`/`answer` 三种决定**都用新子代理重跑节点**；human 层已随 S5-1 落地（挂起等人），不再 `failed`。监督者通过 `Spawner.decide()` 用 `DECISION_SCHEMA` 一次性生成，`parseDecision` 读结果。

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

- **日期**：2026-12-25。**状态**：✅ 124/124（runner 新增/重写 7 条：give_up 上冒到 human 挂起、guide 重跑、reassign 换配置重跑、监督者四种"无决定"（off-schema / error / 启动失败 / 空 guidance）、链耗尽、human 层挂起→答复→完成、再问再挂、停止/重跑失败）；tsc 零错误；两个 smoke 过；重载 `applied`。**真实监督者决策由用户目视**。
- **前提修订（随 F65/F66）**：卡顶写的"`guide` → `sendMessage` 续聊"**不可行**（schema 子代理提交后 `INPUT_CLOSED`），三种决定**全部走重跑**：`guide` → 重跑 + prompt 追加「【上级指导】…」；`reassign` → 重跑 + 覆盖 model/role/task（`overriddenPrompt` 用同一上游 outputs 解析新 task 的模板；model 走 spawner）；`give_up` → 原因并入 packet，走下一层。human 层已随 S5-1 落地，不再 `failed`。
- **监督者调用方式**：`Spawner.decide(spec)`——与 `spawn` 共用 `DshSpawner.activate()`，但 `outputSchema = DECISION_SCHEMA`、**不装节点观察器**（它不是节点的子代理）、名字 `sup-<nodeId>-<suffix>`、目录标签 `supervisor · <节点标题>`、`maxSteps = 6`。`supervisorDecide()`（`host/supervisor.ts`）**永不抛**：`stopReason !== 'completed'` 或 `parseDecision` 得 `undefined` → `give_up`，reason 写明原因（「监督者未给出有效决定」/「监督者未完成（error：…）」/「监督者无法启动（START_FAILED: …）」）。提示词 `supervisorPrompt`：分节文本（节点/角色/任务/上游输入/原因/请示/已尝试/部分产出）+ 三选一说明，**明确"请示本质是需要人拍板 → give_up"**（避免监督者替人做需求确认）。
- **链遍历**（`Runner.escalate`）：`layer = escalations.length`（第 n 次上报从第 n 层开始，与 docs/02 §6 一致）；`ai` 层 → 记 `escalated`（角标「冒泡 L{n+1}」）→ `supervisorDecide` → `recordDecision`（写 `escalations[L].decision` + `supervisorSessionId`）；`human` 层 → 记 `waiting_human` → `park` 等 `answer()`；`layer >= layers.length || >= maxEscalations` → `failed: ESCALATE: 冒泡链耗尽：<最后原因>`。`give_up` 的 reason 会覆盖 packet.reason 往下传。`Runner.start(…, { chain })` 可覆盖链（S6-2 的配置入口；`RunStore.create` 本就支持）。
- **续聊 API**：不用（F65）。重跑用 `childName` 取新名字；旧子会话留在目录。
- **用户手测反馈（2026-12-25 15:20）**：① 看到「冒泡 L1」角标但没留意顺序；② **找不到监督者子会话**。排查：监督者 `stopReason:'error'`（`give_up: 监督者未完成（error）`）——日志显示它**一步没走就结束**，`assistant/attempt.finish.reason` 是 `400 [1210][max_tokens参数非法：限制数值范围[1,131072]]`：监督者继承了节点 `maxTokens=200000`，而它走会话默认路由 glmxx（上限 131072）→ **F67**。监督者其实在父会话目录里（`subagent/catalog` #71），但标签 `supervisor · 需求确认`、名字 `node-sup-n2-…` 和普通节点子代理混在一起。**修**：监督者固定 `SUPERVISOR_MAX_TOKENS=8192`；graph-model `SAFE_MAX_TOKENS=65536` + 默认值 + `BAD_BUDGET` 校验 + `fromJSON` clamp + Host clamp（否则不选模型的 agent 节点也会撞同一堵墙）；监督者标签改 `🔍 监督者 · <节点>`、名字 `node-supervisor-<id>-…`；ResultPanel 展开节点显示**冒泡历史**（每层：L{n} · 监督者指导/换配置/上冒 · 你的答复 + 详情）和「看监督者」按钮（直接打开监督者对话，不用去目录里找）。单测 126/126。**追问（15:30）「目录里还是找不到 supervisor · 需求确认，只有 AI 代理的节点」**：核实父会话日志 `subagent/catalog` #71 确有该条目（Host 侧目录投影 `catalog.ts` 不过滤；Client `SubagentHeaderLineage` 也不过滤）——所以是**淹没**：它前后被 3 个「需求确认/需求分解/执行」夹着，而且那次监督者秒挂没跑任何步、在菜单里连"已完成"标记都没有。且改标签后用户还没跑过。**结论：不依赖头部菜单找监督者**——入口做进节点图自己：`DecisionDialog` 顶部显示「监督者上冒 · 需求确认需由人拍板 [看监督者]」块（`supervisorLayers`），ResultPanel 展开节点有冒泡历史 + 「看监督者」。render-smoke 待决策场景加监督者层断言（`supervisors=1 openSupervisor=1`）。
- **用户真实运行（2026-12-25 15:36）→ ✅ 监督层链路跑通（在监督者失败的情况下）**：「确实有监督」，监督者被 glm 配额拒绝（`429 rate_limit_error(1308) 已达到 5 小时的使用上限，19:20 重置`）→ 自动 `give_up` → 弹窗给用户 → 答「A」→ n2 重跑 4 步完成 → 下游继续。**韧性验证**：监督者不可用时流程不卡死、不误判，照常上冒到人。**顺手修**：此前 reason 只有「监督者未完成（error）」——`decide()` 没监听 `agent/error`（F59），429 文本丢了 → 给监督者装轻量观察器截获错误文本，`briefFailure()` 把 provider JSON 信封缩成「429 rate_limit_error(1308) [1308][…]」，弹窗里能看到真实原因与重置时间。单测 127/127（含真实 429 文本）。**待 19:20 配额重置后看监督者真正给出决定**（期望 `give_up: 需求确认需由人拍板`）。
- **用户提议（2026-12-25 16:35）「监督者应该在节点属性里暴露出来，让我选模型和注意事项，现在是内置的」→ 已做**。今天两次实测印证了必要性：内置监督者走会话默认路由（glmxx）撞了配额；而"该不该替人确认"明显因节点而异。**设计**：`AgentArgs.supervisor: { model: '', notes: '' }`（graph-model；`fromJSON` 给旧图补默认）——**按节点配**而不是按图配（比 S6-2 的链配置更贴身）。属性面板 AI 节点表单末尾加可折叠段「监督者（这个节点上报时谁来裁决）」：模型下拉（复用 `models`，空 = 跟随冒泡链/会话默认）+ 注意事项 Textarea。**优先级**：`node.supervisor.model` > `chain.layers[L].model` > 会话路由。**角色分层（安全规则不可丢）**：内置角色（人拍板就上冒 / 不编造）→ 链层 role（作「冒泡链对这个监督者的要求」）→ 节点 notes（作「关于这个节点的注意事项（节点作者写给你）」）；每层只追加不替换——测试里曾因链 role 短而丢掉 give_up 规则，这个失败促成了分层设计。单测 128/128（新增 1 条：无覆盖 vs 有覆盖的 model/system/存储往返）；render-smoke 断言 `details[data-ai-node-supervisor-config]` 存在且三段文案可见。已重载。
- **用户拍板（2026-12-25 18:19）「默认不开监督者，只有用户指定才行」→ 已改（D11）**：`SupervisorConfig.enabled: boolean`（默认 `false`）；`Runner.escalate` 对未启用的节点 `continue` 跳过所有 AI 层，直接到 human（`escalations[0].layer` 是 human 层的索引）；属性面板「监督者」段改成开关在前，关着时隐藏模型/注意事项并提示「未启用——直接冒泡给你」；ChainEditor 顶部说明「AI 层只对启用了监督者的节点生效」。全局/图级链仍可配多层 AI（给需要的节点）。单测 142/142（新增：默认关 → 零监督者调用、一条 human 层记录）；harness 默认 `supervise: true` 让既有的监督者路径测试不受影响。
- **给下游卡的提醒**：
  - **S5-3**：预算卡要处理 **F67**——`SAFE_MAX_TOKENS` 是全局保守值，若将来目录暴露模型输出上限，改为按路由 clamp；监督者 60 s 超时（`SUPERVISOR_TIMEOUT_MS` 常量已定义，`decide` 没传 timer）。
  - **S6-2**：链配置读 `run.chain`；`RunStart` 可加 `chain` 透传到 `Runner.start` 的 options；`EscalationLayer.model` 为空继承会话路由。
  - **S6-1**：human 分支已在 `escalate()` 里；Client 的 `DecisionDialog` 显示 `packet.question ?? reason`，监督者 give_up 的 reason 现在会覆盖 packet.reason——弹窗会显示监督者的 reason 而非子代理原始 reason，若要两者都显示，`EscalationRecord` 里 `packet.reason` 仍是原始值（覆盖发生在往下传的副本上）。
  - **S7-2**：ResultPanel 已能展开 `escalations[]`（每层 decision + 「看监督者」）；可再加：NodePanel `running` 态的「打开对话」、DecisionDialog 的「查看对话」。
  - **S5-3**：监督者超时 60 s 还没接（`SUPERVISOR_TIMEOUT_MS` 常量已定义，`decide` 没传 timer）——预算卡一起做。
