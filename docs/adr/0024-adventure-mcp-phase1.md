# Adventure 第一期通过现有 OAuth MCP 的固定工具接入

> #261 新候选：[ADR 0027](0027-cloudflare-access-auth.md) 替代本 ADR 的 per-connection scope 认证授权规则。工具、固定动作、业务和历史约束不变；生产切换仍待授权。

#249 已确认 5 个目标/任务读工具与 8 个创建、编辑、真实完成工具；详见 [方案与契约](../adventure/mcp-phase1.md)。沿用 ADR 0012、0015 的独立 OAuth 凭据、在线 grant/owner/撤销检查和 ADR 0023 的固定单动作 RPC。REST 与 MCP 共享窄业务服务及 schema，不透传 MCP token 到网页 API、不模拟 HTTP 请求、不允许模型选择 RPC 或直接写奖励。保留既有读聚合底层契约，只投影所需目标信息，拒绝引入通用 commands 或新业务表。MCP 未知结果保存原工具及原封套（含周期 today、version、requestId）；同账户仅原样重试（一次性完成无 today，跨日未知须人工核对而非盲目重试），历史回执优先，不能用新编号补写。

新增独立 `adventure:read`、`adventure:planning:write`、`adventure:completion:write`，既有四项账单权限和默认请求不变；旧授权无自动增权。仅原位扩展 grant scope CHECK，先迁移再发布。旧 Worker 严格解析新 scope，产生新授权后不能无条件降级；保留授权与业务事实，停写后具体决策回退或前向修复，不引入长期双轨兼容。移除授权或覆盖数据不属于自动回退。生产操作另获授权。
