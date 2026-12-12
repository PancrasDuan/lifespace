# 账单、账户、退款与转账接口

> #255/#258 四层职责治理已随 [PR #260](https://github.com/PancrasDuan/lifespace/pull/260) 合入 main。下文为现行公开契约及固定 RPC 职责；旧安装和切换说明只作历史记录。现行准入见 [Access](../auth-setup.md)。

#90–#94 与 #118–#121 的正式契约位于 `src/shared/ledger.ts`。所有接口均由 Access 准入，Worker 逐次验证可信 Access assertion、映射并注入可信 owner，响应为 `Cache-Control: no-store`。浏览器角色没有四表及账单 RPC 权限，交易事实不提供修改接口。

| 接口 | 请求 | 成功响应 |
| --- | --- | --- |
| `GET /api/ledger/accounts` | 无请求体 | `{ accounts, version }` |
| `POST /api/ledger/accounts` | `requestId`、`name`、`accountType`、有符号整数分 `balanceCents` | `{ accountId, version }` |
| `PATCH /api/ledger/accounts/:id` | `requestId`、可选 `name`、可选 `accountType`、可选成组的 `balanceCents`／`expectedBalanceCents` | `{ accountId, version }` |
| `POST /api/ledger/entries` | `requestId` UUID、`direction`、有符号整数分 `amountCents`、UTC 秒精度 `occurredAt`、`accountId`、普通 `categoryCode`、`note`、可选 `project` | `{ entryId, version, deleted }` |
| `POST /api/ledger/transfers` | `requestId`、不同的本人 `fromAccountId`／`toAccountId`、正整数分 `amountCents`、`occurredAt`、超额还款确认 `confirmedBalanceCents`、可选 `note` | `{ transferId, outEntryId, inEntryId, version, deleted }` |
| `GET /api/ledger/entries?page=1` | 页码默认 1，固定每页 30；可选 `startDate`／`endDate`、`accountId`、`project` 与 `version` | `{ items, total, page, pageSize: 30, version }`，按项目筛选时另含 `netCents` |
| `GET /api/ledger/projects` | 无参数 | `{ projects, version }` |
| `PATCH /api/ledger/entries/:id/project` | `project` 字符串、详情 `version` | `{ entryId, version, deleted: false }` |
| `GET /api/ledger/entries/:id` | 本人流水标识；可选 `refundPage`（默认 1）与 `version` | `{ entry, parentEntry, transferEntry, refunds, refundCount, refundedCents, refundPage, refundPageSize: 30, version }` |
| `POST /api/ledger/entries/:id/refunds` | 父支出标识；`requestId`、正整数分 `amountCents`、UTC 秒精度 `occurredAt`、`note` | `{ entryId, version, deleted }` |
| `GET /api/ledger/entries/:id/delete-preview` | 本人未删除流水标识 | `{ entry, transferEntry, refundCount, scope, version }` |
| `POST /api/ledger/entries/:id/delete` | `{ scope }`，使用本次预览的具体范围凭据 | `{ entryId, version, deleted: true }` |

账户列表（含 MCP）返回 `accountType`。类型取值、余额限制与旧数据处理见 [ADR 0030](../adr/0030-ledger-account-types.md)。还款复用转账，向信用卡转入后余额为正时，须提交确认时的目标账户原余额 `confirmedBalanceCents`（整数分）。未确认或余额已变化且仍超额时返回 `OVERPAYMENT`，重读账户并再次确认。退款无需此字段。

[流水项目](../adr/0031-ledger-project.md) 可在网页新建普通流水时填写，或在详情逐笔修改。去首尾空白后限单行，最多 50 个字符，空串清除。没有项目时省略返回字段。退款跟随原支出，转账排除。历史建议按本人未删除流水中的当前名称去重。筛选按完整名称匹配，`netCents` 为范围内跨页净支出（整数分）。PATCH 核对详情版本，冲突返回 409，刷新确认后再操作。MCP 支持读取和筛选，未新增写入能力。

