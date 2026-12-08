---
name: lifespace-workflow
description: LifeSpace 开发、评审、发布与收尾精简流程（1 人开发 / 2 人使用，守住数据与写入底线，严禁过度复杂）。
---

# LifeSpace 开发与交付流程

## 0. 第一原则
本仓库服务 **1 人开发、2 人偶尔使用**（完全接受 5–10 分钟计划停机）。凡与该规模不符的多团队锁、双写兼容、零停机编排或形式化重流程一律禁止。开发与 `code-review` 只死守一条底线：**持久化数据不坏、写入流程不错、安全隔离与密钥不漏**。

## 1. 红 / 绿灯分级（按真实写入与安全语义，不限目录）
### 红灯（`red`）— 不可口头豁免底线门禁
只要改动**改变真实数据/写入语义（含 payload、确认、金额/时间/owner、幂等、重试恢复、客户端兼容）、鉴权/身份与账户隔离、公开接口契约、密钥/安全/构建/CI/流程规范自身，或关键影响无法核实**，一律红灯。保守判定包含：
- `db/**`（全部迁移、维护脚本与 SQL 定义，不得擅自修改/重命名/删除已合并历史迁移）；
- `worker/**`（除明确纯只读外部状态卡片如 `weather*`/`news`/`horoscope`/`*-status` 且未改配额/安全边界外，默认红灯）；
- `src/shared/**` 写契约与常量（`ledger`、`adventure-*`、`token-*-contract`、`contracts`）；
- `src/auth/**` 及前端写提交/金额/设备审批协调器（`src/ledger/{useLedgerSubmission,useAccountSubmission,api,Accounts,RefundForm,TransferForm,Finance,LedgerModal}`、`src/adventure/{pending-command,planning-api,usePlanning,PlanningWorkspace,RecurringDialog,RecurringTaskForm}`、`src/token/{api,DeviceConfirmation,TokenDevices}`）；
- `tools/token-collector/**`（直连 Supabase 受限 RPC 与本地事实）；
- 安全、配置、构建与治理：`wrangler.jsonc`、`public/_headers`、`vite.config.ts`、`build-plugins/**`、`scripts/{check-*,strip-worker-dev-vars.mjs,render-ledger-backfill.mjs,configure-*.sh,token-*.*}`、`.githooks/**`、`.gitleaks.toml`、`.github/workflows/**`、`.node-version`、`package.json`/`package-lock.json`（生产/安全依赖及构建部署脚本）、`AGENTS.md`、`.agents/skills/**`、`docs/agents/**`。
- 任何未明确归类的路径出现写入、契约或安全疑点时，保守按红灯处理。

### 绿灯（`green`）— 在已有持续授权范围内全自动直通
经确认**不改变上述写入语义、公开接口兼容性与安全边界**的变更：纯样式 CSS（不含 `auth.css` 等身份边界）、纯文案、纯只读展示、普通文档、不降低断言的新增测试。

## 2. 需求契约与开工
1. 先读关联 Issue（如有）、`CONTEXT.md` 与相关 ADR（含四层职责边界 [ADR 0026](../../../docs/adr/0026-worker-db-responsibility.md)）；能从仓库查到的不问用户。涉及整体架构、持久化表结构、核心数据语义、鉴权/公开接口或不可逆迁移时写 ADR；一般变更直接把契约写进 GitHub Issue 正文（沿用既有 5 标签，不新增标签）。
2. **绿灯清晰小需求**：不反复追问，写清目标/非目标/验收点后直接开干；**红灯或有歧义需求**：一次性汇总需要拍板的点（含写规则、不变量、是否停机），用户确认后即获非生产全链路授权。
3. 先成功执行 `git fetch origin`，再用 `orca-cli` 从最新 `origin/main` 建或复用单一任务 worktree（分支 `codex/<issue>-<slug>`）及主 session（多子 worktree 仅在跨独立模块确需并行时使用，由父任务统一集成发布）；新/旧工作区均须核对 `npm run setup:git` 已启用 `.githooks/pre-commit`。
4. 仅当任务存在**用户已确认原型**时，保留可追溯的合成/脱敏原型参考与桌面(1440)/手机(390)关键状态基准，并在 Issue 写明**允许修改区**与**禁改外围区（如共享导航）**（缺原型先取回，不凭字段清单猜测）；普通 UI 改动直接跑现有 Playwright 桌面/手机视口检查，严禁顺手改写未授权外围或放宽断言掩盖走样。

