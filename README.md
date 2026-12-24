# ai-node

DeepSeek Harness（DSH）的节点图 AI 工作流插件：在会话里用节点图编排多个带工具的 AI 代理，节点搞定时分级冒泡给上层 AI，最后冒泡给人。

- **想了解要做什么 / 接手开发**：先读 [AGENTS.md](AGENTS.md)，再读 [docs/任务卡/README.md](docs/任务卡/README.md)。
- 设计文档：[产品与设计决策](docs/01-产品与设计决策.md) · [架构设计](docs/02-架构设计.md) · [DSH 事实与坑](docs/03-DSH事实与坑.md) · [参考项目映射](docs/04-参考项目映射.md)
- 任务卡：24 张，自包含，按顺序执行，见 [docs/任务卡/](docs/任务卡/)。

## 一句话架构

节点图视图（React，会话视图之一）→ Host 侧 runner 按拓扑序用 `ctx.subagents` 生成子代理（每节点一个完整 DSH 会话）→ 节点状态来自 `subagentCatalog` 投影与运行记录 → 双击节点在右侧边栏打开子会话 → 子代理调 `escalate` 触发冒泡链 → 链尾由子代理通过标准 `ask_user_question` 问人，图层面聚合弹窗。
