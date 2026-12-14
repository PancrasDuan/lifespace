# LifeSpace Agent MCP 接口

标准入口：`https://lifespace.onepeace.cc.cd/api/agent/mcp`。网页及 MCP 统一经 Cloudflare Access（Managed OAuth），Worker 校验可信 assertion、固定业务 origin，并经预配置身份映射确定原业务 owner。用户获准进入同一应用后可使用全部现有 MCP 工具；不再有应用自建的旧 grant、scope 同意页或旧 Service Token 通道。现行会话及撤销边界见 [Access](auth-setup.md)，永久退役见 [ADR 0028](adr/0028-retire-supabase-auth-and-oauth-grants.md)。客户端只配置 MCP URL，使用支持 Managed OAuth 的授权流程，不把网页 Cookie、旧 token 或服务密钥填入 Agent。

当前提供 5 个账单工具和 4 个网页收藏工具，名单与 schema 见 [Worker](../worker/agent-mcp.ts)。服务实现版本为 3.1.0，MCP 协议版本仍按原规则协商。

## 账单工具与 REST 契约

- `list_ledger_accounts` 返回本人完整账户列表和版本，包括账户名称、标识及余额；与 `GET /api/ledger/accounts` 共用空参数校验与服务。
- `list_ledger_entries` 与 `GET /api/ledger/entries` 共用读取服务；REST 查询解析保持原样，MCP 使用严格 JSON 输入。`page` 默认 1，`startDate`／`endDate` 必须成对提供，可选 `accountId` 与 `version`；返回同一 `{ items, total, page, pageSize, version }`，保留北京时间自然日、账户筛选、30 条分页及版本冲突 `LIST_CHANGED` 规则。未知字段或非法参数返回 `INVALID_QUERY`，不调用数据库；REST 的重复查询参数仍由现有路由拒绝。
- `get_ledger_entry` 与 `GET /api/ledger/entries/:id` 共用读取服务。`id` 必填，`refundPage` 默认 1，可选 `version`；返回同一 `{ entry, parentEntry, transferEntry, refunds, refundCount, refundedCents, refundPage, refundPageSize, version }`，保留本人未删除流水隔离、父流水、退款关联分页、转账对侧及版本冲突语义。非法或不存在/跨 owner 的 `id` 返回 `NOT_FOUND`；其他非法或未知查询字段返回 `INVALID_QUERY`，不调用数据库。
- `create_ledger_entry` 与 `POST /api/ledger/entries` 共用普通收支创建契约，字段及校验提示一致；分类代码和名称来自共享定义。
- `create_ledger_refund` 与 `POST /api/ledger/entries/:id/refunds` 共用退款服务。MCP 的 `id` 对应 REST 路径参数 `id`，其余 `requestId`、`amountCents`、`occurredAt`、`note` 与 REST 请求正文一致，不再使用另一套父标识名称。金额为 1–99,999,999,999 正整数分；时间为 UTC 秒精度；备注必填、可空，trim 后最多 500 个 Unicode 码点。额外字段及非法输入均由同一业务校验处理，非法父标识同样返回 `NOT_FOUND`。

| 内容 | REST | MCP |
| --- | --- | --- |
| 父支出标识 | 路径 `:id` | `arguments.id` |
| 退款正文 | 四个业务字段 | `arguments` 中同名四个字段 |
| 成功数据 | `{ entryId, version, deleted }` | `result.structuredContent` 和文本内容中的相同数据 |
| 业务错误体 | `{ error: { code, message } }` | `result.structuredContent` 和文本内容中的相同错误体 |

两种入口共用业务参数校验、成功数据及错误序列化，错误代码和具体校验提示不再由 MCP 单独改写。REST 契约保持不变；MCP 必须保留 [JSON-RPC 与工具结果封装](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)：业务失败使用 HTTP 200 的 `result.isError: true`，REST 仍使用原业务 HTTP 状态码。无效 JSON-RPC、未知工具及非对象的工具参数属于协议错误，继续使用 MCP 协议错误响应；鉴权仍发生在工具执行之前。

退款固定新增关联收入，账户与分类继承父支出，原支出金额不变；父资格、累计退款额度、时间、余额、幂等及未知结果语义均沿用 [现有退款契约](ledger/api.md)。每笔普通创建或退款的 `requestId` 必须唯一，两者共用当前所有者的请求号空间。结果未知时只用原编号及原参数重试，不生成新编号；成功请求在已全退、余额变化或父子删除后仍返回原回执和当前版本，`deleted: true` 不会重建或恢复流水。修改原请求参数返回 `REQUEST_ID_REUSED`。

现行账单工具包括流水列表和单笔详情两个只读工具，不提供转账、删除、账户新增/修改或历史搜索。退款前 Agent 可用 `get_ledger_entry` 读取父支出详情，并完整展示父关联（标识、原金额及时间）、本次退款金额与时间、继承账户（标识和当前名称）及分类、备注，等待明确确认；字段改变后重新完整展示并确认。信息不足时补齐核对，不猜测关联。服务端只能校验业务事实，不能独立证明外部对话已确认；未知结果继续原请求重试，不因重新核对改用新请求号。

## Adventure 工具已退役

客户端请刷新工具列表。原 13 个工具统一返回 JSON-RPC `-32602 Unknown tool`。Adventure 网页和 REST 继续可用。若此前写入结果未知，请保留原请求并核对回执，避免重复提交。详见 [ADR 0034](adr/0034-retire-adventure-mcp.md)。

## 验证

自动测试、真实隔离 PG17 + PostgREST 及浏览器、账户隔离和 Access 边界验证以 [CI](../.github/workflows/ci.yml) 为准。真实用户网页/MCP 授权与撤销由受控验收另行记录；模拟身份不是生产授权证明。[历史验收](history.md#认证与-mcp) 只供追溯。

## 网页收藏工具

四个工具仅操作当前访问账户。所有写入需要唯一 UUID `requestId`，成功返回 `{ saved: true }`，结果不明时保持编号和参数不变重试。多个候选先让用户选择。

- `list_bookmarks` 返回按新增时间倒序的 `{ items }`，每项含 id、revision、url、title、tags。可选 keyword 在名称、网址、标签中忽略大小写匹配子串，可选 tag 精确匹配一个标签。两者同时提供时取交集。
- `create_bookmark` 必填 url，仅接受不含账号密码的 HTTP(S) 网址。title 默认取域名，tags 默认空数组。重复网址返回 DUPLICATE。
- `update_bookmark` 先查 id 和 revision，完整提交 url、title、tags，保留用户未要求修改的字段。
- `delete_bookmark` 展示名称和网址，经用户明确确认后提交 id 和 revision。确认由客户端负责，服务端无法验证对话。

修改或删除遇到 CONFLICT 时重新查询核对，不自动覆盖。标签最多 20 个，每个最多 32 字，沿用网页规范化与去重规则。
