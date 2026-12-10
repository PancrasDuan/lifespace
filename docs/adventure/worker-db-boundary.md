# #256 / #259 Adventure 四层职责调整

> #256/#259 已随 PR #260 合入。本文保留具体实现合同及历史评审、升级与恢复证据；当时的候选状态和操作门禁不构成现在的生产授权。

基线：`86ea818e98c9b061762e01868963dce2d7bce763`；2026-12-02 用户授权本地开发、测试、准备迁移及功能分支提交。分级：**需确认**（业务权威位置、持久化/API 内部契约、原位迁移与权限）。依据 #256、#259 正文（无评论）、ADR 0002/0010/0011/0013/0014/0023/0024、父工作区治理 ADR 0026 与 #253 清单。此文不授权任何生产操作、推送、PR 或合并。

## #256 设计：仅普通文本长度与写入参数

使用 `src/shared/adventure-planning.ts` 的共享新写入 schema 为业务参数权威，REST 固定 action schema 与 MCP 既有 action schema 同源。预览走相同命令 schema，历史查回执仍用 stored envelope（保留原 hash 及旧格式）。不改变当前 200 Unicode 码点分类、4000 UTF-16 单元反思或空值/省略含义，UI 布局和当前交互不变，字段 maxLength/提示及成就系数选项复用共享规则/Worker 预览，不改变 16 动作、MCP scope 与公开响应。

- A-01：分类是纯展示文本，与目标资格、归属、排序、奖励无关。仅移除 SQL 200 上限，保留真实目标归属、非空规范文本约束、JSON 类型、原请求/响应容量，原样保留现有创建/编辑 trim 与省略/null 分支。反思只作为目标达成历史内容；只移除 SQL 4000 上限，保留 JSON 字符串类型和命令容量。Worker 拒绝非法当前产品输入；SQL 不再拥有这两个产品长度。既有历史约束无回填/改写。
- 经独立评审，title varchar(200)、description 4000、standards 最多 50 项/每项 4000 也属同类产品规则。迁移把 varchar(200) 改为 text、删除 description 产品长度约束、保留 standards 非空数组结构及 RPC 非空字符串元素检查；保留 title 非空、分类规范形态与 real 限制。历史读 schema 不再硬编码 standards 50（仍有既有 RPC 900KB/1MB 和 Worker HTTP 1MiB 限制），不将旧产品上限变成历史合法性。查询分页固定容量仍在 DB 与 Worker；32KiB 命令大小及序列化容量照旧。原长度以现有 UTF-16 / Unicode 码点口径在共享输入 schema 校验，Worker 产生既有 limits 公开字段。
- 系数 1–3：参与已结算历史校验、当前三个选项由共享成员集合生成预览奖励、成就事实及回执结构；固定时区：发生日/规划日与历史冻结定义。A-02 周期词表、正整数、日期可表示范围、锚点：都是现有事实协议或技术容量；现阶段不放宽。
- A-03：kind/status/event/end cause/entity type 是结构判别、外键与部分唯一索引、历史事实组合的一部分。全保留。

X-05：现行五表 RLS、service_role select/insert/update 与 invoker RPC 必须共同存在；源码中普通入口（REST/MCP）均由 Worker 按可信身份注入 owner，服务端固定 RPC，无业务表直连；管理角色是受控维护入口。先不改 ACL，原位迁移在 commit 前验证有效 ROLE 继承、受影响 CHECK、RLS、函数权限及受影响索引等目录契约，不假定生产目录。隔离测试才可确认重放。未确认实际运行角色和维护路径时不得放宽其他保护、切换 definer 或撤 service_role 表权限。

## #259 最终契约

迁移 `20261202020000_adventure_worker_decisions.sql` 将成长、目标、一次性任务和周期各开发子步合并为**一个原位事务**，无中间运行时版本或双写。原 16 个 HTTP 动作及 MCP 现有 13 个工具保持；新内部 RPC 不是外部工具。Worker 的三个领域模块 `goals.ts`、`tasks.ts`、`recurring.ts` 和 `growth.ts` 是新写资格、读 capability、预览及业务计算的共同权威。未改前端界面/交互；原公开输出 schema 在 Worker 投影后再次验证。

### 固定读取与提交

