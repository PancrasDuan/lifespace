# Ledger 四层治理 #255 / #258（本地实施；集成与发布待验收）

> #255/#258 已随 PR #260 合入。下文保留固定 RPC 合同与历史验证记录；候选状态为当时记录。

基线 `86ea818e98c9b061762e01868963dce2d7bce763`；Issue #255、#258 正文及零评论已读取。2026-12-02 用户授权本地实现、测试、准备迁移和功能分支提交，**需确认**（原位迁移、持久化协议、业务决策及权限边界）；不授权生产访问、迁移、合并或发布。依据父工作区 ADR 0026、治理文档、两份 #253 清单，既有 Ledger ADR 0003–0008 及当前安装链。不新增分类、不改变当前产品金额、时间、长度、历史事实或外部 API。

## 具体方案

- L-01：`ledgerCategories` 为普通新建分类及方向的唯一词表，MCP 已从该词表生成分类枚举。将读取使用的 categoryCode 与新建 schema 区分；读取/历史回执允许有界非空分类标识，保留 transfer_in/out 专用判别（不得作为普通/退款分类）；退款按父支出事实原样继承 account_id/category_code。未知历史分类以现有代码回退显示，不作为新建许可。
- L-02/L-03：产品上限沿用 99,999,999,999 分、账户名 50、备注 500 Unicode codepoint、当前时间不得超过 Worker 当前时钟。DB 技术约束为整数分及符号、JS safe integer（响应 JSON 实际表示容量），四位公元年 UTC 有限秒精度，文本 UTF-8 有界、名称非空且规范化、owner/name 唯一。名称技术限制 2048 UTF-8 字节（B-tree 组合索引空间）；备注 16 KiB（入口请求上限），分类标识 256 UTF-8 字节（协议标识不是任意说明文本）。保留账户名/备注 trim 的事实形态，不把产品上限再次写成 SQL。#255 状态相关余额产品限制仍待 #258 迁移，禁止提前取消。
- L-04/L-05/L-06：同 owner 写目前统一 owner row FOR UPDATE；列表/详情 FOR SHARE；所有实际业务变化推进 revision，no-op PATCH 仅追加回执。以此作可信快照与 CAS（不增表/字段）。逐固定动作新增必需的内部 `p_version bigint` 参数（null 显式表示事实读取，非 null 表示提交；无默认值、旧签名撤销，不是运行时兼容）。同一动作共享规范化输入解析、历史回执匹配；准备阶段返回已存在且匹配回执（包括已删除、no-op、修正 hash）或动作相关事实和版本。准备不写任何业务事实、不回写 revision；不存在所有者时不读后续事实并返回 version=0/空事实，提交首次开户再锁/检查版本。提交锁下重新核验幂等优先于版本，版本必须等于当前值；不匹配返回内部冲突，由 Worker 有界重新读取并重做同一动作决策（不换 requestId）；未知提交结果按既有 SAVE_UNKNOWN/DELETE_UNKNOWN，不自动换请求。
  - 开户/更新：准备提供同 owner 名称冲突事实、指定账户当前余额；Worker 决定名称/余额政策、是否需要更改；RPC 保留预期余额检查、唯一性、请求摘要、no-op 回执及必要修正记录。账户更新不覆盖未提交字段；原余额 expectedBalanceCents 是既有事实前提，使用安全整数技术容量，目标余额使用当前产品限额。
  - 普通收支：读取账户事实，Worker 决定资格和余额上限；提交检查 owner/version/幂等后固定流水和金额增量原子写。
  - 退款：读取父流水事实及有效退款金额聚合、账户余额；Worker 校验父类型、时间、剩余额度、结果余额；RPC 保留父同 owner、存在性/一致性及从原事实继承分类/账户，固定创建退款及原子余额增量。
  - 转账：读取两账户余额；Worker 决定账户资格及两侧结果余额；RPC 固定成对流水、原子余额增减、版本及幂等。保留 DB 延迟配对。
  - 删除/预览：现有影响集合来源于关联事实（父/子/配对），RPC 保留确定性集合、scope 摘要、聚合净额；准备返回目标、已删除回执或当前 scope、按账户撤销净额与余额。Worker 校验预览确认及结果余额政策；提交校验 scope 及 version 后原子软删和净增量。预览不因当前余额超限隐藏已有确认信息。
