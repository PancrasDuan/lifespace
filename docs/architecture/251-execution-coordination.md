# #251 四层治理实施调度与上线门禁

> 历史 #251 协调记录，PR #260 已合入；现行流程见 [项目 Skill](../../.agents/skills/lifespace-workflow/SKILL.md)。

**状态：用户批准本地开发及迁移内容制作；尚未批准上线。** 2026-12-02，用户指示：“开始治理吧，你负责调度和最终结果验收，开启子 worktree 进行执行；目标是完成开发和迁移内容，等待上线审批，系统可以停机，禁止兼容和过度设计。”

本次沿用已审阅的[现状清单](253-four-layer-responsibility-inventory.md)、[对象明细](253-persistence-object-inventory.md)及 [ADR 0026](../adr/0026-worker-db-responsibility.md)。此前文档与 Issue 中的“仅方案、未授权实现”是历史阶段记录，现已批准下面范围内的本地实现和测试，**不批准生产访问、迁移、停流、合并 main、发布或恢复流量**。交付分级均为需确认；生产候选通过验收后统一提交审批。

## 任务与隔离

共同源码基线：`origin/main=86ea818e98c9b061762e01868963dce2d7bce763`（本轮 fetch 成功）。Orca 协调 Run：`run_a3e97980b038`。

| 任务 | 独立子 worktree | 实施边界 |
| --- | --- | --- |
| #254 | 254-oauth-scope / `PancrasDuan/254-oauth-scope`, `ctx_cfa04ff5d677` | scope 业务词表与 DDL 解耦；不增加权限 |
| #255 → #258 | 255-258-ledger-boundary / `PancrasDuan/255-258-ledger-boundary`, `ctx_e26eb2447106` | 先普通参数，再逐动作业务决策及事务 |
| #256 → #259 | 256-259-adventure-boundary / `PancrasDuan/256-259-adventure-boundary`, `ctx_be76c921f67d` | 先普通参数，再逐动作业务决策、读能力及事务 |
| #257 | 不启动 | Token 采集入口、协议、必要约束暂缓 |

各子任务仅编辑自有模块；同模块前后任务串行，模块之间并行。共享测试装配、架构规范、交叉契约、完整集成和最终验收由协调者负责。不介入 #244/#246–248/#249/#252。X-09 非 PG 的服务状态提供方注册表单列暂缓，另行治理；不计入本轮已治理对象或数据库迁移范围。

## 共同约束与完成标准

- 停机切换；不为旧/新运行时并存构建兼容层、长期双写、动态规则表、通用写计划、通用 CRUD 或新部署服务。历史事实、真正已存在的幂等回执及端到端失败恢复不是可任意删除的兼容层。
- Worker 唯一决定可变业务规则、资格和计算；RPC 保留受控固定接口、当前事实/版本校核、锁、事务组织和回执；DB 保留结构、关系、安全、历史与底层一致性。保持目前产品行为与外部用户契约。
- 独立审查每模块的具体契约，逐动作证明同一事务原子性；无法证明等价保护的旧规则不删除。禁止无条件先查后写、扩大权限、重算或重写历史。
- 新迁移以已安装链为基线追加，不重写历史迁移。原位/破坏性变更的单事务里核对受影响结构、权限、函数、约束和索引；同时准备 fresh install、隔离 PG 合成数据验证和回退门禁。
- 子任务回报固定 Git 提交、实际测试结果、未验证项、迁移顺序及回退边界。协调者集成后对最终固定提交做规范/需求双轴评审和适用完整回归，证据不全即明确标为上线阻塞。
- 发布准备必须包含真实可恢复备份及隔离恢复演练的计划、停流/在途排空/所有写路径、单事务迁移+检查、部署候选及恢复流量门禁；所有生产操作等待明确审批。不把本地测试或脚本完成当作真实生产验收。

## 调度状态