- 创建目标仅依赖共享输入规则；RPC 在账户事务内保留排序容量、事件、回执与 revision。
- 其他 15 动作读所属实体的固定事实 RPC：`adventure_goal_decision_basis`、`adventure_task_decision_basis`、`adventure_recurring_decision_basis`。参数为固定 ID/目的地/版本/计划日期和原回执身份，不接受通用查询或写计划。同一 helper 锁账户读取 version、可信北京时间当天和成长三项事实；未建账户返回固定空快照，不在读时创建账户。历史成功 requestId 优先按原规范化命令摘要返回原回执；预览 requestId 为 null、仍传规范化命令，共用 canonical JSONB 32 KiB 容量，且不生成回执、不写账户。
- Worker 依据事实选择是否可操作，计算成长、目标奖励和周期变化。RPC 返回所读事实的摘要作提交前提；原固定动作的 payload **仍是同一规范化用户命令**。新内部参数只有事实摘要 `p_fingerprint`、必要的成长回执 `p_growth`、目标达成奖励 `p_reward`、周期计数/期间 `p_counter`。均不是任意更新对象或命令语言。不会接受客户端派生字段；原 hash 与旧 pending envelope 不改变。
- 写 RPC 仍先在账户行锁内查成功请求（并发同编号重试也返回原结果），核对 expectedVersion、可信规划日、相同决策事实摘要，组织各动作固定写及原子事件/XP/周期计数/revision/回执。成长前后实际 facts 与 Worker 元数据相等才允许保存；周期计数关系与历史期间解释作底层一致性复验。失败整笔回滚，不自动刷新版本替用户重做决定。只读入口 capability 使用相同事实选择和政策，不再调用 SQL 资格 helper。
- 正常服务端写路径均由既有固定动作锁账户。维护通道不属于常规产品入口：现有 service_role 直接表权限保留，未来并行维护若不能按相同账户锁和版本协议工作，必须停止业务入口并排空在途事务；不宣称裸表写自动推进 revision，也不新增通用维护写入口。实际生产目录和所有角色仍需发布前核对。

### 动作与保留的事实

| 现行动作 | 决策事实 | 固定提交范围 |
| --- | --- | --- |
| createGoal | 标题/标准/分类与用户参数，无实体状态；sort_order 容量 | 新 real goal + 创建事件/回执 + revision |
| editGoal, reorderGoals | real、active、邻居排序及指定 target；预览和 goal capability 共用 | 原 goal 内容/固定重排 + 历史/回执 + revision |
| endGoal, achieveGoal | real、active、未完成 once 数、未结束 cycle 数；达成时发生归属下有效完成 ID/来源及 frozen reward | 单目标终态、达成事件、XP/revision、回执 |
| createTask, editTask | 目标归属 active/inbox；原任务 kind,status,deleted,plannedOn；可信日期与迁移资格 | 解析唯一 Inbox 或 real goal，单任务创建/编辑、改期历史、回执与 revision |
| completeTask, cancelTaskCompletion, deleteTask | once、当前及发生归属、有效 completion、实际业务日、原状态；撤销使用已冻结 XP | 一次行动／撤销／逻辑删除；事件、失效关系、XP、回执、revision |
| createRecurringTask, editRecurringTask | active 目标、原 anchor/type、开始日、当前完成次数、tracked period；当前日期 | 稳定 parent、期计数变化、事件/回执、revision |
| recordRecurringCompletion, cancelRecurringCompletion | parent 与当前/发生时目标、有效完成、同日资格、当前期编号/边界/次数、历史 snapshot、奖励 | child 不可变，完成或撤销事件、期计数、XP、回执、revision |
| endRecurringTask, deleteRecurringTask | 相关目标状态、当前日期及 start、完成/计数事实 | parent 终态/逻辑删除、事件、revision/回执 |

### A-01..08 / X-03/05/10 结果分级

