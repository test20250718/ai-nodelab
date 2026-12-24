# 03 · DSH 事实与坑

> 记录**已核实**的 DSH 事实（出处为安装版文档/README，2026-12-24 读）与**待验证**清单。S0-2 探针后把结论写回本文 §3。
> 文档路径：`C:\Users\Admin\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`（下称 `$PKG`），文件读取工具可直接读；原生 `ls`/`grep`/node 读不了 asar。
> dsh-doc skill 参考：`$PKG\dsh-agent-preset\skills\dsh-doc\references\*.md`（下称 `$DOC`）。

## 1. 已核实的事实

### 插件与安装
| # | 事实 | 出处 |
|---|---|---|
| F1 | 插件 = bundle：`package.json` 声明 `dsh.bundle.patch`，YAML patch 用 `- insert: [{id, name, config}]` 插 Loader 行；override 时替换整个 `config` | `$DOC/host-plugin.md` |
| F2 | Host 半边导出 `export function apply(ctx, config)`，可带 `export const inject = [...]`、`export const Config`；所有资源在 `apply` 内用 `ctx.effect` / `ctx.on` 注册并返回清理函数 | 同上 |
| F3 | 安装只用 `plugin_manager install_bundle`，target 为包的绝对目录；`application`/`warnings` 决定是否生效；**替换已安装包需重启** 才加载新 Host 模块 | `$DOC/plugin-development.md`、`host-plugin.md` |
| F4 | 本地目录安装是链接 checkout，直接读包目录文件；`files` 不过滤链接目录 | `host-plugin.md` |
| F5 | 显示元数据：`locale/en.json` + `zh.json` 的 `meta.title/description/detail`，导出 `./locale/*.json` 与 `./icon`；图标 ≤256 KiB | `host-plugin.md` |

### Client 模块
| # | 事实 | 出处 |
|---|---|---|
| F6 | Client 格式：`window.__ModuleLoader__.load({ id: '<包名>', factory(require) { … return { inject:[…], apply(ctx){…} } } })`；`require('react')` 来自浏览器模块表；`package.json` 的 `dsh.client = {platform:'web', immediately:true, inject:[…]}`，并导出 `./client` | `$DOC/ui-plugin.md`、`templates/decoration/*` |
| F7 | slot 注册：`ctx.slots.inject('<slot>', () => ctx.slots.register({ name:'<slot>', id, order }, Component))`；示例 slot `conversation.composer.dock`；slot 名与 props 通过 `cordis_inspect_query Slots.listSubTree` 查 | 同上 |
| F8 | 工厂无副作用；样式/监听/定时器放 `apply` 里用 `ctx.effect`/`ctx.on`；组件样式随 React 元素渲染以便卸载清理 | `ui-plugin.md` |
| F9 | **不** `require('@deepseek-ai/dsh-client-ui-primitives')` 或任何 Harness Client 包；复制其 `src/*.tsx`/`*.module.css` 的标记与样式，类名加插件前缀，只留 `--dsw-alias-*` | `$DOC/practices.md` §UI |
| F10 | 不 iframe、不往 `document.body` 追加、不替换 app root；颜色只用 `--dsw-alias-*`；文本走 `ctx.locale` | `practices.md`、`ui-plugin.md` |

### 会话与 Agent 实践
| # | 事实 | 出处 |
|---|---|---|
| F11 | **会话日志是唯一事实源**；不要追加新 `type` 的会话事件（未知事件需 `ignorable:true`，实时 `append()` 设不了，会导致会话无法重开）；插件数据放 storage 服务 | `practices.md` |
| F12 | 每 session 的派生状态用 `ctx.sessionProjections`，`apply(state,event)` 纯同步；不要订阅 `session/event` 后重扫；**不要轮询 `agent/status`**；等 `turn/end`/`assistant/message`/`tool/result`，实时 token 用 `agent/assistant-stream` | `practices.md` |
| F13 | 加提示用 `ctx.systemPrompt.section()`；每 agent 上下文用 `agent.inject()`（记 `agent/inbox/spliced`，不唤醒）；要唤醒用 `agent.followup()`；`agent/request` 监听改不了消息 | `practices.md` |
| F14 | 按 agent 注册：在 `agent/created` 监听拿 `agent.ctx`，用 `agent.ctx.effect()` 包裹，**并在插件自己的 effect 里按 agent 键保留 disposer**（卸载插件不会自动清 agent.ctx 上的注册） | `practices.md` |
| F15 | 工具策略强弱：`ctx.tools.restrict()` 只删；`ctx.tools.guard()` 只拒（同步）；需要等待用户决定的用 `tools/pre-execute` 返回 `ask`；观察结果用 `tools/result` | `practices.md` |
| F16 | waterfall 监听不拥有决定时必须 `return next()`；改 `agent/pre-step` 决定要 spread | `practices.md` |

