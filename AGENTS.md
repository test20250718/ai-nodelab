# ai-node — DSH 节点图 AI 工作流插件

> 本文件由 DSH 自动加载进每个会话（`dsh-agent-instructions`，预算 64 KB）。**新会话先读完本文件，再按「开工流程」行动。**

## 这是什么

一个 DeepSeek Harness（DSH）插件。用户在会话里用**节点图**编排多个 AI 代理：

- **每个 AI 节点 = 一个带工具的完整 DSH 子代理会话**（和普通 DSH 对话一样，可续聊、可中断）。
- 节点按 DAG 连接：上游产出拼进下游的任务提示词。
- 节点搞不定 → 在最终回复末尾追加上报块 `<<<ESCALATE … ESCALATE>>>`（子代理没有提交工具，最终文本即产出，见 `docs/02` §5 / `docs/03` F68）→ 按配置的**冒泡链**逐级交给上层 AI 决策（指导重试 / 换配置重生 / 继续上冒）→ 链尾**冒泡给人**。
- 人在**节点图层面**观察进度；**双击节点**在右侧边栏打开该节点的对话；冒泡到人时在**图层面弹窗**决策。

设计已拍板，见 `docs/01-产品与设计决策.md`；**不要重新问用户已拍板的问题**。

## 新会话开工流程（必须按顺序）

1. 读 `docs/任务卡/README.md` 的「状态表」，取**第一张状态不是 ✅ 的卡**。
2. 通读那张卡；读它「依赖」列里每张卡末尾的「产出记录」。
3. 卡里会指明需要读 `docs/01`~`docs/04` 的哪一节，按需读，不必全读。
4. 凡涉及 DSH API（Service 方法、事件名、slot 名、Remote 命令）：先加载 `dsh-doc` skill，用 `cordis_inspect_query`（有则用）或读包 README/源码确认。**不凭记忆猜 API**；发现与 `docs/03` 不符，先更新 `docs/03` 再写代码。
5. 开工 → 完成 → 按「完成一张卡」收尾。

## 目录

```
AGENTS.md                  ← 本文件
README.md                  ← 给人看的项目简介
docs/
  01-产品与设计决策.md       ← 愿景、用户已拍板的决策、UX 规格
  02-架构设计.md             ← 分层、数据模型、执行模型、冒泡协议、包布局
  03-DSH事实与坑.md          ← 已核实的 DSH 事实（带出处）、红线、待验证清单
  04-参考项目映射.md          ← 从 lattice-ui 节点编辑器搬什么、文件行号
  任务卡/                    ← README(索引/状态表/约定) + 26 张卡（含 2026-12-25 追加的 S6-4 AI 生成与导入、S6-5 自动布局）
packages/                   ← S0-1 创建
  graph-model/              ← 纯逻辑：图模型、校验、编译（无 DSH 依赖，可单测）
  ai-node/                  ← DSH bundle：Host 半边 + Client 半边 + locale/icon
tools/                      ← asar.ps1 + asar.mjs（读 app.asar 内源码：ls / grep）、restart-dsh.ps1、probe-s0-2/（S0-2 探针源码，已卸载）、render-smoke.mjs（Client：真实 client.js 离线渲染冒烟，见 F55；多帧场景支持 useState/useRef/useEffect 真实语义）、apply-smoke.mjs（Host：真实 index.js 的 apply() + 串行运行全链路冒烟，见 F61）、session-digest.mjs + session-show.mjs（解压子会话 zstd 日志看子代理到底做了什么，见 F64）
.spike/                     ← 本地探针产物（gitignore）：host-apply.log、probe-results.json
```

## 硬规则（来自 DSH 实践，违反会导致会话损坏或插件被拒）

1. **不往会话日志写自定义事件类型**。插件数据放 storage 域（`dsh-storage-domain`）。
2. **Client 不 `require` 任何 `@deepseek-ai/dsh-client-*` 包**；控件自己写，复制 token。
3. **不 iframe、不往 `document.body` 追加、不用字面颜色**（只用 `--dsw-alias-*`）、**可见文本走 locale**。
4. **不轮询 `agent/status`**；等 durable 事件 / 订阅投影。
5. 按 agent 注册的东西放在 `agent.ctx` 上，用 `agent.ctx.effect()` 包裹，并在插件自己的 effect 里保留 disposer。
6. 回答 agent 提问 / 授权类操作**只能由人执行**，不暴露给代理当工具。
7. 安装 bundle 只用 `plugin_manager install_bundle`，不手改 profile。
8. **Host 代码不静态 `import '@deepseek-ai/*'` 或 `zod`**（链接包解析不到，`docs/03` F36）。只用 `ctx.*` 服务；确需 DSH 导出时用 `src/host/dsh-modules.ts` 的 `loadDshModule('<specifier>')`（已在 S2-1 验证：typert-protocol、storage-domain、zod）。
9. **waterfall 事件监听（`agent/pre-step` 等）不拥有决定时必须 `return next()`**，否则子代理首步即崩（F3 实测）。
10. **源码不用 Node 剥类型不支持的 TS 语法**：`constructor(private x)` 参数属性、`enum`、`namespace`——测试直接 import `.ts`，遇到就 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。字段在构造函数里显式赋值。

## 分区（不要越界改文件）

