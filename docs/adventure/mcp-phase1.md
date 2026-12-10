# #249 人生冒险 MCP 第一期方案

> #249 历史设计及验收。业务工具、参数与恢复规则仍适用；原 scope 列、OAuth grant、迁移/回退仅为历史，已被 [Access](../auth-setup.md) 及 ADR 0028 取代。#260 后 Worker 决定业务资格，RPC/DB 保证一致事实和事务。

基线 `22ea729441516d17c48ef3bbf1471166b055cba6`，依赖已发布 #244 P1 / #245 / ADR 0023。交付分级：需确认（公开工具、OAuth scope、授权表 CHECK 原位修改）。已获本地实施、验证及 PR 授权；生产迁移、停流、合并发布另行授权。Issue #246–#248 不在此范围。

## 目标与取舍

让 MCP 用户明确授权后查询目标、查询单日一次性及生效周期子任务、查询周期父，并创建、编辑或登记真实完成。保持独立 REST 动作与单事务固定 RPC。比较：直接用 MCP token 调用 REST 会混淆凭据、引入伪 HTTP 和客户端写版本门禁；另建 API/RPC 会复制业务规则、扩大治理范围；在同一 Worker 抽取窄服务函数并注册 13 个固定适配器，复用原 schema、owner、RPC 和回执，成本最低。选择第三项。无新依赖、业务表、服务、通用命令或实时同步。

## 契约

| 工具 | 参数 | 固定服务 | scope |
|---|---|---|---|
| list_adventure_goals | page?, pageSize?, includeTerminal?（boolean） | workspace_read 投影 | adventure:read |
| get_adventure_goal | goalId, goalTaskPage?, pageSize? | workspace_read 详情投影；缺失目标 NOT_FOUND | adventure:read |
| list_adventure_date_tasks | expectedVersion, today, date, scope?, search?, page? | date_task_list | adventure:read |
| list_adventure_recurring_tasks | 同上 | recurring_list | adventure:read |
| get_adventure_recurring_task | expectedVersion, today, id | recurring_detail | adventure:read |
| create_adventure_goal | createGoal | adventure_create_goal | adventure:planning:write |
| edit_adventure_goal | editGoal | adventure_edit_goal | adventure:planning:write |
| create_adventure_task | createTask | adventure_create_task | adventure:planning:write |
| edit_adventure_task | editTask | adventure_edit_task | adventure:planning:write |
| complete_adventure_task | completeTask | adventure_complete_task | adventure:completion:write |
| create_adventure_recurring_task | createRecurringTask | adventure_create_recurring_task | adventure:planning:write |
| edit_adventure_recurring_task | editRecurringTask | adventure_edit_recurring_task | adventure:planning:write |
| record_adventure_recurring_completion | recordRecurringCompletion | adventure_record_recurring_completion | adventure:completion:write |

所有动作参数复用 adventureActions.body，requestId 和 expectedVersion 必填。周期 today 必填，复制最近服务端读出的 Asia/Shanghai today，而非客户端日期；DB 在账户锁内判断真实规划日，原封套回放优先于日期与版本，所以跨日重试不得重新计算 today。JSON schema 从现行严格 schema 生成，附业务字段语义（包括 destination 为空独立、editTask 全字段、创建 categoryLabel 省略为无分类；编辑省略保留原值，显式 null/空字符串清除，周期 edit 仅提交可修改字段）。全部八个写动作先读身份、版本、日期及适用能力，明示完整字段及真实行动请用户确认；模型不选择 owner、RPC、type、XP。服务端不能证明外部对话确认，但 DB 仍执行全部业务资格及隔离。

目标读固定 workspace 参数，不开放 taskRange、goalId 以外聚合条件等混合查询。列表只返回 version/today/timeZone/page/pageSize/totalGoals/includeTerminal/goals；详情只返回 version/today/timeZone/goalDetail/pageSize（现有一次性任务分页，保留两种数组及总数），不是全量周期查询；不返回 growth、工作区任务或全局能力。目标当前能力及任务历史快照属于原对象，不增加独立历史/奖励工具。日期列表与父详情保留原响应、各自分页、能力和日期约束。一次性 ID 查询、目标关联全部周期父、跨日期范围搜索留作后续。

