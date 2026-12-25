# 认证接入与验收

网页与 MCP 由同一个 Cloudflare Access 应用准入，使用邮箱验证码和 Managed OAuth。Worker 核验可信 assertion 后，用管理员预配的邮箱映射原业务 owner。旧 Supabase 登录、自建 OAuth、旧名单键与 grant 永久退役，不能作为回退。Token 二期仅保留官方 CLI 的 /api/auth/token 和 /api/submit 两条机器例外。看板查询必须通过 Access，旧登记例外按 [ADR 0039](adr/0039-token-dashboard-v2-and-retire-legacy-collector.md) 在发布时撤销。

- [ADR 0027](adr/0027-cloudflare-access-auth.md)：认证与身份映射。
- [ADR 0028](adr/0028-retire-supabase-auth-and-oauth-grants.md)：旧认证退役。
- [ADR 0029](adr/0029-worker-level-access-protection.md)：Worker 级保护。
- [#261、#263、#265 既往发布证据](history.md#认证与-mcp)；管理准入、映射、更换邮箱或撤销会话须遵循上述决定及项目发布门禁，禁止在文档/日志公开真实名单和凭据。

## 配置

现有 Supabase 项目显示名为 `lifespace`（曾用名 `personal_os`）；以 [wrangler.jsonc](../wrangler.jsonc) 的项目标识确认。它仍承担现有业务持久化，并非网页登录服务。开发配置参照 [模板](../.dev.vars.example)，服务端密钥只在受控环境保存。生产 Supabase 查询、迁移与备份按 [AGENTS.md](../AGENTS.md) 仅通过受控 MCP；不以旧认证文档重开登录、Hook 或 grant。

本地自动验证使用合成身份与隔离数据库；生产配置读回和真实用户登录／授权验收另行记录。

## 现行 Cloudflare Access 会话配置

**核验日期：2026-12-09（UTC）。** 网页与 MCP 使用同一现有 self-hosted Access 应用（Worker 级保护，见 [ADR 0029](adr/0029-worker-level-access-protection.md)）；不再使用 Supabase 登录或自建 MCP OAuth。以下是平台实际读回的现行配置，不是仓库代码中的默认值。

| 配置项 | Cloudflare 字段 | 变更前 | 当前 |
| --- | --- | --- | --- |
| Zero Trust 全局登录会话 | organization `session_duration` | 未显式设置（默认 24 小时） | `720h`（30 天） |
| 网页应用会话 | application `session_duration` | `24h` | `24h` |
| Access Policy 会话 | policy `session_duration` | 继承应用 | 继承应用 |
| MCP OAuth Access Token | `oauth_configuration.grant.access_token_lifetime` | `15m` | `15m` |
| MCP OAuth Grant Session（Refresh Token 授权会话） | `oauth_configuration.grant.session_duration` | `336h`（14 天） | `8760h`（365 天） |

- 网页：应用 JWT 到期后，全局会话仍有效且通过 Access policy 检查时可签发新应用 JWT。SPA 请求可能收到 401，此时刷新页面或使用现有重新登录入口即可尝试续期；全局会话到期仍须重新进行身份认证，日常刷新不会无限延长全局会话。全局设置为账户级，也影响同一 Zero Trust 账户的其他 Access 应用。
- MCP：支持续期的客户端以 Refresh Token 换取新的短期 Access Token，Cloudflare 在续期时重新评估 Access policy。延长的是授权会话，不是单枚 Access Token；新授权按新配置签发，既有会话是否追溯延长未验证，不主动撤销或强制重新授权。
- 仍由 Worker 校验 Access 签名 assertion、有效期及现有身份映射；不因延长时长改变准入、owner 隔离、主动撤销机制或设备采集协议。

参考 Cloudflare 官方 [Session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)（全局及普通应用会话最长一个月）、[Authorization cookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/) 与 [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)（Grant Session 独立于 Access Token）。

### 2026-12-09 隔离验证与生产读回

| 阶段 | 实测结果 |
| --- | --- |
| 隔离准备 | 非所属 zone 的保留测试域名创建被拒绝（HTTP 400），无资源残留。改用已核对的独立未路由临时主机名：无精确/通配 DNS、Worker route、custom domain 或匹配的 Access 应用。新建临时 self-hosted Access 应用，不附加 policy、不创建 DNS 或 Worker，不接触真实数据。 |
| 隔离配置 | 基线 `24h / 336h / 15m`；仅修改 OAuth Grant Session 为 `8760h`，PUT 成功，随后独立 GET 读回 `8760h` 且 Access Token 仍为 `15m`。删除本次临时应用后再次查询，临时应用、DNS、Worker custom domain 残留均为 0。 |
| 生产更新 | 获用户明确授权，15:37 UTC 前后首先原地更新现有应用的 OAuth Grant Session，再仅 PATCH Zero Trust organization 的 `session_duration` 为 `720h`。两次独立生产 GET 读回与目标一致；除时长及更新时间外无非预期差异，原应用 ID/AUD、唯一 Worker destination 与两个原例外、可复用 policy（原两邮箱规则）、其他应用配置和 Worker 部署均不变。 |
| 线上只读核验 | 变更前后未携带凭据的 `GET /`、`GET /api/auth/me`、`GET /api/agent/mcp` 均为 401，`GET /.well-known/oauth-authorization-server` 均为 200，四项与基线一致。 |

结论：**平台接受且持久化一年 MCP Grant Session，生产会话配置已生效。** 本次为外部配置变更（`deploy: N/A`），未停流、未修改源码/数据库、未主动撤销会话。隔离验证的是时长配置的接受与读回，不代表已实际观察 365 天的 Refresh Token 生命周期；未执行真实 OAuth token 换发、既有授权追溯延长、用户真实网页/MCP 登陆操作或业务写入验收。

旧认证的原始配置和验收仅供追溯，见 [固定历史索引](history.md#认证与-mcp)，不得作为操作说明。