- L-07：保留同 owner FK、请求唯一、不可变触发器、软删历史、转账延迟约束、版本、原子增量；这些不是可变产品政策。尤其不改写原分类、流水、修正、回执、请求摘要算法。对未知状态/事实解析失败默认拒绝，RPC 只接受固定参数，由可信服务端身份注入 owner。RPC 入口仅 service_role，helper 仅内部，表无 API 角色直接授权，RLS 保留。
- X-01/02：REST 与 MCP 共用 Worker 入口，历史读 schema 独立于新建词表；检查 MCP schema/fixture 及外部消费者，由协调者处理不在本工作区的通用 MCP 变更。

## 取舍和失败边界

保留现状可避免新增 RPC 次数，但政策继续耦合；无条件先读后写存在状态竞争，禁止。选择按动作读-决策-同 owner version 提交；固定 prepare/commit 两阶段复用解析和回执，避免重复 hash 或通用任意写计划。RPC 的 CAS、锁和关系检查仅保证 Worker 决策依据未变化，不能代替业务校验，也不开放为普通客户端接口。所有正常写入须纳入同一 owner 锁/版本；维护通道必须停流并核对版本。无等价保护的规则保留并列为阻塞。

## 迁移与验证

计划新增顺序迁移 #255、#258；每份单事务，COMMIT 前对象、约束、索引、trigger、RLS、ACL 断言，fresh runner 先重放旧链及基线 SQL 再安装新迁移和新合同测试。原位不重写历史行，#258 旧 RPC 签名移除属于不兼容接口切换；必须停流，完整可恢复备份/恢复演练、依赖/迁移文件传输上限确认、新旧版本配套切换、核验后按另获授权恢复。已产生新事实后不得以旧备份覆盖；优先保持停机、前向修复。

测试：隔离合成数据真实 PostgreSQL 17 + PostgREST，基线/历史和新分类、请求号回执、余额和退款正确性、版本过期、并发同号及不同号、错误语义、成对/原子失败与删除 scope、ACL/约束，HTTP/MCP 回归。起初环境缺少二进制；协调者随后提供经过版本核验的临时 PG17.11 和仓库 CI 固定 PostgREST 13.0.7，已可在随机 loopback 端口运行。

独立方案评审：2026-12-02 协调者独立审阅本文，回执 `msg_628402498eb9`：合同方向通过（先 #255 再 #258，固定动作显式 prepare/commit、回执优先、owner 锁/CAS、精确整数、保留结构历史）；要求验证所有正常写入含 no-op bookkeeping、真实旧回执、技术字节边界与冲突/未知结果。已据此实施；不创建辅助 worker。固定提交的独立规范/需求双轴评审由协调者集成验收，不以本作者自检代替。

## 实施合同与责任归属

迁移顺序：

1. `db/ledger/migrations/20261202000100_ledger_parameter_boundary.sql`（#255）：替换普通类别、流水金额/时间/备注、账户名称约束及相关 RPC 参数校验，保留状态关联余额范围至下一步。普通分类代码规范化、非空、256 字节；transfer_in/out 只能用于配对事实。账户名与备注仍规范化；现有最大 50/500 Unicode scalar 仅可能需要 200/2000 UTF-8 字节，分别低于稳定 2048/16384 字节（账户 UNIQUE 组合键保留 8KiB B-tree 页面索引空间）。原 4 表无改行/重写历史。
2. `db/ledger/migrations/20261202000200_ledger_action_boundary.sql`（#258）：同事务在删除任何签名前核对六个原 SECURITY DEFINER 函数均由已批准的原 owner 持有且当前执行角色即该 owner，ACL 只含 owner 与不可转授权的 service_role；漂移立即停止，不自动更改 owner。移除 6 个旧写 RPC 签名，显式新增每动作必需的 `p_version bigint`（JSON null 为 prepare、整数为 commit），替换余额、修正金额技术容量及余额原子增量 helper；两阶段共享原解析/哈希/回执代码。首次 prepare 不初始化 owner row；仅正式开户 commit 可初始化。读用 owner share 锁、提交用 owner update 锁。现有 no-op append 回执不推进业务 revision，提交仍锁内先检查同请求已结算和冲突；no-op 因不改变名称/余额/流水事实，不使此前业务决策失效。其他实际变更同事务推进 owner revision。保留固定关联关系、存在性、预期原余额和 scope 摘要等提交前置约束；父支出判别也作为退款行的历史事实结构保留（不是当前可变资格策略的第二权威）；退款时间/累计额度及余额产品范围已迁至 Worker。