- Ledger 初次启动成功。
- OAuth、Adventure 首次并行 setup 因共享 Git config 锁冲突失败；两工作区已核对起点与清洁状态，依赖、Git hook 和本地配置存在（未读取凭据）；顺序补齐 setup:git 后，复用原工作区重试。
- 子任务均已收到本地开发任务。最终结果、固定提交和验证证据待回报后更新。
- 协调者已独立审阅 Ledger 与 Adventure 初步具体契约，明确同源 Worker 业务判断、固定 RPC 一致快照/提交及真实历史/事务保护；继续实施，不允许以初步子集冒充全部治理完成。
- Ledger 组已通知其真实 PG17/PostgREST 首轮迁移、旧回执、锁验证通过，HTTP 81/82，剩余共享 MCP 回归及 mock fixture 调整由协调者集成（不将首轮失败视为通过）。协调者已在本工作区调整共享测试的 prepare/commit 和错误断言，保留历史回执读取、禁止被产品规则拒绝的请求实际提交、提交丢失后的未知结果等语义；当前文档及测试 diff 的 TypeScript 检查已通过，端到端需在合入子提交后重新执行。
- 2026-12-02 第一轮集成：Ledger 固定子提交 `aa54804d4fa1bb38ba78b1a1a83816851b930740`、OAuth 固定子提交 `0c5d07b7a347d11da64c3cbee1cfbd6d2c566058` 已逐差异合入协调工作区（未提交）。OAuth 子任务定稿替换父工作区同名专项草案，其他治理文档保留。共同 runner/fixture 两侧改动均保留。
- 已运行第一轮集成 `npm run typecheck` 与 shared MCP/OAuth mock（110/110）、`npm run test:database -- --ledger`（真实 PostgreSQL 17.11 + PostgREST 13.0.7）；SQL 基线、#255/#258 原子提交、owner 读锁、旧回执、#254 scope 迁移、ACL 与异常历史探针通过，HTTP 11 文件 **87/87、无跳过**。此前共享 MCP 丢失提交回执测试已通过。当前这些结果只覆盖两模块的这次未提交集成内容，最终提交需重验。
- Ledger 子任务报告整体本地提交完成但浏览器高负载运行曾失败/中断；已在原工作区开启跟进任务 `ctx_aee29bdbca49` 独立定位 390px 详情超时，不计为通过。两模块独立规范/需求评审并行进行。
- 第一轮固定子提交双轴评审已完成：
  - Ledger Standards：P2 CI 缺专项、技术容量测试、正式契约未同步；P3 新 definer 函数 owner 单事务断言。Spec：P2 前端金额仍硬编码、expectedBalanceCents 应独立于新写产品限制；P3 技术容量边界缺失。无 P0/P1。除 CI 由协调者外均已交原子任务跟进（`ctx_aee29bdbca49`）。
  - OAuth Standards / Spec：P1 迁移承诺的基线完整断言不足；P2 连续性／未来启用恢复门禁的验证不完整；Standards 另指出跨版本 runner 应有固定候选制品证据。已交原子任务跟进（`ctx_e89cd6b1ffad`），在同一停机切换原则下简化不必要的兼容验证，不降低真实历史授权与回退的保障。
  - 协调者新增现有 CI 的 domain_database 矩阵（Ledger/Agent、Adventure），沿用已固定 PG/PostgREST/Chromium，纳入 `validate`；Ledger 真实规模/HTTP/浏览器与备份及 scope 专项、Adventure 当前迁移真实 HTTP/浏览器和既有恢复测试成为必需门禁。未推送或触发 GitHub CI；最终候选需验证实际工作流。
- OAuth 评审修正固定子提交 `19833241028a0a312a49572c98f5c87a76e84712` 已合入当前工作区。变更的专项目标迁移 SHA-256 `e60b6a829bf66273e7a630bc506595b55f561ba789cfc0639e52505808d52ce4`，13368 字节；修正内容包括锁内精确固定基线/其他约束/列默认值/函数定义与 owner/ACL 的前后核对，历史缩权在升级前完成后再切换，未来启用与恢复门禁的代表性合成验证、固定候选源码制品哈希。协调者在两模块集成上重新执行 typecheck、真实隔离 Ledger/Agent SQL/HTTP：**87/87，0 跳过**；包括新精确 catalog baseline、漂移拒绝与事务回滚。最终统一候选提交后再运行固定 SHA 专项 runner。OAuth 子任务独立回归中 Adventure 既有长用例超时（104/105），未计作通过，待 Adventure 最终候选复验。
  - #254 第二轮固定复审：Standards 前次三项实现闭环；Spec 确认 P1 本地基线、P2 W0 缩权连续性闭环，未来启用门禁已覆盖碰撞、规范集合、来源与撤销恢复的代表性合成证据。Spec 仍指出未逐一演练未来实际名称发布历史、候选/实际停流窗口绑定及完整的消费、到期、用户删除生命周期变化。这些是尚未启用新权限时的未来运维/恢复门禁，现有恢复对账覆盖完整授权行，本轮不新增实际权限、不增加运行时规则表或门禁框架；真实发布窗口与全部生命周期须届时逐项证明，不宣布未来生产门禁已通过。当前共同上线阻塞仍是完整集成回归（含 Adventure 超时）和真实生产预检/恢复另获授权。
