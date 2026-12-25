# Token 看板二期与旧采集体系退役

关联 [#310](https://github.com/PancrasDuan/lifespace/issues/310)、[ADR 0026](0026-worker-db-responsibility.md) 与 [ADR 0038](0038-tokscale-submit-upload.md)。非生产开发已批准，生产待决策。

## 决策

保留一期 CLI 上传契约和三张原始表。旧五表与新表的粒度和来源不同，禁止拼接两套历史。以新表为唯一看板来源。旧设备登记、匿名直连、旧采集器及分发任务一并退役，取代旧 ADR 中关于这些入口的约定。

获准账户共用 Token 数据。浏览器通过同源 GET /api/token/raw 读取，Worker 核对 Access、来源与当前账户，禁止缓存。只用服务端密钥调用无参数稳定函数 tokscale_dashboard_read，在一个快照内取得设备、日明细、日活动和服务器时间。Worker 用 Zod 校验并仅输出看板字段。浏览器在内存中筛选计算，见[口径](../token-frontend.md)。原始响应超过 32 MiB 时请求失败，不截断统计。

## 生产门禁

1. 单独批准后核对 main、部署和迁移基线。预计停机 5–10 分钟。封住新旧写入口，停止设备定时任务和重试，排空在途写入。旧采集器可直连数据库，不能只停网页。
2. 仅通过 Supabase MCP 导出旧五表和受影响对象定义、权限、约束、RLS、索引、迁移历史，核对行数与哈希并验证隔离恢复，或核验经批准的停写后平台恢复点。保存三张新表基线。无可恢复证据则停在此步。
3. 仅通过 MCP 执行[单事务迁移](../../db/token/migrations/20261225010000_tokscale_dashboard.sql)，核验迁移历史、三表数据和权限、两个 service_role 函数、零匿名入口。合并部署后撤销 registrations/start 和 registrations/claim 两条例外，保留一期上传例外。
4. 核对部署 SHA、Access 和看板、双机上报及读回，再恢复流量。结果未知先查回执，不盲目重跑。异常保持停写，获批后按恢复点恢复旧对象、版本与配置，核对新表及新事实，禁止覆盖新增数据。
