# #265 Worker 级 Access 隔离证据与候选发布门禁

状态：用户确认隔离验收标准，隔离验证与清理完成，保留 OAuth 协议级独立证据缺口；#263 完成后用户授权生产迁移，生产配置已切换、恢复流量并通过边缘检查及用户功能验收。文档合并和实际部署的最终证据见 [#265](https://github.com/PancrasDuan/lifespace/issues/265) / [PR #268](https://github.com/PancrasDuan/lifespace/pull/268)。交付分级：需确认（鉴权/权限与生产外部配置）。关联 [ADR 0027](../adr/0027-cloudflare-access-auth.md)、[ADR 0029](../adr/0029-worker-level-access-protection.md)。

## 真实隔离证据（2026-12-06，时间 UTC）

基线源码 `13dc566d7d5dd46b7c838c7632ec5afe39fe36b5`，本地类型检查与完整 Vite build 成功，实际隔离模块 SHA-256 `cd008eef3b260a82e815d0cec17ac3f653d9d880c75c2bd0c4d72399cf88c5e4` 与当时生产模块完全一致。完整 63 项静态资源 manifest，独立 Worker/version、仅原测试邮箱及独立合成 owner KV，未接数据库及生产资源。workers.dev/preview 禁用。无业务代码改动；用户自身完成 OTP 与客户端验证，未收集凭据。详细固定平台资源与阶段记录见 Issue 评论，不在本文件保存用户邮箱、owner、JWT、OAuth token 或其他凭据。

| 阶段与验收项 | 证据及结论 |
| --- | --- |
| hostname 基线 | [部署](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7458837400)、[真实身份](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7458936698)：真实受保护页面/静态资产、OTP、空映射拒绝、合成 owner `/api/auth/me` 200，OAuth discovery 与 S256/DCR/refresh grant 宣告，两个精确机器入口的 Worker POST、GET 及受保护审批路径均符合预期。|
| hostname MCP 基线 | [客户端与 trace](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7458978740)：18 工具及预期缺 DB 错误（用户确认），实际已认证请求匹配合成 owner。|
| 原地切换 | [平台读回](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459025294)：14:25:45，同 app ID/AUD、策略、OTP、OAuth 配置，除唯一 destination 与其派生 legacy hostname 字段外无变化。主域名正常请求与设备矩阵再通过。|
| Worker 模式新增入口 | [实际 Edge、设备 POST 与 trace](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459025294)、[真实登录](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459056183)：第二临时域名未建新 app 而自动获保护，OTP allowed、正常身份接口 403 `AUTH_DENIED`，主域名已有会话 6 条身份 trace 200 且合成 owner 一致；第二域名机器 POST 403。支持固定业务 origin 拒绝的结论（`AUTH_DENIED` 本身非独立 origin 专用错误码）。|
| Worker 模式 MCP 续期 | [用户验收](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459098606)：同一测试连接跨迁移且超过 5 分钟临时 access token 时长后，未手动重新授权，仍有预期账单缺 DB 错误；客户端功能连续性通过。未独立取得新调用 trace、RFC 8707 resource 参数及 PKCE S256 实际授权码/DCR 交换、逐 token 换发报文。|
| 应用级撤销及恢复 | [撤销操作](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459129347)、[用户验收](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459489150)：14:33:59 仅隔离 app revoke API success；用户报告连接失效，重新授权工具恢复。缺独立旧 token 拒绝、refresh token 拒绝及新授权兑换报文，不宣称协议层全覆盖。|
| 回退 | [平台读回及 HTTP](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459510033)：先摘除第二临时域名，域名列表/DNS 无残留，后 15:02:11 恢复同 app hostname，ID/AUD/policy 与基线相同、可写配置差异 0、原主域名 10 项检查再通过；[用户确认网页和 MCP 均正常](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459646782)，未独立取得相应新 trace。|
| 精确例外补充 | [实际结果](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459646782)：hostname 回退后的两个近邻非匹配路径 GET 均 401 Bearer；15:11:13 在同一隔离 app 的 Worker 模式再测两近邻 GET/POST 共 4 项均 401 Bearer，15:11:42 恢复原 hostname，ID/AUD/policy 不变、可写字段差异 0，原主域名 10 项检查再通过。补充检查未改变制品或映射、未撤销会话或新增域名。|

隔离验证不证明生产账单/人生冒险实际数据读写、真实设备领取/上传或各生产 owner 验收；无隔离 DB 是已确认限制。#265 hostname 模式未单独重复完整续期与撤销流程；#261 历史客户端功能证据不能取代本次逐 token 对照。资格判断与精确 override 由实际隔离 GET/HTTP、近邻路径检查和源码边界支持，不将检查汇总扩大为所有路径、方法、OAuth 交换或所有网络位置的验证。

独立方案/证据评审认可核心平台迁移可行，无须新增业务代码，生产门禁暂未通过。2026-12-06，用户已[明确接受真实客户端功能验收 + 真实配置/HTTP/身份 trace 的替代验收标准](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459895626)，保留前述未独立验证的逐 token 协议、完整生命周期对照和无新 trace 等限制。此确认仅完成隔离验收，不表示协议证据已补齐，也不授权生产切换。

