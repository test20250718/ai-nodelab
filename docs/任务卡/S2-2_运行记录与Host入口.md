# S2-2 · 运行记录与 Host 入口

- **层**：Host（`packages/ai-node/src/host/`、`src/shared/`）
- **阶段**：S2
- **依赖**：S2-1；参考 S0-2 产出记录中的 **U8**（Remote 事件流）
- **状态**：✅ 2026-12-24

> **⚠ 前提变更（2026-12-24，S0-2 实测）**：Remote 走 **Typert SRC 模式**——`class AiNodeRemote extends TypertRemoteService`（`super(ctx,'aiNode')`）+ `@Remote({ name })` 方法，`ctx.plugin(AiNodeRemote)` 挂载；Client 用 `ctx.connection.rpc.call('/api', 'aiNode/<method>', { args: { request } }, signal)`。`$mount`/`$on` 对第三方不可用。`Remote`/`TypertRemoteService` **不能裸 import**，按 `docs/03` F36 用 `createRequire(process.argv[2] + …)` 动态解析（拿到 DSH 同一模块实例）。推送用 `@Remote({ mode:'stream' })` + `rpc.open`，不可用时拉取。方法签名一律 `method(request)` 单参数。详见 `docs/02` §8。本卡需实测并记录 `rpc.call` 的返回封装形态。

## 目标

把图与运行的操作暴露成 **Client 可调用的 Host 入口**（Remote 命令），并建好运行记录存储。本卡只做"壳"：`run.start` 创建一条 `running` 的 Run 并立即以 `failed: 'runner 未实现'` 结束；真正的执行在 S4-1 接入。同时确定 Client 如何订阅运行变化（U8 结论决定推送还是拉取）。

## 必读

- `docs/02-架构设计.md` §8（命令表）、§9
- `docs/03` F23（一个操作两个调用方）
- `$DOC/user-actions.md`；`$PKG/dsh-api-remotes/README.md`、`$PKG/dsh-api-session-controller/README.md`（session command 的注册方式）；S0-2 产出记录里 U8 的实际签名

## 产出

```
packages/ai-node/src/shared/protocol.ts   命令名常量、wire 类型（RunSummary、RunChanged 事件负载）
packages/ai-node/src/host/
  run-store.ts        域 aiNodeRuns：create/update/get/listBySession；节流写入
  remote.ts           注册 Remote 命令：aiNode.graph.{list,get,save,delete}、aiNode.run.{start,stop,get,listBySession}
                      + 若 U8=是：发布 aiNode.run.changed
  runner.ts           骨架：startRun() 只建 Run 记录并标 failed（S4-1 替换）
  index.ts            组装：GraphStore、RunStore、Remote、Runner
test/run-store.test.ts
```

## 实现要点

1. **命令实现只写一份**：`remote.ts` 里的每个命令只做参数校验 + 调 `GraphStore`/`Runner` 的方法 + 包装返回；UI 与（未来）agent 工具都走同一方法。
2. **会话绑定**：`run.start` 需要编排会话 id —— 按实际 Remote 调用上下文取（session command 通常带 session），不要让 Client 传 sessionId 作为权威来源，除非 API 只能如此（记录在产出记录）。
3. **Run 记录**：`Run` 类型见 `docs/02 §3`。`create` 时 `graphSnapshot` 深拷贝；`update` 用 `Object.assign` 级别的浅合并 + 整体覆盖 `nodes[nodeId]`；**节流 200 ms** 写域，`status` 变化立即写。
4. **变化通知**：
   - U8 = 是：用探针记录的发布 API，每次 `update` 后推 `aiNode.run.changed { run }`（可整包，Run 很小）。
   - U8 = 否：`remote.ts` 提供 `run.get`，Client 侧（S4-2）在 `subagentCatalog` 变化时重取 + 运行中 1 s 兜底。
5. 错误返回形态统一：`{ ok: false, code, message }`，成功 `{ ok: true, data }`，Client 据此提示。
6. `run.stop` 本卡只改状态为 `stopped`（S4-1 接中断）。

## 验收

- [ ] 通过 inspect 或临时 Client 按钮（可放在探针 slot）调用 `graph.list` 得到数组；`graph.save` 后 `graph.get` 一致。
- [ ] `run.start` 返回的 Run 含 `id`、`graphSnapshot`、`sessionId`、`status:'failed'`、`nodes` 全 `pending`。
- [ ] `run.listBySession` 只返回本会话的 Run 摘要。
- [ ] U8=是时：Client 订阅收到 `run.changed`；U8=否时：产出记录写明 Client 兜底策略。
- [ ] 缺 `storage` 或 Remote 相关服务的 profile 中插件不抛（`inject` 可选）。
- [ ] 单测、构建、安装通过。

