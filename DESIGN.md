---
name: LifeSpace Material Sage Calm
description: LifeSpace 五页工作台共用的视觉与交互规则
colors:
  page: "#f7f8f3"
  ambient: "#dcebdd"
  surface: "#fffefa"
  ink: "#202b25"
  muted: "#526259"
  primary: "#356948"
  action-text: "#315b42"
  primary-soft: "#e3eee2"
  field: "#f1f5ec"
  outline: "#dbe4d9"
  outline-strong: "#bccbbd"
  rail: "#f8faf5"
typography:
  body: {fontFamily: "Google Sans Flex, Noto Sans CJK SC, PingFang SC, Microsoft YaHei, sans-serif", fontSize: "14px"}
  page-title: {fontSize: "36px", fontWeight: 470, letterSpacing: "-0.025em", lineHeight: 1.2}
  label: {fontSize: "12px"}
rounded:
  surface: "24px"
  dialog: "25px"
  field: "12px"
  pill: "999px"
spacing:
  page-gutter: "40px"
  mobile-gutter: "15px"
  desktop-nav: "92px"
  mobile-nav: "65px"
components:
  button-primary: {backgroundColor: "{colors.primary}", textColor: "#ffffff", rounded: "{rounded.pill}", height: "44px"}
  field-standard: {backgroundColor: "{colors.field}", textColor: "{colors.ink}", rounded: "{rounded.field}"}
  panel-standard: {backgroundColor: "{colors.surface}", rounded: "{rounded.surface}"}
  dialog-standard: {backgroundColor: "{colors.surface}", rounded: "{rounded.dialog}"}
---

## Overview

Material Sage Calm 是两位使用者的日常工作台。导航、页面层级和可操作状态保持稳定，各页面按任务安排信息密度。五页正式实现以本规范和对应业务文档为准。[设计落地 PR #280](https://github.com/PancrasDuan/lifespace/pull/280) 记录了首次交付。

## Colors

鼠尾草绿环境渐变置于页面背景。暖白表面承载内容，深绿承载主要操作与选中状态。彩色状态同时给出文本或图形线索。辅助文字、占位文字与普通正文达到 4.5:1 对比度。

## Typography

自托管 Google Sans Flex，中文优先使用本地 CJK 字体。页面标题按用途分级，金额、日期与计数使用表格数字。关键辅助文字优先使用 12px 或以上，信息密集处按语义与可读性验收。

## Layout

桌面共用左侧栏，手机共用底栏与安全区。五个主目的地顺序稳定，账户入口可用。页面主体使用一致边距，按内容重排列数。桌面 1440px 和手机 390px 对照关键状态，补查 952px、320px 的换行、滚动和操作区域。

## Elevation & Depth

环境光只出现在背景，卡片使用暖白表面和轻阴影。卡片内部以间距和细分隔线组织关系。浮层需要清楚的焦点、关闭方式和返回位置。减少动态效果时仍可识别状态。

## Shapes

内容面板使用较柔和圆角，输入框边界连续，主次操作和短筛选采用胶囊形。触控主操作目标至少 44px，密集控件需保留可区分的点击区域。

## Components

- 导航采用固定顺序、文字标签、图标与清楚的当前页状态。桌面禁用占位随正式导航显示，手机优先给实际可用目的地留空间。
- 主要和次要操作用颜色角色和位置区分，表单有可访问名称、焦点和错误反馈。
- 人生冒险日期在任务表单上是一个入口。弹窗内直接输入或点选，确认回填，取消和 Escape 保留原值。日期合法范围及编辑权限仍由业务约束定义。
- 图表、账单、榜单和任务列表按数据类型组织。Token 的色阶与精确数值规则见 [Token 前端文档](docs/token-frontend.md)。

## Do's and Don'ts

- 复用 [共享样式中的语义变量](src/app/sage-tokens.css) 与已有组件。新增全站角色时同步文档与实现。
- 保留加载、空态、错误、禁用和键盘焦点。版式校验覆盖真实文案长度和手机可操作性。
- 主题、字体和资产采用本地实现。Material 3 提供组件参考，设计验收使用 LifeSpace 的规则和基准。
- 业务页面的例外写入相应业务文档，原则变更记录进评审证据。

## Token 图表

五桶依次使用 --token-0 至 --token-4（主绿、青绿 #4b817a、灰绿 #84917b、琥珀 #a87943、强轮廓色）。排行补色 --token-5 取轮廓色。热力图从少到多使用字段底色、主色浅底、强轮廓色、青绿和主绿，方格等距。警示文字用 --token-amber #8a5f2d。图表轴字至少 12px，选中摘要放在图外，数值与状态不单靠颜色传达。
