# S9-1 · 微信 ClawBot 连接（协议客户端、扫码绑定、长轮询、设置弹窗）

- **层**：Host + Client
- **阶段**：S9（微信遥控）
- **依赖**：S2-2（Remote · SRC 模式）、S3-3/S3-5（Modal、Button 等控件）、[调研-微信ClawBot接入.md](调研-微信ClawBot接入.md)（§2.2 协议、§2.3 坑、§3 环境、§4.1 组件、§4.4 安全、§7 拍板）
- **状态**：✅ 12-29——代码 / 单测 / build / smoke 完成，13:31 已重载（真实 apply：`ai_node_wechat v1 opened, bound=no`）；**真实链路（扫码 / PIN / 主动推送）待用户验证**

> **来源**：用户 2026-12-29 提议「接微信，只看 high level：选运行中的图 → 看运行到第几步 → 有冒泡接过来回答」，点名通道**微信 ClawBot**（ZCode / WorkBuddy 同款）。拍板（调研 §7）：名额 **ai-node 独占**；答复不二次确认；微信里允许暂停 / 继续 / 停止；入口在工具栏。

## 目标

在 DSH 里扫码，把 ai-node 绑定成你微信号唯一的「微信ClawBot」：Host 长轮询收消息、能发文字；设置弹窗显示二维码 / 连接状态 / 解绑 / 发测试消息；绑定后在微信里发的**第一条**消息收到「已激活」回复；DSH 重载后不用重新扫码。

## 必读

- 协议（实现以此为准）：`https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md`（raw：`https://raw.githubusercontent.com/Tencent/openclaw-weixin/main/docs/protocol.md`）。社区坑见调研 §2.3。
- `AGENTS.md` 硬规则：Host 不静态 import `@deepseek-ai/*` / zod（用 `src/host/dsh-modules.ts` 的 `loadDshModule`）；Client 不 require 宿主包、不碰 `document.body`、颜色只用 `--dsw-alias-*`、可见文本走 `locale.ts`（zh + en 两段）；不用 enum / namespace / 参数属性。
- storage 域写法：`src/host/graph-store.ts`、`src/host/run-store.ts`（`RunStore.fromTable` / `loadAll`）与 `src/host/index.ts` 里打开域的方式。
- Remote 结构：`src/host/remote.ts`（`AiNodeService` 是 plain 逻辑类，`Remote` 一行委托；SRC 模式每个方法一个具名对象参数）、`src/shared/protocol.ts`。
- 弹窗：`src/client/ui/Modal.tsx`（`size`、`bare`、`persistKey`、拖 / 缩放）、工具栏 `src/client/panels/Toolbar.tsx`。

## 产出

```
packages/ai-node/src/host/wechat/ilinkClient.ts     协议客户端（fetch 可注入）
packages/ai-node/src/host/wechat/wechat-store.ts    storage 域 ai_node_wechat（v1）
packages/ai-node/src/host/wechat/poller.ts          长轮询循环（游标 / 退避 / 去重 / 生命周期）
packages/ai-node/src/host/wechat/index.ts           在 Host apply 里挂载（ctx.effect）
packages/ai-node/src/host/remote.ts + service        wechatStatus / wechatLoginStart / wechatLoginPoll / wechatUnbind / wechatSendTest
packages/ai-node/src/shared/protocol.ts             请求 / 响应类型 + RemoteMethodName
packages/ai-node/src/client/panels/WechatDialog.tsx 设置弹窗（二维码 SVG / 状态 / 解绑 / 测试）
packages/ai-node/src/client/panels/Toolbar.tsx      「微信遥控」按钮
packages/ai-node/src/client/vendor/qrcodegen/       QR 矩阵生成（vendored，MIT，保留许可证）
packages/ai-node/src/client/locale.ts               wechat.* 文案（zh + en）
packages/ai-node/test/wechat-*.test.ts
docs/02 §7（Client）/ §8（Host 入口）、docs/03 新增 F70（iLink 协议事实）
```

