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

## 3. 探针结论（S0-2，2026-12-24）

> **"运行时"** = 探针真实跑过（源码 `tools/probe-s0-2/`，结果 `.spike/probe-results.json`）；**"源码"** = 读 README/src 确认、未运行。签名以 `$PKG/<包>/src` 为准。

| # | 结论 | 事实（签名 / 出处） | 退路 |
|---|---|---|---|
| U1 | ✅ **运行时=是** | `ctx.subagents.startActivation({ provider:'spawn', label, name?, childId?, prompt: ContentBlock[], parent: Agent, signal, delivery:'caller', agentOptions?, agentPreset?, outputSchema?, maxDepth? })` → `Promise<{ childId, name, messageId?, result: Promise<SubagentResult>, dispose() }>`。本地子代理**总是**进父会话目录；`listDescendants(parent.id)` 返回 `{ mode:'continuable', label, id, name:'agent-N', kind:'child', parentId, depth:1, path, activity:'inactive', hasChildren:false }`。预留 `childId`（`'session-'+uuid`）→ 保证 `messageId`，且 `agent/created` 能按 id 识别。`$PKG/dsh-subagent/src/types.ts`、README 行 61–74 | — |
| U2 | ✅ **运行时=是** | `agentOptions: AgentOptions { provider?, model?, reasoningEffort?, maxTokens? }` 合并到子代理 `agent.options`（实测 `{provider:'glm', model:'glm-5.4', maxTokens:400, subagentDepth:1}`）。`agentPreset?: string` 仅 in-process spawn 支持，不传则继承父的 preset 修订。`$PKG/dsh-agent/src/runtime-types.ts:32` | — |
| U3 | ✅ **运行时=是** | 根 ctx 上 `ctx.on('agent/created', async ({ agent, source }) => …)`（**serial**，第一步之前；`source:'startup'`）→ `agent.ctx.tools.register(ToolDefinition) → disposer`、`agent.ctx.on('agent/pre-step', (payload, next) => { …; return next() })`。**`agent/pre-step` 是 waterfall，不 `return next()` 子代理首步即 TypeError "reading 'kind'"（实测踩坑）**。`ToolDefinition = { name, description, parameters: JSONSchema, output: { schema, render(args, value): ContentBlock[] }, execute(args, exec) }`；`tools/result` 事件 `(exec:{name,…}, result:{ isError, content, value, concludesTurn? })`。`$PKG/dsh-tools/src/contracts.ts:27`、`$PKG/dsh-agent/src/runtime-types.ts:291` | — |
| U4a | ✅ **源码=是** | 会话视图 = `ctx.slots.inject('conversation.view', () => ctx.slots.register({ name:'conversation.view', id, order, locale: NS, label: () => t('…'), inject: (sessionId) => props }, Component))`；可选 `ctx.uiConversation.views.register({ target, create })`。`ctx.locale.register(NS, { zh, en })` + `ctx.locale.bind(NS)` **是 UI 文本的注册方式**（`locale/*.json` 只给 Plugin Manager 元数据）。范例 `$PKG/dsh-experimental-client-ui-stats/src/client/index.ts:63-127` | 右侧边栏 tab 类型或独立页面 |
| U4b | ✅ **源码=是** | `ctx.sidebarRight.openResourceIn(sessionId, address, options?)` / `openResource` / `openTabIn(sessionId, kind, options?)` / `closeIn(sessionId, tabId)`；address 须为 `dsh-resource://…` 且被某 tab 类型认领（子会话：`dsh-resource://subagentchat/session/<child>?parent=<parent>&mode=continuable`）。`ctx.layout.openRightbar(track, fullscreen)`。`$PKG/dsh-client-ui-sidebar-right/src/client/service.ts:243-255,380-403` | 导航主区域到子会话 |
| U5 | ✅ **运行时=是** | S0-1 已验证 esbuild CJS-in-factory；`react` 由模块表 `require('react')` 提供（18.2） | — |
| U6 | ✅ **源码=是** | Client：`ctx.remote.session.modelCatalog()` → `RemoteResult`（已挂载的 `session` 命名空间；注入 `remote`）。`$PKG/dsh-client-ui-model-selection/src/client/catalog.ts:56` | 文本输入模型 id |
| U7 | ✅ **源码=是** | Host 投影 `userQuestions`（`PendingUserQuestion`/`SettledUserQuestion`，`$PKG/dsh-user-questions/src/projection.ts`）；Client：`ctx.remote.userQuestions.attachWait(sessionId, callId, claimSignal)`（stream）、`ctx.remote.userQuestions.answer(sessionId, callId, { answers: [{ id, selected: [label] }] })`；Host：`ctx.userQuestions.answer(agent, callId, answer)`。答复只能由人。`$PKG/dsh-client-ui-user-questions/src/client/index.ts:227,295` | 弹窗只提示 + 跳转子会话 |
| U8 | ✅ **运行时=是（Host 挂载 + Client 调用全链路，用户目视确认）** | **Host**：`class X extends TypertRemoteService { constructor(ctx){ super(ctx,'aiNode') } }` + `@Remote({ name, mode?: 'stream', resources? })`（**TC39 标准方法装饰器**，靠 `__esDecorate`/`__runInitializers` 降级——esbuild 自动做；Node 不解析 `@`）；`ctx.plugin(X)` 挂载；Gateway **SRC 模式**接受无生成产物的服务（参数须简单具名、JSON 安全）。**Client**：`ctx.connection.rpc.call('/api', '<namespace>/<method>', { args: { <参数名>: 值 } }, signal)` → **`{ ok: true, value } | { ok: false, error }`**（Gateway 原样透传，错误重建为 RemoteError）；流：`rpc.open('/api', endpoint, payload, signal, uplink)`。`ctx.remote.$mount()` 只接受生成物；**`ctx.remote.$on` 只接受宿主白名单事件**，推送只能靠 stream Remote。`$PKG/dsh-api-gateway/README.md` 行 29,58,68；`src/client/index.ts:458-465` | 拉取：订阅 `subagentCatalog` 变化重取 + 1 s 兜底 |
| U9 | ✅ **运行时=是** | `agent.ctx.on('agent/pre-step', ({ agent, messages, turn, step, signal, modelSelection }, next) => next())` 计步（实测 1,2）；`agent.ctx.on('tools/result', (exec, result) => …)` 取最近工具名（实测 `probe_ping`、`structured_output`）；token：`ctx.tokenMeter`（未验证）。`subagent/start`/`end`：`{ runId, provider, parentSessionId, id, local }` / `+ stopReason, lastAssistantMessage`。**`SubagentResult = { output: ContentBlock[], structured?, diagnostic?, stopReason: 'completed'|'aborted'|'error'|'max-tokens'|'refusal' }`** | — |
| U10 | ✅ **已验证（S0-1，用户目视确认）**：Host 免重启 = 是（配方见 F27）；Client 免刷新 = 是 | 开发循环无需重启 | `restart-required` 时才按重启协议 |

