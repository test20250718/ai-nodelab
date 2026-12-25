# S7-1 · UX 评审与主题/locale 审计

- **层**：收尾
- **阶段**：S7
- **依赖**：S3-6、S6-1（所有用户可见面已完成）
- **状态**：✅ 2026-12-25（视觉项待用户目视，见产出记录）

> **待办来源**：S3-1 / S3-2 / S3-3 / S3-4 评审（2026-12-24）的延后项，见产出记录「已知问题」。

## 目标

按 `$DOC/verification.md` 做一次完整的 **UX 评审**（通过 subagent；没有就自己做并说明）与**主题 / locale / 红线审计**，修复坐实的问题，形成「已知问题」清单交给 S7-2 写进文档。

## 必读

- `$DOC/verification.md` 全文；`$DOC/practices.md` §UI
- `docs/01` §4（UX 规格，评审基准）
- S3-6 产出记录（设计态已知问题）

## 评审怎么做

1. 起 subagent（`subagent` 工具），给它：用户目标（`docs/01 §1`）、插件位置（会话视图「节点图」）、UX 规格（§4）、可用的运行证据。让它检查可发现性、主流程、反馈、视觉一致性。
2. 自己做一遍红线审计（`tools/audit.mjs`）。
3. 坐实的问题按「必须修 / 应该修 / 可延后」分级，**必须修**在本卡修完并复测。

## 验收

- [x] 评审报告（subagent 输出）贴在产出记录。
- [x] 必须修项全部修复并复测通过（156/156 + render-smoke + audit）。
- [x] 红线审计全部通过（`tools/audit.mjs` 13/13）。
- [ ] 浅/深主题下主流程每个界面都看过 —— **视觉未验证**（无浏览器控制；用户统一测试时目视）。
- [x] 「已知问题」清单写入产出记录（S7-2 转入 DETAIL.md）。

## 产出记录

### 评审摘要（subagent `ux-review-s7-1`，2026-12-25）→ 处理

**必须修（5 条，全修）**
1. 冒泡链编辑器在 `configGet` 失败 / 无 rpc 时点了没反应 → `notify(chain.loadFailed)`，不留下打不开的按钮。
2. 运行启动失败只在 22px 状态条一行红字，首次用户以为"没反应" → **错误显示在 RunDialog 内部**（`runDialogError` + `role="alert"`），对话框保持打开；`describeStartFailure()` 把 Host 英文消息映射为本地化文案（`MISSING_INPUTS` 带节点标题）。
3. **真 bug**：`dismissed` 按 nodeId 记、跨 run 不重置 → 第二次运行同一节点的首次决策**永远不弹**；且遮罩点击会关掉决策弹窗 → `dismissed` 改为 `{ runId, nodes }` 作用到单个 run；`Modal.maskInert` 让决策弹窗的遮罩不关。
4. `BAD_BUDGET`（token 上限 > 65536 可触发）显示 `??issue.BAD_BUDGET??` → 加 zh/en 键；`issueText` 对未知 code 回退到 `issue.message`（不再出现 `??key??`）。
5. **键盘可达（结构性）**：卡片是纯 `div`，键盘/读屏用户无法选中任何节点 → 卡片 `role="option"` + `aria-selected` + `aria-label`（标题 · 状态）+ **roving tabindex**（primary/首个选中的 = 0，其余 −1）；画布 `role="listbox" aria-multiselectable`；**方向键**在卡片间移动焦点并选中、**Enter/Space** 在卡片上打开对话、Enter 在画布体上把待放置节点放到**视口中心**；调色板按钮**键盘激活**（`event.detail === 0`）直接在视口中心放置（跳过"选中再找鼠标"）。