### 已确认隔离资源清理

用户明确授权只清理 #265 本次临时资源。15:28–15:29 UTC，先核对临时 Worker 外部引用、policy 与应用关联及两个 KV 绑定归属，再摘除临时主域名（第二域名此前已摘除），确认无域名/DNS 记录后删除该 Worker、独立 Access app、专属 policy 和两个独立 KV。最终按精确 ID/名称读回 Worker、app、policy、KV、custom domains 均 0，两个 DNS exact 记录均 0；生产 Access app、policy、域名、subdomain 配置摘要与 Worker 部署/版本在操作前后全部相等。无其他资源或生产数据改动，原测试 URL/客户端配置不再可用。[清理记录](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7459895626)。

## 生产候选及不变量

> 以下会话时长为 #265 当时的切换基线，2026-12-09 已独立调整；当前配置与核验见 [现行 Cloudflare Access 会话配置](../auth-setup.md#现行-cloudflare-access-会话配置)。

生产仅现有单一 self-hosted app 及包含原两个完整邮箱的单一 policy；主域名、固定 issuer/AUD、现有 owner 映射、OTP、Managed OAuth 15m/336h 与浏览器 24h、两个精确设备路径、正常业务接口、生产 Worker/静态制品、数据库及直连设备上传/心跳不变。不要在 Workers 界面另启一个 Access app。更具体的 hostname/path Access 优先，新增域名需核对覆盖层级，但不会自动放宽 Worker 的固定业务 origin。此候选只修改 Access 外部配置，文档 PR 与实际平台切换分别记录。隔离阶段 #263 尚未闭环，当时不与其并行变更生产；正式切换前已按门禁确认 #263 完成。方案评审时已同步 `530f95c`（#263/#266 已合并），运行时源码/配置不变，仅开发工具链升级；实际生产部署 `ed34102a-d6be-4df0-a0d1-cba2f4f9b4d6` 的 Worker 版本 `64e369e6-0561-477d-b3e1-b2e206ec1e9b` 主模块 SHA-256 仍与隔离相同，生产 app 仍原 hostname/单一 policy/原两邮箱、唯一域名且备用入口禁用。此预检仅只读，正式切换前重新核对。

## 阶段门禁（生产执行证据另见下文）

| 阶段 | 进入门禁、操作与证据 | 失败与回退 |
| --- | --- | --- |
| 0 隔离结案（已完成） | 回退后用户功能验收、精确路径矩阵与独立评审已完成；取得用户明确接受的 OAuth 替代验收标准，保留未验证项；临时资源按授权清理，读回残留 0。 | 未验证项不能标为已通过；此阶段授权不包含生产操作。 |
| 1 生产预检 | #263 全部生产变更结束；同步最新 main，固定 CI/候选文档版本、生产部署和制品，重新核对隔离证据适用性。只读核查 app/Worker ID、AUD、完整 policy/OTP/OAuth、两 overrides、域名/预览/路由/其他覆盖层级与所有生产入口；保存可恢复的完整 app 可写配置，敏感信息留于受限位置、记录脱敏摘要。用户明确批准本次生产配置、维护和回退窗口。 | 任一范围变化重新评审，未经授权不继续。 |
| 2 维护 | 冻结并行生产发布与新的关联域名；建议 15 分钟配置维护窗口（含传播和回退，用户登录/后验另计，实际时限在阶段 1 确认）。建议获准的主域名临时维护阻断，覆盖页面、静态、MCP、设备登记/领取及普通业务请求。核对唯一生产域名、预览/备用入口、服务绑定、定时任务/后台/管理与直连 DB 通道；本次无数据库、Worker 或已有设备直连上传/心跳变更，后者不纳入停机范围，不声称全库停止写入。记录维护生效时间和证据；在途 Worker 请求按实际最大时限排空并核对遥测，未确认写入结果由原回执/请求号核对，不自动重试，设备登记客户端按既有协议待入口恢复，维护期间不进行管理写入。 | 未能证明受影响入口可控或在途请求状态明确则不切换。窗口超时保持安全状态并按获准方案回退。 |
| 3 配置切换 | 维护中只原地 PUT 现有 app 的唯一 worker destination，绑定已确认生产 Worker ID，复制原精确 overrides，保留其他可写配置与单一 policy。读回同 ID/AUD、同策略/IdP/时长、同 Worker 制品与业务 origin，确认无第二 app、无新增域名/入口、无非预期变更。 | 更新结果未知先读回，不重复盲写；配置/AUD 或权限不一致停止并恢复完整原 hostname 配置，不调整 JWT 允许范围。 |
| 4 恢复与验收 | 配置读回符合后、按获准维护流程验证实际边缘请求并逐步恢复流量。核对页面/静态与正常 API/MCP 无会话拒绝、真实 discovery、两精确设备 POST 的校验/GET 与近邻/普通路径拒绝、替代入口关闭。用户真实原账户网页、账单/人生冒险只读、MCP 18 工具与既有连接；确认是否需要重新授权。恢复后观察错误率、延迟、重复请求/回执和既有设备接收。业务代码、DB 和机器协议未变，写权限/请求边界已有隔离与现有业务回归；本次不追加未经授权的生产业务写入，如确需验证实际写链路，先批准合成身份/数据、回执和精确清理范围，否则单列未验证项，不把只读当写入成功。 | 任何异常再次进入维护，恢复原 hostname 配置并核验传播与入口、安全后才恢复；不重启旧认证、恢复旧授权或数据库快照。 |
| 5 记录 | 固定最终生产 app ID/AUD 不变、唯一 destination 与其它字段 diff、Worker/version、受控维护时间、实际 HTTP/客户端/设备证据及未验证项；文档 PR 按固定提交双轴评审、CI、具体授权交付，合并后核对实际 merge SHA 与 Workers Builds 部署 SHA/版本相符且运行时行为未变（文档-only）。仅完成全部适用门禁后关闭 Issue。 | 留有未解决问题时 Issue 保持打开，不宣称完成生产验收。 |