## 实现要点

**协议客户端 `ilinkClient.ts`**（构造参数 `{ fetch?, baseUrl?, version, now?, random? }`，全部端点返回解析后的对象，`ret !== 0` 抛带码的错误）：

| 项 | 规则 |
|---|---|
| 头 | `Content-Type: application/json`、`AuthorizationType: ilink_bot_token`、`Authorization: Bearer <bot_token>`（绑定前无）、`X-WECHAT-UIN`（随机 uint32 十进制的 base64，**每个账号固定并持久化**）、`iLink-App-Id: bot`、`iLink-App-ClientVersion`（`0x00MMNNPP` 十进制串） |
| `base_info` | `{ channel_version: "<官方插件当前 3.x.y>/ai-node-<本包版本>", bot_agent: "ai-node/<本包版本>" }`——必须以三段数字开头 |
| 绑定 | `POST /ilink/bot/get_bot_qrcode?bot_type=3` body `{ "local_token_list": [] }` → `qrcode`、`qrcode_img_content`；`GET /ilink/bot/get_qrcode_status?qrcode=…[&verify_code=…]]`（每次 Host 侧 8s 超时，超时 / 网络错误 = `wait`）→ `status`：`wait / scaned / confirmed / expired / need_verifycode / verify_code_blocked / scaned_but_redirect / binded_redirect`；`confirmed` 保存 `bot_token, ilink_bot_id, baseurl, ilink_user_id`；`scaned_but_redirect` 后改用 `redirect_host`；二维码约 120s 有效，`expired` / `verify_code_blocked` 重新取码，**最多 3 次**；`need_verifycode` → 弹窗让用户输入手机上显示的数字，下次轮询带 `verify_code` |
| 收 | `POST /ilink/bot/getupdates` `{ get_updates_buf, base_info }` → `{ ret, msgs, get_updates_buf, longpolling_timeout_ms }`；`ret` 或 `errcode` = `-14` → 暂停 1 小时；其它非 0 → 退避重试（1s→2s→…→60s）；超时 = 空结果；游标仅在非空时保存 |
| 发 | `POST /ilink/bot/sendmessage` `{ msg: { to_user_id, client_id (唯一), message_type: 2, message_state: 2, context_token, item_list: [{ type: 1, text_item: { text } }] }, base_info }`；`ret !== 0` 抛（`-2` = 限流或 context_token 过期，调用方据此入积压）；长文本由调用方分段（≤ 1500 字 / 条） |
| 生命周期 | 客户端启动 `POST /msg/notifystart`，停止 `POST /msg/notifystop`（失败只记日志） |
| 鉴权 | 只处理 `from_user_id === ilink_user_id` 且 `message_type === 1` 的消息，文本 = `item_list[].type === 1` 的 `text_item.text` 拼接 |

**存储 `wechat-store.ts`**：storage 域 `ai_node_wechat`（v1），单键 `state`：`{ credentials?: { bot_token, ilink_bot_id, ilink_user_id, baseurl }, uin?, cursor: string, contextToken?: string, activatedAt?: number, lastInboundAt?: number, lastOutboundAt?: number, dedupe: number[] (最近 1000 个 message_id), pending: { runId, nodeId, question, recommend?, at }[] (S9-3 用), lastError?: string }`。`bot_token` 属敏感信息：日志只打前 6 位。

**poller.ts**：`start(creds)` → `notifystart` → 循环 `getupdates`（上一条游标）→ 每条入站消息：去重（`message_id`）→ 更新 `contextToken` / `lastInboundAt` → 调用 `onMessage(text, from)`（S9-1 只做激活回复：`activatedAt` 未设 → 回复激活文案并设 `activatedAt`；S9-2 接管其余消息）。`stop()` → `notifystop`。随 `ctx.effect` 的 disposer 停止；插件加载时若已有凭证则自动启动。绑定后首条消息之前收不到主动推送是正常的（无 `context_token`）。

