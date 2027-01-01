# S8-4 · 适配 DSH v0.3.0-rc.4：子代理不再有 structured_output

- **层**：Host + graph-model
- **阶段**：S8（v0.2 迭代）
- **依赖**：S4-1（子代理观察器）、S5-1（escalate）、S8-2（worklog）
- **状态**：✅ 12-28——18:03 重载完成（`apply pid=64520`，`graphs=3 runs=26`，`remote mounted`）；真实运行的冒泡效果待用户跑图验证

> **来源**：用户 2026-12-28 16:33「中间有问题问我，但没有冒泡给我确认」。查实：DSH 升级到 v0.3.0-rc.4 后 `@deepseek-ai/dsh-subagent` **移除了** `outputSchema` / `structured_output` / `SubagentResult.structured`（`docs/upgrade-guide/v0.3.0-rc.4/subagent-results/guide.zh.md`）。我们传的 `outputSchema` 被静默丢弃；子会话 descriptor 为 `mode: continuable`，工具表里没有 `structured_output`。后果：所有节点 `NO_SUBMIT`（靠最终文本兜底），**`escalate` 永远不会发生**——12-28 14:55 重载后的 3 个 run 全部 `escalations: []`。

## 目标

把节点产出协议从「调工具提交 JSON」改为「**最终文本即产出**」，并让 `escalate`（含 `@ask`）在新机制下**可靠**到达图层面。

## 必读

- `dsh/docs/upgrade-guide/v0.3.0-rc.4/subagent-results/guide.zh.md`
- `docs/02` §5–§6（子代理工具、冒泡协议）、`docs/03` F35/F64/F65/F66

## 待用户拍板

| # | 决定 | 推荐 |
|---|---|---|
| 1 | **escalate 怎么表达**（没有工具了） | **A：文本协议**——子代理把需要人拍板的内容写在最终文本的**固定尾块** `<<<ESCALATE … ESCALATE>>>`（JSON：question / attempted / partial / reason）；runner 解析最终文本，有尾块 → 走冒泡链，无 → `done`、整段文本是产出。备选 B：让子代理**先调 `worklog(kind:'decision')`**，runner 据此判断——但它和普通决策记录混在一起，不可靠 |
| 2 | 没有尾块但文本里有「请拍板」类措辞 | **不猜**，标 `warning: ASK_NOT_ESCALATED`（结果面板可见），仍算 done |
| 3 | 监督者（也用 `structured_output` 拿 DECISION） | 同样改文本协议：`<<<DECISION {…}>>>` 尾块 |

## 产出

```
packages/graph-model/src/compile.ts     OUTPUT_REQUIREMENT 改写（尾块协议）；parseEscalation(text) / parseDecision(text)
packages/graph-model/src/formatGuide.ts 提及尾块
packages/ai-node/src/host/spawn.ts      去掉 outputSchema；ChildOutcome 从 result.output[-1].text 取最终文本
packages/ai-node/src/host/runner.ts     settleChild：先 parseEscalation → 走链；否则 done + 审计 ASK_NOT_ESCALATED
packages/ai-node/src/host/supervisor.ts parseDecision(text)
packages/ai-node/src/host/node-tools.ts 去掉 STRUCTURED_OUTPUT_TOOL 相关（onStructured 诊断保留为空操作）
```

## 验收

- [x] 单测：parseFinalText 认尾块（含代码围栏/大小写/多个取最后/残缺/非 JSON）、parseDecisionText、无尾块 → done（`finalText.test.ts` 7 条）；真实 `DshSpawner` 映射 1 条。
- [x] 真实运行（20:43 `r_my79pz1gtiwr "develop"`，用户确认「这次弹了」）：节点 `@ask` → 弹窗出现，上报包 L1、`decision=answer`（question 839 字 / partial 199 字），节点带答复重跑，产出里无残留块。监督者层未走到（D11 默认关）；「正常完成 → `done` 且无 `NO_SUBMIT`」由后续节点自然覆盖。
- [x] render-smoke（含 `--presets`）/ apply-smoke 过；audit 13/13。

## 风险

- 文本协议比工具弱：模型可能忘记尾块（决定 2 的 warning 兜底）或把尾块写进产出中间（解析取**最后一个**、并从产出里剔除）。

## 产出记录

- **2027-01-01 实测修（抄送问题）**：一个下午里三个节点的子代理（两个「复核」、一个「交付」）用 `send_message` 把报告抄送给了根代理。原因是产出要求只禁止用 `send_message` 等人，没禁止用它发产出。产出要求末尾加一句：不要用 `send_message` 把产出、报告或进度发给上级或其它代理，产出只认最终回复（给**自己**子代理发消息不受影响）。finalText 单测加断言；下次重载生效。