## 生产执行记录（2026-12-06 UTC / 北京时间 12-07）

用户明确要求继续生产，已核对 [#263](https://github.com/PancrasDuan/lifespace/issues/263#issuecomment-7460230744) 完成并关闭、旧认证不再恢复；[实际生产预检及授权](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7460317554) 对同一 main `530f95c`、隔离验收产物与文档候选 `bbf6f96` 双轴和 CI #355 14/14 成功。单 app `a0e6a36a-392a-4f4f-b3c3-7146e789730f` 的原完整可写 hostname 配置在受限本地保存，唯一 policy `277f93b5-1d19-4f9f-be96-a42ddebbb41b` 含两个完整邮箱与 KV 映射精确一致、唯一 owner 2，仅记录计数。Worker `587b05cdfe444b1294a8bdb2d2777726`、部署 `ed34102a-d6be-4df0-a0d1-cba2f4f9b4d6`、100% version `64e369e6-0561-477d-b3e1-b2e206ec1e9b`，制品摘要与隔离相同；唯一主域名、其他 routes/cron/外部 Worker 绑定引用 0，预览/备用入口禁用。

| 阶段 | 实际执行与证据 |
| --- | --- |
| 维护 | [实际维护](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7460338458)：15:59:14，仅主域名临时 block rule；基线 10/10、维护内实际 10/10 为 403，等待约 97 秒，观测该时点 Worker 遥测 0 事件（不声称绝对全覆盖）。设备直连上传/心跳不在停机范围。 |
| 配置迁移 | [平台读回](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7460365724)：16:01:23 同 app 唯一 `worker` destination，精确 overrides 与已确认 Worker ID；原 ID/AUD/policy、OTP、OAuth 15m/336h、24h 与其他可写字段无差异；legacy hostname 字段消失为预期，匹配 app 1。Worker 部署/设置摘要不变，不改 DB、业务 origin、映射、绑定或会话。 |
| 恢复流量 | [实际复验](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7460386307)：16:02:03 禁用临时维护规则，约 2m49s；首次设备 start POST 暂时 403 fail-closed，立即复验恢复 400 TOKEN_INVALID；第二轮 10/10 与两近邻 GET/POST 4/4 均通过，主域名受 Access 保护、metadata 正常、机器例外仍精确。 |
| 用户验收与清理 | [用户确认与观察记录](https://github.com/PancrasDuan/lifespace/issues/265#issuecomment-7460477141)：用户确认生产网页和原 MCP 正常、没有重新授权，要求收尾。16:07:41 精确删除本次唯一已禁用维护规则，原 entrypoint 规则摘要恢复，残留 0；删除后实际主域名检查 10/10。 |

16:08:11 遥测观察为 24 个 API span（200×17、预期探针 400×5、401×2），17 个已认证 span 全部属于原获准 owner 集，身份接口 3 个、其他 14 个，0 个 5xx、0 个 `AUTH_INVALID` / `AUTH_UNAVAILABLE`；有限认证成功样本延迟 min 11ms、p95/max 5574ms，不推断性能改善。16:08:45 观察 24 invocation events、返回事件 requestId 无重复，未观察新 Access 认证事件；未将其扩展为业务写入幂等验收。MCP/账单/人生冒险的新业务专属 trace 尚未取得，真实网页与 MCP 的正常使用以用户确认记录为证据。

设备接收只读聚合检查：2 台启用、0 逾期，观测时尚无维护/恢复后的新接收，不视为真实新上传成功；已登记的设备原本直连，未改变其入口/授权/RPC。未执行生产合成业务写入，未单独验证第二生产 owner 或逐 token OAuth 协议交换；隔离已接受相应证据限制，不将其升级为已验证。回退仅恢复之前已保存的同 app hostname 配置及必要维护，不恢复旧认证或数据库。文档 PR 为纯文档，仅在 CI 及双轴最终复审通过后合并，并核对自动部署 SHA、实际 Worker 制品、Access destination 未变，最终记录写入 Issue/PR。
