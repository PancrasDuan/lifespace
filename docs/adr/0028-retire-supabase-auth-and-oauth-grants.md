# 永久退役旧 Supabase 登录与自建 MCP OAuth

状态：Accepted（#263，#261 已生产验收，用户明确确认永久清理旧认证资源）。

替代 [ADR 0027](0027-cloudflare-access-auth.md) 中保留旧认证资源以受控回退的决定，不改变 Access 准入、身份映射、业务 owner 或设备协议。旧 Worker OAuth KV 已永久删除，旧白名单键及注册 Hook secret 已清理，不能用旧 Worker 或恢复旧授权建立会话。继续留存无调用者的旧授权表及 RPC 会保留不再需要的写入口和客户授权信息；因此在受影响对象可恢复加密归档、隔离恢复核对之后，以单事务前向迁移删除 `public.agent_oauth_grants` 和仅服务该表的五个精确签名函数，不改写历史迁移，不级联。归档只供隔离审计／恢复演练，不得恢复旧凭据或生产 active grants。

保留 `auth.users` 及全部业务/设备记录、当前业务 RPC、Supabase keys、Access 和 `AUTH_KV` 当前映射。Supabase Auth 配置与旧专用 SMTP 单独核实；先关闭公开注册再移除旧 Hook，不改动共享发信资源。此项不授权删除用户或关闭整个 Auth 服务。

相较永久保留旧对象或仅 revoke 所有旧 grant，本方案接受失去旧认证回退路径，并消除已废弃数据库入口；相较全库重建或关停 Supabase，影响边界只限旧资源。失败在提交前整体回滚；提交后只使用经验证的当前 Access 版本及前向修复。实施、备份、停写、发布和验收门禁见 [#263 发布方案](../architecture/263-auth-retirement-release-plan.md)。