| 清单 | 已实现与边界 |
| --- | --- |
| A-01 | 普通文本长度/标准数量已从 DDL/RPC 迁入共享新写规则，Worker 产生原 limits。系数当前选项同源；历史 1–3 系数、时区、日期表示能力仍是已有历史解释/存储协议，不提前放宽。 |
| A-02 | 周期资格与原锚点算法、开始日规则、期数/满足度与计数决定转 Worker；period_type 仍是历史事件判别和稳定期间协议，正安全整数和日期表示范围仍由 DB 保护。 |
| A-03 | 保留 kind/status/event 词表及物理组合；目标/任务/父任务状态型行为由 Worker 判断。历史终态、owner FK、唯一事件及 Inbox 不删。 |
| A-04 | SQL `adventure_growth_facts` 仅聚合 totalXp/actions/achievedGoals；Worker 用 BigInt 精确计算等级阈值、进度、七项成就、成长变化/文案与目标冻结奖励（count×coefficient 或零行动保底）。奖励来源仍由 RPC 选取真实有效历史记录，旧回执不重算。固定行动 +1 由 Worker 选择，RPC 消费 xpDelta；once 仍验证 fixed_task count=1/coef=1/amount=1 稳定记录协议，recurring 仅校验正安全整数并由原历史触发器验证不可变 +1 结构。撤销两类行动均使用原冻结金额。不声称 fixed_task 历史协议已迁出。七项成就是现行成员集合而非历史回执数量上限，历史 shape 和金额/UUID 等保护不变、新写 growth metadata 仍受 32 KiB 与响应 1MiB 容量约束。 |
| A-05 | 目标/一次性/周期 15 个状态型动作全部使用以上固定事实与提交前提；createGoal 无状态资格。SQL 形态校验改为私有 check 输入，退役原业务 capability/check 及旧签名，保留固定原子组织，排序移位、Inbox 分配等稳定事实操作仍是持久化组织。 |
| A-06 | Worker 用原 anchor（周/月/季/年）推导当前期间和满足度，消费 RPC 按冻结历史事实聚合的完成次数，提交新计数决定。SQL `adventure_recurring_boundary/period/state/integrity` 保留历史确定性期间解码、查询事实分组、计数一致性、不可变子任务与事件快照；RPC 对同期间、计数及实际提交后的事实复验，不作为第二套新写资格。此次不改变历史期间算法、固定奖励含义或可用周期类型。 |
| A-07 | Workspace/任务列表/目标详情/迁移候选/周期父子详情/日期列表的 capability 由共享 Worker 政策生成；CRUD 读取招式不扩展。固定分页和日期集合查询、归属及进度事实聚合保留在 RPC，Worker 计算可操作性和预览。 |
| A-08 | 原事务账户锁/revision/事件、有效完成、请求摘要幂等、目标达成、历史与新回执原子性保留；老回执优先，跨日、旧版本、未知结果保持原契约。 |
| X-03 | UI 原样展现 Worker 返回的资格、成长与预览；文本上限提示和表单复用共享常量，达成界面从 Worker rewards 取得选项，当前描述与顺序不变。MCP 既有工具、scope 与确认/重试契约保持，说明改为服务端计算／原子保存。 |
| X-05 | 区分 invoker/表权限与 Worker 权威。真实隔离目录证明五表、RLS、ACL/owner FK 与私有 schema 依赖；不收权、不改变 definer，不声称已核对生产角色/维护入口。 |
| X-10 | pending 历史结构/trim/空标准筛选/默认值与规范化摘要独立于当下文本产品上限；旧超限封套只可原摘要 lookup，当前执行和预览均严格当前 action schema。不改 client version/header 或 IndexedDB，不加入兼容执行层。 |

## 验证及回退门禁

- P2 原位 ALTER CHECK + CREATE OR REPLACE 同一签名，同一事务末尾断言，复用现有安装顺序；旧 SQL migration 不修改。隔离升级前后五表 JSON 事实和 ACL/结构核对，正常标签、清空/省略、历史标签冻结、同编号回执、Worker REST/MCP 非法长度拒绝，测试专用正常长标签模拟更宽 Worker 规则可落库（不改产品配置、不加入替代运行模式）。
- P3 每个完成的子步骤需真实隔离 PG17 及 HTTP/MCP 测试、读/写/预览一致、旧回执、日期/并发/原子性。现有旧库回归在原 baseline 继续运行，fresh install 指向当前同一串迁移。
- 发布另获授权；原位迁移前停写并核对全部旧入口、在途请求、维护通道，保存 schema/数据/ACL/约束/索引/迁移历史并验证可恢复。迁移失败事务回滚保持停流；P2 title varchar→text 实测已执行旧复合字段访问的 PostgreSQL 会话可保留旧 PL/pgSQL 字段类型计划（42804），因此必须确认所有业务 DB backend 会话已断开／重新建立（含 PostgREST 池及维护通道，而非只 reload schema）；无法确认时保持停流，不得发布。成功后部署匹配 Worker，验证数据/权限/回执/读写，再经授权恢复。回退不得恢复旧业务数据覆盖新事件或失效授权；若已写入扩大参数/新政策事实，保持停流，保全事实后前向修复或单独批准恢复旧契约。绝不尝试生产连接。

