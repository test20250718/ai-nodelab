# S3-6 · 状态条、保存加载、主题与 locale

- **层**：Client（`packages/ai-node/src/client/`、`locale/`）
- **阶段**：S3
- **依赖**：S3-3、S3-5、S2-1（`graph.save` 等命令）
- **状态**：⬜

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

- [ ] 状态条左提示随模式切换；右侧「可运行」/「3 个问题 · AI 没有角色」正确。
- [ ] 保存 → 刷新页面（或重开会话）→ 图还在；另存生成副本；新建/打开在有脏改动时弹确认。
- [ ] 关闭标签页时有未保存修改 → 浏览器原生离开提示出现。
- [ ] 运行按钮在有问题时禁用且 Tooltip 说明；无问题时可点击（占位日志）。
- [ ] `grep` 无字面颜色；zh/en 键一致；无硬编码文本。
- [ ] S3-1~S3-5 验收全部复跑通过（含 S3-3 与 S3-4 的交互互斥）。
- [ ] 浅色/深色主题切换后画布、卡片、面板、状态条对比正常（无浏览器控制则写「视觉未验证」）。

## 风险与退路

- `localStorage` 在宿主环境不可用：草稿功能降级为仅 `dirty` 标记 + 离开提醒。

## 产出记录（完成后填）

- 主题 token 最终清单（名称 → 用途）：
- 设计态已知问题清单：
- 给下游卡的提醒（StatusBar 运行态插槽、运行按钮接入点）：
