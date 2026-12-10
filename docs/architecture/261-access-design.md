# #261 单一 Access 身份边界

> 历史 #261 初始设计，已由 ADR 0028/0029 更新退役与保护边界；现行会话见 [Access](../auth-setup.md)。

状态：用户已确认目标架构及本地实施；隔离平台验证、合并及生产变更未授权。基线 `a5908ee5f1af7fd20b366885a518942c5a0cfb29`（#260 已合并）。交付分级：需确认（认证、权限、公开接口、外部配置）。

## 目标、取舍和范围

现有浏览器 Supabase SDK 登录、注册、恢复和在线 `/auth/v1/user` 与 MCP 独立 OAuth provider、grant RPC、七项 scope、OAuth KV 形成两套认证。Access 统一身份准入和会话，Worker 仍是可信业务身份、权限和输入的唯一权威，RPC/DB 之业务决策、固定动作、事务、回执、数据、ACL 与 owner 不变（ADR 0026）。保留原 MCP 18 个工具、协议及工具描述，不扩大为任意 RPC。保留 Token 独立设备令牌及双机器入口。

| 选项 | 取舍 |
|---|---|
| 保持两套 | 已知客户端可用，但继续双重登录、名单、授权、维护和独立撤销。 |
| 单 Access Application（选定） | 统一名单及 OTP，Access 托管 OAuth；本地只验证 assertion 与映射。真实客户端及 Beta 能力必须先验证；旧凭据重新授权；原细粒度授权与撤销能力不再等价。 |
| 分应用/自建代理 | 可分权限但重建独立边界，违背已确认同一应用范围和简化目标，不采用。 |

已确认图：[迁移](../design/lifespace-access-migration.svg) `4c9be71a715dd40d6dd0940b24baaae201bfed718aa4d557e2ef5d761ae5560f`、[流程](../design/lifespace-access-web-mcp-flow.svg) `ba4ef41a8eee7ec17424b4bcf0cfbcf38995654d3aed160df199047d9b7e8af3`。原件保留，不作为业务页面重设计依据；2026-12-06 用户修订图中 Cloudflare UUID → 原 UUID 的映射箭头为已验证邮箱 → 原 UUID（其他结构不变）。流程中的同一 JWT 指相同类型及信任边界，不要求两个请求的 JWT 字节一致。

## 官方能力核对（2026-12-06）