**Remote**（都是一行委托）：

| 方法 | 入参 | 出参 |
|---|---|---|
| `wechatStatus` | `{}` | `{ bound: boolean, polling: boolean, pausedUntil?: number, lastInboundAt?: number, lastError?: string, pendingCount: number }` |
| `wechatLoginStart` | `{}` | `{ qrcode: string, content: string, expiresAt: number }`（`content` = `qrcode_img_content`，前端画成二维码） |
| `wechatLoginPoll` | `{ qrcode: string, verifyCode?: string }` | `{ status: string, needVerifyCode?: boolean, attemptsLeft?: number }`；`confirmed` 时 Host 保存凭证并启动 poller |
| `wechatUnbind` | `{}` | `{ ok: true }`：停 poller、清凭证（保留游标无意义，一并清） |
| `wechatSendTest` | `{}` | `{ ok: boolean, error?: string }` |

**设置弹窗 `WechatDialog.tsx`**：`Modal size="wide" bare`，`persistKey="wechat"`。未绑定：二维码（SVG 矩阵，≥ 180px）+ 步骤说明 + 状态（等待扫码 / 已扫码，请在手机上点「连接」/ 已过期，点「重新生成」/ 请输入手机上显示的数字）/ 刷新按钮。已绑定：状态行（长轮询运行中 / 已暂停到 xx / 错误）、最近收到消息时间、待发通知数、「发送测试消息」、危险按钮「解绑」（走 `useConfirm`）。错误码文案（`-14` 账号会话暂停、`-2` 稍后再试）。工具栏加「微信遥控」按钮（图标 + tooltip），已绑定时按钮上有小圆点。

**QR 生成**：vendor `nayuki-qrcode-generator`（MIT，`QrCode.encodeText(text, Ecc.MEDIUM)` → `getModuleCount()` / `getModule(x, y)`），放 `src/client/vendor/qrcodegen/`，保留许可证头；或 `pnpm add`（esbuild 会内联进 client.js）。产物**不得**运行时访问外网。

## 验收

- [ ] 单测（fake `fetch`，断言请求头 / 体 / 响应映射）：`get_bot_qrcode` → `get_qrcode_status` 状态机全分支（含 redirect_host、PIN、刷新上限 3）；`getupdates` 游标推进、`-14` 暂停、其它错误退避、超时空；去重；非本人 / 非 `message_type 1` 忽略；`contextToken` 更新；`sendmessage` 体、`-2` 抛出可识别；store 读写与坏数据；service 五个方法。
- [ ] tsc 两包、build、`render-smoke`（新状态：未绑定二维码 / 等待扫码 / 已绑定 / 错误）、`apply-smoke`（apply 后 wechat 模块随 effect 挂载、dispose 时 notifystop 被调）、audit。
- [ ] 真实：扫码 → 微信发「你好」收到激活回复；弹窗「发送测试消息」微信收到；DSH 重载后不用重新扫码、长轮询自动恢复；「解绑」后再绑定的码能重新生成。

## 风险与退路

- 协议由腾讯调整：只改 `ilinkClient.ts`；`channel_version` 沿用官方插件当前版本号 + 后缀。
- 扫码提示「暂不支持连接多个 OpenClaw」而详情页为空：iLink 侧残留绑定，提示用户到微信「我 › 设置 › 插件 › 微信ClawBot › 详情」检查或提工单。
- 下行「发成功但收不到」：设置页提示重新扫码或换号（调研 §2.3）。
- PIN 流程若过于冷门做不全：至少把 `need_verifycode` 状态与输入透传做出来。

## 产出记录

**2026-12-29 实现完成，待 lead 评审 + 用户真实扫码验证**（状态未改 ✅）。

### 改动文件

