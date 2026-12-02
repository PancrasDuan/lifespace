# #253 持久化对象明细（源码推算，待 catalog 对照）

关联 [职责问题清单](253-four-layer-responsibility-inventory.md)、[ADR 0026](../adr/0026-worker-db-responsibility.md)。源码固定于 `86ea818e98c9b061762e01868963dce2d7bce763`。本文用于逐对象核对和后续拆票，不是现网导出或 DDL 修改清单。A–G 分类和问题 ID 见主清单。表及字段按逻辑组登记，未显式命名的 CHECK/PK/FK/UNIQUE 使用字段和语义定位，不臆造 catalog 名称。所有现有约束、权限及失败语义默认保留，直到相应子任务证明等价保障。

## 1. 现行安装链与排除项

| 模块 | 源码链（从左到右） | 推算 |
| --- | --- | --- |
| Adventure | `db/adventure/`：`create-planning.sql` → `list-tasks.sql` → `migrations/20261115082114_recurring_tasks.sql` → `migrations/20261130090000_adventure_write_actions.sql`；依据 `scripts/build-adventure-recurring-install.mjs` | 5 表，63 函数签名，2 composite type |
| Ledger | `db/ledger/`：`create-ledger.sql` → `list-ledger.sql` → `refunds.sql` → `delete.sql` → `accounts.sql` → `account-entries.sql` → `transfers.sql` → `migrations/20261105002135_remove_legacy_ledger_account_name_v1.sql` → `migrations/20261106000000_ledger_account_filter.sql`；依据 `tests/support/run-planning-database.mjs` | 4 表，21 函数签名 |
| Agent | `db/agent/migrations/`：`20261106031343_agent_access_bindings.sql` → `20261114130000_agent_oauth_grants.sql` → `20261115151152_retire_legacy_agent_bindings.sql` → `20261117000000_mcp_ledger_entries_read_scope.sql` → `20261201000000_mcp_adventure_scopes.sql` | 1 表，5 函数签名 |
| Token | `db/token/migrations/`：`20261115152721_token_backend.sql` → `20261115172408_token_registration_inspection.sql` | 5 表，25 函数签名 |

合计 本仓库管理的 15 表、114 项函数声明签名（最新 CREATE OR REPLACE 覆盖旧签名，同签名 DROP 移除，含非外部 helper）。Ledger 字段 cleanup 有运行时 catalog 基线检查及动态函数重写，Agent scope migration 有实际约束/ACL 验证，不能以静态扫描证明重放成功。Adventure 旧迁移路径还须与实际生产历史逐一对照；安装链是当前 fresh-install 表示，不是声称生产按该顺序安装。

排除已退役的 `adventure_states`、`adventure_mainlines`、historical_lock、旧目标迁移定义（当代定义已由 fresh schema/后续迁移代表）；`adventure_planning_command` 和 `adventure_{task,goal,lifecycle,recurring}_apply` 已被 20261130090000 删除。Ledger `account_name` 及其旧两个 CHECK 已删除、account_id 改为 NOT NULL；早期 list/detail 重载需以 DROP/覆盖后的签名为准。Agent `agent_identity_bindings`、`agent_resolve_owner` 已退役。维护 SQL、历史 fixture、验证/备份脚本不作为正常运行时入口。

未在上述当前源码链发现独立业务 ENUM、DOMAIN、持久化 VIEW/MATERIALIZED VIEW 或 CREATE POLICY 声明；枚举主要由 text + CHECK / JSON schema 表达；Adventure 的 `*_view` 多为 JSON 函数，而不是 PG view。Ledger maintenance 有临时 view，不纳入运行时。实际平台类型、索引、触发器、授权继承、默认权限、扩展及可能的历史残留待隔离 catalog 确认。既有 `worker/tasks.ts` 直接读取共享 `tasks` PostgREST 表，独立于本仓库管理的 15 表（X-08）；只登记数据合同，不假定其 DDL。

## 2. 表、字段及约束

下列 RPC 名用于指明实际读写/内部调用依赖；精确签名与源码定位见 §5。DB 保证 A/C/D；可变政策 B/E 目标由 Worker 决策；RPC 保证 F/G。每个组保留精确 SQL 为证据，列明待判点，不直接放宽。

### Ledger（public；#255/#258）

| 表 / 字段组 | 当前约束与实际依赖 | 分类及方向 |
| --- | --- | --- |
| ledger_owner_revision：owner_id, revision, created_at, updated_at | PK owner；revision 0 至 JS safe max；各 Ledger 查询、增删改共用 owner 锁及 revision | A/C/F 保留；`create-ledger.sql:7–11` |
| ledger_entries：id, owner_id, request_id, account_id, parent_entry_id, transfer_id | UUID，PK id、owner FK、UNIQUE(owner,id)/(owner,request)、同 owner parent FK、ledger_entries_account_owner_fk；account_id 已 NOT NULL，transfer_id nullable，按 transfer_id 辨别配对 | C/D/F 保留；`create-ledger.sql:12–30`、`account-entries.sql:6–11`、cleanup、transfers |
| ledger_entries：direction, amount_cents | expense/income 判别、金额非零及 ±99999999999，收支符号对应且支出无退款父项 | B/D：L-02；确认符号和事实容量，业务上限待分；保持整数分 |
| ledger_entries：occurred_at, note, category_code | 有限、最低时间、秒精度、不得晚于 now；note trim 且 <=500；ledger_entries_category 普通类别分方向、退款继承、内置转账类别；`ledger_create/refund/transfer`、JSON 读取 | L-01/02/03，B/D/A 拆分；可表示时间与事实判别保留；普通词表、当前业务日期/长度迁移评估 |
| ledger_entries：created_at, deleted_at | created 默认 now；删除为单向历史事实，immutable trigger；退款、转账、delete 及读范围依赖 | C/D 保留；L-07 |
| ledger_accounts：id, owner_id, name, balance_cents | PK/FK、UNIQUE(owner,id)/(owner,name)，name trim 1–50、余额 ±99999999999；`ledger_accounts_list/account_create/account_update/apply_balance` | A/B/C/D/F，L-03/05，规范化唯一性、原子余额不能丢 |
| ledger_accounts：request_id, request_hash, update_requests, created_at, updated_at | UNIQUE(owner,request)、64 hex digest、update_requests JSON object；不可变身份、既有请求映射必须保留；无动作更新保持原版本契约 | A/C/F 保留；`accounts.sql:10–51` |
| ledger_balance_adjustments：id, owner_id, account_id, before_cents, after_cents, request_id, request_hash, created_at | PK、同 owner 账户 FK、唯一请求、before/after ±99999999999 及不同值、摘要；修正只追加 | A/B/C/D/F；金额范围 L-02/05 待判，修正事实/幂等保留；`accounts.sql:26–58` |

