# 按访问账户独立维护书签

2026-12-13，[#294](https://github.com/PancrasDuan/lifespace/issues/294) 非生产实现。沿用 [ADR 0026](0026-worker-db-responsibility.md)。网页通过同源 GET /api/bookmarks 读取当前账户的书签，按新增时间倒序排列，在浏览器按单个标签筛选。POST 同路径提交 requestId 和 change，仅支持 create、edit、delete。Worker 从 Access 取账户，校验 HTTP(S) 地址，拒绝内嵌凭据，使用标准 URL 序列化结果去重，保留查询与片段。名称留空取域名。每条书签独立保存最多 20 个标签，按规范化后文本去重。

独立 schema 内两张表开启 RLS，仅通过授予 service_role 的固定函数访问。网址唯一性限定于账户。修改和删除同时匹配账户、书签 ID 与版本，删除前在界面确认。成功请求的 UUID 和内容摘要在同一事务入库，编辑后版本取本次请求 UUID。写入结果不明时弹窗可重发同一请求，关闭后刷新核对。已删除书签仅留请求回执，旧请求重放不会复活记录。

使用本地 PG17 和 PostgREST，设置 POSTGRES_BIN 和 POSTGREST_BIN 后执行 `node tests/support/run-tasks-database.mjs --bookmarks`。设置 PLAYWRIGHT_CHROMIUM_EXECUTABLE 后运行 `npm run test:browser -- bookmarks.test.ts navigation.test.ts` 复现界面，合成截图位于 .cache/bookmarks/。新增对象见 db/bookmarks/create.sql，生产迁移与发布另行授权。
