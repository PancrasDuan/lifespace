# 网页收藏接入共享 MCP

[Issue #300](https://github.com/PancrasDuan/lifespace/issues/300) 在现有 Access 账户边界下增加[四个收藏工具](../agent-mcp.md#网页收藏工具)。已获准使用 MCP 的用户均可操作自己的收藏。保留账单工具、协议版本和既有服务标识，服务实现版本升至 3.1.0。

沿用 ADR 0026 和 0033。Worker 在本人书签列表内筛选，写工具固定映射到 create、edit、delete，共用网页的字段校验、版本检查与请求回执。删除由客户端在明确确认后调用。不增加数据库对象，不更改网页接口或恢复 Adventure 工具。
