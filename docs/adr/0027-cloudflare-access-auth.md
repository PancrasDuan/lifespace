# Cloudflare Access 统一网页与 MCP 身份准入

状态：Accepted（#261 已生产上线并验收；#263 永久退役旧资源与受控回退的决定见 [ADR 0028](0028-retire-supabase-auth-and-oauth-grants.md)）。

一个 self-hosted Access Application，完整邮箱名单与 OTP；网页登录 Cookie、MCP Managed OAuth 均由 Access 管理。Worker 验证同一可信签名 assertion（固定 issuer、AUD、时效、普通用户及签名），从 `AUTH_KV` 受控的已验证邮箱映射原业务 owner。无映射或异常拒绝；不自动按邮箱接管旧账户、不新增自建会话和长期兼容通道。映射稳定且与准入职责分离。全部现有 MCP 工具统一授权，保留各工具参数、确认提示、业务规则、owner 及幂等。设备登记/领取为精确公开机器路径，审批和正常浏览器 API 仍要求用户身份；设备上传/心跳维持原 Supabase 受限协议。

2026-12-06 生产预检后，用户确认将最初的 issuer+sub 映射修订为管理员预配置的邮箱 → 原 UUID。依据 [Cloudflare application token](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/)，Access 验证邮箱，sub 与邮箱及组织关联，移除再加入会改变 sub。固定 OTP 邮箱与可信 issuer/AUD 下，显式邮箱映射可在首次登录前准备，并降低组织变更、重新加入的维护负担；代价是不能靠 sub 变化阻止已重新分配或重新获准的同一邮箱访问。接受该取舍，永久撤销时同步移除映射与 Access 准入、撤销会话并核验传播；邮箱重新分配/更换必须人工核对并停流，不自动恢复/转移映射。仍强制普通用户的有效 sub，但不以 sub 决定 owner。新键及格式禁止兼容旧 subject 记录；业务 owner UUID 不改。保留原确认 SVG 作为历史设计材料，其映射箭头以本修订为准。

替代 ADR 0001、0012、0021、0025 的运行时登录、名单、授权和 scope 决策；0015/0016 已退役 legacy MCP 仍不可恢复。原 #261 切换阶段保留历史 grant、用户、数据库 schema/业务记录与外部资源供追溯和受控回退；#263 永久退役旧 grant 和旧认证资源，仍保留用户和业务记录，不变更 #251/#260 四层逻辑架构（ADR 0026）。现有设备协议（ADR 0017/0019）不受影响。

不保留自建 OAuth 的单条 grant 即时撤销能力；Access 实际 refresh、撤销、Session、RFC 8707/DCR/PKCE、单应用路径例外与客户端兼容须独立验证。若平台不能满足已确认范围，停止切换并与用户确认，不退回自建 OAuth 或扩大公开路径。相比维持两套认证，减少运维和会话代码；相比多 Access 应用，接受同应用访问范围。详细[设计](../architecture/261-access-design.md)与[发布门禁及回退](../architecture/261-access-release-plan.md)。
