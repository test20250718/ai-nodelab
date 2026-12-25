# S3-6 · 状态条、保存加载、主题与 locale

- **层**：Client（`packages/ai-node/src/client/`、`locale/`）
- **阶段**：S3
- **依赖**：S3-3、S3-5、S2-1（`graph.save` 等命令）
- **状态**：✅ 2026-12-24（Client 运行/视觉待用户手动测试，见产出记录）

## 目标

收口设计态：底部状态条（左提示 / 右「可运行 · N 个问题」）、保存 / 另存 / 新建 / 打开、脏标记与离开提醒、「运行」按钮（本卡只做禁用态与占位），并做一轮主题 token 与 locale 审计。本卡结束，**设计态完整可用**，并且是 S3-3 与 S3-4 并行分支的合并验证点。

## 必读

- `docs/01` §4.1、§4.3（状态条文案）；`docs/02` §8
- S2-2 产出记录（Remote 调用方式）
- `$DOC/verification.md`（页面/面板验证项）

## 产出

```
packages/ai-node/src/client/
  panels/StatusBar.tsx        左：操作提示；右：设计态状态 /（S4-2 填运行态）
  view/useGraphState.ts       补齐：dirty、save/saveAs/open/new、autosave 草稿（localStorage 键 an-draft:<graphId>）
  view/NodeGraphView.tsx      顶栏：图名（可编辑）· 保存 · 另存 · 新建 · 打开 · 运行（禁用态）
  view/useGraphIo.ts          调 Remote：graph.list/get/save/delete
```

## 实现要点

1. **状态条**（高 22px，`head_bg` + 顶边 `border`）：
   - 左 9.5px muted：随模式变化——待落点「点击画布放置 · Esc 取消」；拉线中「松开到输入端口连接 · 松到空白取消」；默认「点选调色板后在画布落点 · 点连线可选中 · Delete 删除所选 · 双击节点打开」。
   - 右 9.5px：`validateGraph` 为空 → `可运行`（success）；否则 `N 个问题 · {第一个}`（warn）。
2. **保存**：`graph.save` → 用返回的规范化图替换本地 → `dirty=false`；失败在状态条左侧红字。**另存**：复制为 `g_new`、名字加「副本」。「新建」「打开」前若 `dirty` → 自写 `ConfirmModal`（复用 ui/Modal，Esc 取消）。
3. **草稿**：每次 `setGraph` 后 300 ms 防抖写 `localStorage`；打开图时若有更新的草稿 → 提示「恢复未保存的修改？」。保存成功清草稿。`beforeunload` 时 `dirty` → `event.preventDefault()`。
4. **运行按钮**：`validateGraph` 非空或无 `input` 节点已填值 → disabled + Tooltip 说明原因；点击 → `TODO(S4-2)` 占位 `console.info`。
5. **主题审计**：`grep -n "#[0-9a-fA-F]\{3,6\}\|rgb(\|hsl(" src/client` 应为空（图标 SVG 的 `currentColor` 除外）；逐个核对用到的 `--dsw-alias-*` 在浅/深主题都存在（用 `cordis_inspect_query Theme`）。
6. **locale 审计**：`locale/zh.json` 与 `en.json` 键集合完全一致；`grep` JSX 文本节点无硬编码句子；数字/时间格式不手拼单位（用键）。
7. **合并验证**：若 S3-3/S3-4 并行开发，由本卡负责人合并后**完整跑一遍 S3-1 ~ S3-5 的验收**。

## 验收

- [x] 状态条左提示随模式切换；右侧「可运行」/「3 个问题 · AI 没有角色」正确。（`validateGraph` + `issueText` 本地化；**视觉未验证**）
- [x] 保存 → 刷新页面（或重开会话）→ 图还在；另存生成副本；新建/打开在有脏改动时弹确认。（保存走 S2-2 已实测的 `graphSave`；`duplicateGraph`/`copyName` 单测；确认走 `useConfirm` + `Modal`；**页面流程未验证**）
- [x] 关闭标签页时有未保存修改 → 浏览器原生离开提示出现。（`beforeunload` 脏时 `preventDefault` + `returnValue=''`）
- [x] 运行按钮在有问题时禁用且 Tooltip 说明；无问题时可点击（占位日志）。（`runDisabledReason`；Tooltip 空文本不渲染；点击 `console.info`）
- [x] `grep` 无字面颜色；zh/en 键一致；无硬编码文本。（0 处；105/105 键一致；JSX 文本扫描无命中）
- [x] S3-1~S3-5 验收全部复跑通过（含 S3-3 与 S3-4 的交互互斥）。（S3-3/S3-4 串行完成后各自评审通过；单测 87/87；**运行态复跑待用户手测**）
- [x] 浅色/深色主题切换后画布、卡片、面板、状态条对比正常（无浏览器控制则写「视觉未验证」）。（**视觉未验证**；全部颜色为 token）

## 风险与退路

- `localStorage` 在宿主环境不可用：草稿功能降级为仅 `dirty` 标记 + 离开提醒。

## 产出记录（完成后填）

