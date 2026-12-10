# 外部 Agent 使用独立凭据访问个人账单

> 历史决策：旧通道已按 ADR 0015/0016 永久退役；现行统一 Access 见 [ADR 0027](0027-cloudflare-access-auth.md)，自建 OAuth 亦按 [ADR 0028](0028-retire-supabase-auth-and-oauth-grants.md) 永久退役，不得恢复旧凭据。

#193 已批准用 [ADR 0012](0012-mcp-oauth-grants.md) 替代本文的手动凭据优先选择；本文身份绑定与 Access 规则保留用于隔离旧通道。独立凭据、owner、逐请求准入及在途请求边界继续适用。

外部 Agent 通过专属 MCP 入口访问本人交易账户和创建普通流水。Agent 不持有网页的 Supabase 登录会话：Cloudflare Access 先验证 Service Token，Worker 再验证 Access 身份断言，查找服务端维护的凭据标识与用户绑定，并在线核对用户及当前准入白名单。未知或停用的绑定、无效身份及上游故障均拒绝访问。

此决定为 [ADR 0001](0001-supabase-auth.md) 的逐次会话验证增加一个范围明确的例外，仅适用于 Agent 入口。现有网页和业务 REST 接口仍按原规则验证 Supabase 登录会话；Agent 凭据不能用于这些接口。独立凭据不等同于网页会话，网页退出不会自动撤销它。

管理员在 Cloudflare 管理和发放 Service Token；数据库只保存凭据标识与用户的绑定，不保存 Client Secret。每次访问重新解析绑定，停用绑定后新的解析请求不再授权；已在途请求不自动回滚。同一用户可绑定多个凭据，单枚凭据只归属一个用户。

Agent 入口复用普通流水创建的校验与数据库事务，查询本人账户返回现有完整账户结果。Agent 被要求在对话中完整展示收支类型、金额、时间、账户、分类与备注，并在明确确认后提交；Worker 不读取外部对话，无法独立验证确认发生。

本决定选择手动发放的 Service Token，以支持少量用户的初期验证，避免先建设用户自助 OAuth 授权与凭据管理页面。Cloudflare 和目标 Agent 的实际兼容性、用户准入变化及凭据撤销边界仍须在发布前验收。

## #151：扩展独立登记退款工具

Agent 入口新增 `create_ledger_refund`，与普通流水创建保持独立。该扩展超出本文最初的普通流水范围，沿用既有 Agent 身份、绑定及在线准入，并直接复用网页退款服务和受控数据库事务；不将 Agent 凭据用于网页 REST。退款仍按 [ADR 0003](0003-ledger-refund-entries.md) 追加关联收入，固定继承父支出的账户和分类，保持原支出金额及既有余额、幂等与未知结果语义。

用户最终要求保持 REST 与 MCP 的业务契约一致，并取消获取流水的 MCP 工具。本次仅增加退款，保留既有账户查询和普通创建；由用户提供父支出详情，完整展示父关联、退款事实及继承信息，字段改变后重新展示并明确确认。服务端不能独立证明外部对话已确认，不猜测关联，不增加转账、删除、详情、列表或历史搜索。

REST 契约保持原样，退款父标识在 MCP 使用同名 `id`，其余四字段、成功数据及 `{ error: { code, message } }` 与 REST 共用校验和序列化。MCP 全部三个工具统一采用该错误体，保留具体校验提示与未知结果消息；此次错误体兼容性变更将应用版本提升为 v2，保留标准 JSON-RPC／工具结果封装。

## #231：增加流水列表与单笔详情只读工具

用户要求 Agent 能查询流水、核对创建结果、在退款前读取父支出详情并查看关联退款与转账，因此取代 #151「不提供列表／详情」的范围决定。`list_ledger_entries` 与 `get_ledger_entry` 分别复用 `GET /api/ledger/entries` 和 `GET /api/ledger/entries/:id` 的读取服务；REST 查询解析保持原样，MCP 使用严格 JSON 输入，账单数据结构不变，仍不提供转账、删除、账户新增/修改或历史搜索。

两个工具共用新增的 `ledger:entries:read` scope，不错误复用账户读取 scope。同意页、grant 校验、工具映射与 protected-resource metadata 同步公布四项权限；授权存储的 scope 约束扩展为四项。既有授权没有新 scope 时返回 HTTP 403 `insufficient_scope` challenge，用户重新授权后可调用，不静默放宽。应用版本提升为 `2.1.0`；业务错误仍为 `{ error: { code, message } }`，协议版本保持 2025-11-25。

Issue #231 原文同时要求“不修改现有 REST 契约、数据库结构或迁移”。实现核对发现 `agent_oauth_grants.scopes` 的 CHECK 仅允许三项旧 scope；若不扩展该约束，新 scope 的授权写入会被数据库拒绝，无法通过应用层放宽而不违反“不静默放宽”。因此本决定新增一条只改该授权表 scope CHECK 的前向迁移，不改账单表、数据、RPC 或令牌周期。该迁移超出 Issue 原文的数据库不变约束，属于需用户针对具体 PR 单独授权的变更；未获授权不得合并或应用到生产。
