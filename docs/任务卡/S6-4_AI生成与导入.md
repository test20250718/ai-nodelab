# S6-4 · AI 生成与导入

- **层**：两端（Host 工具 + Client 导入）
- **阶段**：S6
- **依赖**：S2-2（`ai_node_graph` 工具、`fromJSON`）、S3-1（画布/视图）
- **状态**：✅ 2026-12-25（AI 真写图 + 导入对话框视觉待用户目视，见产出记录）

> 背景（2026-12-25 用户提议）：「能否让 AI 帮我设计一个节点图——我说要求，它出一个复杂的模式；需要让 AI 知道节点图的文件格式，并能从外部导入一个 AI 已创建好的图。」**前提已具备**：图就是 JSON（`ai-node.graph/1`，节点 + 边，`fromJSON` 宽容规范化补默认值）；编排会话已注册 `ai_node_graph` 工具（list/get/save/delete，S2-2），AI 已能把图存进图库并在节点图视图打开。本卡只补「让 AI 会写」和「从外面弄进来」两块胶水；**自动布局**是第三块，量大，拆到 S6-5。

## 目标

1. 任意会话里对 AI 说需求，它能用 `ai_node_graph` 存出一张**结构正确、能跑**的图（任务描述合理、连线正确、引用 `{{nX}}` 有效）。
2. 用户能把一份图 JSON（AI 在外面写的、文件里的）**粘贴导入**到图库，校验失败给清楚提示。

## 必读

- S2-2 产出记录（`graph-tool.ts`、`fromJSON`）；S3-6 产出记录（顶栏/GraphPicker 接入点）；docs/02 §4（节点 args 形状）、§8（Remote 表）

## 产出

```
packages/ai-node/src/host/
  graph-tool.ts        + action "describe"：返回格式说明 + 各 op 的 args 形状 + 一个最小可跑示例
                       + action "save" 的参数说明写清 graph 形状（工具 description 扩写，给模型看）
  graph-format.ts      graphFormatGuide(): string —— 由 catalog 生成，不手写，防和实现脱节
packages/ai-node/src/client/
  panels/ImportDialog.tsx   粘贴框 → fromJSON → 校验 → graphApi.save → 打开；错误逐条显示
  view/NodeGraphView.tsx    GraphPicker 下拉加「导入 JSON…」
```

## 实现要点

1. **格式说明由代码生成**：遍历 `NODE_CATALOG`，列出每个 op 的 label、输入输出端口数、`args` 字段（名/类型/含义/默认值）——直接从 `defaultArgs()` 和类型注释取，保证文档永远和实现一致。加一个最小示例（input → agent → output）和「引用规则」（`{{nX}}` 只能引上游；agent 必须有 role/task；output 模板可空）。
2. **工具 description** 扩写成模型能直接照抄的形状（当前只说"schema ai-node.graph/1"），并把 `describe` 的内容在 `save` 失败时作为提示回给模型（`issues` 字段已经返回了，加上怎么改）。
3. **坐标**：`save` 时若节点 `pos` 全是 `[0,0]` 或重叠，Host 做一个**简单的分层布局**（按拓扑序分列，同列纵向排）——够用即可，精细布局归 S6-5。这样 AI 不用关心坐标。
4. **导入对话框**：`Modal` + 大 Textarea；`fromJSON` 抛 `GraphError` → 显示 code/message；成功后 `validateGraph` 的 issues 也列出来（允许保存带问题的图，但告诉用户）。保存走 `graphApi.save`，成功后 `openGraph(id)`。
5. **安全**：导入的图只是数据，不执行任何东西（运行是用户点「运行」）。`fromJSON` 已做类型/范围校验；`maxTokens` 有 clamp（F67）。
6. **可见文本走 locale**；对话框文案 zh/en。

## 验收

