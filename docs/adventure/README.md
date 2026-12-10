# 人生冒险

正式页面 `/adventure`。领域规则以 [CONTEXT.md](../../CONTEXT.md#人生冒险术语) 为准：目标是主结构，分类标签仅作展示；一次性任务及周期父任务可独立或归属目标。周期子任务、完成快照与已冻结奖励不随当前归属改变。规划时区为 Asia/Shanghai，不使用首页地区。

## 现行契约

- [单动作写入、回执与恢复](write-actions.md) 与 [四层职责](worker-db-boundary.md)：Worker 决定业务资格及奖励，RPC/DB 保证同 owner 版本、日期、幂等与原子事实。现行结构在 #260 合入；旧 commands 写入口已退役。
- [周期领域决定](../adr/0013-recurring-periods-and-completion-facts.md)、[周期事实存储](../adr/0014-recurring-storage-and-counters.md)；[已确认视觉基准](https://github.com/PancrasDuan/lifespace/blob/d2a0fa4ccb0b52edc44595fd2fc2dff27364df97/docs/evidence/56-recurring-approved-v1/README.md)。
- [目标分类决定](../adr/0010-goal-category-label-no-mainline.md)、[目标原型基准](goal-prototype-baseline.md)、[历史锁定调整](../adr/0011-adventure-historical-lock-removal.md)。
- [MCP 工具](../agent-mcp.md)；网页和 MCP 共用领域服务，Access 负责准入。
- [共享 schema](../../src/shared/)、[客户端](../../src/adventure/)、[Worker 领域服务](../../worker/adventure/)、[数据库](../../db/adventure/)。

## 验证

完整隔离验收使用 `npm run test:database -- --browser --workers=1`。由 [规划 runner](../../tests/support/run-planning-database.mjs) 统一调度：旧五表 SQL、当前 fresh 一次性/目标 HTTP 与事实审计、旧任务/目标回执 fixture、[周期升级/恢复专项](../../tests/support/run-recurring-database.mjs)（周期、MCP、恢复、客户端版本四组 HTTP 和对应浏览器）及目标迁移基线，不重复全套。以 [CI](../../.github/workflows/ci.yml) 为必跑入口；HTTP、浏览器、SQL 验证分别在 [tests](../../tests/) 内。历史五表/四表演进、一次性任务与周期回归结果、合成数据和恢复证明见 [历史索引](../history.md)、[#200 视觉](../evidence/200-recurring-frontend/README.md) 与 [#201 集成验收](../evidence/201-recurring-integration/README.md)。历史验收不代表当前 HEAD 实测。

## 读取与成长口径

- `GET /api/adventure` 读取当前账户工作区；现行 UI 的日期任务读取为 `POST /api/adventure/date-tasks/list`（一次性与有效周期子任务）；`POST /api/adventure/tasks/list` 保留一次性读取。周期父列表、详情、子列表、子详情分别用 `/api/adventure/recurring/list`、`/detail`、`/children`、`/child`（后三个也位于同一 recurring 路径下）。只读分页使用相同版本与服务端规划日期，日期列表和周期列表每批 10 项；当前 UI 使用的日期读取支持搜索。字段与响应见 [规划 schema](../../src/shared/adventure-planning.ts) 与 [周期 schema](../../src/shared/adventure-recurring.ts)，不另维护一套字段表。
- 今日聚焦区分过去实际完成、今日待完成（含逾期）与已完成、未来计划；允许提前完成一次性任务，实际完成日仍是操作日。周期规则冻结原锚点及完成时的子任务快照，生效关联不包含已撤销项。
- 一次性任务完成及每次周期完成各得 1 点经验；目标达成奖励按有效计奖行动数 N × 所选成就系数 C（1–3），N=0 固定 1 点。当前归属不改写过去计奖事实。取消合法完成时其奖励一起失效，目标终态保留既有成果。
- 成长基于全账户有效奖励：初始 1 级、0 经验，L 级升级成本 20+5×(L−1)，累计门槛依次为 0、20、45、75、110。七个成就是有效行动 1/10/50/100 次、达成目标 1/3/10 个，不额外计奖。实时计算等级、经验与成就，不保存解锁日期；合法撤销可降低经验与成就。权威计算见 [growth.ts](../../worker/adventure/growth.ts)，冻结历史金额不按新规则重算。

### 定向与历史专项

- `npm run test:database -- --goal-model --api <测试文件>`、`--browser-only --browser <测试文件>` 是 fresh 定向验收；`--legacy-model` / `--goals-only` 各自构建真实历史回执 fixture。定向通过不能冒充完整测试；`npm run test:database:runner` 实测跳过、报告、筛选与完整入口的验收边界。
- [旧客户端切换专项](../../tests/support/run-old-client-cutover.mjs) 保留依赖固定旧客户端构建的真实切换/交接回归（`OLD_ADVENTURE_DIST` 指向单独构建的历史客户端，`--handoff` 默认跑四种情景）；普通测试不构建旧客户端。
- [目标历史迁移单独恢复演练](../../tests/support/goal-backup-restore-rehearsal.mjs) 仅在需要复核旧目标分类非空库备份恢复时显式执行，保留独特的原格式对账；现代周期/#259 恢复已在默认专项运行。两者均只创建隔离库。
