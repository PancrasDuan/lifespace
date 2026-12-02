# #251 前置运维：退役 #149/#150 遗留的 pg/Hyperdrive 角色

**完成于 2026-12-02；独立于 #251 五份业务迁移。** 用户在获知历史来源及当前状态后明确指示确认无其他用途后清理旧角色及 Hyperdrive。未授权或执行额外业务数据导出、删除或 #251 实际业务切换。

## 来源和消费方核验

- #149/#150 曾尝试 Worker → Hyperdrive → PostgreSQL；平台迁移 `20261108110124_worker_database_role` 创建受限登录角色，凭据仅交给专用 Hyperdrive。#155 回滚代码至 PostgREST，明确保留已应用迁移、数据库事实和云资源。
- 实际 Cloudflare 账户仅有 LifeSpace 一个 Worker；当前 settings、100% 活跃版本 v117 无对应 binding；workers.dev/previews 关闭。仅一个 Hyperdrive 使用旧角色；当前正式 Worker 由 Supabase API 访问数据库。
- PG 角色无拥有对象、其他数据库依赖、default ACL、继承其他角色或会话；旧统计 77 条，最后新增统计项于 2026-11-09，前后抽样累计调用保持 5058，可用近 24h 日志无匹配。统计不当作无限期精确审计。
- 原对象为 8 个仅属于该角色的 RLS policy、15 项表级 ACL、39 项列级 ACL、24 项函数 ACL、1 项数据库、1 项 schema ACL 及 postgres 管理成员记录。没有改动其他角色、policy、业务数据或 Token。

## 受控执行

| 阶段 | 结果 |
| --- | --- |
| 精确目录快照及配置恢复 | 角色属性、成员、相关 ACL/policy 与 Hyperdrive 非凭据配置保存在本地忽略、访问受限目录 `.cache/251-role-retirement/`。合成 PG 演练未知授权拒绝并回滚、成功退役、保持其他业务定义和合成事实、配置恢复及再次退役；仅合成库托管专有 grantor 表现归一（生产 guard 精确）。原密码未获取或恢复；重新启用须另行授权创建新凭据。 |
| 固定维护脚本及双轴评审 | `bfc8c208aa7502ca04ef2b1de4d00c38f6a9af39`，23,291 字节，SHA-256 `da0f4acd55caca513f9d9e2980def4f7191b220c661bff5e6a4dbf057dbbf964`，规范与需求轴无代码阻断。[原样文件](../../db/maintenance/20261202030000_retire_legacy_worker_database_role.sql)。不在 fresh-install 业务链执行。 |
| 退役旧 Hyperdrive | 生产无使用方及版本未变的 guard 后，单独删除旧配置，平台返回 success，剩余匹配 0。 |
| 退役数据库角色 | 重核实际目录与固定前置完全一致、会话 0、统计未变化；原样完整单事务执行，成功。平台主记录 `20261202021900_retire_legacy_worker_database_role`（72→73），不改旧迁移历史。 |
| 后置核验 | 角色、连接、专属策略均 0；15 表、114 函数、所有非目标目录/有效授权事务内断言通过，已盘点业务表 RLS 未关闭、普通角色未获新 RPC 权限；复核 172 非退役字段、56 索引、6 用户触发器、15 表目录和本地现行历史基线一致，两个既有历史 Adventure helper 函数体差异仍如实单列（在未来 #259 删除），Ledger 日期约束差异仅 UTC 展示。 |
| 生产服务 | 旧 v117 仍占 100%，无停流、合并或部署，WAF v4 无规则；首页、Adventure、财务及 OAuth 两个公开 metadata GET 均 200。未以真实账户执行认证写入验收。 |

事务不删除业务表、函数或数据，不用 DROP OWNED/CASCADE，不修改 service_role、Token 或当前 Worker。仅精确注销对应旧访问资源。Hyperdrive TLS CA 等未获准额外资源不删除。

## 与 #251 上线的关系

历史直连角色风险已闭环，#251 五份迁移及其文件哈希不变。维护操作新增一条平台历史记录，应以 73 条作为此时生产基线。#251 的生产完整可恢复业务备份以及正式迁移停流、发布和真实验收仍为独立门禁；本次角色 ACL/policy 恢复材料不等同完整生产数据库备份。