流水字段为 `id`、`accountId`、可空 `transferId`、`direction`、`amountCents`、`occurredAt`、`accountName`、`categoryCode`、`note`、可选 `project`、`parentEntryId`、`createdAt`、派生 `status`。`accountName` 读取账户当前名称；新流水只保存账户标识，未归属旧流水隐藏。`transferEntry` 为同组对侧完整流水，普通流水为 `null`；转账不可退款，任意一侧删除均同时撤销两侧余额，重复请求不重复变化。详见 [转账实施与升级](../financial-accounts/transfer-implementation.md)。普通流水的 `parentEntryId` 为 `null`；退款由收入与非空父关联识别。详情返回本人未删除父流水及独立分页的有效退款链接，每条链接只含 `id`、`occurredAt`、`amountCents`；完整备注、账户等通过单笔详情读取。关联按 `occurredAt DESC, id DESC`，每页最多 30 条，全部关联均可翻页访问，不依赖外层列表范围／页码。`refundCount`／`refundedCents` 为全部有效退款的总笔数／整数分金额，非父支出为 0；可退额使用原支出绝对值减去该全量金额。普通支出按全部有效退款派生 `completed`、`partial-refund`、`full-refund`，普通收入及退款始终 `completed`；原金额不变。列表按 `occurredAt DESC, id DESC`，总数、列表、状态和版本在同一事务锁内读取；空账户为版本 0，不创建元数据。首次写入安全建立版本行。

关联 `refundPage` 是十进制正安全整数，不设普通列表的 1,000,000 页上限；超出当前尾页返回空链接及真实全量总数。严格拒绝未知、重复和非法查询参数。首次详情确定 owner 版本，后续关联翻页及刷新携带该版本；不符时返回 `LIST_CHANGED`（409），页面提示关联已更新并重读关联第一页。切换父／子详情重新开始关联浏览；只保留当前关联页，避免无限累加。详情在 owner 共享锁内同时读取目标、父、全量 sum/count、状态、限定 30 条的关联与版本；SQL 先 LIMIT 再聚合，Worker 的 1 MiB 响应上限不变。

可选 `accountId` 必须为交易账户 UUID；省略表示全部账户。账户条件与日期条件取交集，并在计数、排序和分页前按流水自身账户标识匹配。退款沿用父流水账户，转账只显示所选账户对应的一侧；其他所有者或不存在的账户标识返回空列表。选择账户或日期重置第一页与列表版本；版本冲突保留两个筛选条件。账户名称变更不影响筛选身份。

日期查询使用合法的 `YYYY-MM-DD`，起止同时提供且起始不晚于结束；全部时间同时省略。数据库将 `Asia/Shanghai` 开始日零点至结束日次日零点转为左闭右开区间，固定包含首尾自然日。非法日期、反向范围、重复参数及未知字段在 Worker 中拒绝，不调用查询。`version` 为可选的非负安全整数；与当前 owner 版本不符时返回 `LIST_CHANGED`（409），不附带条目。列表在共享锁内先核对版本，再读取总数和条目，同 owner 写事务持有排他锁；不同 owner 独立。

正式页默认全部时间第一页；今天、含今天的 7 天／30 天按北京时间计算。双日历维护临时草稿，本周／本月只填草稿，应用后开始新浏览；关闭时丢弃。查询缓存包含 owner、日期、页码及浏览会话，取消和迟到响应不会覆盖当前条件。翻页、隐藏后恢复可见的自动刷新与手动刷新携带已读版本；冲突提示列表已更新，保留日期并重新读取第一页，表单保持。普通保存与退款成功开始全部时间的新浏览；本页删除接纳回执版本、保留筛选和有效页，末页消失退到最近有效页；浏览器刷新和重新进入不持久恢复筛选。