## 3. 开发、分层验证与评审
1. **必跑安全门禁与分层验证**：每次提交前均须启用/核对 `.githooks/pre-commit` 并执行 `npm run check:secrets`（不得按影响跳过）；按影响跑 `npm run build`（含 `typecheck`）、受影响 `test:secrets` / `test:api` / `test:security:portable` / `test:browser` / `test:collector-*`；任何**涉及实际数据库写入域**的改动（含纯前端写提交协调器）必跑对应隔离 **PG17 + PostgREST** 写回归（纯文档/CI/headers 等红灯不强跑本地 DB）。需出沙箱跑 loopback 测试时按授权执行，不跳过失败。
2. **防漂移**：绿灯若在实现或修复中改到了红灯语义/路径，**保留原 worktree 与提交**，通道单调升红，回补红灯契约并重跑对应隔离写回归。
3. **评审闭环**：极小绿灯（纯文档/文案/局部 CSS）作者单轮自审即可；功能性绿灯、带原型对照的 UI 及全部红灯做固定提交（`base/merge-base/HEAD`）独立双轴 `code-review`（遵守 §0 反过度设计铁律，聚焦真实数据、安全、范围与已确认契约问题，不为非阻塞风格偏好反复返工）。针对实际未收敛阻塞自动修复并更新 HEAD 重验，超过 **3 轮**仍未收敛时停止并找用户决策。
4. 有代码变更的 PR 关联 Issue（不用 `Closes #...` 自动关闭），合并前必须保证分支包含最新 `main`、最终待合并 `HEAD` 的 `.github/workflows/ci.yml` `validate` 全绿且适用评审与授权覆盖该 `HEAD`（不得绕过门禁）。

## 4. 发布、纯 MCP 迁移与线上核验
一次只发一个 PR；任何生产操作前核对当前 `main` 与现网部署未被他人改动。
- **绿灯直通（沿用用户已有持续授权，无需逐次再求签字）**：最终 `HEAD` 包含最新 `main` 且 `validate` 全绿 → `squash merge` 并删远端分支 → 确认 Cloudflare 部署成功且 SHA 匹配 → 跑生产只读探针（页面/Access/只读接口）→ 进入 §5 收尾。**若线上报错或探针异常：严禁擅自自动回滚**，先自行排查日志与接口定位根因（允许报“根因未明+已取得证据”）并汇报用户拍板；若用户批准回退，同样按 `release-6-stages.json` 的失败与回退校验清单执行。
- **红灯发布（读取同目录 `release-6-stages.json`，上线前找用户明确确认 1 次）**：
  - 涉及改库或较高写入风险默认**直接停机 5–10 分钟**；仅当已证明前后端兼容且属纯新增/低风险纯代码才可免停机；**免停机且可能影响真实写入时，须在本次用户确认中包含可执行的紧急停写授权，做不到就改为计划停机**。
  - 无代码 PR 的纯外部配置/DB 维护任务标记 `deploy: N/A`：仅跳过不适用的 PR/CI/部署步骤，仍须完成适用方案评审、验证、线上配置读回核验与明确授权（绝不用于跳过有代码任务的 CI）。
  - **停流与失败追踪底线**：尝试停流**前**先记 `traffic_stopped=true`（含部分/未确认停流），逐项记实际停流措施，全部恢复并验证通过后才置 `false`。遇未知结果先核实平台回执，已生效步骤仅补核验（已合并不再合并、已提交迁移不重复提交）；无法安全续跑或回退则等待用户，已出现新事实**且尚未确定经授权、不覆盖新事实的处置方案**时继续等待；绝不为满足 5–10 分钟目标带病恢复。
  - **Supabase 纯 MCP 硬规定**：所有外部/生产查询、迁移、备份**严禁走 REST API**，也不依赖本地 DB CLI，统一走受控 **Supabase MCP**。
  - **三类迁移与备份底线**（无法证明纯新增一律按原位/破坏性处理）：
    1. **纯新增**（只增新对象/新表索引，仅对新对象授权给既有角色，不改既有表/函数/索引/角色或全局权限）：记受影响对象、权限、迁移历史与现网基线及精确清理方式，停流可选。
    2. **原位 / 破坏性迁移**：停流停写排空所有写入口（含 `tools/token-collector` 直连上传与定时重试）后，通过 MCP 导出受影响表全量数据（核行数/哈希）与完整对象定义（DDL/函数/触发器/RLS/ACL/索引/约束/迁移历史）并存至不随 `.cache`/worktree 清扫的受控目录（严禁把真实数据发进聊天/Issue/PR），核验在隔离环境可还原（或确认停写后时间点的平台快照/恢复点），**缺可恢复证据直接阻塞，绝不用签字豁免**。
    3. **单事务完整性**：不因猜大小机械拆散单事务原子迁移；对体量较大的迁移，提前在当前发布会话对隔离目标实测完整单事务、同事务断言与迁移历史写入，结果不明不盲目重跑。

## 5. 安全收尾
- **硬拦截**：只要仍处于停机/部分停流（`traffic_stopped=true`）、迁移或部署结果未知、线上异常未解决或回退未验证，**严禁关闭 Issue、严禁删 worktree、严禁带病恢复流量**；失败或取消未完成时明确保留 Issue、工作区、备份与接续状态。
- **安全交付后**：补全 PR 发布证据与未验证项 → 关闭 Issue（回退或未完保持开放）→ 主目录无冲突时尝试 fast-forward 同步 `main`（遇未跟踪冲突非阻塞上报不覆盖）→ 清理 worktree 前确认无未保存内容、活跃服务或需接续工作，绝不自动删除用户未跟踪文件，再通过 Orca 清理流程移除工作区与本地分支 → 发 **3–5 行交付简报**（绝不吞掉未验证风险）。