- Ledger 评审修正固定子提交 `1a912d9d9cefe1ef99d905d9a2e2b35fd19934df` 已合入协调工作区。金额/提示单源化、原余额技术事实范围、正式 API/ADR、UTF-8/安全整数边界及新 definer 原 owner/ACL 前后断言已修订。子工作区记录 PG17/PostgREST Ledger 68/68（含两组十万规模）、真实备份恢复通过；390px 原单用例 1/1、修正重复 3/3，相关浏览器 27/27，无改超时/断言，旧失败 trace 不在，不能据此绝对排除竞态；完整 70 项浏览器仍需协调用户验收候选重跑。两份 Ledger 迁移大小 21733 / 32818 字节，SHA-256 分别为 `d668bdbf093946becea4f9fd61128528da295e0b4c1dea71e9bd2610add5cb51`、`bcc948138047236f822b392690fb72138383e7de68e4176b0c36212f79b65ff0`。独立复审与集成验证继续。
  - 第二轮审核 Ledger Standards / Spec 均通过，前次 P2/P3 实施问题全部闭环，无新增阻断项。协调者复验：typecheck、三份 schema/MCP OAuth mock 文件 **112/112**；`npm run test:database -- --ledger --ledger-scale`（包含 OAuth 更新后的精确迁移基线校验、真实 2 组十万条数据、owner/ACL、各业务原子提交）**90/90，0 跳过**；`node tests/support/run-ledger-boundary-restore.mjs` 完整隔离恢复数据、函数、ACL/RLS、结构及旧回执通过。仍须完整浏览器及最终统一固定 SHA 验证；避免其他子任务和浏览器并发高负载造成不可靠超时。
- Adventure 子任务固定交付 `064e3f9f0bc1c4b0e69d0fd931fdb1f64a8bd26a`（普通文本）→ `7dd436e458fb95caec1d9de4c300157d532e308e`（业务决策与成长）→ `4eebc972d26b04381e96f253e98558d30a086e2c`（证据），已合入。保留固定动作、事件/XP/版本原位原子性和历史，不改 Token。子任务报告固定代码 161/161 单元/API、106/106 真实 HTTP、15/15 真实 Chromium、当前 fresh/upgrade、旧历史及真实备份恢复通过；完整历史数据库命令末尾原基线亦存在四表 functions 目录差异，尚待解决，不掩盖。新增两份 Adventure 单事务迁移分别 23251 和 107557 字节；第一份 title varchar→text 已知需确认所有旧 PostgreSQL backend 连接重建，第二份须确认完整传输入口与单一主迁移记录，不得在中间恢复入口。独立实施双轴终评进行中。
  - 历史 baseline 原因：旧升级 runner 执行 #175 与 #182 清理后直接和已包含 #187 提前完成政策的四表 fresh 脚本比对，遗漏已发布 `20261114020502_adventure_future_completion.sql`。原始 SHA 归档中的独立测试先验证旧阶段重复执行不变，再补足 #187、核对数据不变并比对同一历史阶段；fresh 重跑完整历史链后目录仍严格一致。原基线归档实际完整旧 runner 通过（包括权限、并发、目录和历史）。修复仅在协调者的 `tests/support/run-goal-migration-baseline.mjs` 保留原断言并补历史链，不改历史 SQL 或期望值；将该历史 runner 纳入 Adventure 新 CI 门禁。
  - 第一轮 Adventure Standards 尚有 P2：迁移前后安全基线断言、历史封套独立于当前产品上限、最终周期/一致性验证证据；P3 正式契约同步；另发现预览与提交同一容量契约及固定行动奖励权威问题。已交原子任务跟进 `ctx_9684308549f8`，不重造框架。
  - Adventure 第二位独立需求评审补充：P2 新固定 XP 与七项成长回执仍依赖 SQL、历史封套、前端长度/系数共享及预览容量；将最终周期新契约并发/跨日/计数/原子性缺少明确专项证据作为 P1 **验证门禁（非确认数据损坏）**，另有未使用的事实参数和迁移选项响应终校验 P3。16 固定动作逐项核对其余职责认可，未见确认为生产漏洞或权限扩大。上述最小整改范围已追加给同一 follow-up；待最终固定提交复审再验收，需要区分稳定历史事实与未来新业务规则。
  - 三模块初次集成快照（尚非最终固定提交）typecheck、无私有配置临时副本全 API **652 通过；258 为未配置隔离 DB 的既有条件跳过**、生产构建通过。首轮沙箱运行 8 项失败源于 127.0.0.1 listen EPERM，已在隔离副本沙箱外实际复验通过。portable 安全测试需 Git 索引，临时副本无 Git 仓库导致 4 项未通过；最终固定提交使用本地 Git clone（不含私有配置）复验，不改测试期望。
  - 同一三模块集成隔离副本执行 `npm run test:database -- --ledger --browser-only --browser --workers=1` **70/70 真实 Chromium + Worker + PostgreSQL/PostgREST，0 跳过/未运行，4.7 分钟**。此前 390px 超时和完整浏览器门禁已在该快照闭环（未更改原断言/超时）；后续仅 Adventure 自有代码修订，最终固定候选仍需项目 CI 及受影响的隔离回归。
  - 同一隔离副本 `npm run test:token-database` 2 文件 **22/22**，Token 空库、实际迁移及完整备份恢复审计通过；未修改 Token。新增协调者有限的合并迁移演练 `tests/support/run-governance-cutover.mjs`（CI 纳入同一门禁）：**同一实际 PG17.11 上重放全部四模块已发布链，基线与其实际 pg_dump/restore 合成备份均依 1→5 顺序迁移通过**；与每步迁移前的旧事实逐表相等、15 张表及实际 Token 结构/函数/有效 ACL/RLS/索引未变，P2 后重连；前态实际 catalog 印证 15 表、114 函数签名的 #253 静态推算，初始三模块集成后函数签名为120。只归一 pg_dump/restore 的默认 ACL 与显式等价 owner ACL，不放宽实际权限对照。最终 Adventure 修订后需在固定 SHA 重跑。

