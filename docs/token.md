# Token 用量

正式页面 `/token`。领域语言见 [CONTEXT.md](../CONTEXT.md#token-用量术语)，界面契约见 [DESIGN.md](../DESIGN.md)（仅限 Token）。

- [设备安装与接入](token-device-onboarding.md)：真实设备的安装、授权、升级与对账。
- [采集器协议](token-collector.md) 与 [安装包说明](../tools/token-collector/README.md)：默认六 Agent、Tokscale 已记录用量、本地队列、严格回执及重试；以当前包版本为准。
- [ADR 0019](adr/0019-token-local-rollup-contract.md)、[ADR 0020](adr/0020-token-recorded-usage-authority.md)、[ADR 0022](adr/0022-token-agent-source-expansion.md)：汇总、费用与来源权威；未知不补零。
- [服务端](token-backend.md)、[迁移说明](../db/token/migrations/README.md)、[共享契约](../src/shared/)、[统计契约](token-usage-contract.md)、[采集器源码](../tools/token-collector/)、[页面](../src/token/)。

[正式前端与 #241 趋势设计证据](token-frontend.md)。当前设备状态、真实采集及发布结果以对应 Issue/PR 的证据为准；阶段 02–06 的原始验收见 [历史索引](history.md)。普通验证入口为 `npm run test:api`、`npm run test:token-database` 及 collector 包、调度、价格、证据测试；[CI](../.github/workflows/ci.yml) 覆盖 Linux/macOS 适用项。

定向专项：`npm run test:collector-pricing` 用合成来源和真实公开价格目录验证实际取得；`npm run preview:token` 为隔离 Token 预览（合成数据），均不代替完整 CI 或真实设备/生产验收。
