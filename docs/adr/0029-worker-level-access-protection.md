# 单一 Cloudflare Access Application 的 Worker 级边缘保护

状态：Accepted（#265 隔离验收与生产原地切换、用户网页及 MCP 功能验收通过；详细证据及保留未验证项见[发布方案](../architecture/265-worker-access-release-plan.md)）。

延续 [ADR 0027](0027-cloudflare-access-auth.md) 的单一 self-hosted Access Application、邮箱准入 policy、OTP、Managed OAuth、固定 issuer/AUD、普通用户校验与显式邮箱至原 owner UUID 映射。仅将现有 Application 的唯一 hostname destination 原地改为该 LifeSpace Worker 的 `worker` destination；不创建第二个 Access app 或账户级保护，不增删准入者或调整会话时长，不改变生产 Worker、主业务 origin、资产、业务、数据库或设备协议。

现状 hostname 配置已经过生产验证，保留它没有本轮切换/维护与 OAuth 再验证成本，但新增每个关联入口都需人工补充并验证相应保护。Worker 级保护一次性承担平台兼容、回退和维护验证成本，减少未来新增关联入口遗漏边缘鉴权的风险，不增加日常独立名单/认证服务的维护成本；若实测不兼容则保留现状，不采用第二应用或账户级规则。[Cloudflare Access 层级](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#understand-access-hierarchy) 仍使更具体的 hostname/path Application 优先，因此新增入口时仍应核对关联关系及覆盖规则。关闭的 workers.dev/preview 不因此启用。当前 Worker 的 MCP 为 HTTP POST，不采用 [Worker 级 Access 当前不支持的 WebSocket](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-one-worker)。

边缘准入不等于业务访问。保留现有 `ACCESS_APP_ORIGIN` 固定单一业务 origin；即使获准访问账户登录新增域名，受保护静态资源可以送达，但正常 REST/MCP 业务请求仍被 Worker 拒绝。继续验证签名 assertion、owner 和浏览器写入边界，不依赖 `ctx.access`（[Static Assets 限制](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations)）。两个精确 device start/claim 的公开 path overrides 随 destination 保留，可能绑定到新增关联域名的同路径；Worker 仍只在固定业务 origin 接受原机器 POST，不扩大到其他路径、方法或业务 origin。未来增加可用业务 origin 须另行确认。

真实隔离 App 已验证同一 ID/AUD/策略及 OAuth 配置原地切换和恢复 hostname，真实主站登录及新增域名拒绝业务；MCP 连续调用、撤销和重新授权、hostname 回退后的网页和 MCP 由用户功能验收，逐 token 报文未独立验证。用户明确接受真实客户端功能验收和实际配置、HTTP、身份 trace 作为本次生产前隔离验收标准，保留协议级未验证项；不能从平台 schema 或 metadata 推断所有 OAuth 生命周期事件已验证。临时资源已获授权清理。#263 完成后用户另行授权生产迁移，生产同 app ID/AUD/策略、OTP/OAuth 与 Worker 制品均保持。若实际切换不保持单一 AUD 或认证边界，暂停流量并恢复切换前的 hostname 配置，绝不重新启用已按 [ADR 0028](0028-retire-supabase-auth-and-oauth-grants.md) 退役的旧认证。