## 独立评审及验证状态

协调者于 2026-12-02 独立审阅初始方案通过方向，要求继续区分 title/description/standards 实际容量、逐动作迁出资格及能力，并要求原历史解释、角色/结构保护未经等价证明不得删除；提供隔离 PG17.11、PostgREST 13.0.7（项目固定 SHA）和 pg_dump/pg_restore 17.11。最终候选由协调者基于固定提交再做规范与需求双轴评审；本工作者不把自查称为第二位独立评审。

### 本地实际证据

- #256 提交 `064e3f9`：真实隔离 PostgREST HTTP 28/28；文本政策 SQL 专项（五表数据、FK/PK/UNIQUE、索引和 ACL、原回执、注入失败回滚、重复迁移拒绝、测试专用更宽文本落库）通过；Worker 仍拒绝现行产品超限。
- #259 开发分步：真实 HTTP 成长阶段 89/89、目标阶段 40/40、一次性任务 41/41，最终将各子步收敛为一个未发布的新 migration，不留下过渡函数签名。
- 最终综合 `tests/support/run-recurring-database.mjs` 实际 PG17.11 / PostgREST 13.0.7：106/106 HTTP（含真实 OAuth grant + MCP / REST、当期资格、能力、历史回执与错误契约），0 skip；原周期 DB 专项 12/12（含并发配额、锁等待真实日期切换、XP/版本/日期溢出、失败原子回滚与历史计数对账），旧 first-account 一致性探针 600/600；新 #256/#259 迁移事务失败回滚、存量五表和旧两类回执逐项对账、跨日提交前提已验证。默认 fresh install 与 upgrade 结构等价。
- 真实 `pg_dump -Fc` + `pg_restore --exit-on-error --single-transaction`：旧基线和最终候选均验证合成数据、函数、ACL/RLS、约束/索引、trigger、回执、XP/revision 和合成迁移记录；同隔离 cluster 角色复用，未单独恢复全局角色，非托管平台真实备份。
- Vitest 本地 API/领域 160/160（含 MCP scope 回归、历史封套、16 固定动作的读事实/单次写入契约、极值等级、原锚点日期与目标奖励公式），类型检查通过。未改其他模块或 Agent scope 测试。 两个边界修正后受影响 API/领域 66/66、独立规划/算法 16/16。
- 完整 `npm run test:database` 当前 goal-model 89/89（附 HTTP 数据对账审计）、legacy-model 6/6、goals-only 5/5、旧五表 SQL 8 脚本和对账单测 5/5 均执行通过；末尾旧 `run-goal-migration-baseline.mjs:704` 的既有 fresh-vs-upgrade functions 目录断言失败。使用 `git archive 86ea818e98c9b061762e01868963dce2d7bce763` 在独立临时目录、相同 PG17.11 运行同一历史脚本，复现完全相同断言（差异项 functions）；未改其实现或旧迁移，不以跳过断言修复，不声称完整数据库命令全绿。协调者仍需处理这一现存合并门禁。
- 最终运行时代码固定 SHA `7dd436e458fb95caec1d9de4c300157d532e308e`，typecheck 和 161/161 Vitest（13 文件）重跑通过。为确保不读工作区私有 `.dev.vars`，使用该 SHA 的 Git archive 在独立临时目录、无私有配置、仅链接已装依赖，运行 `run-recurring-database.mjs --browser`，PG17.11/PostgREST 13.0.7/系统 Chromium：106/106 真实 HTTP + 15/15 真实浏览器，0 skipped/失败/flaky；SQL、当前/旧恢复和 fresh/upgrade 对账同次通过。浏览器报告 `/tmp/lifespace-adventure-candidate-6hdybM/.cache/recurring-browser-report.json`，HTTP 报告同目录 `recurring-http-report.json`（均只含合成测试）。未进行人工 UI 用户验收。最终集成 CI、生产目录及角色、平台迁移记录、传输渠道和真实数据恢复仍是门禁。

