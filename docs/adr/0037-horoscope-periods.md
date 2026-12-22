# 星座运势按北京时间一次返回两日内容

**状态：Accepted**（[Issue #302](https://github.com/PancrasDuan/lifespace/issues/302)）

ALAPI 单次响应已包含今日与明日。保持 GET /api/horoscope 的唯一参数 sign，Worker 在 v2 响应中将单日内容放入 periods.day 和 periods.tomorrow。今日必须属于当前北京日期，明日必须属于次日，明日缺失或无效时仅该项为 null。前端在本地切换周期。

KV 以 v2 前缀隔离新结构，仍按北京日期和星座缓存到次日零点。v1 自然过期。发布后各星座首次读取可能重新回源，已打开的旧页面需刷新以使用新契约。