### Adventure（public；#256/#259）

| 表 / 字段组 | 当前约束与实际依赖 | 分类及方向 |
| --- | --- | --- |
| adventure_accounts：owner_id,total_xp,revision,time_zone,created_at,updated_at | PK；XP/revision 非负安全整数；固定 Asia/Shanghai；`begin_write/advance_account/growth` 及读侧 | A/B/F；XP 与事件事务保留；固定时区属于业务/历史解释政策 A-01 |
| adventure_goals：id,owner_id,kind,title,standards,category_label,status,focused,sort_order | PK/FK、UNIQUE(owner,id)，kind real/inbox、status active/achieved/ended；title varchar(200) 非空白，standards JSON array 1–50，category_label null 或 real + 1–200 且规范化，sort_order 安全整数；终态不 focused，inbox 永 active 且不 focused；部分唯一 Inbox | A/B/C/D/E；A-01/03：标题、标准个数、类别标签范围待归类；结构判别、唯一 Inbox 保留；`create-planning.sql:14–51` |
| adventure_goals：created_at,updated_at,terminated_at,termination_cause,achieved_at,achieved_on,attainment_coefficient,attainment_reflection,attainment_action_count,attainment_action_ids,attainment_snapshot | 终态与时间/原因关联；achieved 仅 real，成组达成字段非空，其他状态字段均 null；原因 achieved/ended，系数 1–3，action_count 升级 bigint 且 0..safe max，snapshot JSON object；`achieve/end_goal`、reward | A/B/D/E/F；A-01/03/04，历史达成快照成组保留；`create-planning.sql:25–49`、周期迁移 33–34 行 |
| adventure_tasks：id,owner_id,goal_id,kind,recurring_parent_id,title,description,planned_on | PK/FK、同 owner goal FK 及 parent FK、UNIQUE(owner,id) / adventure_child_identity；title 200 非空白，description <=4000；kind once 或 recurring_child，child 必须有父项、完成、未删且 planned_on=completed_on | A/B/C/D；A-01/03，普通长度和结构分开；`create-planning.sql:53–76`、周期迁移 35–41 行 |
| adventure_tasks：status,completed_at,completed_on,ended_at,end_cause,deleted_at,created_at,updated_at | status pending/completed/ended；时间/原因按状态成组，end_cause manual/goal_achieved/goal_ended/historical_ended；child immutable；任务日期/状态政策还由 check/action | C/D/E/F；A-03/05/06，状态事实保护保留，业务资格迁移待证 |
| adventure_events：id,owner_id,event_group_id,kind,entity_type,entity_id,task_id,goal_id,recurring_parent_id,occurred_at,occurred_on,actor_owner_id,created_at | PK/FK/UNIQUE(owner,id)，owner=actor；同 owner 的 goal/task/parent/child FK；kind 19 种源码事件、entity_type account/goal/task/recurring_task；adventure_parent_event_identity，奖励子项关联/type/id 规定 | C/D；A-03，非普通字符串词表；事件协议和历史解释需单独分类；`create-planning.sql:78–120`、周期迁移 42–55 行 |
| adventure_events：request_id,command_hash,command_type,applied_revision,amount,calculation,snapshot,invalidated_at,invalidated_by_event_id | 请求字段成组、ID/64 hex 形态、revision/amount 正安全整数、JSON object；奖励事件才有 amount/calculation，完成/达成必须有实体和 snapshot；达成不可失效，失效限任务完成且配套同 owner 事件 FK；唯一 request、有效完成、达成 | A/C/D/F；A-03/04/06/08 保留历史、回执、有效事件唯一；公式本身不属底层结构 |
| adventure_recurring_tasks：id,owner_id,goal_id,title,description,period_type,start_on,required_count,status,ended_at,ended_on,deleted_at,created_at,updated_at | PK、同 owner goal FK、UNIQUE(owner,id)；title 200 非空白/description 4000；period_type 4 档；start_on 年份范围、required_count 正安全整数；终态时间成组、不得先于 start 或已软删除 | A/B/C/D/E；A-01/02/03，周期词表、资格和历史周期不可混为普通选项 |
| adventure_recurring_tasks：completed_periods,tracked_period_no,tracked_period_satisfied | 计数均安全整数、completed<=tracked、satisfied 需正计数、零期未满足；`recurring_state`、`finish_recurring` 与完成事件同事务 | A/D/F；A-06/08，计数和快照不可拆开；周期算法与事实不变量分别评估；周期迁移 9–25 行 |

Adventure 当前行数/事件种类以源码为参考：前期 15 种事件 + 周期 4 种。JSON 的内层规则还有 RPC 和共享 schema，不能仅从列 CHECK 推断合同。

### Agent OAuth（public；#254）

| 表 / 字段组 | 当前约束与实际依赖 | 分类及方向 |
| --- | --- | --- |
| agent_oauth_grants：id,owner_id,client_id,client_name,resource,scopes | PK，owner FK → auth.users（cascade）；client_id/resource 1–2048，client_name <=200；scopes NOT NULL array，当前 cardinality 1–7 及七项白名单 | A/B/C；O-01/02，词表与结构/有界容量拆开；保持关系、最小显式权限和历史解释 |
| agent_oauth_grants：consent_hash,code_used_at,provider_grant_id,created_at,expires_at,revoked_at | 唯一 64 hex 摘要；provider ID 1–128；expiry 默认 30 天，撤销及一次认证代码消费由 create/check/revoke 组织 | A/B/C/D/F：区分 grant 生命周期默认产品期限及存储状态，O-03 保留绑定和事务；`20261114130000_agent_oauth_grants.sql:3–19,29–82` |

### Token（token_private；#257 全部暂缓）

