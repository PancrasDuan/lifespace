# 认证接入与验收

> #261 现行认证见 [单一 Access 方案](architecture/261-access-design.md) 和 [发布门禁](architecture/261-access-release-plan.md)。本文的现行会话配置如下；其余旧登录、OAuth grant、scope、配置与历史验收仅用于旧版历史追溯，不适用于现行运行时，也不得用于重新开启旧认证。#263 永久退役边界见 [ADR 0028](adr/0028-retire-supabase-auth-and-oauth-grants.md)。业务工具或资料的非认证内容仍有效。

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

## 旧认证历史记录（已退役）

代码、模拟流程与页面用户验收已通过。邮件采用 Resend，发信域名为 `onepeace.bbroot.com`；用户已确认保存 SMTP 与注册 Hook 配置，`SUPABASE_PUBLISHABLE_KEY` 与 `AUTH_HOOK_SECRET` 两个 Worker 认证项已核验为 Secret。PR #38 已合并并发布；真实注册邮件、邮箱确认和密码登录已通过。其余生产验收见下文。

## 配置

现有 Supabase 项目显示名为 `lifespace`，曾用名为 `personal_os`。在控制台按仓库 [wrangler.jsonc](../wrangler.jsonc) 中 `SUPABASE_URL` 的项目标识确认同一项目，再配置该项目的认证与密钥。

1. 在该项目启用邮箱密码认证与邮箱确认。保持多会话可用，不设置固定登录期限，关闭匿名登录及未使用的登录方式。
2. 配置 Site URL 为 `https://lifespace.onepeace.cc.cd`，允许回跳 `/auth/callback` 和 `/auth/reset`；本地调试只添加所用回环地址，不使用宽泛生产通配地址。PKCE 邮件链接应在发起注册或恢复的浏览器打开。注册验证链接在其他浏览器打开时，可能已完成邮箱验证，但不能自动登录；使用邮箱和密码登录即可继续。
3. 将以下值保存为 Worker runtime secrets。本地使用忽略的 `.dev.vars`，示例见根目录 `.dev.vars.example`，不要把真实值写进 Issue、终端日志或聊天。`AUTH_ALLOWED_EMAILS` 不再作为 Worker secret，改由 `AUTH_KV` 读取。

| 配置 | 内容 |
|---|---|
| `SUPABASE_PUBLISHABLE_KEY` | 当前项目的 publishable key，允许通过公开配置接口下发；不能替换为 secret key 或 service_role |
| `AUTH_HOOK_SECRET` | Supabase HTTP Hook 生成的签名密钥，支持控制台给出的 `v1,` 前缀 |

4. 独立 Cloudflare KV namespace `lifespace-auth`（`fcf99c6175854fd2a850e41d81589865`）已在 Wrangler 绑定为 `AUTH_KV`；键名固定为 `AUTH_ALLOWED_EMAILS`，值为逗号分隔的获准邮箱。读取时逐项 trim、转小写并按完整邮箱匹配。binding 缺失、键缺失、空值、任一非法邮箱或读取异常均返回 503；名单外返回 403，不回退旧 secret，也不默认放行。
5. 在 Auth Hooks 启用 `Before User Created`，地址为 `https://lifespace.onepeace.cc.cd/api/auth/hooks/before-user-created`；将签名密钥配置到 Worker。启用前，客户端可绕过注册页直接调用 Supabase，所以必须完成此项才能对外开放注册。
6. 在 Supabase → Authentication → Notifications → Email → SMTP Settings 启用自定义 SMTP，使用下表配置。Resend 域名须显示 `Verified`，API Key 直接填入 Supabase 控制台，不保存到本站前端、Worker 或 Git。

| SMTP 配置 | 值 |
|---|---|
| Sender email | `noreply@onepeace.bbroot.com` |
| Sender name | `LifeSpace` |
| Host | `smtp.resend.com` |
| Port | `465`，SSL/TLS |
| Username | `resend` |
| Password | Resend API Key |