OAuth 继续在现有入口校验 grant，tool scope 不足在业务 catch 外返回 HTTP 403 challenge；无效身份 401，不扩大旧授权，三个新增 scope 相互独立（写不隐含读），默认请求 scope 仍为账户读，同意页显式勾选、撤销及 TTL 不变。新三项 scope 通过共享数组传播。原五个账单工具契约不变，保持 MCP 2025-11-25 协商和原 serverInfo.name，服务实现版本升至 2.2.0（新增工具）。REST 仍沿用原客户端门禁、query coercion、32 KiB 读取及错误响应；MCP 仍限制整个 JSON-RPC 请求 16 KiB（含 envelope，较大目标标准合法 REST 请求可能无法走 MCP，不能拆成多个写）；同一 Zod 规范化及 RPC 数据容量限制不放宽。

## 失败与恢复

读失败后重读；版本/日期变更时第一次确定性业务拒绝可重新读并经用户重新确认后发起新操作。所有业务错误保留 `{error:{code,message}}`、MCP `isError` 和 `structuredContent`。成功保留原 `{version,result}`。若响应丢失、超时、畸形、AUTH 或无法确定是否提交，先保持原 tool name、requestId、expectedVersion、today（若有）和完整参数；先确认仍为同一授权账户（无法确认则人工核对），仅用原参数原 requestId 调同一工具重试，固定 RPC 先查同 owner+requestId+摘要的成功回执，绝不刷新版本或更换编号补写。重试失败也不能证明此前未提交；无法安全确认时保留记录联系维护者。一次性 completeTask 现无 today 字段，首次执行可能按当日登记；工具 `idempotentHint=false`，跨规划日后未知结果不得盲目重试以免登记错日，保留原封套并联系维护者核对历史回执；同日才能原样重试。若日期无法确认也停止重试。不得开放额外恢复工具、通用 commands 或修改浏览器 pending 协议。

## 页面最小影响

目标 C（`goal-prototype-baseline.md`）、周期 approved-v1（`d2a0fa4ccb0b52edc44595fd2fc2dff27364df97:docs/evidence/56-recurring-approved-v1/`）及基线正式页面外围及功能保持。当前 Goal/Task 表单用打开时实体字段、提交时却取最新 workspace version，周期表单随详情重读可能卸载，导致草稿丢失或旧内容覆盖。绑定打开时的 version/today；旧版本或跨日失效后，保留可查看/复制的草稿并禁用保存，明确提示关闭后重开最新实体并主动重新确认（不自动合并旧字段，用户主动关闭才舍弃草稿）。候选读取的版本不得变成草稿版本，若候选已发现更新，先刷新工作区，不能提交旧草稿。周期编辑保留已读父对象以维持表单挂载；未知 pending 仍由原恢复流程控制。不因其他实体变化自动提升草稿版本；保守要求重新读取及确认。仅 OAuth 两页增加三个选项和通用标题，不改布局。

## 迁移与发布门禁（待授权）

原位修改 `agent_oauth_grants.scopes` 的已知四项 CHECK，锁下精确断言现有名称、表达式（允许 PG17 恢复时确定的同义 AND 展开形态）、已验证属性，只移除该约束并加七项；其他数据、ACL、RLS、索引、函数、TTL 及历史不变；事务内检查目标约束、其余约束保持不变以及授权表 RLS、表/函数权限、签名及已知索引，隔离升级前后对账。单事务；当前完整脚本 UTF-8 5589 字节，SHA-256 `18805bcb1f5179d27dead1b4b8aacf3c649f4a08c9a1e8ccfd0eb51e4d3b735e`，一次传输；生产前核对实际通道上限及 registry。新 Worker 需先扩 CHECK；旧 Worker 在新授权产生前兼容新库，但严格 scope parser 对新授权行不兼容，需受控回退。