| 文件 | 内容 |
|---|---|
| `packages/ai-node/src/host/wechat/ilinkClient.ts`（新） | iLink 协议客户端：`getBotQrcode / pollQrcodeStatus / getUpdates / sendMessage / notifyStart / notifyStop`；`IlinkError`、`isAccountPaused`（-14）、`isThrottled`（-2）、`redactToken`、`encodeClientVersion`、`encodeUin` |
| `packages/ai-node/src/host/wechat/wechat-store.ts`（新） | storage 域 `ai_node_wechat` v1、表 `state`、单键 `state`；`normalizeWechatState` 逐字段容错 |
| `packages/ai-node/src/host/wechat/poller.ts`（新） | `WechatPoller`：`start()` / `stop()`、游标、-14 暂停、退避、超时 = 空、去重、鉴权过滤、`contextToken` 刷新 |
| `packages/ai-node/src/host/wechat/index.ts`（新） | `WechatModule`（登录会话状态机、激活回复、`sendText`、`sendTest`、`unbind`、`autostart` / `dispose`、`setOnMessage`）、`mountWechat`、`splitText`、常量 `ACTIVATED_REPLY` / `TEST_MESSAGE` |
| `packages/ai-node/src/host/remote.ts` | `AiNodeDeps.wechat?`；`AiNodeService` 与 Remote 类各加五个方法；`decorate` 名单 + `RemoteFace` |
| `packages/ai-node/src/host/index.ts` | 同一 `storageDomain` 作用域打开 `WechatStore`；`WechatModule` + `mountWechat(scoped)`；`deps.wechat`；disposer 关域 |
| `packages/ai-node/src/shared/protocol.ts` | `AI_NODE_VERSION`、`CLIENT_REV = s9-1-a`、`RemoteMethodName` +5、`Wechat*Request/Reply` 类型 |
| `packages/ai-node/src/client/vendor/qrcodegen/{qrcodegen.ts,LICENSE,README.md}`（新） | Nayuki QR 生成器 vendored（MIT；去 namespace / 参数属性；加 `getModuleCount()`） |
| `packages/ai-node/src/client/panels/WechatDialog.tsx`（新） | 设置弹窗（两张面：未绑定 / 已绑定）、`QrSvg`、`describeWechatError`、`pollTarget` |
| `packages/ai-node/src/client/panels/Toolbar.tsx` | 「微信遥控」按钮（`wechatBound` / `onWechat` props；已绑定小圆点） |
| `packages/ai-node/src/client/view/NodeGraphView.tsx` | `wechatOpen` / `wechatStatus` 状态（声明在最后）、挂弹窗、`VIEW_REV = s9-1-a` |
| `packages/ai-node/src/client/run/remote.ts` | `WechatStatus` 等类型、`isWechatStatus`、`wechatApi.{status,loginStart,loginPoll,unbind,sendTest}` |
| `packages/ai-node/src/client/locale.ts` | `wechat.*` zh + en（52 键） |
| `packages/ai-node/test/wechat-{ilink-client,store,poller,service,qrcode}.test.ts`（新） | 53 条 |
| `tools/render-smoke.mjs` | 微信 19 个状态 + 断言 |
| `tools/apply-smoke.mjs` | 预置已绑定状态 + fake `globalThis.fetch`，断言 `notifystart → getupdates → notifystop` 与 Remote 三个方法 |
| `docs/02-架构设计.md` §7 / §8、`docs/03-DSH事实与坑.md` F70 | 见对应条目 |

未碰：`activeRuns.ts` / `bridge.ts` / `texts.ts` / `wechat-bridge.test.ts`（并行工程师的文件）。

### 关键签名

