# S2-2 · 运行记录与 Host 入口

- **层**：Host（`packages/ai-node/src/host/`、`src/shared/`）
- **阶段**：S2
- **依赖**：S2-1；参考 S0-2 产出记录中的 **U8**（Remote 事件流）
- **状态**：⬜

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

- Remote 注册实际 API：
- Client 调用方式（示例代码片段）：
- 变化通知走了哪条路（推送/拉取）：
- 给下游卡的提醒：
