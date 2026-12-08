# LifeSpace Agent 规范

## 项目真实规模与反过度设计铁律（实现与评审均须遵守）
- **开发规模**：1 人开发（作者 + AI 助手，串行推进发布，一次只发一个 PR，不存在多团队并发抢发）。
- **使用规模**：2 人偶尔使用（作者与 1 位朋友，完全接受 5–10 分钟计划停机）。
- **禁止过度复杂与过度防御**：设计、实现、测试、流程及 `code-review` 必须以此真实规模为尺度；能用停机、重跑、回退上一版或简单清单解决的问题，绝不引入兼容层、双写、复杂状态机、分布式锁或额外工具框架。

## 唯一不降级底线
- **数据与写入安全**：真实持久化数据完整（原位/破坏性迁移前停写 + 可恢复备份 + 单事务）、写入与幂等逻辑正确、Cloudflare Access 鉴权与账户隔离；提交前启用并核对 `.githooks/pre-commit` 与密钥扫描（`npm run check:secrets`），不泄露凭据或白名单。
- **Supabase 硬规定**：生产/外部 Supabase 数据查询、迁移与备份严禁私自改用 REST API，也不要求本地 DB CLI；统一且仅通过受控 **Supabase MCP**（或经用户批准的平台快照/恢复点）执行。本地 PG17 CLI 仅用于隔离测试。
- **分级授权与门禁**：绿灯变更在用户已有持续授权范围内自动合并、部署与只读核验；红灯变更（动数据、写语义、鉴权、公开接口契约、安全/CI/规范自身或影响无法核实）及超出已有授权的生产操作须获用户明确批准。有代码 PR 须最终 `HEAD` 的 CI `validate` 全绿且包含最新 `main`；Issue 授权不等于当前会话已拥有外部平台工具权限。

## 业务真相与开发流程
- 领域术语：[CONTEXT.md](CONTEXT.md)；Token 界面专用契约（不推广全站）：[DESIGN.md](DESIGN.md)；重大决策：[docs/adr/](docs/adr/)；任务跟踪：`PancrasDuan/lifespace` GitHub Issues（沿用既有 5 标签：`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`）。
- **开发与交付流程**：加载项目级 Skill `.agents/skills/lifespace-workflow/SKILL.md`；若当前宿主未自动发现，直接按相对路径读取该文件，涉及红灯发布或迁移时同时读取 `.agents/skills/lifespace-workflow/release-6-stages.json`。
