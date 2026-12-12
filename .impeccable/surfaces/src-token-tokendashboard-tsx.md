---
version: 1
slug: src-token-tokendashboard-tsx
primary_target: src/token/TokenDashboard.tsx
related_targets: [src/token/TokenTrend.tsx, src/token/TokenCalendar.tsx, src/token/TokenDevices.tsx, src/token/DeviceConfirmation.tsx, src/token/token.css]
---

# 正式 Token 看板

Mode: Operate. Inherit the approved LifeSpace world and the final copy-refinement prototype; do not reopen direction or concept selection. The older root PRODUCT.md describes ledger work and does not override #205/#217 or CONTEXT.md Token terminology.

THESIS: A trend-first authenticated Token page inside LifeSpace, with the exact approved hierarchy and real API data. Shared AppLayout, AppNavigation, AuthGate and PageLink remain the application shell.

OWN-WORLD: Mint/cream radial background #f2f6ef; forest ink #263f34; accent #365d45; white panels, fine #e3e9df borders, 14px radius; original L favicon and narrow 76/54px sidebar. Preserve the prototype's actual system fallback font; no network font.

STORY: Choose Beijing period and optional Agent/device/model; read total, comparison and model composition; inspect dates through trend and flat annual calendar; inspect receipts; explicitly approve/deny registration or disable a device.

FIRST VIEWPORT: Compact title, filter panel, one four-part metric band, desktop 2.35:1 trend/model split. Mobile keeps the sidebar, two-column filters and metrics, then trend/model/calendar/devices/collapsed daily details in that order.

FORM: Code implementation of the approved prototype. User authorized the existing world, six interaction corrections and concise copy; no design interview or concept board. Source read-only: /home/lighthouse/orca/workspaces/lifespace/codex-token-usage-dashboard/src/home/prototype-token-usage-v2. Its styles.css is the pixel authority. Approved screenshots: .impeccable/review/token-frontend/reference/{desktop,mobile}.png, copied unchanged from copy-refinement. Test-only data snapshot: tests/fixtures/token-dashboard/prototype.json, fixed Beijing 2026-11-15, total 51,938,778; never imported by production code.

FINISH: Fresh independent review of actual final screenshots and interaction evidence, plus fixed-SHA standards/spec reviews. Earlier prototype reviews do not cover this surface. Evidence at 1440/1024/768/390/320px and a narrow-height touch state. Unreviewed is unfinished.

No export, page-local section nav, 3D, permanent calendar detail row, daily preview, repetitive intro or footer. Preserve timezone and unknown/partial/unverified cost semantics. All API calls use the existing verified browser session. Device upload credentials and collector modules never enter the browser.

# #241 局部更新

趋势图的新版视觉依据为 #241 及 `836063daaf0ad9dec5f220f5d8f4772b0afae6f6` 的正式界面同样本截图；原型仅作为未授权区域依据。Token（默认）/费用单日主量柱，不再显示折线、图形切换或图例；悬停、轻触和键盘查日时在不占布局空间的浮动提示中逐行纵向展示当日模型排名前五及真实剩余「其他」，不改变趋势卡片高度。费用仍为单币种 API 等价估算，保留覆盖状态；模型构成、指标带周期对比、日历和设备等布局/行为不变。

全站视觉角色与组件规则见 [LifeSpace 设计规范](../../DESIGN.md)。Token 特有的图表、数值与设备规范见 [Token 前端文档](../../docs/token-frontend.md)。
