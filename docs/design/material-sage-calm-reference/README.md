# 方案 A 验收基准

用户确认的 5174 原型，基于 `e31096f99a6ae4fd9961c29bccd3634b2c12ad3a` 与原工作区首页 v3 的局部差异。只包含合成数据。桌面主页面为 1440px 布局，手机截图为 390×844px，日期弹窗为同一交互的实际渲染截图。截图中的日期与数据为抓取时值。

| 页面 | 桌面 | 手机 |
| --- | --- | --- |
| 首页 | [桌面](home-desktop.png) | [手机](home-mobile-viewport.png) |
| 新闻 | [桌面](news-desktop.png) | [手机](news-mobile-viewport.png) |
| 人生冒险 | [桌面](adventure-desktop.png) | [手机](adventure-mobile-viewport.png) |
| 财务 | [桌面](finance-desktop.png) | [手机](finance-mobile-viewport.png) |
| Token | [桌面](token-desktop.png) | [手机](token-mobile-viewport.png) |
| 日期弹窗 | [桌面](adventure-date-picker-desktop.png) | [手机](adventure-date-picker-mobile.png) |

[合成原型归档](approved-prototype.tar.gz) 供历史复现。在临时目录解出基线提交，加上归档内的 `lifespace-279-approved-source.patch`，用 Node 24 安装锁定依赖后运行 `node .impeccable/mocks/material-sage/preview.mjs`。使用 Chromium、Asia/Shanghai 时区及原型自托管字体。页面时间使用本地运行日。对照新旧构建时在同一轮固定浏览器时钟和接口样本。参考截图与正式界面的预览工具条、账户入口和真实数据差异见 [落地方案](../material-sage-calm-rollout.md)。