### 3.1 S0-2 新增事实（后续卡直接依赖）

| # | 事实 | 出处 |
|---|---|---|
| F35 | **内置结构化产出可用**：`startActivation({ outputSchema })` → 子代理获得自动提供的 `structured_output` 工具（结果含 `concludesTurn:true`），`result.structured` 返回校验后的对象（实测 `{ text: 'probe-complete' }`）。**有 schema 时 `result.output` 含 tool-call 块而非纯文本，节点产出应优先取 `structured`**。续聊/冷恢复后无 schema | 探针 B 变体；`dsh-subagent/README.md` 行 121 |
| F36 | **链接包不能裸 `import '@deepseek-ai/*'`**（解析自包自身目录 → `ERR_MODULE_NOT_FOUND`，实测）。**解法**：`createRequire(process.argv[2] + '/node_modules/@deepseek-ai/x/package.json')`（Host 以 `electron <desktop-host>/lib/index.js <installRoot>` 启动，`argv[2]` = `…\app.asar\dsh`；兜底：栈帧里 cordis 的 file URL）→ `require.resolve('@deepseek-ai/<pkg>')` → `import(pathToFileURL(resolved).href)`，得到**与 DSH 同一模块实例**（实测 `ctx.subagents instanceof TypertRemoteService === true`）。Host env **没有** `DSH_INSTALL_DIR` | 探针 `resolve(typert-protocol)` |
| F37 | Host 引擎：Electron 44.7 / Node 24.21；`process.cwd()` = `C:\Users\Admin\.dsh\profiles\desktop` | 探针 `process-facts` |
| F38 | 父 Agent 必须是精确活实例 `ctx.agents.get(sessionId)`，否则 `UNAUTHORIZED`；`maxDepth` 默认 1 → runner 子代理不能再委派 | `dsh-subagent/src/index.ts:275` |
| F39 | 续聊 `ctx.subagents.sendMessage(sender: Agent(root), targetId, content: ContentBlock[], { signal }) → Promise<MessageId>`；中断 `ctx.subagents.interrupt(childSessionId, { kind:'user' })`；`waitForTreeWork(root)`；Agent：`cancel(cause, { keepInbox? })`、`whenIdle()`、`followup/steer/inject(message)`、`send(message, 'next-turn'|'next-step', wakeup)` | `dsh-subagent/src/index.ts:368-392`；`dsh-agent/src/runtime-types.ts:213-271` |
| F40 | 子会话地址 `mode` 取值 = `'continuable'`（本地 spawn）；视图 slot = `conversation.view` | 探针 `listDescendants` |
| F41 | **桌面版 fetch 走 IPC 桥**，`dsh-host-webserver` 只服务浏览器 → **不要用裸 HTTP 路由做 Host↔Client 通道**，走 `ctx.connection.rpc` | `$PKG/dsh-host-webserver/README.md` 行 12 |
| F42 | `ctx.commands.register({ name, description, input?, handler: ({ agent, rawInput }) => ({ kind:'success'|'error', text }) })`：人面斜杠命令，每次执行写会话日志；适合触发，不适合传数据 | `$PKG/dsh-commands/README.md` 行 32-46 |
| F43 | 动态双半包（cordis runners）是"模型运行时定义插件"的机制，静态插件**不适用** | `$PKG/dsh-cordis-client-runner/README.md` 行 32 |
| F44 | **storage domain**：`defineDomain({ name, version, tables: { t: domainTable(zodSchema) } })`，**域名必须匹配 `^[a-z][a-z0-9_]*$`**（`aiNodeGraphs` 被拒，实测）；`ctx.storageDomain.open(spec)` → `domain.table(t)` 有同步 `get/entries/keys/size` 与异步 `put/delete/update`；写先落盘再 resolve。落盘文件 `~/.dsh/storages/<domain>.json`，结构 `{ unit:{name,version}, global, tables:{ t: { key: record } } }`。`defineDomain`/`domainTable` 来自 `@deepseek-ai/dsh-storage-domain`、schema 用 `zod`——两者都按 F36 从安装目录动态加载（zod 解析到 `app.asar/dsh/node_modules/zod/index.cjs`，鸭子类型只需 `safeParse`）。`ctx.inject(['storageDomain'], cb)` 让插件在无该服务的 profile 中保持惰性 | S2-1 实测；`$PKG/dsh-storage-domain/README.md`、`src/spec.ts`、`src/domain.ts` |
| F45 | `ctx.inject(deps, callback)`：deps 就绪后执行 callback，其内注册随作用域回收；`ctx.effect(() => disposer, label)`。工具注册用 `scoped.tools.register(ToolDefinition)`（返回 disposer）。**在已有会话里注册的工具不会出现在该会话的工具表**——工具在 agent 创建时快照，验证需新会话 | S2-1；`$PKG/cordis/src/registry.ts:300` |
| F46 | **手写 `@Remote` 降级的正确形状**：`const X = class X extends Base { static { decorate(this, …) } … }`（类**表达式**赋给 const，`static {}` 里用 `this` 指向构造函数）。写成 `class X …` 再在 `static {}` 里引用 `X` 是 TDZ 错误（`Cannot access 'X' before initialization`，实测）——这正是 DSH 编译产物用 `let X = (() => { … return class X extends _classSuper { static {…} } })()` 的原因。esbuild target es2022 保留 `static {}`/`extends 动态基类`，Node 24 与 Electron 44 都支持。`ctx.plugin(Class, config)` 返回 PromiseLike fiber（`Object.keys` 只有 `then`）；`config` 即构造函数第 2 参数 | S2-2 实测 |
| F47 | **`rpc.call` 返回是两层信封**：Gateway `{ ok: true, value } | { ok: false, error }`，其中 `value` 是 Host 方法自己的返回——我们的方法再返回 `{ ok: true, data } | { ok: false, code, message }`。Client 侧统一解包：`r.ok ? (r.value.ok ? r.value.data : 业务错误 r.value.code) : 传输错误 r.error`。实测 `ping` → `{"ok":true,"value":{"ok":true,"data":{…}}}`，`graphList` → `value.data.graphs` 含种子图（storage → Remote → 浏览器全链路） | S2-2 用户实测 |

## 4. 查证方法

1. 工具里有 `cordis_inspect_list` / `cordis_inspect_query` → 优先用（Service、Event、Slots.listSubTree、Config.listConfigs、Theme）。
2. 否则读 `$PKG/<包名>/README.md`，再读 `src/`。
3. **读 asar 内源码用现成工具**（S0-2 已做，纯 ASCII）：`& tools/asar.ps1 -Script tools/asar.mjs -ScriptArgs @('ls', '<dir>')`；搜索：`@('grep', '<dir>', '<regex>', '--include', '*.ts', '--max', '40')`——**grep 的根参数必须是目录**（传文件会 0 匹配），模式在 PowerShell 里用单引号，内部单引号写两个。原生 `ls`/`grep`/node 读不了 asar，不要用 `$DOC/locate-docs.md` 里的手写配方重复造。
4. 任何与本文不符的发现：**先改本文，再改代码**，并在当前任务卡「产出记录」注明。