| RPC | Prepare facts（未结算时，均带 version） | Worker 决策 | Commit 保留 |
|---|---|---|---|
| ledger_account_create | nameTaken | 产品名/初始余额、同名 | UNIQUE、请求 hash、owner row、revision |
| ledger_account_update | balanceCents 或 null、nameTaken | 本人账户存在、预期余额、同名、产品名/余额 | owner/CAS、原余额校验、原字段修正语义、历史修正、no-op 请求 hash |
| ledger_create | balanceCents 或 null | 普通分类方向、产品金额/时间/备注、账户存在、余额增量范围 | 同 owner 账户关系、固定单笔流水、原子增量和请求号 |
| ledger_refund | parent 或 null、balanceCents 或 null、refundedCents | 父支出资格、退款时间与剩余额度、余额政策 | 关联事实判别、继承原分类/账户、append、原子增量、请求号 |
| ledger_transfer | fromBalanceCents / toBalanceCents（缺失 null） | 不同且本人账户、两侧结果余额、普通产品值 | 两行成对、两侧增量、延迟配对、请求号 |
| ledger_delete | scope、balances（账户当前金额+撤销净额） | 用户确认范围及结果余额 | 当前 scope 检查、成组软删除、净额原子增量、重复删除回执 |
| ledger_delete_preview | 现有 entry、peer、refundCount、scope、version（只读） | 无新增可变许可：预览事实不随余额政策隐藏 | 同 owner 一致快照和确定性影响集合 |

`src/shared/ledger.ts` 的 `ledgerCategories` 是普通新建词表唯一值源，`ledgerLimits` 是产品上限；结构/历史 schema 与产品新建 schema 分离。`worker/ledger-policy.ts` 执行当前状态决策，余额合计及退款差额用 BigInt 精确运算（两个 safe integer 的和可能超 safe integer）。`worker/ledger.ts` 仅接受严格外部 input，固定 RPC 名、可信 owner 和内部版本单独注入，prepare 返回历史原回执或严格动作 facts。经过结构校验但不符合当前产品政策的命令可进行一次只读回执查询，只有原请求完全匹配旧回执才成功，否则拒绝；结构非法（不可能有合法历史回执）不调用业务 RPC。网络未知仍按原 SAVE_UNKNOWN/DELETE_UNKNOWN 提示沿用原号，绝不把未知结果当成版本冲突。仅 commit 的明确 PostgREST HTTP 400/P0001/LEDGER_VERSION_CHANGED 可重新读取和决策，最多 64 次（现有 61 并发流水回归最多可能遇到另外 60 次版本推进），耗尽返回既有未知结果语义；不自动变更原请求输入/号/删除 scope。大量同时写入可能耗尽次数，符合个人项目的人工重试边界，不加常驻协调系统。

X-01/02：Frontend 使用共享选项、产品限值及由 ledgerLimits 派生的金额/余额/账户名提示，现有即时反馈不变；本地退款/转账预览不承担许可，Worker 是最终权威，不重做 UI。历史未知普通 code 显示现有 categoryLabel 的原代码回退，不能新建，退款继承它。REST 与 MCP 复用同一 Worker 服务；无新外部 API 字段或工具。RPC 协议仅可信服务端；旧签名在 #258 移除，业务 schema/权限/读接口保持。

## 本地验证与发布门禁