### 子代理、模型、问人
| # | 事实 | 出处 |
|---|---|---|
| F17 | 子代理接缝 `ctx.subagents`（`dsh-subagent`），后端：spawn-in-process / fork-in-process / dsh-sdk（跨进程）/ acp / claude-code / codex；模型侧工具 `dsh-tool-subagent` 的参数含 `provider`/`model`/`reasoning_effort`/`name`/`prompt`（本会话工具表可见） | `$DOC/packages.md`、本会话工具定义 |
| F18 | `dsh-client-ui-subagent`：`subagentCatalog` 投影给出每个子会话的运行/空闲/完成、token、时长；子会话可在**右侧边栏**打开，资源 `dsh-resource://subagentchat/session/<child>?parent=<parent>&mode=<mode>`，tab 渲染 `sidebar.chat.conversation`；continuable 子代理可用 `subagents/prompt` 续聊、`subagents/interruptByUser` 停止。**已知限制**：不区分失败/取消/拒绝/token 耗尽 | `$PKG/dsh-client-ui-subagent/README.md` |
| F19 | `dsh-agent-team`：**单进程、共享一个 checkout、无 worktree/文件锁**；`list_agents`/`send_message` 树内通信；`interrupt_agent` 需 `config.interrupt` 开启；Team 模式默认关 | `$PKG/dsh-agent-team/README.md` |
| F20 | 问人：`ctx.userQuestions`（`dsh-user-questions`）、工具 `dsh-tool-ask-user`、UI `dsh-client-ui-user-questions`（composer 接管）；审批：`ctx.approval`（`dsh-user-approval`）；**回答提问/授权只能由人执行** | `packages.md`、`$DOC/user-actions.md` |
| F21 | 模型：共享模型目录 + `session.selectModel`（`dsh-client-ui-model-selection`）；子代理设置页有「代理可为子代理选择的模型」（`dsh-client-ui-settings-subagent`） | `packages.md` |
| F22 | Agent preset = `@deepseek-ai/dsh-agent-preset` 声明（bundle patch 携带），贡献 scoped tools / persona（`dsh-persona`）/ prompt sections / policies；shipped presets：standard / ptc / minimal / cordis | `$DOC/compositions.md` |
| F23 | 一个操作两个调用方：Host service 方法 → Client 经 Host 入口（如 session command，`ctx.remote.commands.execute()`）→ 可选 agent 工具；逻辑只写一份 | `user-actions.md` |
| F24 | `dsh-client-ui-layout` 提供 `ctx.layout` viewing-state 服务（导航 + 面板）；`dsh-experimental-client-ui-stats` 以「实验性会话 View」贡献，说明插件可加会话视图 | `packages.md` |
| F25 | `dsh-agent-instructions` 自动加载工作区 `AGENTS.md`（预算 65536 字节/链）——本项目入口协议就靠它 | `$PKG/dsh-agent-instructions/README.md` |
| F26 | 验证：不另起浏览器、不找 token/截图；无浏览器控制时只做语法/清单/inspect 验证并**明确报告视觉未验证**；交付前做一次 UX 评审（subagent 或自己） | `$DOC/verification.md` |
| F27 | **HMR 免重启（已实测 2026-12-24）**：Plugin Manager 触发的 profile 重组会替换「磁盘上文件已变」的插件，包括链接包的构建产物。**实测配方**：`node build.mjs` → `plugin_manager set_plugin target=include:ai-node enabled=false` → `enabled=true`；两次重载同一 pid（43904），无重启。**注意**：对已安装的链接包再调 `install_bundle` 只返回 `already-installed`，**不触发重组**；默认配置下也没有文件监视自动拾取（`root: []`）。加载失败的替换报 `failed` 并带错误，下次重组再试 | `$PKG/dsh-hmr/README.md` 行 49；S0-1 实测 |
| F28 | **Client 免刷新**：普通插件启用/禁用不刷新页面、不重启 Host 即生效；代码重建会用**全新组件状态**替换受影响插件；依赖它的插件随之重载 | `$PKG/dsh-client-hmr/README.md` |
| F29 | 后台作业（`job_output` 等）记录在**内存**，随 harness 关闭结束 → 重启即丢 | `$PKG/dsh-jobs-local/README.md` |
| F30 | 终端会话（PTY）**进程内**，不跨重启 | `$PKG/dsh-terminal/README.md` |
| F31 | 会话持久化：模型请求前、顶层工具产生副作用前、每步开始前各打一次检查点，崩溃后可从已存请求/调用/结果**无损恢复**；未完成的 assistant 流是瞬态（丢）；被打断的工具调用以「结果未知」恢复，**不会自动重试** | `$PKG/dsh-session-checkpoint-policy/README.md` |
| F32 | 定时任务持久：停机后只投递最近一次错过的事件；崩溃后可能重复投递 | `$PKG/dsh-schedule`（工具定义）|
| F33 | **DSH 没有重启命令**：`restart-required` 只是 `install_bundle` 等返回的状态（`no-hmr` 等），重启由调用方负责。桌面版是 Electron 多进程，可执行文件 `C:\Users\Admin\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe`，`DSH_PROFILE=desktop`，`dsh` CLI 不在 PATH。本项目用 `tools/restart-dsh.ps1` 重启（默认干跑，`-Execute` 才执行；先分离拉起器 → WM_CLOSE → 超时强杀）。**未经真实验证**：拉起器是否能活过宿主进程死亡，首次真用时裁定 | 本机 `Get-Process` / `$env:*` 实测；`$PKG/dsh-plugin-manager/README.md` |
| F34 | 本机 PowerShell 把无 BOM 的 UTF-8 `.ps1` 当 ANSI 读，中文会破坏语法 → **PS1 一律纯 ASCII** | 实测 `tools/restart-dsh.ps1` 首版 |