## 风险与退路

- Remote 命令注册方式与预期不同（如必须经 `dsh-api-gateway` 的 typert 生成物）：按 S0-2 U8 记录与 `dsh-api-remotes` README 走；再不行退路为 **session command**（`ctx.remote.commands.execute()` 可执行的人面/机面命令），命令名同上。
- 会话 id 获取不到：让 Client 传 `sessionId`，Host 用当前连接的会话校验（记录在产出记录）。

## 产出记录（完成后填）

- **日期**：2026-12-24。**状态**：✅ tsc 零错误；47/47；构建通过；DSH 内实测（Host 挂载 + Client 调用，用户目视确认）。
- **Remote 注册实际 API**：`loadDshModule('@deepseek-ai/dsh-typert-protocol')` → `{ TypertRemoteService, Remote }`；`makeRemoteClass(Base, Remote)` 用**类表达式** `const AiNodeRemote = class AiNodeRemote extends Base { static { esDecorate(this, [Remote({ name, mode? })], { kind:'method', name, … }, extraInitializers) } … }` 构造（手写 TS 降级 helper `esDecorate`/`runInitializers`，见 `remote.ts`；TDZ 坑见 F46）；`ctx.plugin(RemoteClass, deps)` 挂载，`deps` 即构造函数第 2 参数。方法一律 `method(request)` 单参数（SRC 模式），流方法 `async *watchRun(request, signal): AsyncIterable<Run>` + `Remote({ mode:'stream' })`。逻辑在纯类 `AiNodeService`（可单测），Remote 类每个方法一行委托。
- **Client 调用方式**：`rpc.call('/api', 'aiNode/graphList', { args: { request: {} } }, signal)`；Client `inject: ['slots', 'connection']`。`src/client/index.tsx` 里有 `callRemote()` 雏形（S3-1 搬进 `run/remote.ts` 并做两层解包）。
- **信封（实测）**：`{"ok":true,"value":{"ok":true,"data":{…}}}`——Gateway 一层 + 方法一层（F47）。
- **方法清单（`src/shared/protocol.ts`）**：`graphList/graphGet/graphSave/graphDelete`、`runStart(graphId, inputs, sessionId)/runStop/runGet/runListBySession`、`watchRun`（stream）、`ping`。**`runStart` 的 `sessionId` 由 Client 传入**——SRC 调用不带会话身份，Gateway 对 owner Peer 不做资源校验；S2-2 记录此信任决定：桌面单用户场景可接受，Remote `resources` 校验留 S7-1 评估。
- **变化通知**：推送 = `watchRun` 流（RunStore `subscribe` → `yield`）；拉取兜底 = `runGet`。S4-2 优先流。
- **RunStore**：域 `ai_node_runs`，表 `runs`，记录 `{ schema:'ai-node.run/1', updatedAt, run }`；`create` 立即落盘，`patch/patchNode` 200 ms 节流、`status` 变化立即；重载时 `running` → `paused`；`flushAll()` 在 disposer 里 await。`src/shared/run-types.ts` 放 Run/NodeRun/Escalation*/RunSummary/DEFAULT_CHAIN（两端共用，被 esbuild 内联）。
- **Runner 骨架**：`start()` 校验（NOT_FOUND / INVALID_GRAPH / MISSING_INPUTS / ALREADY_RUNNING）→ `RunStore.create` → `execute()` 把节点标 `skipped`、运行标 `failed: 'runner not implemented (S4-1)'`。`stop()` 只改状态。S4-1 替换 `execute()`。
- **文件**：`src/host/remote.ts`、`run-store.ts`、`runner.ts`、`src/shared/run-types.ts`、`protocol.ts`（重写）、`index.ts`（组装）、`client/index.tsx`（探针按钮改打 `aiNode/ping` + `graphList`）；`test/run-store.test.ts`（RunStore 节流/重载、Runner 拒绝路径、AiNodeService 全方法、watchRun 流与取消）。
- **坑**：(1) 类 `static {}` 引用类名 TDZ → 类表达式（F46）；(2) `constructor(readonly x)` 第三次踩 → 硬规则 10；(3) `src/` 到 graph-model 是 `../../../`；(4) `ctx.plugin` 返回 fiber，服务实例不在上面——用模块级 `getRemote()` 暴露。
- **给下游卡的提醒**：S3-1 起 Client 用 `callRemote()`（搬 `src/client/index.tsx` 里的），解包按 F47；`RunStore.subscribe` 是 S4-2 流的数据源；`ai_node_graph` 工具的运行时验证仍待新会话（本会话工具表无它）。