- 迁移含 COMMIT 前结构、约束、索引、触发器、精确函数签名及原 owner、RLS 和有效 ACL 断言；只授现有 service_role 固定写 RPC，不授表、helper 或浏览器角色；不改变其他模块对象。保留四表、同 owner FK/唯一请求、不可变触发器、版本/回执、成对延迟约束。
- fresh runner `tests/support/run-planning-database.mjs` 先跑历史 Ledger 安装链与原基线 SQL，再 seed 真实旧回执，通过 #255、#258 及 `tests/database/ledger-boundary.mjs` 核对历史原行/余额/修正/回执未变、旧回执优先于版本、prepare 不写事实、no-op、旧签名关闭、CAS、原子成组语义；兼有专门 HTTP 并发/范围、未来时间、Unicode、历史词表与未知结果回归。共享 runner 修改限定 Ledger 段。
- 首轮真实默认 HTTP 81/82（没有跳过）：唯一失败在共享 `tests/api/agent-mcp-database.test.ts:198`，原来把首次 prepare 当作已提交并丢失响应；应只拦截非 null p_version 的 commit。独立共享 MCP mock 108/113，5 失败属原单 RPC fixture：`tests/api/agent-mcp.test.ts:348,369–380,428–432` 精确参数、结构合法但产品超限的只读回执查询、未来时间和 invalid mock 需要区分 prepare/commit；`tests/support/mcp-oauth-fixture.ts:96` 的新写应该返回 facts 后提交 receipt，而非伪造已结算回执。协调者确认负责这些共享 fixture 及集成回归（msg_90702a8acc7b）。本模块不修改共享 MCP 文件。
- 发布前先只读核对实库六个原写 RPC 的实际 owner 与批准执行角色及 ACL；任一 owner 不符/混合或 ACL 漂移不执行，须重新评审，不将原 SECDEF 入口变更为执行迁移者的另一身份。发布为需确认分级、原位约束修改及不兼容 RPC 替换（旧签名删除，非历史数据破坏）；两迁移分别唯一 BEGIN/COMMIT，不分段、不重写历史。部署前核对各文件实际字节与平台完整单文件传输及迁移历史记录能力，禁止拆事务。停流清单覆盖旧 Worker、预览及直接数据库/REST/RPC 写入、后台及重试、维护通道，在途排空；需保存受影响 schema/数据/RLS/ACL/约束/索引/函数和迁移历史、隔离恢复演练；保持停机至两个迁移、匹配 Worker 版本、关键读写与 ACL 核验全部通过。COMMIT 前失败整份回滚；#255 已提交而 #258 失败时保持停机，核对实际迁移历史并修复。尚未产生新事实可在受控备份下恢复旧定义及匹配 Worker；如果新事实已产生，保全全部当前事实后评估前向修复或精确逆向 schema 变更，不直接恢复旧数据覆盖。协调者补齐 PG17.11 pg_dump/pg_restore 后已执行本地合成基线恢复演练；真实生产可恢复备份、平台迁移历史及同版本恢复仍待另授权，绝不以本地演练代替。不推送、不建 PR、不部署、不访问生产。

### 实测记录（本地合成环境）

- 2026-12-02 PG17.11 + PostgREST 13.0.7：旧安装链、基线 SQL、两次迁移事务及 commit 断言全部通过；最终 `npm run test:database -- --ledger --ledger-scale --api tests/api/ledger-database.test.ts tests/api/ledger-*-database.test.ts` 为 10 文件 **67/67 通过，0 跳过**，含两组十万条规模数据、61 同秒并发流水、500 最大备注退款、余额/退款/删除竞争、版本/回执/ACL/历史、失败回滚。此前并发 61 在 32 次重读上限下有一次 503，因此按现有明确并发回归扩大至 64 次（不是无限重试）；更新后专项 10/10、最终完整 67/67。
- `tests/support/run-ledger-boundary-restore.mjs`：真实 `pg_dump -Fc` 旧基线合成四表，源库顺序迁移至新合同，再 `pg_restore` 至新隔离数据库，逐表数据、列、约束、索引、触发器、函数定义/ACL、RLS、旧版本回执全对账通过。pg_restore 的 owner-only ACL 显式值与默认值等价，核对有效权限；旧余额修正 CHECK 的全 AND 括号表示等价，单独规范化这一项。测试沿用隔离集群角色，不覆盖生产平台迁移历史、真实用户数据和完整生产角色恢复。
- 类型检查通过；Ledger 前端提交单元测试 8/8。独立 `npm run test:security` 使用仓库虚构凭据隔离副本，7 项通过（含真实 Worker/前端构建及开发、部署资源/日志隔离）。初次 sandbox 内 portable 2 文件启动失败；后在授权 loopback 下 portable 1/4 通过、3 项子进程/清理回归超时，未算通过。在多 Agent 同时运行、内存 3.7 GiB、交换使用约 5.8 GiB、load 18.92 的高负载期发生；与直接安全检查分别记录。停止浏览器任务、负载下降后采用相同两份 portable 测试文件单并发重跑（`node --test --test-concurrency=1 tests/security/temp-directory.test.mjs tests/security/cleanup.test.mjs`），4/4 通过、0 跳过，原正反例及清理断言均执行。
- 浏览器回归：使用无真实配置的临时合成副本、系统 Chromium、随机本地 PG/PostgREST。原 70 项全套实际执行至第39项，27 通过、11 失败（主要 beforeEach/页面可见/账户 fixture 超时）、1 中断、31 未运行；为释放资源主动 SIGINT 本任务 runner，不将未运行项计通过。待负载下降后，使用最终 Worker 版本独立重跑原失败的 ledger-database.spec.ts，8/9 通过；唯一剩余为 390px 详情仍在读取、15 秒全测试超时。超时是否完全由资源竞争导致未证实；无 UI 源码修改，仍需对集成候选完成完整浏览器门禁。
- 密钥扫描：固定 Gitleaks 8.30.1 历史及工作树脱敏全扫描无发现；专用密钥扫描测试在授权隔离 Git 环境复跑 1/1 通过；提交 hook 还需扫描最终暂存差异。未访问生产。

