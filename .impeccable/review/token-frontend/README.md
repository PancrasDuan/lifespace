# Token 已确认视觉基准

- [桌面参考（1440px）](reference/desktop.png) 与 [手机参考（390px）](reference/mobile.png) 原样保留，来自父工作区最终 copy-refinement。
- 正式页面视觉契约见 [DESIGN](../../../DESIGN.md)；基准仅用于授权范围内的视觉检查，真实业务行为以自动测试为准。

历史阶段04/05 的正式页面、交互、真实隔离链路截图及同名 JSON 元数据（含视口、触屏、焦点和源码摘要）已移出当前工作树；完整原路径、文件字节及说明见 [精简前固定目录](https://github.com/PancrasDuan/lifespace/tree/390fdf2480e915609157727ef2949b3c368eecd8/.impeccable/review/token-frontend)。[原集成 manifest](../../../docs/evidence/token-integration/manifest.json) 保留生成时的原路径/摘要，按当时的 source SHA 与固定目录解释，不是当前 HEAD 的验收或真实设备证明。

常规 Token 浏览器/真库测试输出到 `.cache/token-frontend`（PNG 及 JSON）。明确采集证据时可设置 `TOKEN_TREND_SCREENSHOTS=<输出目录>`；不把日常测试产物重新写入 Git 跟踪历史基准。