### 迁移/恢复执行边界

1. `20261202010000_adventure_text_policy.sql` （本轮修订后约 37 KB） → `20261202020000_adventure_worker_decisions.sql`（本轮修订后约 128 KB）各为单事务，提交前断言结构、权限、旧引用及原子关系。后者一次性替换旧签名，不做运行时兼容。原历史迁移未改；默认 install builder 同一事务重放全链。
2. P2 为原位文本字段/约束及读取字段调整；P3 删除旧内部函数签名，属于不兼容接口/对象替换而非业务数据破坏。两者都在同一次停流窗口顺序使用，P2 去除 SQL limits 后旧 Worker 已不可读，禁止 P2/P3 之间恢复流量。不删除或重写业务事实/旧回执。title varchar→text 需明确旧 PostgreSQL backend 会话全部重新建立，停流本身和 reload schema 不能证明缓存清理（隔离暖连接已观察到 42804）。
3. 上线必须另获授权；迁移前确认实际生产基线、可恢复备份及恢复演练，核对主域/预览/直连 RPC/维护/重试入口排空、库 backend 重连。**先验证能够一次性传输约 128 KB 的完整 P3 SQL 并同时记录单条迁移主记录**，不可因传输上限拆开签名替换与断言；任何门禁不满足保持停流不迁移。
4. 成功迁移后旧 Worker 与新内部 RPC 不兼容，待部署匹配 Worker、校验实际迁移记录、结构/ACL/回执/业务探针并获批准才恢复。COMMIT 前失败整笔回滚；已提交未产生新事实时，验证恢复上一版本契约／备份后回退；已产生新事实，优先保全原回执与当前数据并前向修复，禁止直接恢复旧备份覆盖新增历史。未执行生产迁移/停流/发布；未演练新写入之后逆向改回旧 schema，不以历史 P1 回退替代 #259 新事实后的回退门禁。


## 4eebc97 后独立双轴评审修正

规范轴 S-01..04 和需求轴（最终周期验证 P1 门禁）已由协调者转达：确认方向及全部 16 动作，无新增实际权限；初候选未通过评审，不得据此上线。本轮针对以下项本地修订，仍需协调者验收固定 SHA。

- S-01：两份尚未发布迁移各自 COMMIT 前继承 recurring 迁移全部 role 属性、PUBLIC／继承的有效 ACL、列授权、MAINTAIN、GRANT OPTION、public schema CREATE 防御性断言；另核对 private schema/type 权限及受信 owner（不硬编码维护角色名）、五表 owner UUID NOT NULL、PK/UNIQUE/FK 精确目录定义、FK 启用的内部约束触发器、关键唯一索引的键及谓词、历史 trigger 的绑定/时机/事件/启用状态及历史函数定义指纹。PG17 固定基线目录渲染不一致即整笔拒绝、调查漂移；不自动修补生产 ACL，不在本地断言之外推断生产角色。角色和物理历史结构未改变。
- S-02：冻结历史 envelope 的形态/规范化独立于现行文本上限；历史退役与超现行规则的原封套只读恢复，重试执行仍须通过当前规则，无旧执行分支。P2 合成宽文本真实回执通过最终 P3 后原摘要查找，当前新写拒绝；旧回执不重算。
- S-03：保留原 600 次首账户读和 12 个周期专项；额外在完全应用 P2/P3 的**独立 fresh DB** 以实际 Worker 领域决策函数生成固定提交字段，验证最终 17 个读取/决策 RPC 680 次首账户并发及不同 owner 数据隔离、双事务最后配额/并发同编号、真实锁等待跨业务日（读与写）、跨期历史与同编号回执、计数最大值/调整/撤销、日期和 XP/revision 容量、事件插入与最终回执更新双故障点原子回滚（后者确认 XP/revision 和计数均已在事务内改变）后原编号成功重试、成长/计数对账。最终 Worker HTTP 再覆盖并发配额、超限历史查回执和规范化命令容量；旧 SQL 不冒充新证据。两迁移另以非唯一支持索引定义漂移验证提交前失败并回滚。
- S-04：ADR 0002、write-actions 的职责和最终签名明确更新，历史决定与发布记录保留，其他历史说明指向现行候选；当前 preview/commit 严格同源 action schema 与 canonical JSONB 字节容量，preview 只读。收敛 growth_facts 为单 owner 实际事实、删除无用 growthCommit version、对 migrationOptions 输出使用已有 project。UI 原布局不变，当前 reward options、普通文本限制和成就目录单源；成长 receipt_safe 不再把七项产品数量当作历史技术容量，保留其余结构验证和原有历史解释，+1 稳定事实协议的剩余保护如 A-04 所述。