- [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) 可用于 self-hosted；[API schema](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/create/) 标为 Beta，要求客户端支持 RFC 8707。由 Access 提供挑战及 discovery、授权码、token、可选 DCR；客户端持有不透明 access token，Access 向 origin 发送签名 assertion。不要同时运行自建 OAuth；不自行实现 metadata 或透传用户 token。隔离验证 discovery 实际返回的 issuer、protected resource、PKCE S256、注册方式、精确回跳（含实际 loopback/custom scheme）、resource 参数及 refresh。[MCP 2025-11-25 Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) 要求客户端核对 PKCE metadata 与 S256，并包含 `resource`；Cloudflare 指南并未在正文列出真实 `code_challenge_methods_supported` 或全部 discovery 字段，需实际读取。不能仅从文档推断 WorkBuddy/Codex 等实际客户端兼容，也不声称已验证 refresh rotation。
- [OTP](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) 可作为唯一登录方式，允许邮件地址无需 Cloudflare 用户账户；新组织可能需要显式添加。仅配置批准的完整邮箱，无 Everyone 或 service auth。
- [应用 JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/) 为 RS256、普通用户有 `sub` UUID 与已验证邮箱，服务身份无普通用户 sub；移除用户再加入会改变 sub。固定 team issuer、单 AUD，不以 JWT 自报地址选择公钥。使用 [JWKS](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 与 `jose@6.2.19`（MIT，Worker WebCrypto； npm 元数据和 lockfile 核对，项目官方当前 6.x 维护分支）；验证 JWKS 轮换、网络及未知 key，失败拒绝，不自编签名算法或接受未验证 claims。可替换适配层，不替换安全语义。[Static Assets](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations) 的内部 router 不转交 `ctx.access`，故显式验证 `Cf-Access-Jwt-Assertion`。
- 同一 self-hosted hostname destination 使用 `overrides` 两条 `behavior: public` 精确路径，无通配；[API schema](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/get/) 明确非通配 override 不隐式覆盖子路径。实际 Worker 还核对配置的精确目标 origin，只开放 POST `/api/token/registrations/start`、`/api/token/registrations/claim` 原协议；审批/看板仍认证。不开放整段 `/api`。生产仅一个批准域名，关闭 workers.dev 与 preview，核对其他路由/资产/服务绑定。平台规范化、CORS 及实际路径匹配须在隔离环境验证。
- [会话管理](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) 中浏览器应用 token 到期由有效全局会话和当前 policy 决定是否重新签发；AJAX 使用 `X-Requested-With: XMLHttpRequest`，开启 401 而非登录 HTML。OAuth 刷新时重新查 policy；grant lifetime 到期再登录。时长待实际配置，不固化图示。Access logout 会影响用户跨应用会话（并有传播时间），不等价原当前浏览器退出；不能声称单一 MCP grant 立即撤销或网页退出必然撤销 OAuth token。名单移除结合 Access 撤销；实测存量 cookie、OAuth token、refresh、重新登录与撤销时限。紧急时关闭应用入口，不依赖自然过期。

## 契约

1. Worker 只信任签名验证后的 assertion，固定 Worker runtime 配置 `ACCESS_ISSUER`、`ACCESS_AUD`（required，不将猜测的生产配置写入仓库）；`ACCESS_APP_ORIGIN` 固定为该环境批准的站点 origin；验签 RS256、签名 payload `type=app`、issuer、单应用 AUD、必须有整数 exp/iat、非空 sub/email；JOSE header `typ` 按 [RFC 7519 §5.1](https://www.rfc-editor.org/rfc/rfc7519#section-5.1) 可省略，若存在必须为 `JWT`；nbf 若存在必须有效，零时钟宽容，iat 不得晚于当前时间且 exp>iat；kid 非空，必须验证签名。真实隔离 OTP 登录中，原强制 `typ` 检查在 `jose` 的 `typ` claim 校验返回 `check_failed`，因此按标准兼容该可选元数据；业务 token 类型仍严格要求签名 payload `type=app`，不接受其他明确 header 类型或全局会话/service 身份。JWKS 请求 5 秒超时、请求局部 resolver，不保留跨请求旧签名密钥及普通用户身份。缺凭据 401；非法 401；已验证但无匹配记录（含合法空数组）403；配置/JWKS/KV 异常、映射键缺失或结构不合法 503。认证先于业务服务、缓存和 RPC；固定错误不包含 token、邮箱或原始异常。仅 Access 边缘执行准入名单，不同步第二份名单。
2. `AUTH_KV` 新键 `ACCESS_EMAIL_OWNER_MAPPINGS`：受控 JSON 数组 `[{"email":"user@example.com","ownerId":"<原业务 UUID>"}]`（数组使重复邮箱可拒绝，不依赖 JSON 对象重复键覆盖行为）。只接受完整、合法、小写规范邮箱及规范 UUID，拒绝重复邮箱或 owner；在上述 JWT 验证全部通过后按签名邮箱的小写值精确匹配，不进行别名、加号或域名折叠；缺失拒绝。管理员从现有白名单与旧已确认账户记录独立核对唯一对应关系，经批准显式预配置，允许首次 Access 登录前完成；不能由用户输入、JWT sub、运行时 Supabase 查询或首次相同邮箱自动新增/认领。保持 sub 普通用户形态校验。此修订由用户于 2026-12-06 确认：[应用 JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/) 的 sub 与邮箱及组织相关，移除/重加会变化；同邮箱重新获准且映射仍存在时会恢复原 owner 访问，因此永久停用必须同时取消准入与映射及撤销会话，重新分配邮箱时不能复用原绑定。更换邮箱在停流中撤销旧会话、核对邮箱持有人和业务 owner、更新唯一绑定并验证传播；不得将已有使用的邮箱自动指向另一 owner。不创建新 owner；旧 KV 白名单和隔离阶段旧 subject 映射键保留供回退，新代码不读取、不兼容。无需 DB migration，不删 auth.users/grants/旧 KV/外部配置。仓库 SQL 中明确授予 anon 的现行业务执行入口为 Token upload/heartbeat；现网 ACL/RLS 和旧 Supabase Auth 直连权限仍须只读核对，不以源码清单替代 catalog 证据。
3. `GET /api/auth/me` 返回 `{user:{id,email}}`，id 仍原 owner。浏览器同源 Cookie fetch，不读写 token；每个业务 REST 请求携带当前页面的 `X-LifeSpace-Owner`，服务端用已验证 owner 比对，两者不同时拒绝，不以 header 取身份。所有 REST 写请求沿用既有 JSON 请求解析与业务错误（格式错误 400）、固定 `ACCESS_APP_ORIGIN`、同 origin（保护 Cookie 隐式携带）；REST owner header 缺失/不合法/不匹配均 401，任何认证后的 REST 请求只免 `/me`；浏览器 `Sec-Fetch-Site` 存在时只允许 same-origin，拒绝跨站 Origin/Fetch Metadata，不开放凭据 CORS。MCP 非浏览器调用可无 Origin；拒绝异源浏览器请求，不按 scope 检查；沿用原 JSON 内容类型/Accept/版本/业务输入校验。旧 OAuth、注册 Hook、旧 auth config、旧 legacy MCP 在 Worker 不再提供。Access 负责协议 URL；不误把 Worker 404 当作 Access discovery 失败。
4. 前端 gate 在线核验身份，启动/聚焦/可见/BFCache 恢复；再验证身份尚未确认时隐藏旧私有视图和 body portal/native top-layer 浮层并禁止交互（不主动关闭同 owner 表单）；只允许最新核验结果恢复视图。认证失败或 owner 不匹配清空 query cache、撤销 owner signal、卸载私有 UI；旧页面的 in-flight 响应不能提交给另一账户。含 owner 的请求在 Worker 原子对照，不依赖先查 `/me` 再写之间 Cookie 不变。失败/非 JSON/意外 redirect 视作认证不可用或失效（区分业务 JSON 错误）；不自动重试写请求。重登通过顶层页刷新当前 URL，保留设备确认入口；退出清理私有内存再导航 Access logout；启动定向清除既有生产 SDK 存储和恢复标记，不清除其他浏览器存储。待处理写命令保留原 owner、requestId 与现有业务恢复语义，不跨账户转移或自动重放；保留非私有偏好。
5. `SUPABASE_PUBLISHABLE_KEY` 仅保留采集器 claim 下发的上传配置；Worker 服务端 DB 密钥仍只在后端。历史 OAuth/认证复核测试保留其数据库迁移历史验证（`db/agent` 及直接 SQL 测试不变）；被退役的自建 OAuth 协议、七项 scope 及 Supabase SDK 测试不再是运行时门禁，替换为新 Access assertion/映射和浏览器边界用例，原 MCP 业务及 DB 读写回归继续执行。

## 证据与失败处理

本地使用独立合成签名/JWKS、KV、两 owner 及 RPC fixtures，验证正负向 claims、映射、REST/MCP 一致、全部工具、旧入口、机器注册/领取、浏览器账户切换/拒绝/写不重试。现有业务接口、数据库及浏览器回归继续执行。网络未知保持业务原有请求编号/回执，不自动写；认证故障清空私有视图，重新访问由用户触发。Worker/Access 配置不一致时保持停流。真实 Access OTP、OAuth 发现/刷新/撤销、客户端、替代入口、设备实际兼容及真实用户验收为独立门禁，合成本地不能代替。见[发布清单](261-access-release-plan.md)。

独立只读方案评审：总体可行、附条件修订；已将 JWT 校验细节、强制 owner、Origin 规则、映射生命周期、旧 SDK 定向清理、静态资源/外部门禁和回退撤销保全纳入上述契约和发布计划。隔离验证仍为硬门禁。