1. 固定候选和 CI、用户验收及具体发布授权；只读确认线上 Worker SHA、数据库版本、实际约束及迁移历史、入口、备份/恢复通道。
2. 可恢复范围备份（授权行、schema、ACL/RLS、索引、约束、RPC、迁移历史），隔离恢复演练；维护窗口停止授权/业务写入并排空，核对备份与一致性快照，保全 pending。未确认停写不迁移。
3. 一次完整事务迁移；核对 CHECK、原授权和业务事实不变化、准确 registry 历史。失败保持旧版，事务回滚；不拆段。
4. 合并已批准 PR，核验实际 Cloudflare 部署 SHA；旧 token 仍仅原权限，新增 consent、读写、撤销及回执按受控合成身份验证；用户确认恢复流量。缺少证据不得进入下一阶段。
5. 回退：先停止新授权和写入；若尚无新 scope 行，可以恢复旧 CHECK+Worker；若有新 scope grant，禁止直接缩 CHECK 或覆盖新数据。保留所有事实，在停流下维护者方案确认处理含新 scope 的授权（含已撤销历史；旧版解析不兼容），必要时保持新库、前向修复而非旧 Worker 恢复；不得静默剥离授权/回填或恢复旧业务快照。具体回退授权另行取得。

## 验证

独立方案评审；固定工具发现、严格参数/禁用工具、scope/owner/挑战/旧账单、每个动作与 REST 事实和错误、未知结果原封套、超限、非空授权库升级及恢复练习、同一个真实隔离 PostgreSQL/PostgREST 加载当前 Adventure 及 OAuth schema 的跨入口并发（现有 CI validate 不包含这一专项，须单独实际运行并记录）；桌面 1440×1000 / 手机 390×844 的目标/周期基线及外围对照、旧草稿与 pending、七权限同意/管理及撤销；相关 API、DB、浏览器、安全、类型、构建和固定提交双轴评审、CI validate。用户验收与生产验收分开；未完成不关闭 Issue。

## 独立方案评审（2026-12-01）

评审提出一次性完成跨日未知恢复、同 owner 重试、分类缺省语义三项阻塞，及草稿候选/周期详情、事务内精确断言/合库真实验证/旧版回退验收两组门禁。本稿已补齐上述约束，遵从既有 RPC，不新增恢复工具或修改业务规则。基线类型检查及 4 项桌面/手机周期与 OAuth 测试已通过。

## 发布准备边界（只读）

2026-12-01 Cloudflare 连接器只读取部署与版本元数据：`lifespace` 仍为 #245 发布的 deployment `eeaf035b-74b7-43ed-899e-5f3523e2fd59`，v116 `0764221e-b3b3-43df-a716-da48d0617840` 100%，与前置 PR 的合并基线吻合。生产库实际 scope CHECK、迁移 registry、可恢复生产范围备份及停流排空尚未核对（留待具体生产操作授权）；已通过的是隔离 PG17 的合成备份演练，不是生产备份。

## 界面自验依据

固定基线与候选以合成同数据捕获 approved-v1 当前页面 1440×1000 / 390×844 的 22 张状态截图，20 张 PNG 字节相同；其余手机创建、结束状态分别仅 2、34 个像素差异（共 329160 像素），肉眼检查为光标/背景抗锯齿一类的渲染波动，主要布局、页头、新建入口、经验、导航、周历、目标、周期及表单未改变。目标 C 的两张固定截图和 approved-v1 固定提交截图校验 SHA-256 通过，原型与正式页面本来存在示例数据、共享外围及已实施周期统计口径的区别，继续以修改前正式页面判定外围。OAuth 七项权限桌面、手机可滚动、无横向溢出，保留原布局和旧账单权限；新增仅授权文字、选项及编辑冲突状态提示。浏览器测试/Agent 自验不代表用户验收。