| 表 / 字段组 | 当前约束与实际依赖 | 分类及方向 |
| --- | --- | --- |
| devices：device_id,hostname,platform,owner_id,enabled,generation,token_hash,created_at,bound_at,last_received_at,sync_hours | PK、ID 形态、hostname 1–253、platform 两项、正 generation、token hash UNIQUE、sync_hours 六档；register/claim/disable/authenticate/heartbeat/devices query | A/B/C/D/F，T-01/02/03，设备身份、代际及权限保持 |
| registrations：id,code,claim_hash,token_hash,device_id,hostname,platform,status,created_at,expires_at,polled_at,owner_id,generation,replace_existing | PK/唯一 code 及形态、device/hostname/platform 同上、四种登记状态、expires 10min；注册/审批/领用/轮询事务 | A/B/D/E/F，T-02/03，默认时限、资格、绑定过程待后续评审 |
| rate_limits：key,started_at,count | PK, not null；`token_private.rate` 计数限流及窗口 | A/C/E/F，T-03，安全保障与窗口策略分开评估，不提前放宽 |
| rollups：device_id,date,agent,generation,revision,content_hash,metrics,cost,model_coverage,metadata,content_updated_at,received_at | device FK、复合 PK、numeric(40,0) 正 revision、64 hex hash、事实 JSON 非空；content/snapshot/authenticate/usage_upload 校验 metadata/models/覆盖等协议 | A/C/D/F，T-04/05，冻结采集合同 |
| models：device_id,date,agent,model_key,item | 复合 PK、rollup FK ON DELETE CASCADE、model item JSON；upload 原子替换模型分项，统计查询 | A/C/D/F/G，T-04/05，保持事实及完整快照 |

以上均来自 `db/token/migrations/20261115152721_token_backend.sql:136–171`；登记检查后续迁移覆盖 inspect 函数，不改变业务表定义。

本地 SQLite：`tools/token-collector/store.ts:51,58–61` 的锁库 held、meta(key,value)、rollups(date,agent,generation,version,hash,snapshot)、queue(id,date,agent,generation,version,hash,body,attempts,next_at,error)、sources(path,proof)；sources 为旧版升级结构，不再承担实际统计读写；本地事务、复合键、待上传队列及重试记录属于设备端持久化和协议，T-05 保留。它们不计入 15 张服务端 PG 表。

## 3. 索引、触发器与类型

PK、UNIQUE 和 FK 的自动关联对象在 §2 登记；显式命名的索引和谓词见下表。普通索引是 DB 性能/读事实支持；部分唯一索引是稳定事实约束（C/D），若改变其语义须另审。触发器通常为 DB 层保障，混合规则不能直接移除。