- **2026-12-31 用户反馈修（队列运行实测）**：模型把 ESCALATE 块收成 `}**`，严格解析失败 → 整个问题变成「上报块无法解析」，弹窗没有「按推荐继续」可点、微信只能让用户打字。`readObject` 改为宽松读取（严格 → 最外层 `{…}` → 修复尾逗号 / 字符串内真实换行 → 按字段逐个读），DECISION 块同享；都失败时 `packet.malformed` 带原文（≤ 4000 字），弹窗显示「上报块原文」材料卡。单测 +1（含 DECISION）。（2026-12-28）

**拍板**：决定 1–3 全按推荐（用户「做」）。与拍板的差异：决定 2 的 `ASK_NOT_ESCALATED` warning **暂未实现**——S6-1 的 `@ask` 审计（`HUMAN_BYPASSED`）已覆盖「任务里有 @ask 却没问」这一种情形；对「正文里写请拍板但没尾块」不做措辞猜测（提示词已明确禁止），先看真实运行再决定是否加。

**协议**（`packages/graph-model/src/compile.ts`）：

- 常量 `ESCALATE_OPEN='<<<ESCALATE'` / `ESCALATE_CLOSE='ESCALATE>>>'` / `DECISION_OPEN='<<<DECISION'` / `DECISION_CLOSE='DECISION>>>'`。
- `parseFinalText(text): FinalTextResult`（= `NodeOutput & { malformed?: string }`）。`findTrailingBlock` 取**最后一个** `<<<TAG … TAG>>>`（大小写不敏感、容忍 markdown 代码围栏、CRLF、空白）：块是 JSON 对象 → `escalate` + question / attempted / partial / reason（缺字段由 reason 兜底）；块非 JSON → `escalate`、readable reason、`malformed` = 块原文；无块 → `done`，整段文本是产出。`text` = 块前文本（块从产出里剔除），`partial` 为空时回退为它。
- `parseDecisionText(text): EscalationDecision | undefined`：同样解析 DECISION 块，字段校验复用 `parseDecision`（guide 无 guidance / 未知 action → `undefined`）。
- `OUTPUT_REQUIREMENT` 改写：最终回复即产出、不写探索过程；无法完成或需人拍板 → 末尾追加尾块（给完整样例）；**禁止**用上报块以外的任何方式提问；`SELF_OUTPUT_PHRASE` 改为「你本轮的最终回复（正式产出）」。
- 删除无调用方的 `NODE_OUTPUT_SCHEMA` / `DECISION_SCHEMA` / `parseNodeOutput`（`parseDecision` 保留）。

**Host**（`packages/ai-node/src/host/`）：

- `spawn.ts`：`activate(spec, childId)` 不再传 `outputSchema`；`ChildOutcome.structured` → `final?: FinalTextResult`（仅 `stopReason==='completed' && budgetHit===null` 时解析 `textOf(result.output)`）；`decide()` 用 `parseDecisionText`。`cordis-types.ts` 删掉 `outputSchema?`。
- `runner.ts`：`escalated = budget ? 自动上报 : outcome.final?.outcome==='escalate' ? outcome.final : undefined`；`settleChild`：非 `completed` → **failed**（去掉 F57 的「完成但未提交」特例）；到了 settle 却仍是 `escalate`（防御）→ failed `ESCALATE`；`done` → output = `final.text`，warning = `HUMAN_BYPASSED` / `MALFORMED_ESCALATION: …`（新增 `NODE_ERROR.malformedEscalation`）。`NO_SUBMIT` 不再产生（常量暂留）。
- `supervisor.ts`：提示词改为要求 `<<<DECISION {…} DECISION>>>` 尾块（给样例）；无块 → 无决定 → `give_up` 冒泡到人。
- `worklog.ts`：工具描述 / 工具返回 / 提示词去掉「调 structured_output」，改为「最终回复即产出；需拍板末尾加 ESCALATE 块；边做边记」。
- `node-tools.ts`：只改注释；`STRUCTURED_OUTPUT_TOOL` 常量保留给 repeat guard（对旧日志无害）。
- `tools/apply-smoke.mjs`：去掉 `hasSchema` 输出。

**文档**：`docs/02` §5 产出协议改写；`docs/03` 新增 F68，F35 / F57 / F65 标注作废；`AGENTS.md` 冒泡描述一句改正。