**应该修（8 条，修 6 延后 2）**
1. 节点名称字段标成「属性」→ 新键 `props.name: 名称`，placeholder 用本地化 op 名。✅
2. 切页签时画布/状态条闪一下「未打开图」→ `loading` prop 门控空态。✅
3. 状态条文案含任务卡编号「（S4-3）」、「调色板」vs 左栏标题「节点」不一致 → 文案重写。✅
4. 运行/停止/暂停按钮与其它等权重；`.an-btn--run` 无样式 → Run 改为**唯一实心按钮**；停止/暂停仍在状态条（空间所限，延后：移到工具栏）。✅ 部分
5. `starting` 时按钮仍叫「运行」、解释只在 disabled 的 tooltip → 按钮文案切到 `run.starting`，并给 `title`。✅
6. 状态条提示被省略号截断且无 title → 加 `title={lead}`。✅
7. Host 英文消息（"run is done"、"node n2 is not waiting…"）直达 zh 界面 → `describeStartFailure` 映射已知 code；`useGraphState` 的 `ctx.connection.rpc is unavailable` 延后（S7-2 文档化为"无连接时请刷新"）。
8. 卡片摘要 9.5px、角标 9px 在中文下笔画粘连，且角标是待决策/已暂停的**唯一文字信号** → **延后**（改字号会改卡片高度/布局常量，需要目视调；记入已知问题）。

**可延后（8 条，修 1）**：#2 Enter 在冒泡链编辑器的数字/模型框里会关掉整个弹窗 → `Modal.submitOnEnter={false}`（ChainEditor/RunDialog 用）。其余（无输入节点时空弹窗 → 已加说明行；Tooltip 无 `aria-describedby`；RunDialog 值静默写回默认值 → 已加说明行；`[预算]` 前缀判断改 flag；运行中仍可编辑图；locale 缺口 ②③④⑤⑥）延后到已知问题。

**文案重写**：按评审建议应用 ~50 条 zh/en（`run.hint.*`、`status.hint`、错误码、`escalation.*` 去掉「上冒」改「已上报/交给你」、`子代理`→`AI 代理` 统一、「稍后再说」→「稍后再答」、去掉任务卡编号）。

**卡片文案本地化（原待办 #1）**：`catalog.summarize` 改返回 `SummaryRow` 描述符（`{text}` | `{key, count?}`），Client `NodeCard.summaryText(row, t)` 用 `t('card.*')` 格式化；默认标题仍是数据（存进图里），Client 已用 `t('op.*')` 显示。graph-model 保持无 locale。

### 红线审计结果（`node tools/audit.mjs`，13/13）
Client 字面颜色 0 · `@deepseek-ai/dsh-client` import 0 · `<iframe>` 0 · `document.body.append` 0 · 构建产物 client.js 字面颜色 0 · Host `session.append`/自定义事件 0 · `agent/status` 轮询 0 · Host 静态 import `@deepseek-ai/*`/zod 0 · index.js 静态 import 0 · Host `setInterval` 0 · locale zh 253 = en 253（无单边键）· 动态 `t()` 键族完整 · 所有 `ctx.effect(() => {…})` 都返回 disposer。

### 已知问题（可延后 → S7-2 写进 DETAIL.md）
1. **卡片字号**：摘要 9.5px / 角标 9px 在中文低 zoom 下笔画粘连；角标是待决策/已暂停的唯一文字信号（边框和圆点是颜色信号）。需目视调字号与布局常量。
2. **默认标题是中文数据**（「输入」「AI 代理」…）：en 界面下 EdgePanel/RefMenu/RunDialog/ResultPanel/RunResultDialog 的 `|| t('op.x')` 回退**不会触发**（标题非空）。要彻底解决需把默认标题存为空 + 显示时本地化（涉及 schema 迁移）。
3. 其它 zh-only 数据：input 默认 placeholder「描述这项输入…」、`useGraphState` 的 `'副本'`、`validate.ts` 的 BAD_BUDGET 消息、ImportDialog 列出原始 `issue.message`。
4. 停止/暂停/继续在 22px 状态条里是 12px ghost 按钮；Run 已是实心，但三者权重仍偏低——考虑移到工具栏。
5. `[预算]` / `输入节点未填写：` 等 Host 中文前缀被 Client 用来分支；Host 改文案会静默破坏判断 → 应改为结构化字段。
6. 运行中画布仍可编辑（run 用 `graphSnapshot`）；Delete 无确认/撤销保护（填了任务的节点）。
7. `Tooltip`（只读安全等）hover-only，无 `aria-describedby`。
8. 键盘：**拉线**仍无键盘替代（卡片 Enter = 打开对话；拉线需鼠标）；考虑「从选中节点连到…」菜单。
9. `useGraphState` 的 `ctx.connection.rpc is unavailable` 英文直达。
10. 视觉未验证（无浏览器控制）：浅/深主题对比、`label-tertiary` on `bg-layer-1`、点网格深色可见度、中键自动滚动。