| 模块 / 索引 | 表与键/谓词 | 归属 / 源码 |
| --- | --- | --- |
| Adventure / `adventure_child_parent` | `on public.adventure_tasks(owner_id,recurring_parent_id)` | G 数据访问索引保留；[20261115082114_recurring_tasks.sql:41](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L41) |
| Adventure / `adventure_event_goal` | `on public.adventure_events(owner_id,goal_id)` | G 数据访问索引保留；[create-planning.sql:129](../../db/adventure/create-planning.sql#L129) |
| Adventure / `adventure_event_group` | `on public.adventure_events(owner_id,event_group_id,id)` | G 数据访问索引保留；[create-planning.sql:126](../../db/adventure/create-planning.sql#L126) |
| Adventure / `adventure_event_invalidation` | `on public.adventure_events(owner_id,invalidated_by_event_id)` | G 数据访问索引保留；[create-planning.sql:130](../../db/adventure/create-planning.sql#L130) |
| Adventure / `adventure_event_kind_time` | `on public.adventure_events(owner_id,kind,occurred_at,id)` | G 数据访问索引保留；[create-planning.sql:128](../../db/adventure/create-planning.sql#L128) |
| Adventure / `adventure_event_request` | `on public.adventure_events(owner_id,request_id) where request_id is not null` | C/D 唯一事实保留；[create-planning.sql:121](../../db/adventure/create-planning.sql#L121) |
| Adventure / `adventure_event_task` | `on public.adventure_events(owner_id,task_id)` | G 数据访问索引保留；[create-planning.sql:127](../../db/adventure/create-planning.sql#L127) |
| Adventure / `adventure_goals_owner_order` | `on public.adventure_goals(owner_id,kind,status,sort_order,id)` | G 数据访问索引保留；[create-planning.sql:51](../../db/adventure/create-planning.sql#L51) |
| Adventure / `adventure_one_goal_achievement` | `on public.adventure_events(owner_id,goal_id) where kind='goal_achieved'` | C/D 唯一事实保留；[create-planning.sql:123](../../db/adventure/create-planning.sql#L123) |
| Adventure / `adventure_one_inbox` | `on public.adventure_goals(owner_id) where kind = 'inbox'` | C/D 唯一事实保留；[create-planning.sql:50](../../db/adventure/create-planning.sql#L50) |
| Adventure / `adventure_one_valid_completion` | `on public.adventure_events(owner_id,task_id) where kind='task_completed' and invalidated_at is null` | C/D 唯一事实保留；[create-planning.sql:122](../../db/adventure/create-planning.sql#L122) |
| Adventure / `adventure_recurring_completions` | `on public.adventure_events(owner_id,recurring_parent_id,occurred_on,occurred_at,id) where kind='task_completed' and invalidated_at is null` | G 数据访问索引保留；[20261115082114_recurring_tasks.sql:55](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L55) |
| Adventure / `adventure_recurring_end` | `on public.adventure_recurring_tasks(owner_id,ended_on)` | G 数据访问索引保留；[20261115082114_recurring_tasks.sql:32](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L32) |
| Adventure / `adventure_recurring_goal` | `on public.adventure_recurring_tasks(owner_id,goal_id,status) where deleted_at is null` | G 数据访问索引保留；[20261115082114_recurring_tasks.sql:30](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L30) |
| Adventure / `adventure_recurring_start` | `on public.adventure_recurring_tasks(owner_id,start_on)` | G 数据访问索引保留；[20261115082114_recurring_tasks.sql:31](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L31) |
| Adventure / `adventure_reward_journal` | `on public.adventure_events(owner_id,applied_revision desc,id desc) where kind in ('task_completed','goal_achieved') and invalidated_at is null` | G 数据访问索引保留；[create-planning.sql:124](../../db/adventure/create-planning.sql#L124) |
| Adventure / `adventure_tasks_completed_list` | `on public.adventure_tasks(owner_id,completed_on,planned_on,created_at,id) where deleted_at is null and status='completed'` | G 数据访问索引保留；[list-tasks.sql:5](../../db/adventure/list-tasks.sql#L5) |
| Adventure / `adventure_tasks_owner_goal` | `on public.adventure_tasks(owner_id,goal_id,status)` | G 数据访问索引保留；[create-planning.sql:76](../../db/adventure/create-planning.sql#L76) |
| Adventure / `adventure_tasks_planned_list` | `on public.adventure_tasks(owner_id,status,planned_on,created_at,id) where deleted_at is null` | G 数据访问索引保留；[list-tasks.sql:4](../../db/adventure/list-tasks.sql#L4) |
| Ledger / `ledger_accounts_update_requests` | `on public.ledger_accounts using gin (update_requests)` | G 数据访问索引保留；[accounts.sql:23](../../db/ledger/accounts.sql#L23) |
| Ledger / `ledger_entries_active_refunds` | `on public.ledger_entries (owner_id, parent_entry_id, occurred_at desc, id desc) where deleted_at is null and parent_entry_id is not null` | G 数据访问索引保留；[refunds.sql:18](../../db/ledger/refunds.sql#L18) |
| Ledger / `ledger_entries_active_time` | `on public.ledger_entries (owner_id, occurred_at desc, id desc) where deleted_at is null` | G 数据访问索引保留；[create-ledger.sql:31](../../db/ledger/create-ledger.sql#L31) |
| Ledger / `ledger_entries_owner_account_order_idx` | `on public.ledger_entries (owner_id, account_id, occurred_at desc, id desc) where deleted_at is null` | G 数据访问索引保留；[20261106000000_ledger_account_filter.sql:6](../../db/ledger/migrations/20261106000000_ledger_account_filter.sql#L6) |
| Ledger / `ledger_entries_transfer_direction` | `on public.ledger_entries(owner_id,transfer_id,direction) where transfer_id is not null` | C/D 唯一事实保留；[transfers.sql:20](../../db/ledger/transfers.sql#L20) |
| Agent / `agent_oauth_grants_owner_created` | `on public.agent_oauth_grants(owner_id, created_at desc, id)` | G 数据访问索引保留；[20261114130000_agent_oauth_grants.sql:17](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L17) |
| Token / `token_models_key` | `on token_private.models(model_key,date)` | G 数据访问索引保留；[20261115152721_token_backend.sql:165](../../db/token/migrations/20261115152721_token_backend.sql#L165) |
| Token / `token_rollups_date` | `on token_private.rollups(date,agent,device_id)` | G 数据访问索引保留；[20261115152721_token_backend.sql:160](../../db/token/migrations/20261115152721_token_backend.sql#L160) |

| 明确命名的触发器 | 事件 / 函数 | 归属 |
| --- | --- | --- |
| ledger_entry_immutable | ledger_entries BEFORE UPDATE OR DELETE → 同名函数（cleanup 动态删旧列引用） | C/D 历史不可变，L-07 保留 |
| ledger_account_immutable | ledger_accounts BEFORE UPDATE OR DELETE → 同名函数 | C/D/F 身份与请求记录不可回退，L-07 保留 |
| ledger_adjustment_immutable | ledger_balance_adjustments BEFORE UPDATE OR DELETE → 同名函数 | C/D 修正事实不可改删，L-07 保留 |
| ledger_transfer_pair | ledger_entries AFTER INSERT OR UPDATE，DEFERRABLE INITIALLY DEFERRED → 同名函数 | C/D/F 成对事实/同步删除约束，L-07 保留 |
| adventure_child_immutable | adventure_tasks BEFORE UPDATE → adventure_recurring_integrity | C/D 与 E 混合，A-06 需逐条件拆分 |
| adventure_event_recurring_integrity | adventure_events BEFORE INSERT OR UPDATE → adventure_recurring_integrity | C/D 与 E 混合，保护历史快照；A-06 未验证前保留 |

两个业务内部 composite type（`20261130090000_adventure_write_actions.sql:8,383`）：`adventure_private.write_context` 与 `adventure_private.recurring_basis`；属于 RPC 内部技术/事务传递契约 A/F，不是业务选项 ENUM。保留类型访问边界和相关存储结构，随动作合同单独评估。私有 schema adventure_private 的 usage/helper 与 invoker 函数依赖须成组核对；Token 的 token_private schema 和 `20261115152721_token_backend.sql:135` 安装的 extensions.pgcrypto 依赖属于持久化/协议技术保障，不计入业务函数数。

## 4. 读写入口、RLS 和 ACL

下表描述源码中显式权限、固定调用方，并非已核实的有效 ACL。各业务表都启用 RLS；当前链未见业务 CREATE POLICY。实际角色继承/默认权限、函数 owner、安全模式、schema 暴露与列级权限须在隔离库核对。不得取消身份注入、owner 谓词或权限，也不因 RLS 已启用就假设所有角色自动受 owner 过滤。

| 模块 | 正常调用方、源码权限和安全边界 | 相关问题 |
| --- | --- | --- |
| Adventure | Frontend API、MCP → `worker/adventure/planning.ts`；16 写动作由 `src/shared/adventure-actions.ts` 固定映射；读、preview、receipt 为固定 RPC。5 表撤销 public/anon/authenticated/service_role 再授予 service_role select/insert/update；public adventure 函数和 private helper 按源码向 service_role 授权并撤销普通角色调用。相关检查在 create-planning、周期迁移末尾、新动作迁移；当前 SECURITY INVOKER RPC 及 helper 依赖服务端表/函数权限，不能仅收回表授权而不评估等价固定访问契约。 | X-05/A-08；各 RPC 读与写均核对 owner 及必要前置条件；维护权限和生产有效 ACL 待核。 |
| Ledger | Frontend/MCP → `worker/ledger.ts` 选择固定 RPC；4 表直接访问撤销 public/anon/authenticated/service_role；列出的外部 RPC 授 service_role，内部 helper/trigger 不作为业务入口；SQL 中受控 definer 操作。 | L-07；固定接口、历史及归属保留。 |
| Agent OAuth | `worker/mcp-oauth.ts` / `worker/mcp-grants.ts` → create/check/list/revoke；grant 表撤销上述角色直接权限；4 个业务入口授 service_role，JSON helper 内部。 | O-03；固定工具范围、显式同意、交集及撤销保留。 |
| Token | `worker/token-usage.ts` 8 个登记/管理/看板 RPC 授 service_role；start/claim 走设备专用登记合同，不需要已有浏览器登录；inspect/decide/设备管理/看板要求网页登录准入，inspect 含限流计数写入；`tools/token-collector/transport.ts` 2 个设备 RPC 授 anon（受专用设备认证和协议约束）。5 张 token_private 表及内部函数/私有 schema 撤销普通角色和 service_role 直接权限；维护通道不是一般业务入口。 | T-01/05；用户明确暂缓。 |
| 外部 tasks 共享读源 | `worker/tasks.ts:11–35` → PostgREST tasks；无项目 RPC、无本仓库 DDL，保留已有读能力并确认后续处置，X-08。 | X-08 |
| Auth 与 KV/第三方 | `src/auth/client.ts` 接 Supabase Auth；邮箱准入、OAuth 状态/consent、外部信息缓存使用 Worker/KV/Cache API/第三方接口；这些不是项目 PG 业务表 RPC，不能只凭四层模板迁移。前端 IndexedDB pending（X-10）参与跨层恢复与历史回执，不计入 PG 目录。 | X-06/07；业务授权与数据解析仍在可信服务端。 |

## 5. 当前函数签名逐项登记

取各链最新源代码声明（Ledger cleanup 动态改写除外）。**W**＝当前 Worker 固定 RPC 入口（可能同时被 MCP 复用），**D**＝当前设备专用 RPC，**H**＝内部 helper/JSON projection（并不意味着 SQL ACL 一定禁止服务端直接访问），**T**＝触发器函数，**R**＝未观察正常运行链路调用、仍保留的兼容/测试接口。H/T 不等于另一个产品入口。分类同时列明合理 RPC/DB 工作与拟迁出的 Worker 规则；内部函数按调用链而非是否在 public schema 分类。

### Adventure（63）

| 函数及 identity 参数类型 | 调用角色 | 分类 / 处理方向 | 最新源码 |
| --- | --- | --- | --- |
| `adventure_private.advance_account(uuid,bigint,timestamptz,bigint)` | H | A/F：A-08 XP/revision 及事件一致性 | [20261130090000_adventure_write_actions.sql:53](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L53) |
| `adventure_private.begin_write(uuid,text,bigint,jsonb,text,boolean)` | H | C/F：A-08 读取回执、owner/版本、锁；日期前置合同 A-05 | [20261130090000_adventure_write_actions.sql:14](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L14) |
| `adventure_private.finish_goal(uuid,text,bigint,jsonb,timestamptz,uuid,text,jsonb,text)` | H | F：A-08 组织事件、revision 与回执，XP 增量为零 | [20261130090000_adventure_write_actions.sql:79](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L79) |
| `adventure_private.finish_recurring(uuid,text,bigint,jsonb,timestamptz,public.adventure_recurring_tasks,public.adventure_recurring_tasks,public.adventure_goals,bigint,bigint,boolean,text,uuid,uuid,public.adventure_events,jsonb,jsonb,bigint,jsonb)` | H | E/F：A-06/08 周期状态/计数、快照及事务 | [20261130090000_adventure_write_actions.sql:400](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L400) |
| `adventure_private.finish_task(uuid,text,bigint,jsonb,timestamptz,public.adventure_tasks,public.adventure_goals,jsonb,public.adventure_events,text,bigint,jsonb,jsonb)` | H | E/F：A-05/08 状态、事件、奖励/回执 | [20261130090000_adventure_write_actions.sql:227](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L227) |
| `adventure_private.load_recurring(uuid,jsonb,date)` | H | E/G/F：A-06 读取当前周期事实及资格 | [20261130090000_adventure_write_actions.sql:389](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L389) |
| `adventure_private.resolve_destination(uuid,text,timestamptz)` | H | E/F：A-03/05 目的资格、Inbox/关联事务 | [20261130090000_adventure_write_actions.sql:63](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L63) |
| `public.adventure_achieve_goal(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:172](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L172) |
| `public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:510](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L510) |
| `public.adventure_cancel_task_completion(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:341](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L341) |
| `public.adventure_complete_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:322](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L322) |
| `public.adventure_create_goal(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:94](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L94) |
| `public.adventure_create_recurring_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:444](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L444) |
| `public.adventure_create_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:285](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L285) |
| `public.adventure_date_task_list(uuid,bigint,date,date,text,text,integer)` | W | E/G/F：A-02/07 日期/周期规则和读一致性 | [20261115082114_recurring_tasks.sql:412](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L412) |
| `public.adventure_delete_recurring_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:549](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L549) |
| `public.adventure_delete_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:361](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L361) |
| `public.adventure_edit_goal(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:111](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L111) |
| `public.adventure_edit_recurring_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:463](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L463) |
| `public.adventure_edit_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:303](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L303) |
| `public.adventure_end_goal(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:153](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L153) |
| `public.adventure_end_recurring_task(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:530](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L530) |
| `public.adventure_goal_reward(uuid,uuid,integer)` | H | E/G：A-04 奖励计算与动作事实来源 | [20261115082114_recurring_tasks.sql:1364](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L1364) |
| `public.adventure_goal_view(uuid,uuid)` | H | E/G：A-07 读投影与产品语义；历史事实保留 | [20261115082114_recurring_tasks.sql:712](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L712) |
| `public.adventure_growth(uuid,bigint,integer)` | H | E/G：A-04 等级/进度/成就及事实汇总 | [create-planning.sql:141](../../db/adventure/create-planning.sql#L141) |
| `public.adventure_growth_read(uuid,bigint,uuid)` | W | E/G/F：A-04/07 一致性读取和成长规则 | [create-planning.sql:208](../../db/adventure/create-planning.sql#L208) |
| `public.adventure_lifecycle_capability(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [create-planning.sql:779](../../db/adventure/create-planning.sql#L779) |
| `public.adventure_lifecycle_check(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:696](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L696) |
| `public.adventure_lifecycle_impact(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:638](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L638) |
| `public.adventure_migration_capability(uuid,jsonb,boolean)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [create-planning.sql:1126](../../db/adventure/create-planning.sql#L1126) |
| `public.adventure_migration_check(uuid,jsonb)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:541](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L541) |
| `public.adventure_migration_options(uuid,text,uuid,integer)` | W | E/G：A-05/07 目的资格及查询 | [20261115082114_recurring_tasks.sql:568](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L568) |
| `public.adventure_planning_capability(uuid,jsonb)` | R | E/G：A-05/07 兼容/回归用途，未观察现行正常调用；无删除授权 | [create-planning.sql:1120](../../db/adventure/create-planning.sql#L1120) |
| `public.adventure_planning_check(uuid,jsonb)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:649](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L649) |
| `public.adventure_planning_preview(uuid,bigint,jsonb)` | W | E/G/F：A-05/07 资格、影响、预测及一致性 | [20261115082114_recurring_tasks.sql:1144](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L1144) |
| `public.adventure_planning_read(uuid,integer,integer,boolean)` | H | E/G/F：A-07 workspace_read 的现行内部依赖、能力和一致性 | [20261115082114_recurring_tasks.sql:844](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L844) |
| `public.adventure_receipt_lookup(uuid,text,jsonb)` | W | C/F/G：A-08 已提交事实和历史回执合同 | [create-planning.sql:1101](../../db/adventure/create-planning.sql#L1101) |
| `public.adventure_receipt_safe(jsonb,text)` | H | A/D/F：A-08 回执形状/技术容量及历史合同 | [20261115082114_recurring_tasks.sql:1232](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L1232) |
| `public.adventure_record_recurring_completion(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:485](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L485) |
| `public.adventure_recurring_boundary(date,text,bigint)` | H | A/D/E：A-02 日期容量、历史确定性周期解释与新写周期规则 | [20261115082114_recurring_tasks.sql:58](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L58) |
| `public.adventure_recurring_bounded(jsonb)` | H | A/G：A-07 响应技术容量 | [20261115082114_recurring_tasks.sql:358](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L358) |
| `public.adventure_recurring_capability(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:216](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L216) |
| `public.adventure_recurring_check(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:155](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L155) |
| `public.adventure_recurring_child(uuid,bigint,date,uuid)` | W | E/G/F：A-06/07 子项详情 | [20261115082114_recurring_tasks.sql:389](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L389) |
| `public.adventure_recurring_child_view(uuid,uuid,date)` | H | E/G：A-07 读投影与产品语义；历史事实保留 | [20261115082114_recurring_tasks.sql:245](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L245) |
| `public.adventure_recurring_children(uuid,bigint,date,uuid,integer)` | W | E/G/F：A-06/07 子项列表 | [20261115082114_recurring_tasks.sql:397](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L397) |
| `public.adventure_recurring_detail(uuid,bigint,date,uuid)` | W | E/G/F：A-06/07 周期详情及读一致性 | [20261115082114_recurring_tasks.sql:381](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L381) |
| `public.adventure_recurring_integrity()` | T | C/D/E：A-06 历史事实保障混合公式 | [20261115082114_recurring_tasks.sql:97](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L97) |
| `public.adventure_recurring_list(uuid,bigint,date,date,text,text,integer)` | W | E/G/F：A-02/07 周期列表及读一致性 | [20261115082114_recurring_tasks.sql:362](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L362) |
| `public.adventure_recurring_parent_view(uuid,uuid,date)` | H | E/G：A-07 读投影与产品语义；历史事实保留 | [20261115082114_recurring_tasks.sql:225](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L225) |
| `public.adventure_recurring_period(date,text,date)` | H | A/D/E：A-02 历史确定性周期解释、日期容量及新写周期算法 | [20261115082114_recurring_tasks.sql:78](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L78) |
| `public.adventure_recurring_read_basis(uuid,bigint,date)` | H | F/G：A-08 版本和一致性读取前置条件 | [20261115082114_recurring_tasks.sql:345](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L345) |
| `public.adventure_recurring_state(uuid,uuid,date)` | H | D/E/G：A-06 事实聚合/派生、当前政策及计数一致性分开 | [20261115082114_recurring_tasks.sql:135](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L135) |
| `public.adventure_reorder_goals(uuid,text,bigint,jsonb)` | W | E/F：A-05/08 固定动作、业务资格/状态决策及原子提交 | [20261130090000_adventure_write_actions.sql:129](../../db/adventure/migrations/20261130090000_adventure_write_actions.sql#L129) |
| `public.adventure_reward_source(uuid,uuid,integer,bigint)` | W | G/F：A-08 奖励历史来源和一致性 | [20261115082114_recurring_tasks.sql:1338](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L1338) |
| `public.adventure_reward_view(uuid,uuid)` | H | D/G：A-04/08 历史奖励投影 | [20261115082114_recurring_tasks.sql:1328](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L1328) |
| `public.adventure_task_capability(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [create-planning.sql:191](../../db/adventure/create-planning.sql#L191) |
| `public.adventure_task_check(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:442](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L442) |
| `public.adventure_task_history(uuid,uuid,integer)` | W | G/F：A-08 历史事件读取 | [20261115082114_recurring_tasks.sql:588](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L588) |
| `public.adventure_task_impact(uuid,jsonb,date)` | H | E/G：A-05/07 业务资格/能力/影响；读取事实保留 | [20261115082114_recurring_tasks.sql:520](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L520) |
| `public.adventure_task_list(uuid,date,text,bigint,date,integer)` | W | E/G/F：A-07 日期、状态筛选和读一致性 | [20261115082114_recurring_tasks.sql:803](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L803) |
| `public.adventure_task_view(uuid,uuid,date)` | H | E/G：A-07 读投影与产品语义；历史事实保留 | [20261115082114_recurring_tasks.sql:612](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L612) |
| `public.adventure_workspace_read(uuid,integer,integer,text,integer,text,text,uuid,integer,boolean)` | W | E/G/F：A-07 工作区投影、能力及一致性 | [20261115082114_recurring_tasks.sql:733](../../db/adventure/migrations/20261115082114_recurring_tasks.sql#L733) |

### Ledger（21）

| 函数及 identity 参数类型 | 调用角色 | 分类 / 处理方向 | 最新源码 |
| --- | --- | --- | --- |
| `public.ledger_account_create(uuid,jsonb)` | W | B/E/F：L-03/05 账户名/初值校验与事务、幂等 | [accounts.sql:78](../../db/ledger/accounts.sql#L78) |
| `public.ledger_account_immutable()` | T | C/D/F：L-07 历史与幂等记录 | [accounts.sql:39](../../db/ledger/accounts.sql#L39) |
| `public.ledger_account_json(public.ledger_accounts)` | H | G：L-06 账户事实投影 | [accounts.sql:61](../../db/ledger/accounts.sql#L61) |
| `public.ledger_account_update(uuid,uuid,jsonb)` | W | E/F：L-05 账户修正资格、原子前置条件、回执 | [accounts.sql:108](../../db/ledger/accounts.sql#L108) |
| `public.ledger_accounts_list(uuid)` | W | G/F：L-06 保留一致性读 | [accounts.sql:67](../../db/ledger/accounts.sql#L67) |
| `public.ledger_adjustment_immutable()` | T | C/D：L-07 历史修正 | [accounts.sql:53](../../db/ledger/accounts.sql#L53) |
| `public.ledger_apply_balance(uuid,uuid,bigint)` | H | E/F：L-05 范围政策与原子余额增量 | [account-entries.sql:36](../../db/ledger/account-entries.sql#L36) |
| `public.ledger_create(uuid,jsonb)` | W | B/E/F：L-01/02/05 新写校验、原子流水/余额 | [account-entries.sql:44](../../db/ledger/account-entries.sql#L44) |
| `public.ledger_delete(uuid,uuid,text)` | W | E/F：L-05 影响范围、条件和成组写 | [transfers.sql:138](../../db/ledger/transfers.sql#L138) |
| `public.ledger_delete_preview(uuid,uuid)` | W | E/G：L-05/06 影响及产品解释 | [transfers.sql:125](../../db/ledger/transfers.sql#L125) |
| `public.ledger_delete_scope(uuid,uuid)` | H | D/F/G：L-05 关联集合计数、确认摘要及提交协议；政策在 targets | [transfers.sql:93](../../db/ledger/transfers.sql#L93) |
| `public.ledger_delete_targets(uuid,uuid)` | H | E/G：L-05 目标集合事实及政策 | [transfers.sql:85](../../db/ledger/transfers.sql#L85) |
| `public.ledger_detail(uuid,uuid,bigint,bigint)` | W | G/F：L-06 一致性详情投影 | [transfers.sql:99](../../db/ledger/transfers.sql#L99) |
| `public.ledger_entry_immutable()` | T | C/D：L-07 历史不可变；cleanup 动态调整旧列 | [account-entries.sql:12](../../db/ledger/account-entries.sql#L12) |
| `public.ledger_entry_json(public.ledger_entries)` | H | D/G：L-06 由退款事实派生状态与读投影，保留 | [account-entries.sql:22](../../db/ledger/account-entries.sql#L22) |
| `public.ledger_list(uuid,integer,date,date,bigint)` | W | G/F：L-06 分页一致性 | [account-entries.sql:145](../../db/ledger/account-entries.sql#L145) |
| `public.ledger_list_by_account(uuid,uuid,integer,date,date,bigint)` | W | G/F：L-06 账户维度分页一致性 | [20261106000000_ledger_account_filter.sql:7](../../db/ledger/migrations/20261106000000_ledger_account_filter.sql#L7) |
| `public.ledger_refund(uuid,uuid,jsonb)` | W | E/F：L-04 残额、资格、历史分类与事务 | [account-entries.sql:80](../../db/ledger/account-entries.sql#L80) |
| `public.ledger_transfer(uuid,jsonb)` | W | B/E/F：L-04 配对流水、资格、余额事务 | [transfers.sql:41](../../db/ledger/transfers.sql#L41) |
| `public.ledger_transfer_pair()` | T | C/D/F：L-07 成对事实保障 | [transfers.sql:24](../../db/ledger/transfers.sql#L24) |
| `public.ledger_trim(text)` | H | A/B：L-03 规范化技术/产品合同待判 | [create-ledger.sql:3](../../db/ledger/create-ledger.sql#L3) |

### Agent（5）

| 函数及 identity 参数类型 | 调用角色 | 分类 / 处理方向 | 最新源码 |
| --- | --- | --- | --- |
| `public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean)` | W | C/F/G：O-03 grant 生命周期/绑定/一次消费；期限政策另审 | [20261114130000_agent_oauth_grants.sql:40](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L40) |
| `public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text)` | W | B/C/F：O-01/03 持久化授权及期限/结构合同 | [20261114130000_agent_oauth_grants.sql:29](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L29) |
| `public.agent_oauth_grant_json(public.agent_oauth_grants)` | H | D/G：O-02 历史授权投影 | [20261114130000_agent_oauth_grants.sql:21](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L21) |
| `public.agent_oauth_grant_revoke(uuid,uuid)` | W | C/F：O-03 owner 和撤销原子事实 | [20261114130000_agent_oauth_grants.sql:72](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L72) |
| `public.agent_oauth_grants_list(uuid,timestamptz,uuid)` | W | C/G：O-02/03 历史及归属查询 | [20261114130000_agent_oauth_grants.sql:64](../../db/agent/migrations/20261114130000_agent_oauth_grants.sql#L64) |

### Token（25）

| 函数及 identity 参数类型 | 调用角色 | 分类 / 处理方向 | 最新源码 |
| --- | --- | --- | --- |
| `public.token_dashboard_query(jsonb)` | W | E/G/F：T-04 看板过滤及事实聚合；暂缓 | [20261115152721_token_backend.sql:336](../../db/token/migrations/20261115152721_token_backend.sql#L336) |
| `public.token_dashboard_summary(jsonb)` | W | E/G/F：T-04 看板汇总及事实聚合；暂缓 | [20261115152721_token_backend.sql:382](../../db/token/migrations/20261115152721_token_backend.sql#L382) |
| `public.token_device_disable(text)` | W | C/E/F：T-03 设备撤销/状态原子更新；暂缓 | [20261115152721_token_backend.sql:243](../../db/token/migrations/20261115152721_token_backend.sql#L243) |
| `public.token_devices_query(text)` | W | E/G：T-04 设备状态语义及查询；暂缓 | [20261115152721_token_backend.sql:365](../../db/token/migrations/20261115152721_token_backend.sql#L365) |
| `public.token_registration_claim(uuid,text)` | W | C/E/F：T-03 一次领取、代际和锁；暂缓 | [20261115152721_token_backend.sql:216](../../db/token/migrations/20261115152721_token_backend.sql#L216) |
| `public.token_registration_decide(uuid,uuid,text,boolean,boolean)` | W | C/E/F：T-03 审批与绑定前置条件；暂缓 | [20261115152721_token_backend.sql:206](../../db/token/migrations/20261115152721_token_backend.sql#L206) |
| `public.token_registration_inspect(uuid,text)` | W | C/E/F/G：T-03 申请检查、状态读及持久化限流计数；暂缓 | [20261115172408_token_registration_inspection.sql:3](../../db/token/migrations/20261115172408_token_registration_inspection.sql#L3) |
| `public.token_registration_start(uuid,text,text,text,text,text,text,text)` | W | C/E/F：T-03 注册资格、限流及原子写；暂缓 | [20261115152721_token_backend.sql:183](../../db/token/migrations/20261115152721_token_backend.sql#L183) |
| `public.token_usage_heartbeat(text,text,text,integer)` | D | B/C/F：T-01/02 认证、同步政策和状态更新；暂缓 | [20261115152721_token_backend.sql:326](../../db/token/migrations/20261115152721_token_backend.sql#L326) |
| `public.token_usage_upload(text,jsonb,text)` | D | A/C/D/F：T-01/05 认证、快照、原子写和回执；暂缓 | [20261115152721_token_backend.sql:290](../../db/token/migrations/20261115152721_token_backend.sql#L290) |
| `token_private.authenticate(text,text)` | H | C/F：T-01/05 设备身份及代际；暂缓 | [20261115152721_token_backend.sql:251](../../db/token/migrations/20261115152721_token_backend.sql#L251) |
| `token_private.canonical(jsonb,boolean)` | H | A/D：T-04 规范化摘要协议；暂缓 | [20261115152721_token_backend.sql:118](../../db/token/migrations/20261115152721_token_backend.sql#L118) |
| `token_private.content(jsonb)` | H | A/D/E：T-04 快照内容和统计合同校验；暂缓 | [20261115152721_token_backend.sql:83](../../db/token/migrations/20261115152721_token_backend.sql#L83) |
| `token_private.cost(jsonb)` | H | A/D/E：T-04 成本含义及格式；暂缓 | [20261115152721_token_backend.sql:34](../../db/token/migrations/20261115152721_token_backend.sql#L34) |
| `token_private.metrics(jsonb)` | H | A/D/E：T-04 度量含义及格式；暂缓 | [20261115152721_token_backend.sql:18](../../db/token/migrations/20261115152721_token_backend.sql#L18) |
| `token_private.money(numeric)` | H | A/D：T-04 数值表示及成本精度；暂缓 | [20261115152721_token_backend.sql:51](../../db/token/migrations/20261115152721_token_backend.sql#L51) |
| `token_private.object(jsonb,text[],text[])` | H | A/D：T-04 JSON 字段形态；暂缓 | [20261115152721_token_backend.sql:13](../../db/token/migrations/20261115152721_token_backend.sql#L13) |
| `token_private.rate(text,integer)` | H | C/E/F：T-03 原子限流及策略；暂缓 | [20261115152721_token_backend.sql:173](../../db/token/migrations/20261115152721_token_backend.sql#L173) |
| `token_private.require(boolean)` | H | A：T-04 断言/错误合同；暂缓 | [20261115152721_token_backend.sql:7](../../db/token/migrations/20261115152721_token_backend.sql#L7) |
| `token_private.snapshot(jsonb)` | H | A/D/F：T-04/05 快照/版本及内容合同；暂缓 | [20261115152721_token_backend.sql:264](../../db/token/migrations/20261115152721_token_backend.sql#L264) |
| `token_private.string_length(text)` | H | A/D：T-04 跨端字符串表示；暂缓 | [20261115152721_token_backend.sql:10](../../db/token/migrations/20261115152721_token_backend.sql#L10) |
| `token_private.sum_cost(jsonb,text)` | H | E/G：T-04 未知成本与聚合合同；暂缓 | [20261115152721_token_backend.sql:54](../../db/token/migrations/20261115152721_token_backend.sql#L54) |
| `token_private.sum_metrics(jsonb)` | H | E/G：T-04 覆盖/度量聚合合同；暂缓 | [20261115152721_token_backend.sql:69](../../db/token/migrations/20261115152721_token_backend.sql#L69) |
| `token_private.summary(jsonb)` | H | E/G：T-04 统计汇总及未知语义；暂缓 | [20261115152721_token_backend.sql:376](../../db/token/migrations/20261115152721_token_backend.sql#L376) |
| `token_private.utf16(text)` | H | A/D：T-04 跨端摘要协议；暂缓 | [20261115152721_token_backend.sql:108](../../db/token/migrations/20261115152721_token_backend.sql#L108) |

## 6. 目录与行为核对状态

- 已查当前安装链、历史覆盖/删除、表结构、显式索引/触发器、函数声明及固定业务入口；上述行号相对源码基线，不以 docs 未提交文件为 SQL 定义。
- **未做数据库重放/实际 catalog 对照。** 待隔离环境确认表/列类型与默认值、实际 CHECK 名称和验证状态、FK/UNIQUE、索引/谓词及有效性、函数签名与安全属性/实际 ACL、触发器、view、RLS/policy、角色继承/默认权限及历史残留。若与此清单不同，记录差异而非修改真实数据库使其符合推算。
- 回归证据候选（本轮仅识别源码，未执行）：`tests/database/ledger{,-accounts,-transfers}.sql`、`agent-oauth-grants.sql`、`adventure-mcp-scopes.mjs`、`adventure-write-actions.mjs`、`adventure-recurring.mjs`、`adventure-actions-audit.sql`、`adventure-growth.sql` 与对应 Worker/契约测试；Token 未来评审时核对隔离采集/管理及队列合同。不使用旧 `db/adventure/verify-permissions.sql` 作为当前五表权限验证，它针对已退役 adventure_states。
- 实施前更新相应子 Issue 的证据、具体规则和验证门禁；本次只供现状评审，不启动实现，不更改权限、运行代码、DDL 或历史数据。
