# 前端 SDK 管理认证，Worker 验证准入

> #261 已上线：[ADR 0027](0027-cloudflare-access-auth.md) 替代本文的认证运行时决策；#263 [ADR 0028](0028-retire-supabase-auth-and-oauth-grants.md) 永久退役旧认证，本文仅留存历史依据，不用于恢复旧认证。

LifeSpace 复用既有 Supabase 项目，决策时显示名为 `personal_os`；现名及项目定位方式见 [认证配置](../auth-setup.md#配置)。前端固定使用 `@supabase/supabase-js` 管理邮箱密码注册、登录、验证、恢复及自动续期；Worker 不接收 refresh token、不转发续期、不保存会话。认证规格见 [#33](https://github.com/PancrasDuan/lifespace/issues/33)，页面采用已确认的 [B 原型](https://github.com/PancrasDuan/lifespace/tree/codex/33-auth-prototype/docs/poc/auth-prototype)。

## 准入与撤销

- 网页外壳公开，业务界面需通过 `/api/auth/me`。业务 API 每次在线调用 Auth `/auth/v1/user`，校验普通用户、已验证邮箱、有效 `session_id` 及当前白名单；准入结果不缓存。身份无效返回 401，非白名单返回 403，配置或认证服务故障返回 503，均拒绝受保护访问。
- `GET /api/horoscope` 与其他业务 API 使用同一在线鉴权和白名单检查，缓存命中也不例外。未登录返回 401，非白名单返回 403，认证配置或认证服务故障返回 503；这些情况下不读取 `HOROSCOPE_KV`、不加入在途回源、不改变限流状态，也不写入 `HOROSCOPE_KV`。鉴权成功后才校验参数并读取当日缓存；未命中才加入在途合并或请求 ALAPI。`HOROSCOPE_KV` 读故障停止回源，损坏或过期缓存不能当作命中。HTTP 响应仍为 `no-store`。
- `Before User Created` HTTP Hook 校验 Standard Webhooks 签名、时间戳和原文，按同一白名单限制账户创建。Supabase 项目必须启用此 Hook，才能覆盖直接注册接口。
- 白名单按完整邮箱规范化匹配，保存在独立 Cloudflare KV namespace 的 `AUTH_KV` 绑定、键 `AUTH_ALLOWED_EMAILS` 中，值为逗号分隔邮箱；网页会话、注册 Hook 与 Agent 鉴权每次请求异步读取当前值，不做进程内白名单缓存。binding 缺失、键缺失、读取异常、空值或任一非法邮箱均返回 503；不得回退旧 secret 或默认放行，名单外返回 403。名单不进入前端、Git 或公开配置接口。
- Cloudflare KV 为最终一致存储，写入或移除通常在当前边缘位置立即可见，但其他位置可能继续读到旧值，最长约 60 秒或更久。因此“移除后立即拒绝”应表述为“KV 传播后拒绝”，包括星座运势的缓存命中。不收回已返回的数据或回滚在途请求。
- 不设置固定登录期限。不同浏览器可同时登录，同源标签页共享 SDK 存储。SDK 负责续期及并发协调；业务读取仅在明确过期时续期并重试一次，撤销和拒绝准入不能通过刷新绕过。
- 当前浏览器退出使用用户 JWT 执行 `local` 撤销；密码恢复先更新密码，再执行 `global` 撤销。核对远端撤销成功后才清理 SDK 本地状态，避免普通 `signOut` 忽略部分错误。远端确认后本地清理失败的重试只完成清理；清理请求和 SDK 存储删除均核对对应 token，旧退出响应不能清理新会话。密码已更新而撤销失败时只重试撤销，刷新页面保留本标签页的待撤销标记。
- 刷新等待时显示不含业务数据、不可交互的每日首页骨架；注册验证回跳优先在线验证已有会话，通过后进入首页。密码恢复仍走专用重置流程。
- 轻量入口并行获取公开认证配置与加载应用。前端仅共享同一 token 进行中的准入请求，完成后不缓存结果；退出、凭据变化与页面卸载取消旧检查，后续聚焦仍在线验证。
- 收到准入失败后卸载业务界面、清空 React Query 数据，保留首页地区等已有浏览器设置。认证服务故障不删除 SDK 会话，允许恢复后重试。

## 接入边界

浏览器仅获得项目 URL 和 publishable key；现有业务服务端密钥与数据库读取仍在 Worker。生产静态资源设置 CSP，禁止外部脚本并仅允许连接当前 Auth 项目；更换项目需同步修改 `public/_headers`。

邮件由 Supabase 自定义 SMTP 接入 Resend，发信域名为 `onepeace.bbroot.com`，默认发件人为 `LifeSpace <noreply@onepeace.bbroot.com>`。Resend API Key 仅配置在 Supabase SMTP 密码字段。代码、外部 HTTP 模拟及页面用户验收已通过，生产注册邮件、邮箱确认与密码登录已通过；会话撤销及其余生产场景仍需验收，不新增付费服务或自建会话数据库。

在线会话检查依据 [Auth 服务端源码](https://github.com/supabase/auth/blob/4eee58f296d9698a1c2c0ae14d7a0b379c7622d3/internal/api/user.go)，SDK 行为依据固定安装版本及 [SDK 源码](https://github.com/supabase/supabase-js/tree/0ea16af3ebb488ae4ca62925cc24cfb92602b6f6)。实际接入验收仍须证明撤销后的未过期 token 被本站 Worker 拒绝。

退出失败按会话读取、远端请求、本地清理和会话变化区分。浏览器诊断仅记录固定阶段、允许的异常类型与 HTTP 状态，不记录凭据、邮箱或原始错误。
