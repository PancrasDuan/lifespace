# Token 后端

上传遵循 [ADR 0038](adr/0038-tokscale-submit-upload.md)。只读查询和退役流程遵循 [ADR 0039](adr/0039-token-dashboard-v2-and-retire-legacy-collector.md)。

npm run test:token-database 仅启动本机隔离 PG17 与真实 PostgREST，支持 POSTGRES_BIN 和 POSTGREST_BIN。依次回放历史迁移，比较新表数据，验证 RLS、函数权限、备份还原、写读与失败回滚。生产库不得使用此脚本。