## 最终协调状态（2026-12-02）

三个子 worktree 最后固定提交及父集成候选的双轴闭环、最终 5 份迁移 SHA/大小、联合真实迁移与分层验收证据均见 [本地交付及验收](251-final-acceptance.md) 和 [统一上线计划](251-release-plan.md)。上文为真实逐阶段历史记录，不代表仍存在尚待修正的已关闭本地问题。当前开发及本地验收完成，等待用户对后续上线阶段单独授权；未推送、未建 PR、未访问或改动生产。

## 隔离验证工具

本机原先没有 PG17。系统 Debian 镜像和相同版本官方包下载路径返回 404；改用固定版本 `@embedded-postgres/linux-x64@17.11.0-beta.19`（MIT，第三方打包实际 PostgreSQL 17.11），仅下载并校验 registry SHA-512 后解包到 `/tmp/lifespace-pg17-embedded`，没有改项目依赖或安装系统服务。补包内相对符号链接后实际 `initdb`、随机 `127.0.0.1` 端口启动、查询 server_version 和安装 pgcrypto 扩展通过，随后停止并删除一次性探针数据。

PostgREST 按仓库 CI 固定 v13.0.7 及 SHA-256 下载到 `/tmp/lifespace-postgrest-v13.0.7/postgrest`，哈希及版本通过，供真实本机 HTTP/RPC 测试。路径已发送三位子任务：

```sh
export POSTGRES_BIN=/tmp/lifespace-pg17-embedded/package/native/bin
export LD_LIBRARY_PATH=/tmp/lifespace-pg17-embedded/package/native/lib
export POSTGREST_BIN=/tmp/lifespace-postgrest-v13.0.7/postgrest
```

沙箱的本机监听会返回 EPERM；明确隔离的 loopback 测试需按权限在沙箱外执行。临时 PostgreSQL 包原本没有 psql/pg_dump/pg_restore。为完成恢复演练，另从 PostgreSQL 官方源码发布取得并核验 17.11 源码包（SHA-256 `dd27f2b3c59e73ed14aa3324901242bf69a032a6347805f274e6260322d42979`）；仅在 `/tmp` 编译 pg_dump/pg_restore，所需 bison/flex/m4 也取自 Debian 官方包并核验安装索引哈希，不修改系统依赖。两工具的 `--version` 均为 17.11，已链接至同一 POSTGRES_BIN 路径。一次性本机集群实际完成 `pg_dump -Fc`、`pg_restore --exit-on-error --single-transaction`、恢复表的数据与 RLS 对账，随后停止并删除探针集群。该工具路径已通知三个子任务。

上述仅为工具能力及隔离探针验证，不代表治理候选的完整业务回归或正式备份恢复已经通过；仍需针对最终迁移候选执行。