### 评审修正后的固定 SHA 复验（2026-12-02）

- 工作区 `/home/lighthouse/orca/workspaces/lifespace/256-259-adventure-boundary`，分支 `PancrasDuan/256-259-adventure-boundary`；本轮修正基线 `4eebc972d26b04381e96f253e98558d30a086e2c`。运行时代码固定 `f5695566c0d33e5789befb5b8ab0060ff8d280a2`，增补最后回执更新失败原子性专项的固定提交 `23c2208aeb76d585762abaac6040641cd4e27559`；后者仅改变 Adventure 测试和两份说明文档，运行时代码和两份迁移逐字不变。
- 用 `git archive f569556` 创建无私有配置的独立候选目录，类型检查通过；13 文件 145/145 Adventure API/领域与 validation-limits 单元测试通过。真实 PG17.11、PostgREST 13.0.7、系统 Chromium 执行 `run-recurring-database.mjs --browser`：原 15 个旧 RPC/600 次首账户读及旧 12 个周期 SQL 专项通过；**最终 P2/P3 后** 17 个读取/决策 RPC/680 次首账户读和 4 个固定事务 SQL 专项通过，0 skip；HTTP/REST/MCP 109/109、浏览器桌面/手机 15/15，0 skip、0 flaky、0 失败。首次账户 workspace 在两个一致读间遇到首提交可按既有显式 VERSION_CONFLICT 拒绝，不算混合快照。两迁移命名相同但定义不同的非唯一索引漂移拒绝、注入失败 rollback、真实 fresh/upgrade schema、旧/宽文本合成回执 (P2 真实写、P3 后按原摘要查读)、当前超限拒绝、历史成长解码对合成第八项的结构验证、现行七项成就保持，均通过。
- 在同一固定运行时代码 archive，`run-planning-database.mjs --goal-model` 90/90、`--legacy-model` 6/6、`--goals-only` 5/5，SQL 检查及真实 HTTP 通过，无 skip；这些与 109 HTTP 有覆盖重叠，不累加宣称唯一测试总数。本轮未改、未重跑整项目历史 baseline runner/CI；前次已定位的 #187 旧迁移漏装问题协调者已在父工作区修正，需由其整合复验。
- 再以 `git archive 23c2208` 的独立候选完整执行 `run-recurring-database.mjs`：最终 4/4、680/680 读取专项、旧 600/600 和 12/12、HTTP 109/109 均通过。新增末次回执 update 故障点首先查证当前同事务内 XP、revision 和有效周期计数已更新，再主动抛异常，全五表快照与写前严格一致，原请求编号再次成功、重放不重复。实际备份恢复和 fresh/upgrade 对账也全部重复通过。浏览器与目标/历史模式证据使用相同运行时代码 SHA `f569556`，未重复把文档/测试专用改动当作运行时代码变更。
- 证据目录（仅本机合成数据）：`/tmp/lifespace-adventure-review-f569556-adWc8i/.cache/` 包含 `recurring-final-boundary-report.json`、`recurring-http-report.json`、`recurring-browser-report.json` 与 `recurring-restore-report.json`；`/tmp/lifespace-adventure-review-23c2208-giqCT0/.cache/` 包含最终专项、HTTP 和恢复报告。实际执行日志 `/tmp/adventure-review-final-db-browser.log`、`/tmp/adventure-review-late-db.log`、`/tmp/adventure-review-final-{goal-model,legacy-model,goals-only}.log`。仅随机 127.0.0.1 隔离 PG17，并以真实 pg_dump/pg_restore 恢复合成数据和对象（同 cluster 角色复用）；未读生产配置、无生产连接。
- 迁移传输门禁精确值（以候选 Git 文件原字节核对，后续整合须重算）：P2 `20261202010000_adventure_text_policy.sql` 37,156 bytes、SHA-256 `a37bb91491beff09d01b43b417b58013f607ef63baaf08bbc94acf24008e846a`；P3 `20261202020000_adventure_worker_decisions.sql` 128,355 bytes、SHA-256 `b97573a81e85ffd7a0a9f0a81c420969f3892bf2a8543add868158a9c257b8c2`。P3 接近 128 KiB，需确认实际发布通道完整传输、单笔事务与单条迁移记录，绝不拆段。按顺序停流切换与 backend 重连、旧数据不被覆盖、旧回执原样保留，原回退门禁继续适用。
- 固定修正 diff 仅 Adventure 代码、两份未发布迁移、专项测试、Adventure runner 区段及正式 ADR/文档；旧历史迁移、Agent/OAuth、Ledger、Token、CI、父工作区均未动。全量 Gitleaks secret scan 与提交钩子成功，固定 SHA diff whitespace check 通过。协调者转达的双轴意见已逐项修正，但尚待对固定 SHA 的独立复核及整合 CI，不能将本地自查冒充独立验收。未进行人工 UI 用户验收，未获得生产发布授权，未执行生产目录核查、生产停流、迁移、部署、恢复或推送/PR/合并。

