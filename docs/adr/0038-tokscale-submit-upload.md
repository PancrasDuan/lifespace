# 官方 Tokscale 上传与原始日明细

**状态：一期方案已确认，生产启用待批准。** 关联 [#308](https://github.com/PancrasDuan/lifespace/issues/308) 与 [ADR 0026](0026-worker-db-responsibility.md)。

## 决策

为省去自建采集器的分发和升级，先接收官方 `@tokscale/cli@4.27.2` 的 `tokscale submit`，积累可核对的原始数据。两台设备各设稳定且不同的 `TOKSCALE_DEVICE_ID`，执行 `tokscale config set timezone Asia/Shanghai`，服务端原样使用上报日期。

- CLI → Worker。通过 `TOKSCALE_API_URL` 和 `TOKSCALE_API_TOKEN` 接入。仅 `GET /api/auth/token`（含 sync 查询）与 `POST /api/submit` 在 Access JWT 前处理。核对目标 origin，允许 CLI 省略 Origin。Worker 用 `TOKSCALE_SUBMIT_TOKEN` 恒时比对 Bearer，未配置返回 503。共享凭据允许写入任一设备，设备 ID 仅作分组键，凭据不授予看板或账户访问权。
- Worker → RPC。限制 JSON 为 10 MiB，校验核心字段、合法日期和安全数值。每天只接受一项贡献，按 client 归组，保留模型数组顺序、费用来源及扩展字段。响应按本次明细汇总五种 Token 分量和费用，仅在 RPC 确认后生成 submissionId。该 ID 仅标识本次成功响应。
- RPC → DB。仅 service_role 可执行 `public.tokscale_submit_upsert(text,text,text,jsonb,jsonb,jsonb)`。同一事务刷新 `token_private.tokscale_devices` 心跳与最新元数据，按设备、日期、client 替换 `tokscale_daily_clients`，按设备、日期替换 `tokscale_daily_activity`。未提供时长存 NULL，零值保留。三表均启用 RLS，撤销 public、anon、authenticated 权限。
- 同键以最后一次提交为准。JSONB 或时长相同则跳过日行更新，两个时间戳均保留。缺席的日期和 client 不删除，支持全量后用 `--week` 局部更新。空数组只刷新设备。任何一步失败整体回滚。

## 发布与后续

迁移仅新建上述三表、关联约束、主键索引和一个函数，仅设置新对象权限。旧链路可继续使用，纯新增可免停机。上线前需单独确认紧急停写授权，通过 Supabase MCP 核对基线、迁移历史并单事务迁移，配置 Worker Secret，部署后仅为上述两个精确路径新增 Access Bypass。异常时先撤销两条新例外停写。已有真实写入须保留并另行决策。确认无新事实且获准清理时，按上述签名删除新函数，再依次删除两张日表和设备表，核对迁移历史。

一期保留原看板、旧采集器、旧表、旧 RPC 与旧 Access 例外。二期核对真实数据后另行批准切换看板和退役旧体系，按破坏性迁移要求停写和备份。
