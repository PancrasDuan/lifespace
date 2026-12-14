# 退役 Adventure MCP 工具

[Issue #298](https://github.com/PancrasDuan/lifespace/issues/298) 已确认退役范围。本文取代 [ADR 0024](0024-adventure-mcp-phase1.md) 的 Adventure 工具契约。

从共享 MCP 入口移除全部 5 个 Adventure 查询工具和 8 个写工具，删除专用适配器。工具发现仅返回现有 5 个 Ledger 工具。已通过鉴权和协议校验的旧工具调用按未知工具处理，返回 JSON-RPC `-32602 Unknown tool`，不会分派到业务服务。工具集发生破坏性变更，服务实现版本升至 3.0.0。协议版本、Access、账单工具契约均保持原样。

保留 Adventure 网页、REST、历史回执和数据。无需数据库迁移。发布前核对是否有结果未知的旧写请求。退役后收到 Unknown tool 无法证明此前请求未提交，请保留原请求和编号，核对原账户回执，避免重复登记。后续 Tasks MCP 另行设计，旧工具名不转发。