### Standards 第二轮补齐（基线 8ae0974，未发布）

仅补齐两份候选原位事务的目录保护及相应隔离测试：明确要求 `public` 与 `adventure_private` 两 schema 存在，实际 owner 不属于 anon/authenticated/service_role 的直接或成员角色（使用目录 OID 与现有 MEMBER 判定，不指定生产维护角色名，不改 schema 所有权或授权）；此前 P1 的 19 个索引断言补齐 #253 明细中的其余 10 个普通查询索引，与固定 PG17 P1 目录的表、键、顺序、谓词定义一致，共 29 个既有索引，仍要求 valid/ready/live。保留原角色属性、FK、触发器、函数及回执保护，不新建索引或框架。隔离测试对每份迁移增加两 schema owner 漂移、普通索引同名不同定义的拒绝与回滚对账，不执行变更后的角色操作；正式文档仅校正 achieveGoal 附加参数顺序。此次不调整产品、Worker、UI、历史 SQL 或数据；交付仍属需独立复核的原位迁移，不授权生产。

- 固定本轮候选 `7817e3aa78bcf4b2fc5433325691d0d0efe25165`（基线 `8ae097421e29237549b4608efa6e96f3aada0bc2`）；从该 SHA 的无私有配置 archive 在真实隔离 PG17.11/PostgREST 13.0.7 运行 `run-recurring-database.mjs` 和 `run-planning-database.mjs --goal-model`。两份迁移各自拒绝两 schema owner 漂移及原递归索引／新增普通索引定义漂移，事务回滚后 schema owner、ACL、索引、历史、五表事实与原快照一致；正常 fresh/upgrade、原回执、旧 600 次首读/12 周期 SQL、最终 680 次首读及 4/4 事务专项、109/109 HTTP、goal-model 90/90 HTTP、备份恢复对账均通过，0 skip。typecheck、全量 secret scan、提交钩子与固定 diff check 通过。证据 `/tmp/adventure-review2-db.log`、`/tmp/adventure-review2-goal.log` 和 `/tmp/lifespace-adventure-review2-7817e3a-Zu2T2G/.cache/` 中最终事务、HTTP、恢复报告；无运行时代码改动，本轮未重复浏览器或全项目 CI，仍待协调者独立复核整合候选。
- **本轮新迁移原字节值**（取代上节旧候选值，整合后须再核对）：P2 `20261202010000_adventure_text_policy.sql` 39,297 bytes，SHA-256 `89a23902fccd193c315c845664adfa456a842901538e7e631c1cb40d1c4d30f4`；P3 `20261202020000_adventure_worker_decisions.sql` 130,496 bytes，SHA-256 `54628168770373ce96cbf03139fbbe851e339d164d658d3524c80d688c425da0`，距离 128 KiB 原字节仅 576 bytes；传输封装开销不可由文件长度推断，需实际确认可一次完整传输、单事务执行、单条迁移记录，禁止分段。P2→P3 停流及 DB backend 重连、备份/回退门禁不变；未访问生产、不改现行授权、不执行发布。