普通创建不接收 owner、状态、父标识或预期旧版本。所有请求使用严格字段校验。金额绝对值最大 `99_999_999_999` 分，非零且符号与方向一致；账户和备注 trim 后分别为 1–50、0–500 个 Unicode 码点。日期、输入转换和显示统一使用实际 `Asia/Shanghai` 规则，传输采用 UTC ISO 8601；例如 `1988-06-01 00:30:00` 为 `1988-05-31T15:30:00Z`。历史重复小时确定取较晚瞬间，与 PostgreSQL 本地时间解释一致；不存在的本地时间拒绝并保留输入，不静默移时。浮窗分别维护合法日历草稿与时区有效性：选择或打开 gap 草稿时保留其日期／时分秒，显示原因并禁用确认，仍可改选有效时刻。退款父下界传递原始 UTC 瞬间；浮窗日期、小时／分钟／秒范围、草稿边界和确认统一比较 UTC，避免重复小时的本地数字顺序排除合法退款或接受未来时刻。未来时间与退款父下界最终比较 UTC 瞬间。原生时分秒方向键在 00／23／59 边界停止，数字编辑和日期段编辑保留。Worker 以当前时钟拒绝未来时间，并校验 UTC 秒精度；RPC/DB 保留有限、四位公元年 UTC 秒精度及可表示范围等技术约束，不再独立判断当前业务时间政策。元输入通过整数运算转为分。当前普通新建分类、方向适用及产品金额、长度只从共享契约取值；历史普通 code 不要求仍在新建词表中，退款按原父流水分类继承。

同 owner 的普通创建由固定 RPC 在共享锁内读取业务事实和版本，优先按 `requestId` 查重；相同内容返回原 `entryId` 和当前版本，异内容返回 `REQUEST_ID_REUSED`，不同编号相同内容可以分别保存。唯一性覆盖已删除记录；旧请求返回 `deleted: true`，不回传交易正文、不复活记录。仅未结算的新请求由 Worker 根据快照决定资格及增量余额是否满足当前产品限额，再以同一规范化命令和版本提交；RPC 在 owner 排他锁内优先查重、核对版本和关联事实，实际插入、余额增量与版本递增原子完成。版本范围为 JavaScript 安全整数。账户修改中 `expectedBalanceCents` 是旧事实前提，允许技术安全整数范围，目标 `balanceCents` 仍受当前产品金额限额；过时原余额返回 `BALANCE_CHANGED`。

退款固定服务端收入方向、父标识、交易账户和支出分类，不接受客户端覆盖。父必须为本人未删除普通支出；时间不早于父支出且允许同秒。`ledger_refund` 的 prepare 在共享锁内优先检查包含已删除记录的请求编号，提供本人父流水、全部有效退款合计和账户余额的一致快照；Worker 决定父资格、退款时间、剩余额度和结果余额。commit 在 owner 排他锁内查重、核对原版本和固有父子关联结构，原样继承账户/分类，原子插入、余额更新并递增版本；失败完整回滚。重复成功请求在余额减少、已全额或父已删除后仍返回原标识和当前版本，不重建、不重新计入。退款重复请求比较父标识、金额、时间及 trim 后备注；不同编号的相同内容允许分别保存。

Agent 可通过 `/api/agent/mcp` 的 `create_ledger_refund` 使用同一退款服务，以 `id` 传入同名路径父标识，其余四个字段与 REST 相同。`list_ledger_entries`／`get_ledger_entry` 分别复用 `GET /api/ledger/entries` 与 `GET /api/ledger/entries/:id` 的读取服务；REST 查询解析保持原样，MCP 使用严格 JSON 输入，成功数据、参数语义及错误体与 REST 一致。沿用可信 owner 注入和稳定错误代码，MCP 业务失败为 `result.isError: true`，并在 `structuredContent` 与文本内容返回与 REST 相同的 `{ error: { code, message } }`；成功返回相同数据。网页与 MCP 均由 Access 准入，仍分别核验各入口的请求边界。对话确认及读取父流水的边界见 [Agent MCP](../agent-mcp.md)。

