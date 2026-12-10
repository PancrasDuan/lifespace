# MCP scope 业务白名单由 Worker/共享 schema 管理，数据库仅约束稳定结构

> #261 已上线：[ADR 0027](0027-cloudflare-access-auth.md) 替代本文的认证运行时决策；#263 [ADR 0028](0028-retire-supabase-auth-and-oauth-grants.md) 永久退役旧认证，本文仅留存历史依据，不用于恢复旧认证。

> 本稿为 [四层逻辑架构 ADR 0026（原则已确认）](0026-worker-db-responsibility.md) 的 MCP 具体案例方案，2026-12-02 用户已批准本地实施。Worker 是 scope 业务权威，RPC 是受控 grant 访问与事务组织层（持久化、兑换、撤销），DB 是稳定结构与一致性底座；不得将本稿单独视为全项目最终范围。

**状态：Accepted（本地实施已授权；合并、迁移与生产发布待授权）。** [专项 Issue #254](https://github.com/PancrasDuan/lifespace/issues/254)（关联总任务 #251）；详见[方案与发布门禁草案](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/mcp-oauth-scope-governance.md)。

## 背景与决定

#231、#249 新增 MCP scope 均需原位扩展 `agent_oauth_grants.scopes` CHECK，现有数据库具体名称/项数与共享注册表重复，令普通工具权限迭代常态化触发数据库迁移。保留 `text[] NOT NULL` 及稳定结构 CHECK（32 项、每项 64 ASCII 字节、标准一维、非空、无空/NULL 元素、固定标识语法，与已发布权限项数无关），不再硬编码业务名称；`src/shared/mcp-oauth.ts` 与 Worker 固定 scope/tool 映射是业务合法性权威。DB/RPC 可存储结构合规的未知值，不代表用户同意或可签发/使用；只允许受信 Worker 创建授权。Worker 严拒重复的已存业务集合。

继续采用 [ADR 0012](0012-mcp-oauth-grants.md)、[ADR 0015](0015-retire-legacy-mcp.md) 的独立 OAuth、固定 issuer/resource、PKCE、owner、在线主库 grant/准入、原子 code 消费、token/grant/当前 allowlist 交集、撤销及在途边界，禁止旧连接自动增权和 legacy 恢复。继续沿用 [ADR 0024](0024-adventure-mcp-phase1.md) 的固定业务工具和单动作 RPC；本 ADR 实施并迁移成功后，仅替代其**未来普通新增 scope**需同步扩 CHECK 的策略，不改历史迁移与用户已确认的权限。

未知/异常授权整体 fail-closed，严格认证 schema 与仅用于本人历史/撤销的结构视图分开；管理状态以当前 Worker 判定为准，撤销不依赖当前枚举，DB 提交先于 KV 清理。禁止通过加入注册表把历史异常记录转化为合法权限。首次启用从未发布的新名称需核对全部当前存量无碰撞、旧有效授权合法，并在排空写入的互斥发布窗口内完成与候选 SHA 绑定的部署；标识语义不得复用或隐式扩大。回退后的再次启用须按不可变授权事实对账，数据库恢复/导入也必须验证来源与之后的撤销、兑换、有效期、provider 绑定、账户删除事实；无法证明时保持入口关闭，不重新赋予旧记录使用资格。若门禁或信任边界不能满足，则保留原枚举 CHECK 方案，不放宽授权。

## 取舍与后果

维持现状保留数据库名称独立校验但继续重复迁移；动态权限表、配置中心或生成 SQL 仍增加发布同步/运维复杂度；完全无 CHECK 降低数据完整性。选择稳定约束 + Worker 业务严格校验 + 可审计启用门禁，信任边界是独占的服务器授权写入口及受控运维，而非让 DB 自行证明同意。

一次原位约束迁移，仍按原位变更要求备份、恢复演练、停流与单事务。#251 统一候选的 Ledger/Adventure RPC 不兼容旧 Worker，故统一停止相关入口、排空后按迁移顺序执行，再部署新 Worker，通过恢复门禁后开放入口；不进行 W1/D0 或 W0/D1 混合运行。此后普通 scope 增加不改 SQL/DDL/RPC，仍须评审权限和名称启用门禁。恢复旧安全契约需旧约束、数据兼容及独立授权。含新 scope 的合法历史不能无条件缩回旧枚举约束；较早治理 Worker 可显示/撤销而不得使用不理解的整条授权，优先保全历史和前向修复，无法证明安全时关闭接入。任何数据重写、破坏性回退、生产操作须另获用户授权。
