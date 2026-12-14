# LifeSpace

供两位获准使用者偶尔使用的个人日常工作台：[线上 LifeSpace](https://lifespace.onepeace.cc.cd/)。

- **每日首页**：Google 搜索、本地与海外时间、天气、日历与黄历、DNSHE 域名、星座运势和服务状态。
- **新闻**（`/news`）：浏览多个热点来源，自定义来源与顺序。
- **人生冒险**（`/adventure`）：以目标、一次性任务和周期任务组织个人规划；今日聚焦、完成记录与成长奖励。
- **财务**（`/finance`）：交易账户及余额、普通收支、退款、转账、日期筛选和流水删除。
- **Token 用量**（`/token`）：按北京时间、Agent、设备和模型查看已记录用量；本地采集器支持 Codex、Grok Build、Hermes Agent、Claude Code、WorkBuddy 和 Cursor。
- **MCP**（`/api/agent/mcp`）：5 个账单工具和 4 个网页收藏工具。

网页与 MCP 统一使用 Cloudflare Access 邮箱准入及受控身份映射；人生冒险与账单按账户隔离，首页和 Token 展示数据共享。设备登记与上传仍使用独立机器协议。

## 本地开发

使用 [.node-version](.node-version) 固定的 Node.js **24.22.1**。

```bash
npm ci
npm run setup:git
npm run dev
```

打开 `http://127.0.0.1:5174/`。服务端本地配置参照 [.dev.vars.example](.dev.vars.example)，只保存到 Git 忽略的 `.dev.vars`。按需使用 `npm run setup:supabase`、`npm run setup:dnshe`、`npm run setup:horoscope` 配置经过授权的服务；写入测试使用隔离数据库，不能对真实数据操作。认证与身份边界见 [Access 配置](docs/auth-setup.md)。

## 验证与交付

```bash
npm run check:secrets
npm run check:docs
npm run test:ci
npm run build
npm run test:api
npm run test:security:portable
npm run setup:browser
npm run test:browser
```

隔离工具可由 PATH 或 `POSTGRES_BIN` / `POSTGREST_BIN` 指定，PG17 与真实 PostgREST 为必需。测试入口为 `npm run test:database`、`npm run test:token-database`，参数及初始化由 [runner](tests/support/) 和 [CI](.github/workflows/ci.yml) 维护。Token 安装包及跨平台验证见 [采集器说明](docs/token-collector.md)。独立专项：`npm run test:security`（完整隔离构建/运行时与日志安全检查），`npm run test:database:runner`（runner 防误验收），`npm run test:ledger-cleanup`（旧字段清理），均非替代 CI 的同义入口。测试缓存与报告（含 Token PNG/JSON）默认放在 `.cache/`；停止服务后 `npm run clean` 清理缓存及构建产物，不删除本地密钥或依赖。

CI 在 PR 上始终产生 `validate`：仅 [明确允许的历史索引/研究 Markdown 路径](scripts/ci-validation.mjs) 的非执行文件纯修改使用密钥扫描、文档链接及分流门禁检查；新增/删除/重命名、混合改动、治理、当前契约（含 README 等入口）、代码、测试、鉴权、安全及未知改动进入完整验证。针对 main 的完整验证 PR，仅在全部路径均已确认与采集器无关时跳过 macOS 安装包和 launchd 测试。采集器、共享 Token 契约、依赖、运行环境、安装包证据、macOS 测试步骤变化或无法确定影响时仍运行。其他任务不变，取消或失败均不会通过。main 严格要求 PR + 最新 main + validate、管理员无绕过，故正常 squash 合并后的 main push 只重复上述轻量检查；异常 push 或手动 CI 走完整验证。分支保护不应放宽。Cloudflare 独立从已验证的 main 类型检查和生产构建（`build:ci`），`deploy` 保留产物 Access 配置及 dev vars 清理检查，不再重复 API/portable security 测试。

开发与上线按 [AGENTS.md](AGENTS.md) 及 [lifespace-workflow](.agents/skills/lifespace-workflow/SKILL.md) 执行。生产由 Cloudflare Workers Builds 从 `main` 构建（`npm run build:ci`）和发布（`npm run deploy`）；运行时 secrets 不进入 Git 或构建环境。合并前核对最新 main 和最终 HEAD 的 validate，发布后核对部署 SHA 及只读探针。

## 文档与代码导航

| 内容 | 入口 |
| --- | --- |
| 领域语言、项目规模与安全底线 | [CONTEXT.md](CONTEXT.md)、[AGENTS.md](AGENTS.md) |
| 每日首页与新闻 | [src/home](src/home/)、[src/news](src/news/)、[服务状态来源](docs/service-status-sources.md) |
| 人生冒险 | [现行契约](docs/adventure/README.md)、[src/adventure](src/adventure/) |
| 财务 | [现行契约](docs/ledger/README.md)、[src/ledger](src/ledger/) |
| 全站设计 | [LifeSpace 设计规范](DESIGN.md) |
| Token | [文档入口](docs/token.md)、[src/token](src/token/)、[Token 前端设计](docs/token-frontend.md) |
| 网页及 MCP 鉴权 | [Access](docs/auth-setup.md)、[MCP 工具](docs/agent-mcp.md) |
| 共享契约、Worker、数据库与测试 | [src/shared](src/shared/)、[worker](worker/)、[db](db/)、[tests](tests/) |
| 决策与历史证据 | [ADR](docs/adr/)、[历史索引](docs/history.md)、[视觉与验收证据](docs/evidence/) |

任务和交付状态以 [GitHub Issues](https://github.com/PancrasDuan/lifespace/issues) 及对应 PR 为准；已退役方案不作为当前操作手册。