失败统一为 `{ error: { code, message } }`。稳定业务错误包括 `INVALID_ENTRY` / `INVALID_ACCOUNT` / `INVALID_QUERY` / `FUTURE_TIME` / `REFUND_TIME`（400）、`REQUEST_ID_REUSED` / `LIST_CHANGED` / `REFUND_PARENT_INVALID` / `REFUND_LIMIT` / `DELETE_SCOPE_CHANGED` / `ACCOUNT_NAME_TAKEN` / `BALANCE_CHANGED` / `BALANCE_LIMIT` / `NEGATIVE_BALANCE` / `POSITIVE_BALANCE` / `OVERPAYMENT`（409）、`NOT_FOUND` / `ACCOUNT_NOT_FOUND`（404）、`LEDGER_UNAVAILABLE` / `SAVE_UNKNOWN` / `DELETE_UNKNOWN`（503），另沿用现有 `AUTH_*`。未知数据库或传输故障不回传原始响应、输入或凭据；仅 RPC 明确返回原子版本冲突时，Worker 才有界重读并依据原请求重新决策，未知提交结果不自动重写；创建／退款在无法确认时返回 `SAVE_UNKNOWN`，删除返回 `DELETE_UNKNOWN`。页面仅在当前挂载期间保存待确认命令供显式重试，不自动重提、不写本地存储；确认成功后重读失败只重试读取。

数据库历史安装顺序为 `db/ledger/create-ledger.sql` → `db/ledger/list-ledger.sql` → `db/ledger/refunds.sql` → `db/ledger/delete.sql` → `accounts.sql` → `account-entries.sql` → `transfers.sql` → `migrations/20261105002135_remove_legacy_ledger_account_name_v1.sql` → `migrations/20261106000000_ledger_account_filter.sql`。#255/#258 候选版随后依次安装新的 `20261202000100_ledger_parameter_boundary.sql` 和 `20261202000200_ledger_action_boundary.sql`，再依次安装 `20261212000100_ledger_account_types.sql`、`20261212000200_ledger_projects.sql`，最终四表无旧名称列、account_id 非空（历史升级见 [结构升级](../financial-accounts/transfer-implementation.md#安装与回退边界)及 [旧字段清理](account-name-cleanup.md)），历史记录不改写；仅授权原 owner 执行写签名替换，COMMIT 前核对 owner、ACL、RLS、约束、索引与函数合同。旧写签名不兼容，必须按 [四层治理](four-layer-boundary.md) 的停流、备份恢复及版本切换门禁另获授权后部署，不可将本地安装当作生产变更。

固定读 RPC 为 `ledger_projects(p_owner)`、`ledger_list_by_project(p_owner, p_project, p_account_id, p_page, p_start_date, p_end_date, p_version)`、`ledger_accounts_list(p_owner)`、`ledger_list(p_owner, p_page, p_start_date, p_end_date, p_version)`（后四项有默认值）、`ledger_list_by_account(p_owner, p_account_id, p_page, p_start_date, p_end_date, p_version)`（后四项有默认值）、`ledger_detail(p_owner, p_id, p_refund_page, p_version)`（后两项有默认值）、`ledger_delete_preview(p_owner, p_id)`。固定写 RPC 为 `ledger_set_project(p_owner, p_id, p_project, p_version)`、`ledger_account_create(p_owner, p_input, p_version)`、`ledger_account_update(p_owner, p_id, p_input, p_version)`、`ledger_create(p_owner, p_input, p_version)`、`ledger_refund(p_owner, p_parent, p_input, p_version)`、`ledger_transfer(p_owner, p_input, p_version)`、`ledger_delete(p_owner, p_id, p_scope, p_version)`；所有写 RPC 显式传 `p_version`（无默认值）：null 准备态只读一致快照/已结算回执，非 null 提交态锁内查重并核对版本及前提，然后原子写。不允许外部客户端指定内部版本或 RPC 名称。均只授予 `service_role`，显式限定 owner，原始字段由触发器保护。RPC 保留事实聚合和查询，DB 保留技术字节/整数容量、符号、关系和稳定历史不变量；Worker 为当前业务政策权威。活跃退款索引包含 owner、父标识、倒序时间和倒序 UUID，兼顾全量聚合与有界关联排序。

