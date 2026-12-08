# 方案设计规范（已迁至项目级 Skill）

设计尺度铁律、唯一底线与交付约定已整合至 [AGENTS.md](../../AGENTS.md) 与 [lifespace-workflow](../../.agents/skills/lifespace-workflow/SKILL.md)。

### 四层逻辑架构与职责

Frontend → Worker → RPC → DB 四层逻辑职责及约束治理权威依据见 [ADR 0026](../adr/0026-worker-db-responsibility.md)（Worker 决定业务，RPC 组织事务，DB 提供存储与底层一致性；Token 采集直连例外暂保留），领域术语见 [CONTEXT.md](../../CONTEXT.md)。历史长篇原文保留在 Git 历史中，不再重复维护。