**验证**：tsc 两包 0；`node --test` **190/190**（新增 `graph-model/test/finalText.test.ts` 7 条；`runner.test.ts` 新增一条走真实 `DshSpawner` 映射的协议测试——ESCALATE 块 → escalate、纯文本 → done、非 completed → 无 final、DECISION 块 → 决策、无块 → 无决定；旧 NO_SUBMIT 两条测试改写为新语义）；build 通过；render-smoke（含 `--presets`）全部 ok；apply-smoke `done`（节点全部 done、无 warning）；audit 13/13。

**未验证 / 待办**：

- [x] **真实运行**：20:43 `r_my79pz1gtiwr`——`@ask` 节点弹窗 + 人作答 + 重跑 ✅（见上方「复盘」）。监督者层 DECISION 块 → 决策：仅单测覆盖（监督者默认关，未在真实运行中走到）。
- 文本协议的可靠性（模型会不会忘尾块）只能靠真实运行观察；若出现，再加决定 2 的 warning。
- 决定 2（`ASK_NOT_ESCALATED`）未实现（见上）。

**给下游的提醒**：12-28 14:55–16:32 的 run 记录里 `escalations: []` 与 `NO_SUBMIT` 是升级导致，不是图的问题。`formatGuide.ts` 不涉及。

## 复盘（2026-12-28 20:36，重载后第一次真实运行仍不冒泡）

**现象**：`r_my79ealdh3uv "develop"` 的 n2 需求确认 `done`、`warn=HUMAN_BYPASSED`、`esc=[]`，但产出里有 `<<<ESCALATE`。子会话日志证实新提示词已生效（含尾块说明、无 `structured_output`）。

**根因**：模型写了开头 `<<<ESCALATE` 和**完整的 JSON**（question/attempted/partial/reason 齐全、以 `}` 收尾、turn 正常 completed），但**漏写了最后一行闭合标记 `ESCALATE>>>`**。解析器要求闭合 → 当成普通产出。

**修法**（`compile.ts` `findTrailingBlock`）：完整块照旧；找不到完整块时回退到**最后一个开头标记**，剥掉残缺闭合（`ESCALATE>>>` / `>>>` / `ESCALATE`，大小写不敏感）和开头前多出的 `>`，剩余内容以 `{` 或代码围栏开头才算块：能解析 → escalate（字段照读）；不能解析 → escalate + `malformed`；不以 `{` 开头 → 忽略（正文里顺口提到标记不算）。DECISION 块同理。提示词加「三行缺一不可……闭合标记之后不要再写任何内容」（节点 + 监督者）。

**验证**：用 run 里 n2 的真实 9403 字产出喂新解析器 → `escalate`，question 691 字 / attempted 484 / partial 125 / reason 齐全；新增单测 3 条（未闭合 + 5 种残缺闭合 + 闭合写在 JSON 前 + 围栏未闭合；开头后接正文 → done；未闭合且非 JSON → malformed），**193/193**；build / render-smoke / apply-smoke / audit 过；20:41 重载（`apply pid=64520`，`runs=27`）。

**仍待观察**：模型完全没写开头标记、只在正文里提问（决定 2 的 `ASK_NOT_ESCALATED` 场景）——目前只有 `HUMAN_BYPASSED` 审计兜底。

**复盘补记（20:48）**：重载后第一个新 run 即正常冒泡（n2 需求确认 → 弹窗 → 用户作答 → 带答复重跑），S8-4 验收闭环。

- **2026-12-29 协议扩展 `recommend`**（用户反馈「冒泡加一个按推荐继续按钮，几乎所有回复都是按推荐来，这样不用我输入」）。ESCALATE 块 JSON 新增可选 `recommend`：子代理写明「按推荐继续时对方回复的答复原文」（提示词：有倾向就填、一两句话说清按哪个方案与范围、没有就留空不要编）。`parseFinalText` 读入 `FinalTextResult.recommend`（空白 / 非字符串 / 缺失 → 不带该键），`buildPacket` 透传到 `EscalationPacket.recommend`；决策弹窗在问题下方显示「推荐做法」，页脚一键「按推荐继续」把推荐作为 answer 发出（`Runner.answer`），节点按它重跑，此时「答复并继续」降为次级按钮。单测 +2（`finalText.test.ts` 解析；`runner.test.ts` 透传 + 按推荐答复后 run 跑完），207/207；render-smoke 的决策弹窗状态带推荐并断言推荐卡与按钮。Host 改动（提示词 + buildPacket），**12:29 已重载**；重载前挂起的冒泡没有 recommend，不显示按钮。真实运行待用户验证。