```ts
// ilinkClient.ts
new IlinkClient({ fetch?, baseUrl?, version? = '3.0.1', agentVersion? = AI_NODE_VERSION, uin?, random?, now?, timeouts?: { qr, qrPoll(8s), updates(40s), send, notify } })
  .uin: string                      // X-WECHAT-UIN，构造时抽一次并保持稳定（模块负责落盘）
  .setCredentials(creds | undefined) // 装载 / 清除 bot_token；baseurl 为 http(s) 时切换 bot API 基址，清除时回到固定基址
  .baseInfo()                        // { channel_version: '3.0.1/ai-node-0.1.0', bot_agent: 'ai-node/0.1.0' }
  .getBotQrcode(): Promise<{ qrcode, content, expiresAt }>                 // 始终打固定基址
  .pollQrcodeStatus(qrcode, verifyCode?, host?): Promise<{ status, needVerifyCode, botToken?, botId?, baseUrl?, userId?, redirectHost? }>  // 超时 / 网络 / HTTP 失败 → wait
  .getUpdates(cursor, signal?): Promise<{ ret, errcode?, errmsg?, msgs: IlinkMessage[], cursor, longpollingTimeoutMs?, timedOut }>          // 超时 → 空结果；ret / errcode 非 0 抛 IlinkError
  .sendMessage({ toUserId, text, contextToken?, clientId? }): Promise<{ ret, errmsg? }>   // ret !== 0 抛 IlinkError（.ret = -2 即限流 / token 过期）
  .notifyStart() / .notifyStop(): Promise<{ ret, errmsg? }>

// wechat-store.ts
WechatState = { credentials?: { bot_token, ilink_bot_id, ilink_user_id, baseurl }, uin?, cursor: string, contextToken?, activatedAt?, lastInboundAt?, lastOutboundAt?, dedupe: number[], pending: { runId, nodeId, question, recommend?, at }[], lastError?: string }
WechatStore.open(storageDomain, log?) / fromTable({ table, close, now? }, log?) · load() · persisted() · save(state) · patch(partial) · clear() · close()

// poller.ts
new WechatPoller({ client: PollerClient, store, userId: ilink_user_id, onMessage: (m: InboundMessage) => void | Promise<void>, log?, now?, wait?, pauseMs? = 3_600_000, backoffMs? = 1_000, maxBackoffMs? = 60_000 })
  .start(): Promise<void>   // 幂等；notifystart（失败只记日志）→ 后台循环
  .stop(): Promise<void>    // 幂等；abort 在途请求 → 等循环退出 → notifystop
  .running / .pausedUntil / .lastError
InboundMessage = { messageId?: number, text, fromUserId, contextToken?, at }

// wechat/index.ts
new WechatModule({ store, fetch?, now?, random?, log?, wait?, newClientId? })
  .status(): WechatStatusReply            .loginStart(): Promise<RemoteReply<WechatLoginStartReply>>
  .loginPoll({ qrcode, verifyCode? }): Promise<RemoteReply<WechatLoginPollReply>>   // expired / verify_code_blocked 时 Host 自动换码 ≤ 3 次，reply 带 qrcode/content/expiresAt + attemptsLeft
  .unbind(): Promise<void>                .sendText(text, contextToken?): Promise<{ ok: true, sent } | { ok: false, code, error, throttled, sent }>
  .sendTest(): Promise<WechatSendTestReply>   .autostart() / .dispose(): Promise<void>
  .setOnMessage(handler?: (m: InboundMessage) => void | Promise<void>)   // S9-2 / S9-3 接入点（激活逻辑在其之前执行）
mountWechat(scoped, module)   // ctx.effect：autostart → disposer dispose

// Remote（RemoteFace，均一行委托）：wechatStatus({}) → WechatStatusReply · wechatLoginStart({}) · wechatLoginPoll({ qrcode, verifyCode? }) · wechatUnbind({}) → { ok: true } · wechatSendTest({}) → { ok, error? }
```

发送函数的调用方式：`await module.sendText(text, message.contextToken)`（不传 token 用 store 里最新的）；返回 `ok:false` 时看 `code`——`-2` 时 `throttled: true`，S9-3 据此把文本放进 `store.pending`，在下一条入站消息（`setOnMessage` 的处理器开头）先 `flush()`。