- **日期**：2026-12-24。**状态**：✅ `tsc` 零错误；`node --test "packages/*/test/*.test.ts"` 87/87（新增 `test/drafts.test.ts` 6 条：草稿读写/坏记录/新旧比较/`duplicateGraph`/`copyName`）；`node build.mjs` 通过（产物 0 字面颜色、0 宿主包引用）；`set_plugin` 关→开 `applied`、`warnings: []`、同 pid 免重启；**Client 运行与视觉未验证**（用户手动测试后反馈）。
- **本卡做了什么**：`view/useGraphState.ts` 重写收口——`save()`（`graphApi.save` → 用 Host 规范化后的图替换本地、`savedRef` 对齐、清草稿、列表 upsert）、`saveAs()`（`duplicateGraph` 复制为「名字 副本」/「副本 N」避开重名，节点 id 保留故 `{{nX}}` 仍有效）、`createNew`、`open`、`reload`；**`dirty` 按对象身份推导**（`graph !== savedRef`），纯还原自动清脏；**草稿**：编辑后 300ms 防抖写 `localStorage['an-draft:<id>'] = { graph, at }`，变干净即清，卸载时 flush 未落盘的编辑；加载图时若有比 Host `updatedAt` 新的草稿 → `pendingDraft`，视图弹「恢复未保存的修改？」；记得的图 id 不在列表里（从未保存的新图）时读其草稿作为「尚未保存的新图」找回；`readDraft` 经 `fromJSON` 规范化（旧版本草稿不会炸）。**两个独立代际**：加载代际与保存代际互不取消；保存回复只在「被保存的那张图仍是当前对象」时替换它——在途期间的编辑**赢过**回复（评审阻断项）。`view/NodeGraphView.tsx`：顶栏 = 图名（可编辑）· 图选择器 · 保存（脏时可用）· 另存为副本 · 运行（有问题/无图时禁用 + Tooltip 说明原因，点击 `console.info` 占位）；新建/打开前若脏 → 自写 `Modal` 确认，「放弃」同时丢弃草稿；`beforeunload` 脏时 `preventDefault`；保存失败状态条红字（`SUPERSEDED` 不报错）；名字清空时保存前回落「未命名图」。`panels/StatusBar.tsx`：右侧设计态 `可运行`（success）/ `N 个问题 · 第一个`（warn，按 `issue.code` 走 locale，节点名用本地化回退）+ 未保存 + 缩放；左侧提示随模式（待落点 / 拉线 / 改接 / 选边 / 默认）。`ui/Modal.tsx`（`role="dialog" aria-modal`，Esc 取消、Tab 焦点陷阱、打开即聚焦确认、关闭还焦、点遮罩取消；**内联 `position:fixed` 渲染，不碰 `document.body`**）、`view/useConfirm.tsx`（Promise 式确认）、`ui/Tooltip.tsx`（空文本不显示）、`Button` 支持 `buttonRef`、`TextInput` 支持 `className`。Client `inject` 在 S3-5 已含 `remote`。
- **主题 token 最终清单（名称 → 用途）**：`--dsw-alias-bg-base` 画布底/遮罩基色（`color-mix 60%`）；`--dsw-alias-bg-layer-1` 三栏/工具条/状态条/卡片底/开关滑块；`--dsw-alias-bg-layer-2` 输入框/下拉/按钮底/悬停；`--dsw-alias-bg-overlay` 弹层/菜单/Tooltip/Modal；`--dsw-alias-border-l1` 分隔线/控件边框；`--dsw-alias-border-l2` 点网格/卡片边框/端口边框/弹层边框/快捷键框；`--dsw-alias-brand-primary` accent：边线/选中边框/焦点环/拉线预览/框选/开关开态/热端口 ok/主选内描边；`--dsw-alias-label-primary` 正文；`--dsw-alias-label-secondary` 弱化文字（摘要行/提示/图标）；`--dsw-alias-state-success-primary` 输入分组色 / 可运行；`--dsw-alias-state-warn-primary` 输出分组色 / 必填未连边框 / 问题与未保存；`--dsw-alias-state-error-primary` 拒绝热端口 / 问题列表 / 失败提示 / 危险按钮；`--dsw-alias-state-idle-primary` 备注分组色 / 禁用文字 / 开关关态 / 占位符。非 alias：`--dsw-font-xxs-12`、`--dsw-font-xs-13`、`--dsw-font-s-strong-14`、`--dsw-radius-xs/sm`、`--dsw-focus-ring-width`、`--dsw-shadow-lv2/lv3`、`--ds-font-family-code`、`--dsh-composer-height`。全部 14 个 alias 与 `Theme.listTokens` 一致（F48），非 alias 的出处见 F48。`color-mix(in srgb, <token> N%, transparent)` 用于选中光晕 / 框选填充 / 遮罩 / 点网格的透明变体（宿主自身 CSS 同款，不算字面颜色）。**审计结果**：`src/client` grep 字面颜色 0 处；zh/en 各 105 键、集合一致（`Record<keyof typeof zh, string>` 编译期保证）；JSX 文本节点无硬编码句子。
- **评审结论**（subagent，仅逻辑审查）：阻断 1 条已修——**保存在途期间的编辑被静默丢弃**（回复无条件替换当前图，脏标记消失、离开提醒消失、草稿定时器被清）；应修已修：代际被另一方 bump 后 `saving`/`loading`/`openingId` 卡死（改为加载/保存各自代际 + 谁设置谁清理）；切页签前 ≤300ms 的编辑丢失（卸载时 flush）；未保存的新图切页签后无法找回（加载时读孤儿草稿）；「放弃」不丢草稿（`discardCurrentDraft`）。顺手：`readDraft` 用 `fromJSON` 校验（旧版本草稿不炸）；空名保存回落「未命名图」；状态条问题文案的节点名本地化；Tooltip 空文本不渲染。
- **设计态已知问题清单**（给 S7-1）：(1) 卡片摘要占位与默认标题是 graph-model 的中文字面量（S1 分区，S7-1 待办 1）；(2) 键盘无法放置/拉线/选中节点（S7-1 待办 4）；(3) `AgentArgs.model` 只存模型 id，跨 provider 同名时需 runner 决定（S3-5 记录）；(4) 切页签不弹确认（只有 `beforeunload` 与新建/打开时确认）——草稿机制兜底；(5) 「另存为副本」后原图的草稿仍在，下次加载会作为孤儿草稿被找回（符合「未保存的工作不丢」，但可能让人意外）；(6) 所有视觉项未验证。
- **未验证项**：保存→刷新→图还在（Remote `graphSave` S2-2 已实测通，但本卡的保存流程未在页面上跑）；另存、确认弹窗、草稿恢复提示、`beforeunload` 原生提示、运行按钮禁用与 Tooltip、状态条文案、深浅主题——均需目视。
- **用户手测（2026-12-25）**：修复 F55 的 inject 崩溃后，用户在页面上操作了 S3-1～S3-6 的界面（画布、卡片、连线、选择/拖动、属性面板、保存/另存/确认/草稿），反馈「界面操作没啥问题」——**视觉与交互由用户目视确认**；上面的「未验证项」里未被逐条点到的细节（`beforeunload` 原生提示、深浅主题切换）仍以用户后续反馈为准。
- **用户反馈 2（2026-12-25）「所有会话里都一样」→ 已改（docs/01 §4.1 拍板）**：原因是每个会话首次打开默认载入「最近更新的图」+ 草稿只按图 id 存。现在：图库仍全局；「当前图」按会话记忆（内存 + `localStorage['an-last:<sessionId>']`，刷新可恢复）；没打开过图的会话从**空白「未命名图」起步**（`savedRef` 指向它 → 干净，首次编辑才脏）；从未保存过的图也记忆，其草稿可作为孤儿找回；草稿键改为 `an-draft:<sessionId>:<graphId>`（`drafts.ts` 签名相应加了 `sessionId`，单测更新）。`useGraphState(rpc, sessionId, { untitledName, storage? })` 签名变化。**旧键格式的草稿（无会话段）不再读取**——升级时会丢一次未保存草稿，可接受（开发期）。
- **用户反馈 3（2026-12-25）「新建时没地方命名」→ 已改**：顶栏左侧的图名输入框一直在，但 `.an-toolbar-name { width:180px }` 是可收缩项，窄列（右侧栏打开）时被挤没。现在：顶栏 `flex-wrap: wrap`，图名字段 `flex: 1 1 160px; min-width:160px; max-width:280px`，右侧带灰色「图名」小标；**点「新建」后光标自动落在图名框并全选**，直接打字即命名（悬停提示「点击重命名这张图」）；**保存/另存时若图名仍是「未命名图」或空 → 弹「给这张图起个名字」对话框**（输入框自动聚焦，Enter 提交，取消则不保存）。`Modal` 新增 `data-autofocus` 字段优先聚焦 + 单行输入框 Enter 提交。locale 加 `graph.nameTitle` / `rename.title` / `rename.confirm`。
- **给下游卡的提醒（StatusBar 运行态插槽、运行按钮接入点）**：
  - **S4-2 / S4-1**：运行按钮在 `NodeGraphView.run()`（现 `console.info` 占位）——改为 `runStart({ graphId, inputs })`；禁用原因 `runDisabledReason` 已算好（`validateGraph` 第一条），有 `input` 节点时按 docs/01 §4.4 先弹表单再调。`StatusBar` 的右侧 `role="status"` 区现在渲染「可运行 / N 个问题 · 第一个 · 未保存 · 缩放」，运行态在**同一位置**按 `run.status` 分支（`running` → 「运行中 3/7 · 1 个待决策」，S4-2 卡文），左侧提示在运行中追加「停止」说明即可；运行历史可经 `state.runListBySession`（S2-2 的 Remote 已有）。
  - **S4-3**：双击入口 `NodeGraphView.openNode`。
  - **S7-1**：见上面「设计态已知问题清单」。
  - 通用：`useGraphState.save()` 返回 `SaveOutcome`，`code: 'SUPERSEDED'` 表示 Host 已存但视图未采用（用户已离开或在途编辑）——调用方**不要**当错误提示；`state.discardCurrentDraft()` 在任何「放弃当前图」的路径上调用。
