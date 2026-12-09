# LifeSpace

个人日常工作台，包含首页、新闻、人生冒险与个人账单。首页提供：Google 搜索、本地与海外时间、Open-Meteo 天气与预报、本地黄历、DNSHE 域名信息及服务状态。采用浅色布局；首页卡片与详情只读，人生冒险提供个人规划与成长记录，财务页管理本人收支。

#261 已将网页和 MCP 统一为 Cloudflare Access 邮箱验证码及 Managed OAuth。Worker 校验同一可信 assertion，并经 `AUTH_KV` 映射原业务 owner；旧 MCP 凭据需重新授权。设备登记和领取仍使用独立机器协议。现行会话时长及核验见 [Cloudflare Access 会话配置](docs/auth-setup.md#现行-cloudflare-access-会话配置)。详见 [认证接入及切换门禁](docs/architecture/261-access-design.md)、[ADR 0027](docs/adr/0027-cloudflare-access-auth.md)；旧认证永久退役见 [#263 发布方案](docs/architecture/263-auth-retirement-release-plan.md) 与 [ADR 0028](docs/adr/0028-retire-supabase-auth-and-oauth-grants.md)。

线上地址：[LifeSpace](https://lifespace.onepeace.cc.cd/)。

## 本地运行

使用 Node.js 22.12、24 或 26 及更新版本。

```bash
npm ci
npm run dev
```

打开 `http://127.0.0.1:5174/`。首页地区与海外时区在首页设置中配置；天气城市在天气详情中独立选择，两张天气卡片共用该城市，互不影响其他模块。设置保存在当前浏览器；天气默认北京；可在天气详情切回自动定位，定位模式独立保存、每次进入页面重新定位，定位坐标不写入存储。海外时间默认纽约和伦敦。

## 人生冒险

通过侧边导航进入 `/adventure`。普通主线最多 5 条在用，仅通过目标承载任务；固定独立区承载独立目标与独立任务，不占主线名额、不能结束。每普通主线最多聚焦 3 个进行中目标，独立目标共用 3 个名额；聚焦只影响展示与任务筛选。

状态：2026-11-07，今日聚焦及任务操作调整（#140／#141、#142–#145）已在 PR #146 实现，最新界面反馈修正已获用户确认；尚未合并、升级生产数据库或发布。当前规则与验证见 [冒险规格](docs/adventure/spec.md) 和 [本轮验收](docs/adventure/qa-today.md)，历史证据保留各自时间及范围。

本期只做一次性任务。“今日聚焦”以北京时间周历选日：过去看实际完成，未来看计划待办，今天分逾期待完成、今日待完成和今日已完成。任务列表完整读取后搜索并统一分页，今日进度不受搜索与分页影响。计划日为今天或之前的任务可直接完成，保留计划日并记录实际完成日；符合当天及终态条件时可点击直接撤销。新建／编辑共用名称、说明、日期与归属四字段表单，日期和归属通过统一编辑修改，未完成任务从编辑卡片删除；不再提供单独结束任务。取消完成的记录在界面移除、数据库逻辑删除，统计只计算有效完成。不加入周期任务、检查清单或计划结束日期，不设置达标比例；周期任务及相关设计保存在 [待办](docs/adventure/backlog.md)。

目标名称、完成标准必填，按实际结果手动达成；达成或结束目标、结束主线前必须先删除或转移其未完成任务，终态后已有成果只读保留。主线仅手动结束，目标和主线终态不可撤销；进行中目标可迁移，下属任务随行，历史归属不改写。终态目标默认隐藏，可手动显示；已结束主线仍可查看历史。

成长与奖励在本期实现：任务完成实时获得 1 点，目标按有效计奖行动次数乘系数，零行动目标固定奖励 1 点；取消完成与任务奖励同时逻辑删除。等级及七个成就实时计算，不保存解锁状态或日期。完整公式、页面和案例见 [成长与奖励](docs/adventure/growth-rewards.md)。正式个人内容与首页共享只读任务分开。持久化使用五张 `adventure_` 关系表（账户、主线、目标、任务、事件）与后端专用数据库事务，账户保存总经验汇总，事件保存历史、奖励和回执；保留账户级版本及幂等，浏览器无直接表或函数调用权限。当前规划入口已接入五表和专用事务，保留已有业务数据，不重建旧单表、不裁剪业务历史或回执。

有效需求见 [冒险规格](docs/adventure/spec.md)，A 方案及职责边界见 [前端设计](docs/adventure/decisions-frontend.md)，数据库与事务见 [数据库设计](docs/adventure/backend-database.md) 和 [业务逻辑](docs/adventure/backend-business-logic.md)，领域规则见 [领域选择](docs/adventure/decisions-domain.md)。[覆盖记录](docs/adventure/coverage.md) 区分本轮 #140／#141 与历史 #53 交付；父规格发布稿 [Issue 规格](docs/adventure/issue-spec.md) 保留历史用途。接口见 [规划与任务契约](docs/adventure/planning-api.md) 和 [日期列表契约](docs/adventure/task-list-api.md)。空库使用 `db/adventure/create-planning.sql` 后加载 `db/adventure/list-tasks.sql`；已有五表库使用契约列出的增量迁移，不重复初始化或清空业务数据。

## 个人账单

通过侧边导航进入 `/finance`，新建、查看和删除本人普通收支，追加退款，按日期筛选并分页浏览。退款独立记为收入，原支出金额保持不变；流水按访问账户隔离，删除不提供恢复。

接口契约、代码与数据库位置、验证记录及历史设计见 [账单文档入口](docs/ledger/README.md)。

## 接入任务来源

项目已配置 `lifespace` 的 Supabase URL，项目定位方式见 [认证配置](docs/auth-setup.md#配置)。运行以下命令，在终端隐藏输入已有服务端 secret key；也兼容 legacy service_role。

```bash
npm run setup:supabase
```

密钥保存于本地 `.dev.vars`，由 Git 忽略；重新启动开发服务器使配置生效。模板见 [.dev.vars.example](.dev.vars.example)。

`GET /api/tasks/today` 仍保留为只读接口，筛选指定 `timeZone` 当天 `planned_at`、`status=todo`、`is_deleted=false`，按计划时间排序。首页已不再展示今日待办；时间字段使用 Unix 秒，接口仅执行读取。

## 接入 DNSHE

在本项目终端运行配置向导：

```bash
npm run setup:dnshe
```

向导打开 [DNSHE 控制台](https://my.dnshe.com/index.php?m=domain_hub)，按免费域名管理 → API 管理获取 API Key 和 API Secret。两项输入均隐藏，只写入本地 `.dev.vars` 的 `DNSHE_API_KEY`、`DNSHE_API_SECRET`，权限为 `600`；保留现有其他配置。配置完成后重新启动开发服务器。模板见 [.dev.vars.example](.dev.vars.example)，凭据仅用于 Worker，不进入网页或 Git。

首页展示 DNSHE 账户内全部域名的数量、名称、状态和剩余天数，点击查看全部域名及到期日期，[DNSHE 登录页](https://my.dnshe.com/clientarea.php) 在新标签页打开。永久有效、到期日期未知、未接入和空列表分别显示。来源日期不含时区，剩余天数仅按本地当天与来源到期日期计算。域名状态采用 DNSHE 返回值。

首页与域名业务数据须通过登录及白名单准入；公开静态页面外壳不包含这些数据。数量是账户内注册域名去重后的数量；`lifespace.onepeace.cc.cd` 等自行创建的 DNS 记录不计作独立注册域名。凭据仅留在服务端，业务响应不包含上游账户标识、DNS 记录或其他上游字段。接口仅查询，不执行续期或修改解析。上线前需在 Worker 配置同名 secrets，并完成真实只读联调。

接口依据 [DNSHE 官方 API V2.0 文档](https://api005.dnshe.com/knowledgebase/13/DNSHE-Free-Domain-API-User-Guide-V2.0.html)，使用请求头认证，按页读取全部域名，仅返回域名、状态、到期日期和永久标记。

DNSHE 成功结果在边缘缓存 5 分钟；手动刷新可能复用缓存，更新时间保留来源读取时间。缓存未命中时，读取限流目标为每个 Cloudflare 节点每 60 秒一次，超限返回 `429`。缓存故障仍受限流保护，缺少限流配置时停止读取。查询参数不能绕过缓存或指定上游地址。读取采用 12 秒网络超时与分页起点预算检查，最多 10 页、每页 100 条；最终页同步处理可能跨过预算。已检测到的超时、超页或任一页失败时返回错误，不缓存部分列表。

## Token 用量

通过侧边导航进入 `/token` 查看按北京时间汇总的 Token 用量；筛选支持时间、Agent、设备与模型。当前支持 Codex、Grok Build（来源标识 `grok`）、Hermes Agent（`hermes`）、Claude Code（`claude`）、WorkBuddy（`workbuddy`）和 Cursor（`cursor`）。本地采集器默认采集全部六个来源；只有设备操作者显式填写 Agent 列表才收窄。0.1.5 及更早写入的状态须先 `init --replace` 重建后再使用。Cursor 只读操作者已在采集器之外准备的 Tokscale API 缓存，采集器不会代为登录或同步。采集协议见 [Token 采集器](docs/token-collector.md)，安装与接入见 [设备接入](docs/token-device-onboarding.md)。

## 验证与发布

临时交互原型只在功能 worktree 中使用；正式交付时清理可运行原型，保留已确认的截图、设计说明及固定 Git 提交历史。不另设长期原型构建配置。

开发规模铁律与总入口见 [AGENTS.md](AGENTS.md)；日常开发、评审与发布流程见 [lifespace-workflow](.agents/skills/lifespace-workflow/SKILL.md) 与 [六阶段发布图](.agents/skills/lifespace-workflow/release-6-stages.json)。

```bash
npm run types
npm run typecheck
npm run build
npm run test:api
npm run test:security
npm run setup:browser
npm run test:browser
```

使用 Workers Builds 连接现有 `lifespace` Worker 与 `PancrasDuan/lifespace` 仓库：

| 设置 | 值 |
|---|---|
| 生产分支 | `main` |
| 根目录 | `/` |
| 构建命令 | `npm run build:ci` |
| 部署命令 | `npm run deploy` |
| Node.js | `.node-version` 固定为 `24.18.0` |

推送到 `main` 后，Cloudflare 安装锁文件中的依赖，执行接口测试、安全检查和构建，再发布 `dist/lifespace/wrangler.json` 指定的 Worker 与 `dist/client` 静态资源。非生产分支预览关闭。日常开发通过功能分支和 PR，main 合并门禁与交付流程见 [lifespace-workflow](.agents/skills/lifespace-workflow/SKILL.md)。

部署身份由 Workers Builds 的部署 token 提供；`SUPABASE_SECRET_KEY`、`DNSHE_API_KEY`、`DNSHE_API_SECRET` 保存于 Worker 的运行时 secrets，不加入 Git 或构建环境变量。发布会保留已配置的运行时 secrets。

发布后核对 DNSHE、任务、天气、登录入口与公开资源的密钥隔离。Worker 兼容日期采用 `2026-10-01`。

## 项目结构

| 目录 | 用途 |
|---|---|
| `src/home/` | 首页、信息卡片与设置 |
| `src/app/`、`src/news/` | 共享导航、新闻页与请求队列 |
| `src/adventure/`、`src/shared/adventure-*.ts` | 人生冒险页面与后端投影契约 |
| `src/ledger/`、`src/shared/ledger.ts`、`worker/ledger.ts` | 个人账单页面、共享契约与接口 |
| `db/ledger/`、`docs/ledger/` | 账单数据库 SQL 与[文档入口](docs/ledger/README.md) |
| `src/shared/` | 前后端数据契约 |
| `worker/` | Hono 接口与数据来源接入 |
| `tests/api/`、`tests/browser/` | HTTP 与浏览器验收测试 |
| `scripts/` | 本地配置工具 |
| `docs/` | 本期需求与项目约定 |

运行缓存、日志和测试报告统一放在 Git 忽略的 `.cache/`。停止开发服务后，可运行 `npm run clean` 清理缓存和构建产物，依赖及本地密钥配置保留。

## 接口

- 以下业务接口均须携带当前会话，Worker 在线验证账户及白名单。
- `GET /api/adventure`：读取／初始化当前账户冒险状态、版本与规划日期，不结算。
- `POST /api/adventure/commands`：执行带 `requestId`、`expectedVersion` 的领域命令，包括 `refresh`；本期仅支持一次性任务规则，事实与奖励实时提交、等级成就实时计算，代码尚待同步；不接受客户端整包状态、owner、经验或模拟日期。
- `GET /api/tasks/today?timeZone=<IANA 时区>`：保留的只读今日待办查询；首页不再展示。
- `GET /api/domains`：DNSHE 账户内全部域名的展示信息。
- `GET /api/ai-status`：OpenAI、xAI、Resend、GitHub、Cloudflare、Supabase、Notion、Tailscale 与腾讯云的整体状态及按提供方归属的当前异常。
- `GET /api/weather/locations?q=<城市关键词>`：城市搜索。
- `GET /api/weather/detail?latitude=<纬度>&longitude=<经度>&timeZone=<IANA 时区>`：当前天气、未来 24 小时与七日预报。
- `GET /api/weather/air-quality?latitude=<纬度>&longitude=<经度>&timeZone=<IANA 时区>`：美制 AQI、PM2.5 与 PM10。
- 天气详情支持城市搜索、选择“使用当前位置”、刷新、选择预报日期和移动端横向浏览；空气质量独立加载，失败不阻断天气。预报按天气城市时区显示，缺失指标显示暂无数据。
- 空气质量来源：[Open-Meteo](https://open-meteo.com/en/docs/air-quality-api) 与 [CAMS](https://atmosphere.copernicus.eu/)，采用美制 AQI，属于模型估计。
- 天气来源：[Open-Meteo](https://open-meteo.com/)；日期与黄历使用 `tyme4ts` 本地生成。

## 服务状态

一级卡片右上角“设置服务”即时控制一级与二级展示，默认 OpenAI、xAI，选择保存在当前浏览器。整体状态仅汇总已选择服务。全部取消时显示空态，刷新保留空选择；存储失败时提示未保存，本页仍可使用。后端来源采集接口保持不变。

首页一张卡片汇总 OpenAI、xAI、Resend、GitHub、Cloudflare、Supabase、Notion、Tailscale 与腾讯云的官方状态；一级卡片为单列，每行只显示系统名称与当前状态，正常系统也保留。点击查看各家状态、官网子状态、异常说明、受影响服务、历史结果、检查时间和官方链接；说明文字仅位于详情主标题下，首页卡片不展示该说明。打开或返回主页时刷新，支持手动刷新；页面保持打开时每小时刷新，恢复可见时更新。

获取失败显示未知，保留的旧结果标注原成功时间。官方未提供说明时显示“原因待公布”。公开来源无需账户凭据。OpenAI 展示官网五组状态；xAI 以官方 RSS 未解决事件判定整体和子模块：有事件则整体异常，涉及模块异常，其余可用；无事件则可用，获取或解析失败则未知。xAI 显示“按官方事件判定”，不声称组件快照。

Resend 读取公开的 [状态摘要接口](https://resend-status.com/api/v2/summary.json)，无需 API Key；仅 SMTP、General API、Single Email 参与汇总，详情展示全部组件和当前事件。缺失或无法识别的发信组件状态显示未知；其他组件异常不影响发信状态汇总。刷新及失败处理与原卡片一致。

GitHub、Cloudflare、Notion 读取各自官方状态摘要；Supabase、Tailscale 读取官网完整快照，包含产品分组、区域和独立组件。这些来源按官方全平台范围汇总，不能据此判断个人网络或具体项目健康。

新增来源核验见 [服务状态来源](docs/service-status-sources.md)。

二级详情按提供方使用独立边框卡片，子服务默认收起，显示数量和异常提示；产品与地区分组可分别展开，异常事件始终在外层展示。

xAI 模块目录独立维护于 `src/shared/xai-modules.json`，2026-10-07 从官网核对三组 14 项；事件官方链接中的模块 ID 用于关联，目录外活跃模块加入其他模块。官网新增但未发生事件的模块需更新目录。执行 `node scripts/check-ai-status-live.mjs --require-substatuses` 核对真实取数、OpenAI 五组和 xAI 事件判定模块；来源说明见 [AI 状态来源验收](docs/ai-status-source-check.md)，原站规则研究见 [xAI 子状态研究](docs/xai-substatus-research.md)。

## 新闻页

侧边导航进入 `/news`，默认展示百度热搜、财联社热门、腾讯新闻综合早报、今日头条和知乎。[来源设置 #9](https://github.com/PancrasDuan/lifespace/issues/9) 默认隐藏，页面与侧栏设置入口可打开全部 28 源的独立开关；即时生效，关闭来源会停止其排队与后续刷新。新增 AIHOT 热点榜默认关闭，开启后展示 Top 10，使用官网来源图标。AIHOT 由 Worker 读取官方热点 API，标题优先打开事件详情，缺失时打开 AIHOT 阅读页；已有选择不迁移。标题打开来源链接，支持单卡与全部刷新；浏览器最多三个并发，无轮询、焦点刷新或自动重试。

来源选择独立保存在当前浏览器的 `lifespace.news-sources.v1`，不修改首页城市、时区设置。明确保存的空选择保持为空；缺失或损坏配置恢复默认五源，已移除的来源 ID 忽略。存储拒绝保存时当前页面仍应用选择，并显示“未保存”；设置可用键盘操作，关闭后恢复入口焦点与阅读位置。

- `GET /api/news/sources`：28 个受控来源的名称、默认启用标记和固定顺序。
- `GET /api/news/source?id=<source_id>`：Worker 只读访问 NewsNow 或 AIHOT 官方热点 API，返回规范化榜单及获取、上游报告时间；网页仅访问同源接口。AIHOT 未提供榜单更新时间，显示“上游未报告时间”。
- 成功快照内部保留最多 24 小时，前 5 分钟新鲜命中保留原获取时间。超过新鲜期重新读取，失败时若有未满 24 小时的有效快照，返回带警告的“上次成功结果”；不覆盖快照、不续期，保留原时间。没有可用快照时返回稳定错误。缓存是节点本地的，可能被提前清理。
- `NEWS_READ_LIMITER` 在 `wrangler.jsonc` 配置每节点每分钟 30 次上游尝试；新鲜缓存与元数据免计数。保护不可用时停止读取，业务接口保持 `no-store`。

当前交付范围见 [默认五源新闻页 #7](https://github.com/PancrasDuan/lifespace/issues/7) 与 [Worker 失败回退 #8](https://github.com/PancrasDuan/lifespace/issues/8)，AIHOT 接入见 [热点榜 #21](https://github.com/PancrasDuan/lifespace/issues/21)，完整规格见 [新闻页规格 #6](https://github.com/PancrasDuan/lifespace/issues/6)。

本期范围与验收标准见 [本期需求](docs/requirements.md)。