### aa54804 双轴评审修订（本地候选，未发布）

协调者反馈见 `msg_cf97e6ec2c4c`、`msg_fa0cca448703`。范围仅 Ledger：金额输入及提示从 `ledgerLimits` 派生，原余额事实按安全整数技术范围而新目标仍按产品范围；不改变当前数值、标签、样式、交互或其他产品规则。正式 API 文档与 ADR 0008 补充候选版四层职责、固定写签名和发布门禁，历史规格保留。

- 历史原余额真实 HTTP 红绿灯：旧版本对技术安全整数内但超出当前产品金额的原余额前提，错误返回 400（应为过期余额 409）；修复后正确返回 409、同一实际原余额可修正至合法目标，目标超限、原事实超技术整数范围仍为 400，拒绝路径无写入。共享 schema 独立测试涵盖 256/2048/16384 UTF-8 字节及正负安全整数精确边界，原产品输入仍拒绝超限。
- #255/#258 合成隔离 SQL 验证：字节边界合法值保留原值，超出各边界 1 字节拒绝且不改余额、流水、账户或版本；正负 9,007,199,254,740,991 分可精确存读和修正，超技术整数及增量越界整笔回滚。#258 迁移在删除任何旧写签名前要求实际原 owner 与迁移执行身份相同、原批准 ACL 正确，COMMIT 前核对新六签名与 owner/ACL，保留原执行信任边界。与真实旧基线逐函数 owner/ACL 对账，而非根据本地运行者无条件创建新 definer。若实库原 owner 不一致，保持停流并停止迁移、另行评审；当前没有访问或改变实库。
- 390px 详情等待诊断：原 aa54804 在较低负载（load 3.06、可用内存约 1.25 GiB）仅该用例 `--workers=1 --trace on` 复跑 1/1（7.3 秒），trace 中详情 GET HTTP 200、22.8 ms，详情内容断言约 36 ms。原高负载失败是全用例 15 秒预算耗尽时仍显示“正在读取详情”，不是已观测到非 2xx、金额/详情字段错误；随后在修订候选同一用例 `--repeat-each=3 --workers=1 --trace on` 3/3（6.2、4.3、7.5 秒），3 个真实详情请求 HTTP 200、21.6/24.9/58.8 ms，详情时间断言均在约 81 ms 内。证据最支持前次资源竞争/全用例时间预算的环境因素，无低负载复现的产品回归；原失败 trace 已清理，不能据此排除所有潜在竞态。未调整 timeout、测试断言或详情 UI/逻辑。
- 修订候选相关浏览器回归：原 `ledger-database.spec.ts` 完整 9 项，以及 7 项账户金额/输入、10 项退款（含 500 大备注）、1 项转账超限表单，共 **27/27 通过，0 跳过**，单 worker、原超时及原断言；另有上述重复三次的详情通过证据。原全套 70 项未全部重跑，集成候选完整浏览器/CI 门禁仍需协调者核验。
- 最终真实 PG17.11/PostgREST 13.0.7 Ledger HTTP 与规模回归 **68/68 通过，0 跳过**；隔离 SQL 特意使用不同执行身份、合成原函数 owner 漂移以及非批准 grant option，均在 DROP 前拒绝并回滚，前后六个 RPC owner/ACL 逐项一致。共享 schema/提交单元测试 10/10、类型检查、基线 pg_dump/pg_restore 复验通过，最终隔离构建安全检查 7 项亦全部通过。新迁移文件实际长度分别 21,733 / 32,818 字节；平台单文件传输上限与原 owner 可用执行身份仍需生产操作前只读核对并另获授权。未修改共享 MCP fixture/runner 或 CI。