参数依据 [Resend 官方 Supabase SMTP 接入说明](https://resend.com/docs/send-with-supabase-smtp)。发信域名只用于认证邮件，Site URL 与回跳地址使用上文的 LifeSpace 网站地址。

## 白名单更新与最终一致性

网页会话、注册 Hook 与 Agent 鉴权每次请求都异步读取同一个 `AUTH_KV/AUTH_ALLOWED_EMAILS`，不在进程内缓存白名单。Cloudflare KV 为最终一致存储：写入或移除后，通常在当前边缘位置立即可见，但其他位置可能继续读到旧值，最长约 60 秒或更久；读取过旧值的位置可能更晚更新。因此应表述为“KV 传播后拒绝”，不能宣称“移除后立即拒绝”。不收回已返回数据或回滚在途请求。

更新时由获准运维人员通过 Cloudflare Dashboard 或受控 CLI 直接写入 KV，不在 Issue、PR、日志或聊天中粘贴真实邮箱。可先在 `umask 077` 的受控 shell 中把值写入 `chmod 600` 的临时文件，再执行 `npx wrangler kv key put AUTH_ALLOWED_EMAILS --path <临时文件> --binding AUTH_KV --remote`，完成后立即删除临时文件。不要把真实名单放进 `.dev.vars.example`、测试 fixture 或任何 Git 文件。

从 Secret 迁移到 KV 使用停流量窗口，不把等待传播做成发布门禁：先把现有名单写入 KV（旧 Worker 仍读 Secret，不受影响），再停止生产流量并部署只读取 KV 的 Worker。恢复流量前，从生产入口用受控探针确认已路由到新 Worker 且名单读取成功；探针失败或仍命中旧 Worker 时保持停流量并等待/重试，不回退旧 secret。该窗口只解决迁移空窗，不改变日常白名单更新的最终一致语义。

本地开发先启动一次 `npm run dev` 以创建本地 KV 状态，再执行 `npx wrangler kv key put AUTH_ALLOWED_EMAILS <示例邮箱> --binding AUTH_KV --local`；本地值只用于隔离调试。

## 发布顺序

1. 发布前确认 Site URL、两个精确回跳地址、邮箱确认开关、SMTP、注册 Hook 和其余 Worker Secret。尚未部署的 Hook 端点会拒绝注册，不能将 404 视为接入成功。
2. **先迁移数据，再停流量部署。** 由获准运维人员把现有白名单值写入 `AUTH_KV/AUTH_ALLOWED_EMAILS`，并用受控只读方式确认键存在、格式合法；不得导出或展示真实值。若无法安全读取旧 Secret，由用户从受控来源重新整理并直接写入 KV，不把值回显到终端。写入期间旧 Worker 仍读 Secret；随后停止生产流量，发布只读取 KV 的 Worker。恢复流量前从生产入口用受控探针确认新 Worker 已接管且名单读取成功，覆盖实际使用的生产域名/边缘；探针失败或仍命中旧 Worker 时保持停流量并等待/重试，不恢复旧 secret。顺序颠倒会使新代码在键写入前对全部业务请求返回 503。
3. 用户对待发布 PR 明确确认合并后，按项目流程 squash merge，等待 Cloudflare 自动发布，核对部署 SHA、`AUTH_KV` 绑定和 Secret 状态。
4. 使用用户指定的获准邮箱进行真实注册与恢复验收。真实账户密码由用户在页面输入，验证与恢复链接由用户在发起操作的浏览器打开。
5. 完成下列生产验收后关闭任务。模拟服务不用于真实密码或收信验收。

回退时在停流量窗口内恢复上一版 Worker，并保留 KV 键与 namespace；不要删除 KV 或重新引入旧 secret 作为默认回退。若 KV 写入有误，修正键值后重新探针核验。

## 验收

- 名单内注册、邮箱验证、登录回跳到现有首页；名单外直接调用 Supabase 注册也被 Hook 拒绝。
- 无凭据、过期或已撤销凭据不能读取业务 API；配置缺失和 Auth 断网返回 503，不能默认放行。
- 多标签页并发续期、休眠与断网恢复后保持正确会话；多个浏览器独立登录，退出只撤销当前浏览器。
- 密码恢复完成后，所有旧浏览器的未过期 token 均被 Worker 拒绝；撤销失败明确显示待完成，并且重试不再更新密码。
- 从白名单移除后，待 KV 传播完成，所有浏览器的后续业务访问被拒绝，已有业务界面清除；保留用户首页设置。迁移切换使用停流量窗口，不代表日常移除即时生效；传播与异地复核属于生产验收，不能用进程内替身测试代替。
- `AUTH_KV` 缺失、键缺失、空值、损坏或读取异常时返回 503；不得回退旧 secret 或默认放行。
- 检查生产静态资源、公开配置与响应中不存在服务端密钥、Hook 密钥和完整白名单；确认部署 SHA，再关闭任务。

自动模拟检查使用 `npm run test:api`、`npm run test:browser`、`npm run test:security:portable` 与 `npm run build`。它们不调用真实 Supabase、不发送邮件，不能代替上述接入验收。