### 单测：新增 53 条（总 292/292）

- `wechat-ilink-client.test.ts`（13）：请求头三套（绑定前 JSON 头无 Authorization / 状态轮询只有两个 app 头 / 鉴权头带 Bearer + UIN）、`base_info`、`X-WECHAT-UIN` 与 `iLink-App-ClientVersion` 编码、`get_bot_qrcode` 体、`get_qrcode_status` 的 qrcode / verify_code 编码 + 响应映射 + `need_verifycode` 判定 + redirect_host + 超时 / 网络 / HTTP / 非 JSON → `wait`、`getupdates` 游标 + 响应映射 + `-14`（ret 或 errcode）抛且 `isAccountPaused` + 其它码 / HTTP / 网络抛 + 超时 = 空结果 + 外部 abort ≠ 超时、`sendmessage` 体 + `client_id` 唯一 + 无 token 不带 `context_token` + `-2` 抛且 `isThrottled`、notifystart / stop 体与非 0 抛、`setCredentials` 切换 / 复位基址、`redactToken`。
- `wechat-store.test.ts`（7）：默认值、patch 浅合并 + 落盘结构 + 重载、undefined 清字段 + `save` 替换、坏数据逐字段回退、写串行、`clear`、去重窗口 1000。
- `wechat-poller.test.ts`（12）：start 幂等 + notifystart 失败只记日志 + stop 中止挂起请求 + notifystop 一次 + 重启续游标；游标仅在非空 buf 时保存；超时 = 空（无退避）；只处理本人 type 1、他人 / bot 回显记日志（脱敏）且不入去重窗口；`textOf` / `isOwnText` / `dedupeKey`；同批与跨批重放去重 + 窗口 1000 滚动；handler 抛错不中断；`-14` 暂停 1h（无请求、`lastError` 持久化、到点恢复并清除）；暂停中重新等待、暂停中 stop 立即返回；退避 1s→2s→4s→5s→5s 封顶、成功后重置；HTTP 错误按码记录。
- `wechat-service.test.ts`（17）：未绑定 status + uin 落盘 + loginStart；无会话 / 错码 BAD_REQUEST；wait → scaned → need_verifycode（PIN 下一次请求才带）→ confirmed 保存凭证 / 切基址 / 启动 poller / 日志只打 token 前 6 位 / 已绑定再 loginStart = ALREADY_BOUND；首条消息激活回复一次（带该消息 token、唯一 client_id）+ handler 收到每条 + sendTest 先 NO_CONTEXT 后 ok + unbind 停 poller 清字段保留 pending + 再绑定可取码；expired / verify_code_blocked 刷新上限 3（attemptsLeft 2,1,0）；scaned_but_redirect 换状态轮询基址（取码仍固定基址）+ binded_redirect 透传；取码 500 → ILINK、状态轮询 502 → wait；`-2` → `{ ok:false, error:'-2' }` + `throttled`、长文本 1500 分段、空文本 0 条；未绑定 NOT_BOUND 不发请求；autostart 有凭证启动（带存储游标）+ 幂等 + dispose 停且保留凭证；无凭证 autostart 零请求；`AiNodeService` 无模块五个方法 UNAVAILABLE、有模块委托；`makeRemoteClass` 装饰并委托五个方法。
- `wechat-qrcode.test.ts`（4）：v1 21×21 + 三个探测图案 + 分隔 / 定时图案 + 常黑模块 + 确定性；越界为亮、长 URL 更大版本、ECC 只升不降；超长 RangeError、段助手、二进制模式；**格式信息位与 ISO 表一致**（L / M / Q / H × mask 0 与 M × mask 7，两份拷贝一致）——这是移植忠实性的硬证据。

### 四项检查

