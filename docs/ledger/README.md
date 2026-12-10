# 财务与账单

正式财务页 `/finance`，使用 [Access 账户](../auth-setup.md) 隔离交易账户及余额、普通收支、退款和转账。领域语言见 [CONTEXT.md](../../CONTEXT.md#账单术语)，退款不改原支出，转账两侧原子创建/删除，结果未知时保留原请求与回执语义。

| 内容 | 入口 |
| --- | --- |
| 公开字段、接口、错误与恢复 | [API](api.md)、[共享契约](../../src/shared/ledger.ts)、[MCP](../agent-mcp.md) |
| #260 四层职责与固定提交 | [四层边界](four-layer-boundary.md)、[ADR 0026](../adr/0026-worker-db-responsibility.md) |
| 实现及迁移 | [页面](../../src/ledger/)、[Worker](../../worker/ledger.ts)、[DB](../../db/ledger/) |
| 隔离验证 | `npm run test:database -- --ledger`；[runner](../../tests/support/run-planning-database.mjs)、[CI](../../.github/workflows/ci.yml) |
| 历史字段清理与维护 | [旧账户名称列清理](account-name-cleanup.md)、[维护 SQL](../../db/ledger/maintenance/README.md) |
| 确认的视觉依据 | [流水原型](prototype-design.md)、[账户原型历史](../financial-accounts/accounts-prototype.md) |

首版 [#90](https://github.com/PancrasDuan/lifespace/issues/90)／[PR #95](https://github.com/PancrasDuan/lifespace/pull/95)，后续余额、转账与账户治理见相应 [ADR](../adr/)；旧规格、评审与历史测试证据见 [历史索引](../history.md)。

#275 退役旧两表 `ledger-delete.sql` / `ledger-refunds.sql` 测试副本（[原固定路径](https://github.com/PancrasDuan/lifespace/tree/390fdf2480e915609157727ef2949b3c368eecd8/tests/database/legacy)）。现行 [SQL](../../tests/database/ledger.sql) 保留父子事实、同一删除时间、禁止恢复/物理删除；[删除 HTTP](../../tests/api/ledger-delete-database.test.ts) 覆盖版本、原回执、已单独删除退款的幂等重试、父/子不可见、冲突与回滚；[退款 HTTP](../../tests/api/ledger-refunds-database.test.ts) 覆盖全退前后重复请求、金额、跨账户与浏览器角色权限。旧版安装 SQL 和实际升级/恢复脚本未删除。
