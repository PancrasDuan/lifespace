# #253 全项目四层架构现状与职责问题清单

**状态：用户已确认静态清单并批准本地治理实施；实际 catalog 对照随隔离迁移验证补齐，生产上线仍待审批。** 关联 [#253](https://github.com/PancrasDuan/lifespace/issues/253)、[总治理 #251](https://github.com/PancrasDuan/lifespace/issues/251)、[ADR 0026](../adr/0026-worker-db-responsibility.md) 和[方案设计规范](../agents/solution-design.md)。2026-12-02；源码基线 `86ea818e98c9b061762e01868963dce2d7bce763`（HEAD / origin/main / 本轮查询的远端 main 一致）。本清单不是新的业务规格，也不是删除 SQL 约束的授权。

## 1. 盘点口径与总体结论

按逻辑职责而非物理位置划分：

| 层 | 现有正确职责 | 现有偏差 |
| --- | --- | --- |
| Frontend | React 交互、展示、表单反馈；共享请求/响应契约；调用 Worker | 部分可选值、奖励解释、操作是否可用等产品语义分别在 UI、shared 或 SQL 中演进，未来容易不一致 |
| Worker | REST/MCP 路由、可信身份、准入、请求 schema、OAuth scope、业务 API、错误映射 | Ledger/Adventure 有大量业务资格、计算和状态选择由 RPC 决定；Worker 更多承担输入输出校验与转发，尚非完整业务权威 |
| RPC | 固定数据访问接口、owner 谓词、一致性读、聚合、锁、版本、幂等、事务组装、回执 | 同时维护产品词表、业务范围、资格、奖励、状态转换及部分 UI 能力；业务扩展常需要修改 PL/pgSQL |
| DB | 持久化、类型与结构、事务、关系、索引、ACL/RLS、历史不变量 | 部分 CHECK/trigger 写死可变产品值、政策或公式；需与稳定事实约束拆开，不能一概删掉 |

**最主要的问题不是 CHECK 太多，而是同一产品规则存在多个权威，或业务决策的唯一权威仍在 SQL。** 普通词表/范围与状态型规则必须分两阶段治理。对于事务依赖的规则，保持现有保护，先确认等价的一致快照、提交前置条件和历史兼容，再移动业务权威。

范围：全部四个业务持久化模块（Agent/OAuth、Ledger、Adventure、Token），以及前端/Worker 相应入口、REST/MCP/直接采集通道、非 PG 路径。当前安装链和逐对象目录见[对象明细](253-persistence-object-inventory.md)。本地工作区含已确认架构规范与 ADR 的未提交改动；运行时代码未修改。按源码推算，现行安装链包含 **15 张由本仓库现行安装链管理的业务 PostgreSQL 表、114 个函数签名（含内部 helper/trigger，不等于 114 个外部 RPC）**；最终数量以隔离环境 catalog 为准。不纳入 Supabase Auth 平台内部表或第三方内部实现；检查其接口边界。既有 Supabase `tasks` 共享只读数据源不在这 15 张表内。未运行数据库、功能测试、服务或生产访问。

分类沿用治理规范：A 稳定结构/技术容量；B 可变业务值；C 关系/安全/历史；D 结构判别/事实；E 状态型业务决策；F 事务组织；G 数据访问/事实读模型。

状态说明：**确认**＝源码显示明确分层偏差；**待判**＝需区分产品政策、持久化协议及技术限额；**保留**＝正确职责/必要保障；**暂缓**＝用户批准的 Token 例外。建议动作并非已批准实现；混合对象按规则判定，而非整对象迁出。**重复表达不等于多权威**：区分独立维护的业务规则（治理）、同源复用（保留）、响应或写入协议副本（兼容）、既有事实派生（可保留在 RPC）与跨信任边界必要复验（保留）。SQL 内独立的业务权威也需要治理，即使它没有被重复实现。

本次共登记 **36 项**（14 项确认存在职责偏差，8 项待判，8 项明确保留，1 项混合保留/待判，5 项暂缓）；不是 36 项缺陷或 36 项待实施任务。对象附录中另外登记了 27 个显式命名索引、6 个业务触发器及 2 个 composite type。首要关注 O-01、L-01/02、A-01/02（可变参数及业务词表）；其次 L-04/05、A-04/05/06/07（状态型决策和能力）；其余按关联模块、实际风险与产品需求排序。

## 2. 跨层及前端问题

| ID / 状态 | 现状与证据 | 建议收口 / 归属 |
| --- | --- | --- |
| X-01 确认（B/G） | `src/shared/ledger.ts` 的分类选项与分类 schema；`src/ledger/Finance.tsx`、`worker/ledger.ts`、`db/ledger/transfers.sql` 分别消费，产品选项、历史分类解析与 SQL 列表相耦合 | Worker/shared 领域规则作为权威；Frontend 从同一来源展示，历史读取与新写入合同分离。#255 |
| X-02 待判（E） | `src/ledger/Finance.tsx`、`RefundForm.tsx`、`TransferForm.tsx` 本地判断可退款、范围及余额预览，`db/ledger/account-entries.sql`、`transfers.sql` 是当前实际执行资格与计算方 | 本地即时反馈可以保留，不是鉴权；业务能力由 Worker 统一，RPC 提供事实。#258 |
| X-03 确认（B/E/G） | `src/adventure/GoalAchievement.tsx` 系数选项/奖励解释、`src/shared/adventure-{planning,growth,recurring}.ts` 的规则与严格响应、SQL 奖励/周期/能力并存；服务端算法权威在 SQL、shared 校验响应或定义请求合同，UI 部分已消费服务端 capability（不等于独立实现成长算法） | UI 仅展现可信规则/能力；Worker 统一读写政策。保留历史快照解释和新旧响应兼容。#256/#259；与 #246–248 读接口治理协调，不扩大 UI 范围 |
| X-04 待判（A/G） | `worker/ledger.ts`、`worker/adventure/planning.ts`、`worker/mcp-grants.ts`、`worker/token-usage.ts` 分别组织 PostgREST 调用、超时/响应大小、错误映射 | 这是技术边界而非业务规则重复；只在真实收益明确时提取窄 transport，保留各模块失败/未知结果语义，不另立大统一框架。#251 后续可选 |
| X-05 待判（C） | Adventure 安装链为服务端角色显式授予五张表的读/写权限，当前业务代码调用 RPC；其他模块表权限更收敛。见 `db/adventure/create-planning.sql:132–139` 与周期迁移 27–29 行 | 明确角色边界和维护用途，先在隔离库核对有效 ACL、RLS、真实入口，再决定是否收敛。不据此断言现网暴露；保持 owner 和固定 RPC。#259 前置评估 |
| X-06 保留（C） | `src/auth/client.ts` 浏览器直接 Supabase Auth，而普通业务使用 `src/auth/request.ts`、Ledger/Adventure/Token API → Worker；MCP HTTP 工具入口在 Worker；采集器例外见 T-01 | 不把 Auth 认证流强制改成自建 RPC；保留服务端准入、身份注入，REST/MCP 共用业务服务。#251 |
| X-07 保留（A/G） | `worker/index.ts` 的首页信息、天气、新闻、服务状态等走外部接口；新闻/域名卡使用 Cache API（`worker/news.ts:65–105`、`domain-card.ts:5–26`），星座 `worker/horoscope.ts:73–136` 使用 KV；新闻来源服务端注册表、星座共享规则已是合理复用 | Worker 负责业务和外部数据解析；区分缓存身份、时效、容量和上游失败等技术合同；保留缓存未命中或故障时的上游读取限流；不为四层形式新增 PG。#251 |
| X-08 待判（G） | `worker/index.ts:188` 的 `GET /api/tasks/today` 仍注册，`worker/tasks.ts:11–35` 直接只读 PostgREST 的 tasks 表，Worker 决定当天范围、待办/删除筛选，并处理分页和去重。首页已不展示，不代表接口退役；表结构不在本仓库安装链 | 既有共享数据源适配与 Worker 业务规则分清；确认是否保留、收敛或退役，不预定新增 RPC；当前只登记。#251 |
| X-09 确认（B/G） | 服务状态提供方列表在 `worker/ai-status.ts:12–22`、`src/shared/ai-status-contracts.ts:16–18`、`src/home/service-status-settings.ts:3–13` 分别定义，增加一项存在同步成本 | Worker/shared 注册表集中选项；Frontend 展现和偏好保留，外部接口适配保留；无数据库迁移需求，不立即重构。#251 候选 |
| X-10 保留（C/D/F） | `src/adventure/pending-command.ts:18–85`、`src/shared/adventure-recovery.ts` 使用账户隔离 IndexedDB、标签页锁和 pending 封套恢复；`src/auth/storage.ts`、`src/auth/token-confirmation-return.ts` 及首页/新闻设置使用本地/会话存储保存会话协调、短码恢复和展示偏好 | 客户端持久化不是真实服务端业务权威，但原请求恢复是端到端一致性合同，不能仅靠 DB 幂等代替；#259 保留历史 pending、原编号及仅查回执的旧封套兼容。其他会话/偏好存储保持原边界 |
| X-11 保留（C） | `worker/auth.ts:12–56`、`worker/agent-auth.ts` 有邮箱白名单 KV、注册 hook 和在线身份核对，OAuth provider 使用独立 KV，PG 保存授权事实（O-03） | 平台 Auth 认证和 Worker 准入政策分开，普通业务 RPC/DB 不接管外部身份及准入策略。保留共享准入与失败拒绝。#251 |

## 3. Agent / MCP OAuth：#254

| ID / 状态 | 现状与证据 | 建议归属 / 不变项 |
| --- | --- | --- |
| O-01 确认（B） | `src/shared/mcp-oauth.ts`、`worker/mcp-oauth.ts` 与 `db/agent/migrations/20261201000000_mcp_adventure_scopes.sql` 的 `agent_oauth_grants_scopes_check`：独立维护的 scope 词表实际位于 shared 与 SQL 两处（Worker 通过 `mcp-oauth-config.ts` 导入 shared）；当前 SQL 按七种权限约束集合，历史上已有扩展迁移 | Worker 唯一权限词表/显式用户选择；DB 只保留安全的集合结构、有界容量；新权限必须独立启用门禁。不得把词表平移到另一 SQL 函数 |
| O-02 待判（B/C/D） | `worker/mcp-grants.ts` 的 grant schema 与当前合法 scope 表相关；历史记录与新授权解析/展示耦合 | 分开历史管理、展示与实际授权解释；未知、异常、不完整权限记录不活化；禁止默认增权；不重写已合法历史。详细见 [scope 草案](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/mcp-oauth-scope-governance.md) |
| O-03 保留（C/F） | `worker/index.ts`、`worker/mcp-oauth.ts` 固定工具及 scope 映射、token/grant 交集、撤销检查；`20261114130000_agent_oauth_grants.sql` 中 create/check/list/revoke 和 owner 归属、授权码单次消费/摘要及撤销事实 | Worker 决定权限，RPC 处理 grant 读写/一次消费/撤销事务，DB 保留 PK/FK（关联 auth.users）、唯一性、稳定状态形态和 ACL；不扩接口；PG 授权事实与 OAuth provider KV 是两个一致性边界，保留 DB 先撤销、KV 后尽力清理，而非假设两者同一事务。新旧 Worker/DB 回退边界与隔离真实 OAuth 回归另审 |
| O-04 待判（B/C/F） | `20261114130000_agent_oauth_grants.sql:14,47–57` 固定 grant 默认 30 日和实际过期检查，`worker/mcp-oauth.ts:19` 配置 access 15 分钟和 refresh 30 日 | 分别记录不同协议阶段的期限政策及权威，不强行统一 TTL；保持实际 expires_at、撤销和一次消费的原子检查，不扩 #254 的 scope 实施范围 |

## 4. Ledger：#255 普通参数；#258 状态依赖

| ID / 状态 | 现状与证据 | 建议归属 / 不变项 |
| --- | --- | --- |
| L-01 确认（B/D） | `db/ledger/transfers.sql:13–19` 的 `ledger_entries_category` 同时写死普通分类、分类方向及转账类别形态；`src/shared/ledger.ts` 定义有效分类 | #255 将普通新写分类归 Worker，退款仍继承历史分类；转账标识、方向/金额、两端关联等属事实协议，不单纯放宽整个 CHECK |
| L-02 确认（B/D） | `create-ledger.sql:16–18,25` 及 `worker/ledger.ts:107–111`、`account-entries.sql` 对时间/金额校验；`occurred_at <= now()` 是动态业务时点政策，金额上限还见 accounts balance/adjustments | #255 将当前可接受时间和业务金额范围单源化；精确整数分、符号、有限/可表示时间及真实数值容量仍属技术/事实契约。退款、转账和余额同版本证明归 #258 |
| L-03 待判（A/B/D） | `accounts.sql:10–35` 账户名 50 字、去空白、余额范围，`create-ledger.sql` note 500、trim；shared schema 与 RPC 同时维护 | #255 区分产品长度/规范化政策、接口技术容量与账户名称唯一性/规范化身份事实。DB 仍需防歧义；不得不分情况统一为无限 text |
| L-04 确认（E/F） | `account-entries.sql` 退款检查原账单资格、剩余可退金额、退款时间并写流水和余额；转账 `transfers.sql` 校验业务可用性、生成配对流水 | #258 Worker 决定资格/金额；RPC 核对相关事实、协调锁和原子提交；不得拆退款/余额、转出/转入成分立写调用。原历史及失败合同保留 |
| L-05 确认（E/F） | `accounts.sql` 的账户变更/修正条件、`account-entries.sql` 的 `ledger_apply_balance` 同时承担规则性范围与原子更新；最终 `transfers.sql:85–160` 的目标/影响范围、预览和删除 | #258 变化的业务影响政策与资格归 Worker；实际关联目标集合、expectedBalanceCents、影响集合摘要/前置条件、原子增量、历史修正及并发语义仍属 RPC/DB 提交保障 |
| L-06 保留/待判（D/E/G） | `account-entries.sql:22–34` 的 `ledger_entry_json` 由已发生退款事实派生 completed/partial-refund/full-refund，`transfers.sql:125–137` 的删除预览提供影响集合；查询分页和 `ledger_list_by_account` 是数据访问 | #258 RPC 可以保留既有事实的确定性派生和聚合，而非搬走全部状态计算；只有可变退款/删除资格及政策归 Worker。分页容量等 A/G 接口契约单独判定 |
| L-07 保留（C/D/F） | `ledger_entry_immutable`、`ledger_account_immutable`、`ledger_adjustment_immutable` 及 `ledger_transfer_pair` 延迟配对约束，owner composite FK、唯一请求 ID、版本、事务余额、软删除历史 | #255/#258 必须保持；底层成对/历史事实不可通过业务策略迁移取消。读侧快照和请求回执先于新业务决策继续成立 |

## 5. Adventure：#256 普通参数；#259 状态依赖

| ID / 状态 | 现状与证据 | 建议归属 / 不变项 |
| --- | --- | --- |
| A-01 确认（B/A） | `db/adventure/create-planning.sql:4–76` 标题 200、描述 4000、达成标准最多 50 项、类别标签 200、固定时区和奖励系数范围；`src/shared/adventure-planning.ts`、`adventure_planning_check`、`adventure_task_check` 等掌握同类规则 | #256 逐项区分产品长度/系数/时区与真实存储、日期和协议容量；新写入政策由 Worker 掌握，时区或历史意义改变须独立确认，不把旧快照重算 |
| A-02 确认（B/E/D） | `20261115082114_recurring_tasks.sql:9–25,58–94,155–215` 的 `period_type` 词表、周期边界算法、次数/起始日和周期资格；shared recurring/planning 契约也定义选项 | #256 先区分用户可选周期与当前存储协议；算法/日期资格归 #259。类型影响周期事件解释，不能只解除 CHECK；保留锚点、历史周期快照 |
| A-03 待判（D/E/C） | Goals/task/event 的 kind/status/termination/end_cause/entity_type 词表与组合 CHECK，周期 parent/child 状态与事件约束以及部分唯一索引（见对象明细） | #256/#259；业务状态转换归 Worker；事件种类、结构判别、关系、唯一有效事件和时间/金额组合仍属数据事实。逐分支证明契约后再迁移 |
| A-04 确认（E） | `create-planning.sql:141–168` `adventure_growth` 定义等级/进度和七种成就；周期迁移的 `adventure_goal_reward` 定义奖励公式；`src/shared/adventure-growth.ts` 约束七项成就响应，UI 消费结果；没有发现另一套独立等级公式 | #259 Worker 统一领域计算与读取语义，RPC 聚合 XP/动作数/奖励事实；历史 calculation/snapshot、原已结算结果不得重算，原错误语义保留 |
| A-05 确认（E/F） | 周期迁移的 `adventure_{task,planning,lifecycle,migration,recurring}_check`、capability/impact/preview；预览、能力与写入已复用 SQL helper（集中化正确，权威位置需治理）；`20261130090000_adventure_write_actions.sql` 16 个固定动作调用规则并组织原子写、状态转换、奖励 | #259 逐动作拆出资格/业务计算；RPC 保留固定 operation、事务提交条件、版本/owner/锁/幂等。保留 #244 单动作接口，不恢复通用命令分发 |
| A-06 确认（D/E） | 周期迁移 97–133 行的 `adventure_recurring_integrity` 触发器同时保护子任务和事件快照、重算历史周期/校验固定奖励；`adventure_recurring_state` 混合周期事实聚合、满足条件派生、计数一致性和业务政策 | #259 拆分新写政策与稳定事实/历史校验，事实聚合与确定性派生可留 RPC；保留已记录周期、有效完成唯一性、计数/版本耦合；未有等价方案前原 trigger 全部保留 |
| A-07 确认（E/G） | `adventure_task_view`、`adventure_goal_view`、`adventure_recurring_parent_view`、workspace/read/preview 返回 capability、状态/预测、影响及消息，RPC 既查询又决定 UI 可执行动作 | #259 共享 Worker 业务判断与 capability；固定查询、分页、关联、快照保留于 RPC；与 #246–248 读接口职责协同，不能顺便重做页面或接口 |
| A-08 保留（C/D/F） | 新动作迁移中的 `adventure_private.begin_write`、`advance_account`、各动作 finish helper 同一事务写事件/XP/revision/回执；事件 request/有效完成/目标达成/Inbox 的部分唯一索引，复合关联与周期 child/parent 快照 | #259 保留重试和已提交历史，提交前提实际成立；所有改动事实的正常写路径/维护路径参与相同版本或等价机制。旧 receipt 不因规则更新重走计算 |

## 6. Token：#257 暂缓，完整纳入登记但不改入口

| ID / 状态 | 现状与证据 | 建议归属 / 不变项 |
| --- | --- | --- |
| T-01 暂缓（C/A） | `worker/token-usage.ts:48–69` 返回上传 RPC 连接信息（心跳地址由 collector 构造）；`tools/token-collector/transport.ts:76–114` 设备直接调用 `token_usage_upload`、`token_usage_heartbeat`，注册/授权/管理/看板经 Worker（设备 start/claim 不要求已有浏览器登录，登记核对/批准/设备管理/看板要求网页登录及准入） | 用户明确先不改这条路径。专用设备服务端边界的必要验证保留；不声称全项目所有业务动作都已有 Worker 层 |
| T-02 暂缓（B/D） | `20261115152721_token_backend.sql:136–171` 平台、同步周期、登记状态，heartbeat 参数选项；`src/shared/token-backend-contract.ts` 和 collector 同类规则 | 产品选项未来应由统一可信业务权威管理；状态与凭据/代际协议结构逐项分开，当前不放宽 |
| T-03 暂缓（E/F） | 注册 start/inspect/decide/claim、停用、重绑以及 rate/poll/expiry 在 SQL 决策；登记检查升级迁移补充检查与回执，inspect 同时有持久化限流计数的副作用 | 未来区分产品生命周期政策与不可分割的认证、一次消费、代际锁及原子事务；不修改管理流或旧设备协议 |
| T-04 暂缓（A/D/E/G） | SQL `token_private.metrics/cost/content`、`sum_metrics/sum_cost`、规范化摘要与 shared usage 统计契约跨边界表达与耦合（接收端独立复验是必要保障，不能因重复表达删除）；summary/dashboard/devices 查询含日期、覆盖、未知成本及设备过期语义 | Tokscale 仍独占来源解析/统计，RPC 可聚合已经记录的事实；未知/null、协议/hash、覆盖、模型对账和缓存/回执不能简化为普通加总。未来分别治理统计解释和传输结构 |
| T-05 保留（C/D/F） | 5 张私有表、设备认证、generation/rollup version、完整快照、绑定模型 FK、唯一标识、原子写和回执；`tools/token-collector/store.ts` 本地 SQLite meta/rollups/queue 及锁（sources 仅保留旧升级结构） | local queue 与远端提交有各自一致性边界；保持设备/数据安全、重试与本地历史，不把本地 SQLite 当需要迁移的服务端业务表 |
| T-06 暂缓（D/G） | `src/token/trendModels.ts` 按日分组、前五模型/其他展示、复用 shared token/cost 聚合，比较独立摘要与分页读的对账 | 区分 UI 展示聚合、统一统计契约及 RPC 事实读模型；保留未知值、覆盖、对账和展示口径，不另造统计权威或改变入口 |

## 7. 数据可见性和不得删除的共同保障

不能将“账户隔离”机械套用全部模块。现行数据可见性契约如下（来源：ADR 0012、0017、`docs/token-backend.md`、Worker 调用方和 README）：

| 模块 | 现行读写口径（保留） |
| --- | --- |
| Ledger / Adventure | 根据可信身份划分账户，owner 作用于读取和写入，跨账户关系需约束 |
| OAuth | grant 管理按 owner，MCP 按绑定 owner、已同意 scope、token/grant 交集及当前准入 |
| 首页 / 既有待办数据源 | 获准账户共享信息，待办为既有只读数据源，不是独立 owner 下的 Adventure 实体 |
| Token | 白名单用户共享看板和设备管理；设备写入绑定专用身份与 generation，设备 start/claim 为专用登记入口，不要求浏览器预先登录；核对/批准/管理按网页登录准入，登记记录 owner；不得顺便改变成按浏览器 owner 过滤的产品行为 |
| Supabase Auth / 本地存储 | 平台身份与本地会话、偏好、pending 恢复各有边界；本地值不替代可信服务端身份或授权 |

已有架构规范中“业务数据按访问账户隔离”总括措辞建议后续精确为“按各模块既有数据可见性和写入契约隔离”；本轮只记录，不改已确认规范或产品设计。

- **安全边界**：可信身份和业务授权、owner 注入与隔离、OAuth 显式最小权限、固定 API/RPC/工具、RLS/ACL、schema/函数访问权限；未知或异常记录拒绝用于授权/新决策。
- **稳定事实与技术协议**：UUID、整数精度、安全数值范围、必要非空、稳定结构判别、摘要及规范化形式、PK/FK/UNIQUE、技术容量、历史快照及不可变事实、与事实一致的状态和关联。
- **RPC / DB 事务边界**：一致性读取、owner/version/相关事实前置条件、锁和幂等、原子完成账单配对/余额/事件/XP/rollup 与回执；DB 提供底层事务、回滚和约束机制。部分唯一索引不是重复业务词表。
- **失败处理**：保持既有域错误/冲突/超时未知/重试契约；旧 schema/Worker 不认识的新历史值不默认接受。无法证明迁出后具有等价保护，则保持该项现状。

## 8. 推荐治理顺序与验证门槛

| 任务 | 本清单的建议 |
| --- | --- |
| #253（现在） | 审核静态清单、统一分类与边界；补齐隔离库 catalog 对照后再给具体迁移定案 |
| #254 | OAuth scope 作第一个有界示例；专项审查授权/历史/新旧版本兼容、未来增权和恢复边界 |
| #255 / #256 | Ledger 与 Adventure 普通值、范围、结构约束分类；先做不改变状态事务的独立小步 |
| #258 / #259 | 逐动作治理 SQL 内业务决策与能力，先设计一致快照及原子提交合同；保留旧保护直到替代验证通过 |
| #257 | Token 入口和框架暂缓；待用户明确后另设计，不阻塞其他模块 |

后续获准验证时，在**明确隔离且可丢弃的 PostgreSQL** 环境按现行安装链重放（包括角色、扩展、迁移依赖、有效权限）。对照对象明细与 catalog 的表字段/类型、默认值、CHECK/FK/UNIQUE、索引谓词、函数签名、owner/security/search_path、触发器及事件、view、RLS/ACL、实际调用方，登记差异和生产基线未知项。当前环境未发现可用 PG 服务端/psql 或容器运行时，尚未做目录重放或角色测试；不使用任何生产连接补齐。

每个子任务先审方案，再验证 Worker/REST/MCP 参数一致、正常值/边界/未知历史、事务失败不留半成品、并发及重试、跨版本读写和回退；涉及 Token 或 OAuth 才使用对应隔离协议回归。DDL/函数迁移需预先验证可恢复备份、恢复演练、原子迁移、所有相关写入口停流/排空验证、部署/恢复门禁及新值写入后的回退边界；保持个人项目简单方案，不能把所有普通参数迭代变成长期复杂发布流程。真实用户/生产验收及实际发布另行批准。

**审核点**：确认先按普通业务值 → 状态型业务决策治理；确认 X-05 只核对访问契约不立即调整角色；确认 Token 暂缓全部关联变更；确认数据库事实类型/历史不变量优先保留，待判项由子任务作精确规则裁决，不把本清单当实施规格。独立评审结论见文末。

## 9. 独立静态评审与处理记录

独立只读评审（Carver，基线同本文）：总体架构方向通过；初版全项目覆盖有条件通过，指出以下遗漏/分类问题。未连接数据库、未运行功能测试，未访问生产。

| 审阅问题 | 处理结果 |
| --- | --- |
| P1-01：遗漏活跃 tasks 直读 | X-08 及对象目录补记；限定 15 表为仓库管理的业务表 |
| P1-02：非 PG 与客户端恢复遗漏 | X-07/X-10/X-11 补记 Cache API、KV、IndexedDB、会话/偏好；O-03 明确 DB/KV 撤销顺序 |
| P1-03：数据可见性过度总括 | §7 按模块列出 owner、白名单共享及设备写入隔离 |
| P2-01：类别长度、Ledger 现行定义 | A-01 修正为 category_label 200、标准 50；L-02/05/06 及对象附录按最终源码定位、排除旧列 |
| P2-02：重复表达≠两套业务权威 | §1 强调复用、历史/接口副本和必要复验；O-01、A-04/05、X-02、T-04 修订 |
| P2-03：确定性事实派生误归业务 | L-05/06、A-06/07 及函数明细按稳定事实/产品政策/事务分开 |
| P2-04：OAuth 期限政策遗漏 | O-04 登记，不扩大 scope 任务范围 |
| P2-05：非 PG 选项耦合 | X-09 登记服务状态注册表，既有合理新闻/星座规则复用保留 |
| 其他：权限依赖与 Token 入口细节 | X-05、对象目录补 invoker/私有 schema/扩展依赖；T-01/05/06 纠正心跳地址、旧 sources 表及展示统计 |

独立复核的安装链推算数量与本文一致（15 表、114 函数签名）。本轮文档检查已按源码声明核对附录签名集合（114/114，无缺漏或重复）、验证相对文件/行号链接、表格列数和空白；工作区差异仅文档。上述检查不证明实际 PostgreSQL catalog、有效权限、功能行为或上线结果。

复审结论：**静态清单基本通过，无剩余 P1 阻塞项，可提交用户审核**。复审确认 36 个登记 ID、114 个签名均无重复或遗漏；最后指出的 P2 修正已经合入：Adventure planning_read 的真实内部依赖和 planning_capability 的兼容用途、Token start/claim 与登录管理入口的区分及 inspect 限流写入、删除摘要与周期历史算法及 finish_goal 的职责细化、缓存与上游限流边界。未执行运行时验证，不构成实施或上线授权。