| 卡类型 | 只允许改 |
|---|---|
| S1-*（图模型） | `packages/graph-model/` |
| S2-*、S4-*、S5-*、S6-*（Host） | `packages/ai-node/src/host/`、`src/shared/`、`cordis.patch.yml` |
| S3-*（Client） | `packages/ai-node/src/client/`、`locale/`、`icon.svg`、`docs/DETAIL.md` |
| S0-1 | 全部骨架文件 |
| S7-* | 任意，但只做收尾 |

任何卡都可以：重新构建 `packages/ai-node/`（`node build.mjs`）、更新 `docs/03` 与任务卡状态。

## 完成一张卡（收尾清单，缺一不可）

1. 单测通过（根目录 `node --test "packages/*/test/*.test.ts"`）；类型检查通过（`node node_modules/typescript/bin/tsc --noEmit -p packages/graph-model/tsconfig.json` 和 `-p packages/ai-node/tsconfig.json`）；`node packages/ai-node/build.mjs` 构建通过。**改了 Client 代码再加一步**：`node tools/render-smoke.mjs`（以及 `--presets`）必须三种状态都 `ok`；**改了 Host 代码再加一步**：`node tools/apply-smoke.mjs` 必须 `apply smoke: done`（三作用域激活 + `runStart → done`）。两个 smoke 都用真实产物跑，并模拟 Cordis 的 inject 守卫（F55/F61：读写未声明的 `ctx.<service>` 会抛且被静默吞掉，**可选服务一律 `ctx.get(name)`**），能抓住「视图整片空白」「作用域静默缺失」这类崩溃；它们不替代目视和真实运行。
2. 构建后让 DSH 加载新代码：**首次**用 `plugin_manager install_bundle`（target = `D:\works2\ai-node\packages\ai-node`）；**之后每次重建**用 `set_plugin target=include:ai-node enabled=false` → `enabled=true` 触发重组（已安装的链接包再调 `install_bundle` 只返回 `already-installed`，不会重载）。读 `application` / `warnings`。链接包重建后 HMR **免重启**替换 Host、**免刷新**替换 Client（`docs/03` F27，S0-1 已实测）；若返回 `restart-required`，**按「重启协议」执行：保存进度、报告、停下等用户**。
3. 逐条自测卡内「验收」，如无浏览器控制，明确写出「视觉未验证」。
4. 在卡末尾「产出记录」填写：改了哪些文件、关键 API 实际签名、未验证项、给下游卡的提醒。
5. 把 `docs/任务卡/README.md` 状态表里该卡改为 ✅；若发现后续卡的前提不成立，顺手改那张卡并在其顶部加「⚠ 前提变更」说明。

## 构建与环境

- Node / pnpm 路径用 `load_workspace_dependencies` 取；不要猜 PATH。
- **PowerShell 脚本一律纯 ASCII**：本机把无 BOM 的 UTF-8 `.ps1` 当 ANSI 读，中文会撑坏语法（`tools/restart-dsh.ps1` 已踩过）。
- **改中文 Markdown 不要用 PowerShell 管道 / `Set-Content` / `>` 重定向**：5.1 会写成 UTF-16 或撑坏编码（`docs/02` 被清空过一次，靠 `git show HEAD:<path>` 恢复）。用 `edit` 工具；多行匹配失败时用 `.spike/` 下的一次性 Node 脚本做 `includes`/`split` 替换，并先 `git diff --stat` 核对。
- 开发依赖（工作区根）：`esbuild`（打包）、`typescript` 7 + `@types/react` 18 + `@types/node` 24（类型检查）。`react` 在 Client 侧由浏览器模块表提供（`require('react')`），**不安装**。`pnpm-workspace.yaml` 的 `allowBuilds: { esbuild: false }` 让 `pnpm install` 退出码为 0。
- `packages/ai-node/index.js` 与 `client.js` 是构建产物，必须提交（本地目录安装直接读它们）。

## 重启协议（用户 2026-12-24 拍板，不得违反）

**AI 绝不自行决定重启。DSH 没有重启命令，重启 = 运行 `tools/restart-dsh.ps1 -Execute` 关闭并拉起桌面版；该脚本只允许在用户明确说「重启」之后运行。**

遇到必须重启才能继续的情况（`install_bundle` 返回 `restart-required` 等）：

1. 立即把当前进度写进本卡「产出记录」，哪怕卡没完成——标注「进行中，待重启」，写清下一步要做什么。
2. 状态表把该卡标为 `🔧（日期）待重启`。
3. **停下当前回合**，只说一句：「需要重启 DSH 才能继续，进度已保存。你的其它任务跑完后说『重启』，我来执行。」可以附一句提醒：后台任务与终端会随重启丢失。**不要**替用户检查或等待其它会话，**不要**反复追问。
4. 用户说「重启」→ 先 `tools/restart-dsh.ps1`（干跑，确认能找到进程和可执行文件）→ 再 `tools/restart-dsh.ps1 -Execute`。执行后本回合随进程一起结束，属预期。
5. 若脚本干跑报错（找不到可执行文件 / 没有进程），不要硬闯：告诉用户「自动重启不可用，请手动重启 DSH」。
6. 用户重启后回到会话发「继续」→ 读状态表与产出记录 → 先重新验证（应用已回来、插件已启用、新代码生效）→ 再继续卡。若应用没有在 1 分钟内回来，用户会手动打开；不要重复执行脚本。

## 需要用户拍板的事

只在遇到**新的重大决策**时问（例如 S0-2 探针失败导致架构要换路线）。问题一次问清，给出推荐选项。