删除预览在 owner 共享锁内只读。`scope` 为 SHA-256 十六进制摘要：绑定可信 owner、目标及按 UUID 排序的实际影响流水标识（目标、有效退款或配对两侧），固定 64 字符，不受无关流水或列表版本影响，也不会因退款数量相同而忽略成员替换。内部 `ledger_delete_scope` 不授予 API 角色执行权限。删除 prepare 提供当前范围及按账户聚合的撤销净额/余额，Worker 核对用户确认 scope 和结果余额；commit 在 owner 排他锁内先查目标（已删除直接成功），再核对版本与 scope，原子撤销余额和标记整组。scope 冲突不写入、不增版本，页面重读预览并等待再次确认，不自动继续。确认卡片显示的范围在当前会话冻结，自动或手动刷新不悄悄更新它。父子删除时间与版本一次事务提交；退款单删释放余额，父状态动态恢复。只写 `deleted_at`，不修改原始事实、不物理删除、不恢复。没有实际变更的重复删除不增版本。

删除未知结果仅在当前页面内保留原目标和 scope，允许关闭确认后显式重试或查看列表，其他操作可继续。迟到删除成功仅关闭对应会话；成功后的读取失败只重读。重新加载页面不恢复或自动提交命令。原型及历史规格文件保留，不作为正式测试的替代。

账户筛选的数据库升级使用 `db/ledger/migrations/20261106000000_ledger_account_filter.sql`，增加仅授予 `service_role` 的 `ledger_list_by_account` 和账户分页索引。发布前先在目标库核对并应用该迁移，再部署 Worker/UI；旧 `ledger_list` 保持可用。回退应用版本时保留新函数与索引即可，不涉及流水数据改写。目标库迁移需与本次发布一并获授权；执行前核对表规模和写入影响，安排迁移窗口。迁移事务限制锁等待 3 秒及单语句 30 秒；超时整事务回滚，应查明原因后再安排执行，不部署依赖新函数的版本。为兼容新旧应用并支持回退，保留旧列表函数，新函数与旧函数的版本、日期和分页语义须同步维护并回归验证。

可复用测试支持为 `tests/support/ledger-database.ts`，扩展现有执行器：

```sh
npm run test:database -- --ledger --browser
# 单 owner 100000 条合成数据、日期和深页 HTTP、EXPLAIN 索引证据：
npm run test:database -- --ledger --ledger-scale --browser
```

需显式配置 `POSTGRES_BIN`、`POSTGREST_BIN`，必要时配置 PostgreSQL 动态库路径。运行器创建独立临时库及端口、加载结构与事务权限探针、启动真实 PostgREST，最后停止进程并清理。`PLAYWRIGHT_PORT` 可隔离浏览器服务器端口，默认 5175；`PLAYWRIGHT_CHROMIUM_EXECUTABLE` 可选择本机 Chromium。缺少数据库地址时默认测试跳过，不能计为本票真实数据库通过。

规模测试同时创建另一个独立 owner 的 100000 条含退款事实：40000 条支出、60000 条退款（30000 条已删除），验证 completed／partial／full 状态、跨日期父子详情、删除预览、范围与父子删除。退款索引和真实 HTTP 的独立记录为 `.cache/ledger-refund-scale-index.json`／`.cache/ledger-refund-scale-http.json`，可用 `LEDGER_REFUND_SCALE_INDEX_REPORT`／`LEDGER_REFUND_SCALE_HTTP_REPORT` 指定。

普通流水规模测试默认在 `.cache/ledger-scale-index.json`／`.cache/ledger-scale-http.json` 记录环境、等价日期与深页 SQL 的索引计划、实际 Worker → PostgREST → PostgreSQL 耗时和稳定读取。可用 `LEDGER_SCALE_INDEX_REPORT`／`LEDGER_SCALE_HTTP_REPORT` 指定证据路径；不使用生产数据，不设置未经测量的性能承诺或产品条数上限。