## 2. 红线（违反 = 会话损坏或插件被拒）

1. 不写自定义会话事件类型（F11）。
2. 不 import 任何 Harness Client 包（F9）。
3. 不 iframe / `document.body` / 字面颜色 / 硬编码文本（F10）。
4. 不轮询 `agent/status`（F12）。
5. `agent.ctx` 上的注册要在插件 effect 里留 disposer（F14）。
6. 答问/授权只给人（F20）。
7. 不手改 profile / `$DSH_HOME`（F3）。

## 3. 待验证清单（S0-2 探针，结论写回此处）

| # | 问题 | 影响 | 若否的退路 |
|---|---|---|---|
| U1 | Host 插件直接经 `ctx.subagents` 生成的子代理，是否进入父会话 `subagentCatalog`，能否用 F18 的地址在右侧边栏打开？ | **最承重**：决定双击导航与状态订阅能否复用 | 改为让编排会话的 agent 通过工具生成（`agent.followup` 驱动），或自建 catalog |
| U2 | 生成子代理时能否指定 model / reasoning effort / preset（工具集）？ | 节点「选模型」「工具集」 | 模型：确认服务方法有 model 参数；preset：在 `agent/created` 对子代理 `agent.ctx` 做 `ctx.tools.restrict()` |
| U3 | 能否在 runner 子代理的 `agent.ctx` 上注册 `submit_output` / `escalate` 工具并在 Host 侧观察其调用？ | 冒泡与产出契约 | 工具结果写 storage 域 + runner 订阅 `tools/result` |
| U4 | 插件能否（a）新增会话视图，（b）编程打开右侧边栏 tab？ | 图放哪里、双击怎么开 | (a) 右侧边栏 tab 或独立页面；(b) 导航主区域到子会话 |
| U5 | esbuild 产出的 `client.js`（CJS 包在 factory 里、`react` external）能否被 `__ModuleLoader__` 加载并在 slot 渲染？ | 整个 Client 工具链 | 无构建手写 JS + `React.createElement` |
| U6 | Client 如何读共享模型目录（给属性面板的模型下拉）？ | 属性面板 | 文本输入模型 id |
| U7 | 子会话的待答 `ask_user_question` 是否有 Client 投影可订阅？答复走哪个 Remote 命令？ | 图层面弹窗（S6-1） | 弹窗只提示「有待决策」，引导双击进子会话回答 |
| U8 | 插件能否向 Client 推送自定义 Remote 事件（观察流）？ | 运行态实时性 | 订阅 `subagentCatalog` 变化重取 + 运行中 1 s 兜底轮询 |
| U9 | Host 侧能否拿到子代理的步数 / token 用量 / 最近工具名？ | 卡片摘要、预算 | 步数由 runner 计（`agent/pre-step`），token 用 `ctx.tokenMeter`，否则省略 |
| U10 | ✅ **已验证（2026-12-24，S0-1）**：Host 免重启 = 是（`set_plugin` 关→开触发重组，marker 日志证明新模块在原进程加载；配方见 F27）。Client 免刷新 = 按文档应随同一次重组替换（`dsh-client-hmr`），**视觉待用户确认** | 已定：开发循环无需重启 | 返回 `restart-required` 时才按重启协议；重启前确认其它会话空闲（AGENTS.md 收尾清单） |

## 4. 查证方法

1. 工具里有 `cordis_inspect_list` / `cordis_inspect_query` → 优先用（Service、Event、Slots.listSubTree、Config.listConfigs、Theme）。
2. 否则读 `$PKG/<包名>/README.md`，再读 `src/`（asar 内用文件读取工具）。
3. 需要列 asar 目录时，按 `$DOC/locate-docs.md` 用 `DSH_NODE_EXECUTABLE` + `ELECTRON_RUN_AS_NODE=1` 跑 `readdirSync`。
4. 任何与本文不符的发现：**先改本文，再改代码**，并在当前任务卡「产出记录」注明。
