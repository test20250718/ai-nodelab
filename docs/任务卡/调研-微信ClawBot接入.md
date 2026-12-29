# 调研：微信 ClawBot 接入（只看高层、答复冒泡）

> 2026-12-29 用户提问：能否接微信？微信端**只看 high level**，不看任务细节——① 选一个正在运行的图；② 看运行状态（运行到第几步 / 共几步）；③ 有冒泡就接过来回答。用户点名通道：**微信 ClawBot**（ZCode、WorkBuddy 用的那个）。
> 本文是可行性调研，不是任务卡；结论见 §0，若要做见 §6 的拆卡建议与 §7 的待拍板项。

## 0. 结论

**能做到，而且 ai-node 这边改动不大。**

- 通道就用微信 ClawBot：它是腾讯微信团队 2026-03 上线的**官方**个人号 Bot 通道，背后是一套公开的 HTTP/JSON 协议 **iLink**（`https://ilinkai.weixin.qq.com`），腾讯在 GitHub 开源了参考实现并写了协议文档（[Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin)）。ZCode 的「Bot Channel · 微信」就是自己直接实现这套协议（文档里显示「微信长轮询运行中」），不需要装 OpenClaw 网关。
- 本机 DSH **主动出站**连微信服务器：长轮询收消息、`sendmessage` 发消息。**不需要公网回调、不需要内网穿透、不需要注册公众号 / 企业微信。**
- 微信端的交互形态和需求吻合：ZCode 在微信里就是「带编号的文字菜单，回复数字」。
- ai-node Host 侧要的数据和操作基本现成（§3.1）：进度 `3/7`、运行中的节点名、待决策的问题文本、`Runner.answer(runId, nodeId, text)`。

**三条必须先知道的限制**（都来自社区实战，§2.3）：

1. **名额独占**：一个微信号同一时间只能连一个 OpenClaw；DSH 扫码绑定会顶掉 ZCode / WorkBuddy 现有的微信连接（反之亦然）。**两个程序共用一个 bot 的凭证来收消息会互相抢**，所以「借现有连接」只能单向推送。
2. **主动提醒不是百分之百送达**：绑定后你要先在微信里发一条消息激活；之后主动发消息靠最近一次会话的 `context_token`——**你 24 小时没发言、或 bot 连续发出 10 条**后，推送就会失败（`ret=-2`；数值来自社区转引）。所以「冒泡推送」要配**积压 + 下次来消息时补发**，电脑端弹窗仍是主渠道。
3. **平台侧偶发「发送成功但对方收不到」**（账号级残留绑定 / 风控），程序无法可靠检测，需重新扫码或换号。概率不高，但要知道。

**工作量**：约 3–4 张卡（§6）。协议客户端零第三方依赖（Node v24 内置 `fetch` / `node:crypto`）。

## 1. 需求拆解

| # | 微信里要做的事 | 本质 | 高层程度 |
|---|---|---|---|
| ① | 选一个正在运行的图 | 列出 status 为 running / paused 的 run，回数字选择 | 只要图名 + 状态 + 进度 |
| ② | 看运行状态 | 「完成 N / 共 M」+ 正在跑的节点名；有等待中的冒泡则提示 | 不要任务文本、工具输出 |
| ③ | 接过冒泡并回答 | 节点进入 `waiting_human` 时把 `packet.question` 推过去；用户回的文字作为 `Runner.answer` 的 `answer` | 问题全文要看（要拍板），其余不看 |

## 2. 通道：微信 ClawBot / iLink

### 2.1 它是什么

