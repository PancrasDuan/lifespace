# #244 P1：Adventure 单动作写入契约

> #244 单动作写入及 #256/#259 固定提交职责分别由 PR #245、#260 合入；当前以本文 #259 签名、[四层职责](worker-db-boundary.md) 及实际共享 schema 为准。历史发布方案及当时授权状态见文末，不能作为新迁移指令。

历史实施状态：2026-11-30 用户确认方案并授权本地实施与验证；禁止过度设计，能通过停机解决的问题用停机解决。交付分级为**需确认的变更**，合并和生产操作另行授权。

## 接口及适用范围

P1 历史范围只处理原 commands 写入口；当时工作区读取、成长、其他遗留读取及 preview 契约不变。#256/#259 候选在保留这些公开行为和界面布局的同时，调整内部读取与决策职责、文本参数和固定提交契约。目标原型 C 与周期 approved-v1（固定提交 d2a0fa4ccb0b52edc44595fd2fc2dff27364df97）的适用范围和外围保持。

曾比较仅拆 HTTP、增加转发旧函数的 RPC、全链路按动作拆分三个方案。前两者不能真正治理底层职责，采用第三种。每个动作按 POST /api/adventure 下固定路径、独立输入、客户端调用与 RPC 对应；共享校验和事务辅助函数，不用独立接口提交奖励、计数或回执。

| 动作 | HTTP 后缀 | RPC | 业务字段（? 可缺省） |
| --- | --- | --- | --- |
| createGoal | /goals/create | adventure_create_goal | title, standards, categoryLabel? |
| editGoal | /goals/edit | adventure_edit_goal | id, title, standards, categoryLabel? |
| reorderGoals | /goals/reorder | adventure_reorder_goals | id, direction, targetId? |
| achieveGoal | /goals/achieve | adventure_achieve_goal | id, coefficient?, reflection? |
| endGoal | /goals/end | adventure_end_goal | id |
| createTask | /tasks/create | adventure_create_task | title, description, plannedOn, destination |
| editTask | /tasks/edit | adventure_edit_task | id, title, description, plannedOn, destination |
| completeTask | /tasks/complete | adventure_complete_task | id |
| cancelTaskCompletion | /tasks/cancel-completion | adventure_cancel_task_completion | completionId |
| deleteTask | /tasks/delete | adventure_delete_task | id |
| createRecurringTask | /recurring/create | adventure_create_recurring_task | title, description, periodType, startOn, requiredCount, destination, today |
| editRecurringTask | /recurring/edit | adventure_edit_recurring_task | id, title, description, requiredCount, today, startOn?, destination? |
| recordRecurringCompletion | /recurring/record-completion | adventure_record_recurring_completion | id（父）, today |
| cancelRecurringCompletion | /recurring/cancel-completion | adventure_cancel_recurring_completion | completionId, today |
| endRecurringTask | /recurring/end | adventure_end_recurring_task | id, today |
| deleteRecurringTask | /recurring/delete | adventure_delete_recurring_task | id, today |

所有写入的 Header 为 `X-Adventure-Client-Version: adventure-actions-1`，JSON 平铺 requestId、expectedVersion 和动作字段；拒绝 type、旧 command 包装、owner 及无关参数。P1 的四参数固定签名在 #259 候选中仅 createGoal 保留；其余动作使用以下固定附加参数。在内部固定重建旧 type 的规范化 JSONB 命令，p_payload 不接受 type。Worker 仍从认证身份确定 owner； Zod Schema 与历史命令规范化保持一致（包括缺省、null 和 UUID 文本）；当前 editTask 要求所有字段，缺字段的历史形状仅供回执查询。响应仍为原 {version,result} 及原错误语义。详见 src/shared/adventure-actions.ts、src/shared/adventure-planning.ts 和迁移 SQL。

### #259 固定内部 RPC 签名

各固定写函数均有基础参数 `p_owner uuid, p_request_id text, p_expected_version bigint, p_payload jsonb`，以下按实际顺序增加参数（PostgREST 使用命名参数）。附加字段仅由 Worker 从可信事实生成，公开请求不得携带。

| 上表动作 | 基础参数后的固定字段 |
| --- | --- |
| createGoal | 无 |
| editGoal、reorderGoals、endGoal | `p_fingerprint text` |
| achieveGoal | `p_growth jsonb, p_fingerprint text, p_reward jsonb` |
| createTask、editTask、completeTask、cancelTaskCompletion、deleteTask | `p_growth jsonb, p_fingerprint text` |
| createRecurringTask、editRecurringTask、endRecurringTask、deleteRecurringTask | `p_fingerprint text, p_counter jsonb` |
| recordRecurringCompletion、cancelRecurringCompletion | `p_growth jsonb, p_fingerprint text, p_counter jsonb` |

状态型动作在写之前调用以下同账户一致事实 RPC；请求编号可为 null（只读预览），规范化 `p_command jsonb` 始终提供并使用同一 canonical JSONB UTF-8 32 KiB 容量。旧成功回执如存在直接返回，不重新计算；否则返回 version/today/growth/facts/fingerprint。一次状态型动作调用一族固定读取和至多一个固定写，不引入通用写计划。