- `tsc --noEmit` 两包：通过（移植时 tsc 抓到两处运算符优先级错误 `((data<<10)|rem)^0x5412` 与 `((right+1)&2)==0`，已修——后者会让二维码不可读）。
- `node --test`：292/292（基线 209 + 并行工程师 S9-2 的 30 + 本卡 53）。
- `node packages/ai-node/build.mjs`：通过；`client.js` 含 QR 代码（`reedSolomonMultiply` / `getModuleCount`）与 `wechatLoginPoll`；`index.js` 无静态 `@deepseek-ai/*`。
- `render-smoke`（含 `--presets`）：全部 ok，新增 19 个微信状态（未绑定二维码 / 取码中 / 取码失败 / 已扫码 / 要 PIN / PIN 错 / 过期用尽 / 过期已换码 / binded_redirect / 已绑定轮询中 / 未激活 / 发送中 / 已发送 / 暂停 -14 / 网络错误 / -2 / 未运行 / 加载 / 读取失败）；`apply-smoke`：`apply smoke: done`，并断言 `notifystart → getupdates[auth]`（挂起）→ dispose → `notifystop`，Remote `wechatStatus` = bound+polling、`wechatSendTest` = NO_CONTEXT、`wechatLoginStart` = ALREADY_BOUND；`audit`：`all red lines pass`。

### 未验证项

- **真实扫码**（用户做）：扫码 → 微信发「你好」收到激活回复；弹窗「发送测试消息」微信收到；DSH 重载后不重新扫码、长轮询自动恢复；「解绑」后再绑定的码能重新生成。PIN 流程（`need_verifycode`）只有 fake 验证。
- `channel_version` 最低版本、`-2` 的真实触发条件、24h / 10 条推送窗口均为社区转引值。
- 插件进程内 `fetch` 是否受代理环境变量影响（本机 shell 跑测试要先清代理；DSH 进程环境未知）。
- 视觉未验证（弹窗布局 / 二维码可扫性）。

### 给 S9-2 / S9-3 的集成提醒

- 入口：`module.setOnMessage(handler)`，`handler` 对**每条**本人文本消息调用（激活回复已在其之前处理）；`InboundMessage.contextToken` 即 store 里最新 `contextToken`。
- 回复：`await module.sendText(text, message.contextToken)`；返回 `ok:false` 时 `code === '-2'` / `throttled === true` → 入 `store.pending`，在 handler 开头先 `flush()`（此时必有新 token）。
- `store.patch({ pending })` 整体替换 `pending`；`status().pendingCount` 直接给弹窗用。
- `ACTIVATED_REPLY` / `TEST_MESSAGE` 是 `wechat/index.ts` 的常量；S9-2 要改激活文案（加「状态」提示）直接改这个常量，不要新建 `texts.ts` 之外的副本。
- 弹窗 1.5s 轮询一次 `wechatLoginPoll`；若 S9-2 改了 Host 的登录会话，请保持 reply 字段（`status / needVerifyCode / attemptsLeft / qrcode? / content? / expiresAt?`）。

**lead 评审（12-29 13:40）**：① vendored QR 编码器用**独立解码器** jsQR 实测：5 种内容 × 4 种纠错等级（版本 1–11，含中文与长 URL）全部正确读回，固化为 `test/wechat-qrcode-decode.test.ts`（`jsqr` 加入根 `devDependencies`，仅测试用，不进产物）；② `ilinkClient.ts` 逐项对照官方 protocol.md——请求头三套（全量 / 仅应用 / 绑定）、`base_info`、`get_bot_qrcode` / `get_qrcode_status` / `getupdates` / `sendmessage` / `notifystart|stop` 的路径与请求体、超时与 `ret`/`errcode` 语义——一致；③ S9-2 的 bridge 已通过 `bridgeService.attachBridge` 接到 `setOnMessage`。Host 改动，**13:31 已重载**；真实链路（扫码 / PIN / `-2`）待用户验证。