- 2026-03-22 微信上线「ClawBot 插件」，用户在微信「我 → 设置 → 插件」里把一个 OpenClaw（"龙虾"）连接到微信；连接后微信里多一个叫「微信ClawBot」的联系人，和它聊天就是和电脑上的程序聊天。需要微信 ≥ 8.0.70，插件在逐步放量。（[光明网转腾讯公告](https://m.gmw.cn/2026-03/22/content_1304386443.htm)）
- 腾讯各产品都走这条路：WorkBuddy「Claw 设置 → 微信通道 → 扫码直连」、腾讯云 Lighthouse、QClaw（[报道](https://m.gmw.cn/2026-03/22/content_1304386500.htm)）。**ZCode 同样**（[ZCode 文档 · Bot Channel](https://zcode.z.ai/cn/docs/bot-channel)）。
- 官方实现：npm `@tencent-weixin/openclaw-weixin`（腾讯微信团队维护，[npm](https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin/v/2.4.9-beta.0)），协议文档 [docs/protocol.md](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md)。社区有大量脱离 OpenClaw 的独立实现（Dart、Go、Python、Node），证明协议可以单独使用（[x1ah/wechat-ilink-demo](https://github.com/x1ah/wechat-ilink-demo)、[lib-x/ilink](https://pkg.go.dev/github.com/lib-x/ilink@v0.1.0)）。

### 2.2 协议要点（实现时以官方 protocol.md 为准）

| 项 | 内容 |
|---|---|
| 传输 | JSON over HTTPS，基址 `https://ilinkai.weixin.qq.com`；普通方法 `POST`，二维码状态轮询 `GET` |
| 鉴权头 | `AuthorizationType: ilink_bot_token`、`Authorization: Bearer <bot_token>`、`X-WECHAT-UIN`（随机 uint32 的 base64）、`iLink-App-Id: bot`、`iLink-App-ClientVersion`（`0x00MMNNPP` 的十进制串） |
| 公共体 | `base_info: { channel_version: "x.y.z/自己的后缀", bot_agent: "ai-node/x.y" }`；`channel_version` 必须以三段数字开头，低于服务端最低版本按不支持处理——沿用官方插件当前版本号再接后缀 |
| 绑定 | `POST /ilink/bot/get_bot_qrcode?bot_type=3`（body `{ "local_token_list": [] }`）→ 显示 `qrcode_img_content` → `GET /ilink/bot/get_qrcode_status?qrcode=…`（长轮询 35s）→ `status: confirmed` 时保存 `bot_token`、`ilink_bot_id`、`baseurl`、`ilink_user_id`。二维码 120 秒有效；其它状态：`wait / scaned / expired / *need_verifycode / verify_code_blocked / scaned_but_redirect / binded_redirect` |
| 收 | `POST /ilink/bot/getupdates` `{ get_updates_buf, base_info }` → `{ ret, msgs[], get_updates_buf, longpolling_timeout_ms }`；服务端 hold 到有消息；**至少一次投递，会重复** |
| 发 | `POST /ilink/bot/sendmessage` `{ msg: { to_user_id, client_id, message_type: 2, message_state: 2, context_token, item_list: [{ type: 1, text_item: { text } }] }, base_info }` → `{ ret, errmsg }` |
| 其它 | `getconfig`（typing ticket）、`sendtyping`、`msg/notifystart` / `msg/notifystop`（客户端启停时通知） |
| 消息 | `message_type` 1 用户 / 2 bot；`message_state` 0 新 / 1 生成中 / 2 完成；`item_list[].type` 1 文本、2 图片、3 语音、4 文件、5 视频、11 / 12 工具调用；每条入站消息带新的 `context_token` |
| 返回码 | `ret` / `errcode`；`-14` → 账号会话暂停一小时；`-2` → 限流**或** `context_token` 过期（两者同码） |

### 2.3 社区实战里的坑（决定设计）

| 现象 | 原因 | 对策 | 来源 |
|---|---|---|---|
| 新连接后旧连接失效 | 一个微信号同一时间只能连一个 OpenClaw；只支持私聊 | 名额给谁要先定（§2.4）；按 1:1 设计 | [ZCode 文档](https://zcode.z.ai/cn/docs/bot-channel)、[阿里云 JVS 文档](https://help.aliyun.com/zh/jvs/wechat-access) |
| 两个程序收不到 / 丢消息 | 同一账号多个 `getupdates` 消费者互相抢 | 全机只跑一个 poller；**不**复用他方凭证收消息 | [Lingtai-AI/lingtai #83](https://github.com/Lingtai-AI/lingtai/issues/83) |
| 隔几小时后第一条主动消息 `ret=-2` | `context_token` 过期（与真限流同码） | 持久化最新 token；失败则进积压队列，用户下次发来任何消息（带新 token）先补发 | [排坑实战手册](https://cloud.tencent.cn/developer/article/2679907)、[agentconnect 设计](https://github.com/agentconnect-md/agentconnect/blob/85eab0add175115a5ebfc15e67741085419c35d6/docs/designs/wechat-integration.md) |
| 隔天 / 连发后推送 `ret=-2` | 用户 24 小时未发言，或 bot 连续发出 10 条（三个独立项目转引，官方公告原文未能打开） | 同上；同一轮合并消息、控制条数；微信不作为唯一提醒渠道 | [pi-weixin-connect](https://packages.ecosyste.ms/registries/npmjs.org/packages/pi-weixin-connect)、[happyclaw #639](https://github.com/riba2534/happyclaw/issues/639)、[wcfLink-py #2](https://github.com/lich0821/wcfLink-py/issues/2) |
| 同一条消息处理两次 | `getupdates` 至少一次：~1s 内重放，也有几十分钟后的重放 | 按 `message_id` / `seq` 去重并落盘；**不要**用 `context_token` 当去重键（每条都不同） | [openclaw-weixin PR #240](https://github.com/Tencent/openclaw-weixin/pull/240)、[QwenPaw #4546](https://github.com/agentscope-ai/QwenPaw/issues/4546) |
| `ret: 0` 但手机收不到 | 账号级残留绑定 / 风控；响应无 `message_id`；同机换号即好 | 记日志、在设置页提示「重新扫码或换号」、必要时提工单 | [openclaw-weixin #264](https://github.com/Tencent/openclaw-weixin/issues/264)、[腾讯云问答](https://cloud.tencent.cn/developer/ask/2214414) |
| 长消息被切碎 / 限流 | 真实上限未公开 | 分段发送（社区取 2000–4000 字 / 段），同一轮逐条按序发，不盲目重发 | [agentconnect](https://github.com/agentconnect-md/agentconnect/blob/85eab0add175115a5ebfc15e67741085419c35d6/docs/designs/wechat-integration.md)、[排坑手册](https://cloud.tencent.cn/developer/article/2679907) |
| 扫码提示「暂不支持连接多个 OpenClaw」但详情页为空 | iLink 侧残留绑定拦截 | 微信「我 → 设置 → 插件 → 微信 ClawBot → 详情」检查；无自助解绑 API，需工单 | [腾讯云问答](https://cloud.tencent.cn/developer/ask/2213133) |

### 2.4 名额问题（需要拍板）

用户的微信号「之前」连过 ZCode 和 WorkBuddy。DSH 接入有三条路：

| 选项 | 做法 | 优点 | 代价 |
|---|---|---|---|
| **A. DSH 独占**（推荐） | 在 DSH 里扫码绑定 | 官方支持的形式；收发都稳；最简单 | ZCode / WorkBuddy 的微信连接被顶掉；想换回去要重新扫码 |
| **B. 小号给 DSH** | 用另一个微信号扫 DSH 的码 | 互不影响 | 需要第二个微信号；通知发到小号 |
$1
若将来最看重「不依赖互动窗口的提醒可达性」，备选是企业微信自建应用 + 微信插件（个人可注册未认证企业；但需要公网回调 URL，见 §2.5）。

### 2.5 其它通道对比（要点由调研代理核实）

| 通道 | 主动推送 | 接收回复 | 个人可用 / 费用 | 公网 / 备案 | 结论 |
|---|---|---|---|---|---|
| **微信 ClawBot（官方 iLink）** | ✅ 受激活窗口限制（§2.3） | ✅ 本机长轮询 | ✅ 免费，微信 ≥ 8.0.70 | **都不需要** | **首选** |
| 公众号测试号 | 客服消息须用户 48h 内互动，每次互动 5 条 | ✅ 被动回复须 5s 内 | 扫码即用，≤ 100 测试用户 | 回调须 80 / 443 → 内网穿透 | 官方定位调试用，链路更长 |
| 公众号订阅号 / 服务号 | 订阅号无客服 / 模板消息；服务号要企业主体 + 认证 | 同上 | 个人只能注册订阅号 | 同上 | 个人不可行 |
| 企业微信自建应用 + 微信插件 | ✅ **无互动窗口**（30 条 / 分钟） | ✅ 回调接收 | 个人可注册未认证企业 | 需公网回调 URL；域名须主体一致 | **备选**：提醒可达性最好，但要隧道 + 实测 |
| 企业微信群机器人 | 只能推 | ❌ | 免费 | — | 不满足答复 |
| WxPusher / Server酱 / PushPlus / Bark | 免费额度小（Server酱 5 条 / 天） | ❌，或微信侧已收不到 | 免费 | 回调需公网 HTTPS | 只能当兜底提醒 |
| Wechaty 等个人微信协议 | — | — | 网页版协议 2025 起一用即封；pad 协议付费 | 本机 | 实质不可用，封号风险 |
| 小程序 / 微信内打开网页 | 订阅消息须用户订阅 | H5 可做表单 | 小程序须备案 1–20 工作日 | 小程序域名须 HTTPS + 备案；微信内打开局域网 http 被拦 | 非即时对话；且 DSH 桌面版只听 127.0.0.1（§3.3） |

## 3. ai-node / DSH 侧现状

### 3.1 现成能力（`packages/ai-node/src/host`）

| 微信功能 | 现成 | 缺口 |
|---|---|---|
| 选运行中的图 | `RunStore.listAll()`、`summarateRun()`（图名、状态、`progress`）；Remote 已有 `runListBySession` | 一个跨会话的 `runListActive()`（过滤 running / paused，按开始时间倒序）——约 10 行 |
| 第几步 / 共几步 | `RunSummary.progress = done/total`（可执行节点中 done 的数量 / 总数）；`run.nodes[id].status` 取正在跑的节点名 | 无。并行节点显示为「完成 3 / 共 7」，不是严格线性步号 |
| 冒泡提醒 | `RunStore.subscribe(listener)`；`NodeRun.status === 'waiting_human'`；`escalations.at(-1).packet.question` | 「新出现 waiting_human」的检测 + 通知出口 |
| 文字答复 | `Runner.answer(runId, nodeId, text)`；Remote `runAnswer { runId, nodeId, answer }` | 无；需幂等保护（重复投递时节点已不在等待态） |
| 运行控制 | Remote `runPause / runResume / runStop` | 无 |

`AiNodeService` 是与传输无关的 plain 类（逻辑都在里面、有单测），`apply-smoke` 已证明能在 DSH 之外实例化——桥接层直接调用它即可。

### 3.2 运行环境

- DSH 自带 Node **v24.22.3**，全局 `fetch`、WebCrypto 可用；Host 代码已在 `import 'node:crypto'` / `'node:fs'`。协议客户端**零第三方依赖**。
- 唯一界面依赖：设置页显示二维码需要生成 QR 矩阵——内联一个 MIT 的小型生成器，用 SVG 渲染（Client 不 require 宿主包，AGENTS.md 硬规则 2）。
- 待验证（实现时）：DSH 插件进程内的 `fetch` 是否受本机代理环境变量影响（本机 shell 跑测试要先清代理；DSH 进程环境未知）。

### 3.3 DSH 侧核实（0.4.0-rc.1，包内源码）——为什么不走「手机直接开 DSH 网页」

- 桌面版把监听**硬编码**为 `--host 127.0.0.1 --port 0`（`dsh-desktop-host/lib/index.js:794-800`），webserver 拒绝 `0.0.0.0` / 通配地址（`@deepseek-ai/dsh-host-webserver/src/index.ts:432-434`），没有环境变量可改。手机无法直接访问 GUI，除非另起中转并改写 Host 头。
- 鉴权是有的：启动时生成 launch token（`randomBytes(32)`），入口 `<root>/?token=<t>` 换签名 cookie，进程重启即轮换；内置的二维码 / 配对码远程连接面板**桌面窗口里没有**（`@deepseek-ai/dsh-client-remote-connection/README.md:27`）。没有 tunnel / 中继。
- 插件可以对外挂 HTTP 路由（`ctx.webServer.register(route)`，支持匿名 + 自带密钥；`dsh-host-webserver/src/index.ts:515`）——ClawBot 方案用不到（本机出站即可），但若将来改走企业微信回调（需要公网入站）可用。
- DSH **没有**可供插件调用的系统通知服务——电脑端提醒仍靠插件自己的弹窗（现有决策弹窗）。

## 4. 推荐方案

### 4.1 组件

```
微信 ClawBot ◄── HTTPS(iLink) ──► ilinkClient.ts ──► poller.ts（长轮询 + 游标 + 退避 + 去重）
                                      ▲                              │ 文本消息
                                      │ sendmessage                   ▼
   notify.ts（订阅 RunStore ─► 待发队列 ─► 补发）─► bridge.ts（会话状态机，纯函数）──► AiNodeService / Runner
                                                                   ▲
                              设置弹窗「微信遥控」（二维码 / 状态 / 解绑）──┘ Remote：wechatStatus / wechatLogin* / wechatUnbind
```

| 文件 | 职责 | 单测方式 |
|---|---|---|
| `src/host/wechat/ilinkClient.ts` | 协议客户端：`getBotQrcode / pollQrcodeStatus / getUpdates / sendMessage / notifyStart / notifyStop`；`fetch` 与基址可注入 | fake `fetch` 按官方文档的请求 / 响应样例断言 |
| `src/host/wechat/poller.ts` | 长轮询循环：游标持久化、`-14` 暂停、退避；`notifyStart / Stop` 挂在 `ctx.effect` 的 disposer 上 | 假时钟 + fake client |
| `src/host/wechat/bridge.ts` | 会话状态机：`(state, 消息) → { state, replies, actions }`；去重键 `message_id` | 纯函数，表驱动用例 |
| `src/host/wechat/notify.ts` | 订阅 `RunStore`，检测新 `waiting_human` → 入队 → 尝试发送 → 失败保留；收到用户消息先补发 | fake RunStore |
| `src/host/wechat/store.ts` | storage 域 `ai_node_wechat`（v1）：`credentials`、`cursor`、`contextToken`、`dedupe`、`pending` | `MemoryTable`（现有测试夹具） |
| `src/client/panels/WechatDialog.tsx` | 设置弹窗：二维码（SVG）、连接状态、最近消息时间、待发数、解绑、发测试消息 | render-smoke 加状态 |

### 4.2 微信里的对话（高层、文字、编号菜单）

```
（绑定后第一条消息）  微信遥控已激活。发「状态」看运行中的图；有需要你拍板的事我会发在这里，直接回复就是答复。

状态                  运行中的图（2）：
                      1. bug处理 — 运行中 3/7，正在：实现
                      2. develop — 已暂停 5/8，待你拍板：需求确认
                      回复数字查看；0 取消。

2                     「develop」 已暂停 · 完成 5/8
                      正在：—
                      待你拍板：需求确认
                      发「看」查看问题；「继续」「暂停」「停止」控制运行。

看                    ⚠「develop」需求确认 需要你拍板：
                      <question 全文，分段发送>
                      推荐：<recommend，若有>
                      直接回复 = 答复并继续；回复「推荐」= 按推荐继续；0 = 稍后在电脑上处理。

（节点进入 waiting_human 时主动推送，同上一条）

用户输入的文字         → 作为答复发给 n4，回复「已答复，「develop」继续运行。」
```

- 有推荐时一并推送 `packet.recommend`，回复「推荐」即按推荐继续——与电脑端「按推荐继续」按钮同一字段、同一语义（S8-4 协议扩展，2026-12-29）。
- 命令词（`状态 / 看 / 推荐 / 继续 / 暂停 / 停止 / 帮助 / 0`）永远是命令；**处于「刚推送了问题」状态时，其它任何文字都视为答复**。
- 问题全文要看（要拍板才需要），其余（任务文本、工具输出、子会话细节）一律不发——符合「只看 high level」。
- 长文本分段（≤ 1500 字 / 段，保守值），同一轮按序发。

### 4.3 冒泡提醒的可靠性

- **电脑端弹窗仍是主渠道**，微信是「人不在电脑前时的顺手渠道」。
- 待发队列持久化：`{ runId, nodeId, question, at }`；发送成功才出队。
- 发送失败（`ret=-2`、网络、超时）→ 留在队列；用户下次发来**任何**消息（必带新 `context_token`）→ 先补发（合并成「你不在时有 2 条待拍板：…」）。
- 设置页显示「最近一条消息时间」和「待发 N 条」，让用户知道通道是否新鲜。
- 同一轮通知合并成尽量少的条数（连发有上限）。

### 4.4 安全

- 只处理 `from_user_id === ilink_user_id` 的消息，其它来源忽略并记日志（脱敏）。
- 微信端能力面：只读 + 答复冒泡（+ 暂停 / 继续 / 停止，待拍板）。**不开放**：启动运行、改图、看子会话细节。
- 答复冒泡是「人执行」的操作（AGENTS.md 硬规则 6）：由本人微信号发出，符合；不暴露给代理当工具。
- `bot_token` 存 DSH storage 域（本机 `~/.dsh/storages/`），日志只打前 6 位。

## 5. 风险与未核实

| 项 | 说明 |
|---|---|
| 服务端契约不完整公开 | 官方文档明言「客户端类型与行为不构成完整服务端契约」；腾讯可调整。对策：协议层独立、以官方仓库为准、出现变化只改一个文件 |
| 推送窗口的具体数值 | 「用户 24 小时未发言 / bot 连发 10 条即 ret=-2」来自三个独立项目的转引，官方公告原文被验证码拦截未能打开；单条长度、频率的官方上限未核实（社区值：2000–4000 字 / 段） |
| 平台条款 | 腾讯可限频 / 拦截 / 终止通道（使用条款 4.7、7.2，社区转引）；ClawBot 插件仍在逐步放量 |
| `channel_version` 最低版本的具体值 | 未核实；沿用官方插件当前版本号 + 后缀 |
| 离线消息 | DSH 重载 / 断网期间的入站消息是否由游标补齐，未核实 |
| 「成功但不可达」 | 平台侧问题，无法程序检测；设置页提示重新扫码 / 换号 |
| 长轮询占用 | 一个挂起的 `fetch`，随插件生命周期启停，无额外进程 |

## 6. 若要做：建议拆卡

| 卡 | 内容 | 验收 |
|---|---|---|
| S9-1 协议客户端与绑定 | `ilinkClient` + storage + 设置弹窗（二维码 / 状态 / 解绑）+ 激活回显 | 扫码后在微信发「你好」收到自动回复；DSH 重载后不用重新扫码；fake-fetch 单测覆盖每个端点 |
| S9-2 高层状态查询 | `runListActive` + `bridge` 状态机（状态 / 数字选择 / 看 / 帮助） | 微信发「状态」得到编号列表；回数字得到概览；状态机纯函数单测 |
| S9-3 冒泡推送与答复 | `notify` 队列 + 补发 + 答复 + 去重 + 幂等；带 `recommend` 时回复「推荐」一键采纳 | 节点 `waiting_human` 后微信收到问题；回复文字后节点继续；`ret=-2` 时积压并在下条消息时补发；重复投递只答复一次 |
| S9-4 运行控制（可选） | 继续 / 暂停 / 停止 | 各命令生效并有回执 |

每张卡按 AGENTS.md 收尾清单；Host 改动需重载（用户不在跑图时）。

## 7. 拍板结果（2026-12-29）

1. **名额：ai-node 独占**——用户不用其它应用的微信机器人，DSH 的码用主微信号扫即可（§2.4 的 A）。
2. **答复不二次确认**（按推荐）：命令词不算答复；推送里写明「直接回复 = 答复」。
3. **微信里允许暂停 / 继续 / 停止**（按推荐）；启动运行仍只在电脑上。
4. **入口**：节点图工具栏「微信遥控」按钮 + `Modal` 弹窗。

## 8. 来源

- 官方协议：[Tencent/openclaw-weixin · docs/protocol.md](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md)；npm [@tencent-weixin/openclaw-weixin](https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin/v/2.4.9-beta.0)
- ZCode 的同类实现：[ZCode 文档 · Bot Channel](https://zcode.z.ai/cn/docs/bot-channel)
- 新闻：[微信推出官方"龙虾"插件](https://m.gmw.cn/2026-03/22/content_1304386443.htm)、[支持连接你的"龙虾"](https://m.gmw.cn/2026-03/22/content_1304386500.htm)
- 限制与坑：[阿里云 JVS · 微信接入](https://help.aliyun.com/zh/jvs/wechat-access)、[Lingtai #83](https://github.com/Lingtai-AI/lingtai/issues/83)、[排坑实战手册](https://cloud.tencent.cn/developer/article/2679907)、[agentconnect · wechat-integration](https://github.com/agentconnect-md/agentconnect/blob/85eab0add175115a5ebfc15e67741085419c35d6/docs/designs/wechat-integration.md)、[pi-weixin-connect](https://packages.ecosyste.ms/registries/npmjs.org/packages/pi-weixin-connect)、[openclaw-weixin PR #240](https://github.com/Tencent/openclaw-weixin/pull/240)、[QwenPaw #4546](https://github.com/agentscope-ai/QwenPaw/issues/4546)、[openclaw-weixin #264](https://github.com/Tencent/openclaw-weixin/issues/264)、[腾讯云问答 2214414](https://cloud.tencent.cn/developer/ask/2214414)、[腾讯云问答 2213133](https://cloud.tencent.cn/developer/ask/2213133)
- 只推送的复用做法：[wechat-clawbot-push](https://pypi.org/project/wechat-clawbot-push/2.0.5/)
- 独立实现参考：[x1ah/wechat-ilink-demo](https://github.com/x1ah/wechat-ilink-demo)、[lib-x/ilink](https://pkg.go.dev/github.com/lib-x/ilink@v0.1.0)
- 推送窗口与通道对比：[langbot · proactive-messages](https://github.com/langbot-app/langbot/blob/HEAD/docs/zh/usage/platforms/proactive-messages.mdx)、[happyclaw #639](https://github.com/riba2534/happyclaw/issues/639)、[wcfLink-py #2](https://github.com/lich0821/wcfLink-py/issues/2)、[微信开放文档 · ClawBot 相关接口](https://developers.weixin.qq.com/doc/aispeech/knowledge/openapi/Clawbotrelated.html)、[企微自建应用接收消息](https://developer.work.weixin.qq.com/document/path/96466)
- DSH 侧（0.4.0-rc.1 包内源码，路径相对 `app.asar/dsh/node_modules/@deepseek-ai/`）：`dsh-host-webserver/src/index.ts`（166-183、432-434、515）、`dsh-desktop-host/lib/index.js`（794-800）、`dsh-client-remote-connection/README.md`（27-29）、`dsh-client-connection/README.md`（51）