- [ ] 在普通会话里说「用 ai_node_graph 存一张图：输入→两个 agent（分析、写作）→输出」→ 图库里出现，打开能跑，`pos` 不重叠。
- [ ] `describe` 返回的内容与 `NODE_CATALOG` 一致（单测：遍历 catalog 的 op 都在说明里出现）。
- [ ] 粘贴一份合法 JSON → 导入成功并打开；粘贴非法 JSON / 缺字段 / 坏引用 → 清楚的错误，不崩溃。
- [ ] 工具 description 里能看出 graph 的字段形状（模型不需要猜）。

## 风险与退路

- AI 写的图结构对但任务描述平庸：接受，用户在属性面板改；本卡不追求一次生成完美。
- 简单分层布局在 diamond/跨层边时会连线交叉：S6-5 做正经布局算法。

## 产出记录（完成后填）

- **日期**：2026-12-25。**状态**：✅ 151/151（新增 5 条：formatGuide 覆盖每个 op/字段/规则、示例可解析可跑；layout 菱形四列不重叠/已布局不动/note 偏移保留/堆叠时 note 在首节点下；graph-tool `describe` 无 store 可用、`save` 自动布局/保留手摆/带 issues 存储并给 hint）；tsc 零错误；两个 smoke 过（顶栏「导入 JSON…」按钮 + 导入预览纯逻辑）；重载 `applied`。**让 AI 真写一张图 + 导入对话框的视觉由用户目视**。
- **`describe` 实际返回**：`{ ok: true, format: <markdown> }`——`graph-model/src/formatGuide.ts formatGuide()`：从 `NODE_CATALOG` 生成每个 op 的 label / 端口约束（`minInputs`/`maxInputs`/`hasOutput`）+ `FIELD_DOCS`（手写的字段说明，按 op 列出）+ 规则 + `FORMAT_EXAMPLE`（最小可跑示例，坐标已摆好）+ 设计建议。**不依赖 store**，模型随时可调。工具 description 改写：先调 `describe`、`save` 返回 `issues` 要修到空、坐标可留 `[0,0]` 会自动布局。
- **布局算法（S6-4 临时版，S6-5 替换）**：`graph-model/src/layout.ts layoutGraph()`——按 `buildPlan().waves` 分列（列宽 178 + gap 48），同列纵向堆叠（行高按 catalog 摘要行数估算 + gap 28）并相对最高列居中；note 保留到最近可执行节点的相对偏移（堆叠图放首节点下方）；**只在 `needsLayout()`（≥2 节点共享同一坐标）时触发**，手摆的图原样保留。Host `save` 和 Client 导入都走同一函数。
- **导入对话框**：`panels/ImportDialog.tsx`——大号等宽 Textarea（`Textarea` 新增 `mono`）+ 实时预览（`previewImport`：空 / 解析错误 / 就绪并列出 issues）；issues 不阻止导入（存下来在编辑器里改），解析错误禁用「导入」；保存走 `graphApi.save` → `state.reload()` → `open(id)`。入口：GraphPicker「新建」旁的「导入 JSON…」。**安全**：只是数据，`fromJSON` 做类型/范围校验 + F67 clamp；运行是用户点「运行」。
- **给下游卡的提醒**：
  - **S6-5**：替换 `layoutGraph` 内部实现即可，签名 `(graph, now?) => Graph` 不变；`needsLayout` 的触发条件（共享坐标）可保留；Client 顶栏「整理布局」按钮调用同一函数后 `setGraph`。
  - **S7-2 文档**：「让 AI 帮你设计图」= 对任意会话说需求 + 让它用 `ai_node_graph`（先 describe 再 save），然后到节点图视图刷新（导入按钮旁边将来可加「刷新」）；或把 AI 给的 JSON 用「导入 JSON…」粘进来。
  - **AI 写图的已知短板**：任务描述质量取决于模型；坐标不完美（S6-5 改善）；AI 可能忘 `describe` 直接 `save`——`save` 的 issues + hint 会把它引回正确格式。
