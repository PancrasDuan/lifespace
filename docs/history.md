# 历史证据索引

当前领域以 [CONTEXT.md](../CONTEXT.md) 为准，接口、实现与验证从 [README](../README.md) 进入。以下是 #275 精简前的固定 Git 快照 [`84089d3`](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a)。链接中的文件、原型、迁移方案、Issue 副本、评审和当时的失败/未验证状态均按原记录解释，**不得作为现行发布或认证操作说明**。未重写 Git 历史。

## 人生冒险

- [首版需求与任务 #53](https://github.com/PancrasDuan/lifespace/issues/53)、[任务发布映射](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/adventure/published.json)、[历史规格、设计、接口、逐项 QA 与评审](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/adventure)（含 #140/#141、主线退役、回执恢复及迁移验收）。
- [周期任务 #56](https://github.com/PancrasDuan/lifespace/issues/56)、[集成验收 #201](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/adventure/recurring-integration-validation.md)、[原发布计划](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/adventure/recurring-release-plan.md)；原 PR 正文和标题在同一固定目录。#200 与 #201 的不同截图、SHA 和比较数据见 [#200](evidence/200-recurring-frontend/README.md) 与 [#201](evidence/201-recurring-integration/README.md)；新旧写入差异见 ADR 0023/0026。

## 财务

- [账单 #90](https://github.com/PancrasDuan/lifespace/issues/90)、[首版 PR #95](https://github.com/PancrasDuan/lifespace/pull/95)、[需求/设计草案、票据、QA 及评审](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/ledger)。
- [账户 #118](https://github.com/PancrasDuan/lifespace/issues/118)、[旧账户与转账规格、协调过程及设计](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/financial-accounts)、[原型说明原路径](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/src/ledger/accounts-prototype/README.md)。独特的视觉依据和转账实施证据仍在当前目录。

## 认证与 MCP

- [ADR 0027](adr/0027-cloudflare-access-auth.md)、[ADR 0028](adr/0028-retire-supabase-auth-and-oauth-grants.md)、[ADR 0029](adr/0029-worker-level-access-protection.md)；当前会话配置见 [auth-setup](auth-setup.md)。
- [#261 设计](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/architecture/261-access-design.md)、[切换验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/architecture/261-access-release-plan.md)、[旧认证永久退役 #263](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/architecture/263-auth-retirement-release-plan.md)、[Worker 级保护 #265](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/architecture/265-worker-access-release-plan.md)。
- [旧登录手册](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/auth-setup.md)、[旧登录验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/auth-code-acceptance.md)、[自建 OAuth 运维](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/mcp-oauth-operations.md)、[scope 治理](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/mcp-oauth-scope-governance.md)、[旧 MCP 退役](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/mcp-legacy-retirement.md)、[历史 Auth/MCP 研究与 QA](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a/docs)。旧运行时源码路径只按相应历史提交解释。 六个原失效源码链接按退役前固定提交重新定位：[agent-auth.ts](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/worker/agent-auth.ts)、[mcp-oauth.ts](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/src/shared/mcp-oauth.ts)、[mcp-oauth-config.ts](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/worker/mcp-oauth-config.ts)、[mcp-oauth.ts](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/worker/mcp-oauth.ts)、[mcp-grants.ts](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/worker/mcp-grants.ts)、[McpAuthorization.tsx](https://github.com/PancrasDuan/lifespace/blob/a5908ee5f1af7fd20b366885a518942c5a0cfb29/src/auth/McpAuthorization.tsx)。

## Token

- [阶段 05 集成](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/token-integration.md)、[阶段 06 验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/token-acceptance.md)、[生产发布执行单](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/token-production-release.md)；阶段性用量、设备与视觉验证按原边界解释。
- 现行安装、升级、队列、协议见 [Token](token.md)。正式安装包/源码映射及当前真实设备操作文档不退役。

## 首页、架构与其他历史工作

- [旧总需求](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/requirements.md)、[早期 DNSHE 发布验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/release-check.md)、[早期安全验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/security-audit.md)、[公开仓库历史复核](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/public-repository-audit.md)、[已下线天气接口研究](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/weather-api-research.md)、[AI 状态验收](https://github.com/PancrasDuan/lifespace/blob/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/ai-status-source-check.md)。
- [#251 架构实施与验收](https://github.com/PancrasDuan/lifespace/tree/84089d3dff7a448166d0448cb0fbad1a8720969a/docs/architecture)；[ADR](adr/) 保留决策演进，不把历史迁移、不同阶段实测或候选状态改写成当前生产事实。
- [#188 前后对比](evidence/modern-web-188/sitewide/README.md)（保留原比较数据）。其他未证明可替代的独特截图、恢复证据、迁移及来源核验资料继续保留。

#275 仅去重非生产截图；`public/news-icons` 属生产资产不动。Token 测试输出于第二阶段迁出 Git 跟踪目录；[固定视觉基准与历史证据入口](../.impeccable/review/token-frontend/README.md) 保留。所有已合并 DB 迁移保持原样。