- `adventure_goal_decision_basis(p_owner uuid,p_goal uuid,p_target uuid,p_include_reward boolean,p_expected_version bigint,p_request_id text,p_command jsonb)`
- `adventure_task_decision_basis(p_owner uuid,p_task uuid,p_completion uuid,p_destination text,p_expected_version bigint,p_request_id text,p_command jsonb)`
- `adventure_recurring_decision_basis(p_owner uuid,p_parent uuid,p_completion uuid,p_destination text,p_today date,p_expected_version bigint,p_request_id text,p_command jsonb)`

createGoal 无需状态资格读取；其预览使用 `adventure_planning_preview(uuid,bigint,jsonb)`，同样只读。Worker 用当前共享 schema 验证实际写/预览，并计算资格、奖励、成长、周期决定、能力。原有 HTTP/MCP 封套传输上限独立于 RPC 规范化字节容量。


## 事务与恢复

一次动作最多调用一个固定写 RPC。数据库账户锁、3 秒锁超时、原命令摘要和历史成功回执（先于版本、日期、资格判断）、锁后权威日期、事实/版本提交前提、事件和 XP/计数/revision/回执同事务保留。所有动作的实际实体写相互独立，adventure_private 中复用事务初始化、归属解析、事件/计数收尾；私有 schema 不作为 PostgREST 暴露 schema，不改表授权。旧 SQL 业务 preview/能力规则被同源 Worker 决策取代；保留历史结构/事实保护、固定读取与事务检查，不将行为规则移至前端。

`/commands` 在认证/解析之前固定返回 503 CLIENT_UPDATE_REQUIRED，任何写版本均不执行。函数迁移删除旧总入口及三个转发函数和旧周期 apply。不存在双写或并行可执行的兼容写入口。旧兼容探针精确四字段及回执模型头、lookup nonce 与 no-store 保持原样；只读查询失败绝不补交。旧读取 recurring.clientVersion 值仍表示原周期能力标记，不是新写门禁。

pending IndexedDB、owner 锁、规范化原封套保留。新前端显式重试合法旧形状时将其映射到独立新接口，未更换编号、version、today 或命令内容；历史退役形状、超过当前产品上限的旧合法规范化封套只查回执；lookup 不使用现行产品上限，实际新执行严格当前 schema。响应未知保留 pending，成功后查询失败只重读。旧标签仍可能停在未知状态，不能强制刷新尚未保全原封套的旧页面。独立方案评审要求的同摘要重放顺序、锁超时、双向回退验收均纳入本次验证。

## 历史发布方案（当时未授权生产操作）

历史 P1 迁移 `20261130090000_adventure_write_actions.sql` 新增动作函数、私有辅助函数与精确授权，删除被替代旧函数；业务五表、行和历史事实不变化。删除既有函数属于破坏性函数契约变更，不是纯新增。新旧 Worker 与数据库不兼容，因此拟一次短维护窗口协调切换，无长期兼容桥、双写或自动回滚编排。#256/#259 候选按 `20261202010000_adventure_text_policy.sql` → `20261202020000_adventure_worker_decisions.sql` 原位迁移，各自单事务并在 COMMIT 前核对目录、ACL 和历史结构；严禁在两迁移间恢复流量。P2 varchar→text 需旧 DB backend 全部重连，P3 删除被替代内部签名。不允许生产操作，完整门禁以 [四层边界](worker-db-boundary.md#迁移恢复执行边界) 为准。

| 阶段 | 前置及进入门禁 |
| --- | --- |
| 固定候选 | 确认需求、独立评审、CI、验收与具体发布授权；核对生产对象、函数依赖与 PostgREST 暴露 schema；确定维护窗口 |
| 备份及通道 | 可恢复备份覆盖受影响 schema、业务行、函数、ACL/RLS、索引约束、迁移历史；确认恢复演练；核对文件大小和 SHA、平台迁移历史通道，拒绝截断拆段 |
| 停流 | 冻结其他 main 合并，确认域名、旧 Worker、预览/直连 RPC、在途请求及管理入口均已停止写入；保全待确认封套，未知结果人工核对 |
| 函数迁移 | 单事务执行含后置断言的新函数、授权、旧入口删除；验证对象签名、权限、迁移记录、业务数据及回执未改变 |
| 代码部署 | 使用受评审候选合并 main，核对 Cloudflare 部署 SHA、只读入口、新动作、旧写拒绝和旧回执；不在不一致状态恢复流量 |
| 恢复与核验 | 授权和上述证据满足后恢复流量；验证页面、接口、权限及受控合成写，观察错误与重复请求 |

失败则保持停流，未提交事务直接回滚。历史 P1 函数级回退可保留新事实；#256/#259 候选结构和函数均有变化，若已产生新事实，保持停流、保全全部当下事实与回执，优先前向修复或经单独确认恢复契约；不得以旧数据备份覆盖新事实。旧页面/新版页面在版本不配套时保全 pending，经人工核对后切换配套客户端并使用原封套；不能自动改版本重试。若回退不满足兼容条件，保持停机并前向修复。实际生产通道、备份、窗口、在途排空、授权均在发布前单独确认。

## 验收

隔离新库与非空升级、函数权限和位于私有 schema 的辅助逻辑、全部 16 路由及参数、历史合法/退役回执、旧写退役、失败回滚与双向函数回退、不改变业务行和事件、版本/日期/账户锁/并发/XP/计数，以及桌面和手机浏览器回归。保留旧 SQL 历史测试，当前 HTTP 用当前协调 schema；不得降低既有业务断言。适用的自动检查、双轴评审、CI 和用户/生产验收分别记录。
