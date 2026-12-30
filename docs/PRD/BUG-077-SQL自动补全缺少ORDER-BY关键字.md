# BUG-077：SQL 自动补全列表缺少 ORDER BY 关键字（TiDB 连接反馈）

- 类型：缺陷（SQL 编辑器自动补全候选）
- 状态：**已修复（2026-12-30 用户授权在新工作区修复正式软件后实现；单元测试 6/6、隔离软件验证 36/36、`npx tsc --noEmit`、`npm run build` 通过；待真实桌面与用户验收；未发布、未替换便携版）**
- 来源／归属：用户 2026-12-30 反馈「我是用 tidb 好像 sql 查询页面没有 order by 关键字，是不支持还是不适配」，进一步确认具体为「自动补全列表里没有 ORDER BY」，并授权修复正式软件。归属 [EPIC-029](../Plan/Epic/EPIC-029-数据库管理与查询工作台.md) → [FEAT-070](../Plan/Feature/FEAT-070-数据库管理与查询工作台.md) → [STORY-243](../Plan/Story/STORY-243-数据库表导航与SQL工作区.md)（新增 AC-STORY-243-29）。界面基线继承 [UI-CR184-v30](../UI/文档/UI-CR184-数据库管理工作区设计.md)，增量设计见 UI-CR184-v31。
- 优先级／负责人／依赖：P1 查询编写体验；主代理；涉及 `src/dbkit/core/sqlCompletion.ts` 与其单元测试；不改 Rust、TiDB 驱动、SQL 执行或语法高亮。

## 1. 现象与结论（是否 TiDB 不支持）

- **不是 TiDB 不支持，也不是连接类型未适配**：本产品把 TiDB 记为 `kind=tidb`、协议 `mysql`（`src/dbkit/core/dbcatalog.ts:89`、`src-tauri/src/dbkit/catalog.rs:337`），在 7 种开放类型内；SQL 编辑器关键字表、补全分析、查询创建工具均不排除 TiDB，执行层亦无「TiDB 不支持 ORDER BY」的限制。
- 隔离实测（真实 dbkit + TiDB 合成连接，见 §2）：`SELECT * FROM orders ORDER BY id DESC` 的 `ORDER BY` 按关键字着色；在 `SELECT * FROM orders ` 后补全列表已包含 `ORDER BY`，继续输入 `o` 只剩 `ORDER BY`；查询创建工具默认 MySQL 方言，添加排序后预览生成 ``ORDER BY `id` ASC``。
- **真实缺口**：自动补全的「子句关键字候选」不完整——已有 `ORDER` 后再输入空格或 `B` 时不会提示 `BY`（`GROUP` 同样不会提示 `BY`）；在 `WHERE`/`AND`/`OR`/`HAVING`/`ON` 尚未成条件的空位、表名后待选场景等处没有给出关键字候选，`ORDER BY` 只出现在部分子句位置。用户输入 `ORDER ` 后看到的候选只有字段/函数或与 `order` 前缀相近的表名，因而判定「补全列表里没有 ORDER BY」。

## 2. 根因（源码核对与实测）

1. `src/dbkit/ui/SqlEditor.ts:42-55` `SQL_KEYWORDS` 已包含 `"ORDER BY"`、`"GROUP BY"`、`"HAVING"` 等全部关键字，问题不在关键字表。
2. `src/dbkit/core/sqlCompletion.ts` 按光标所在子句拼候选：
   - `clause === "from" | "join"` 且表名写完后给出含 `GROUP BY`/`ORDER BY` 的子句列表（`sqlCompletion.ts:356-367`）——实测存在；
   - `clause === "where" | "having" | "on"` 且条件写完（`endsExpression`）后给出含 `GROUP BY`/`ORDER BY` 的后续子句（368-380）——实测存在；
   - `WHERE `、`AND `、`OR `、`(` 等「尚未成条件」位置只给字段/别名/函数/`NOT`/`EXISTS`/`CASE`（375-379），**没有关键字候选**，输入 `o`/`ord` 无 `ORDER BY`；
   - `clause === "group" | "order"` 分支（381-388）只给列/别名/函数（或在表达式完成后给 `, ASC DESC LIMIT OFFSET UNION`），**从不给 `BY`**；实测 `SELECT * FROM orders ORDER ` 候选为 `orders, SELECT` 类字段/表名，继续输入 `o` 或 `b` 无 `BY`/`ORDER BY`，补全浮层关闭；
   - 语句起始（空编辑器）仅给开启语句的关键字（338-341），本就不含 `ORDER BY`。
3. 以上缺口为方言无关的补全分析逻辑问题，任何连接类型（含 TiDB）表现相同；应用级 SQL 关键字表与查询创建工具无需针对 TiDB 另做适配。

## 3. 目标与范围

- 本次包含：
  - 在 `ORDER`、`GROUP` 之后补全 `BY`（输入空格后候选列出 `BY`，输入 `b`/`by` 命中；接受后得到 `ORDER BY`/`GROUP BY`）；原有列/别名/函数候选保留（`ORDER BY` 之后仍补字段）。
  - 在尚未成条件或待选对象的子句位置（`FROM`/`JOIN` 表名待选、`WHERE`/`ON`/`HAVING` 空位及 `AND`/`OR` 之后等）以较低优先级补充完整 SQL 关键字候选（至少含 `ORDER BY`、`GROUP BY`、`WHERE`、`HAVING`、`LIMIT`、`UNION` 等），使输入 `o`/`or`/`ord` 均能在补全列表中看到 `ORDER BY`，且不改变高优先级字段/表名/子句候选的排序。
  - 保持既有 SQL 高亮、执行、查询创建工具排序与 TiDB 适配不变；对全部连接类型生效。
  - 在 `src/dbkit/core/sqlCompletion.test.mjs` 增加上述上下文单元测试。
- 不包含：不新增 TiDB 专属方言分支或关键字表；不修改执行层、Rust、数据库、查询创建工具与语法高亮；不改变补全触发时机与弹窗样式（补全浮层示意仅作为设计原型演示）。

## 4. 验收标准（AC-STORY-243-29）

1. 给定 TiDB（或任一）连接 SQL 查询页，在 `SELECT * FROM orders ` 后触发补全及输入 `o`，候选列表包含 `ORDER BY`。
2. 给定 `WHERE id = 1 ` 或 `... GROUP BY status ` 后输入 `o`，候选列表包含 `ORDER BY`；在 `WHERE `、`AND `、`OR `、`HAVING `、`ON ` 等空条件位置输入 `o`/`ord`，候选列表同样包含 `ORDER BY`（位于字段/表名之后，不挤占高优先级候选）。
3. 给定已输入 `ORDER `（或 `GROUP `），候选列表包含 `BY`，输入 `b` 可命中并补全为 `ORDER BY`（`GROUP BY`）；`ORDER BY ` 后仍正常补全字段与 `ASC`/`DESC`/`LIMIT`。
4. 给定语句起始空编辑器，保持既有「仅开启语句关键字」语义；不把 `ORDER BY` 置于首位或默认选中。
5. 验收依据：`sqlCompletion` 单元测试（新增用例全部通过、既有用例不回归）、`npx tsc --noEmit`、`npm run build` 通过；正式软件隔离验证（真实 dbkit 查询页 UI 输入顺序）覆盖 TiDB 连接下补全列表出现 `ORDER BY` 与 `BY` 的截图证据，见 `docs/Test/REPORT-BUG075-077-软件实现验证.md`。真实 Tauri／WebView2 桌面与用户验收未执行时保持待验收口径。

## 5. 修复实现（2026-12-30 已落地）

- 设计基准：UI-CR184-v31（补全候选示意包含 ORDER BY 与 BY）；工作包见 `docs/LLD/WP-BUG075-077-FEAT070-数据库三项修复工作包.md`。
- `src/dbkit/core/sqlCompletion.ts`：新增 `pendingBy` 检测（光标前最后一个非引号词为 `ORDER`/`GROUP` 且尚未出现 `BY`），该分支以高优先级给出 `BY` 候选（空格后首位、输入 `b` 命中，回车得到 `ORDER BY`/`GROUP BY`）并保留关键字候选（`ORDER o` 仍可看到 `ORDER BY`）；新增 `addAllKeywords()` 在 FROM/JOIN 表名、WHERE/ON/HAVING 空位及 AND/OR 后、GROUP/ORDER、SELECT 列表等分支以 boost 0 追加完整关键字候选（既有字段/表名/子句候选保持更高优先级）；语句起始空编辑器只给开启语句关键字的语义不变。
- 测试：新增 `src/dbkit/core/sqlCompletion.test.mjs`（6 个用例覆盖上述上下文与无元数据情形），`node --test src/dbkit/core/sqlCompletion.test.mjs` **6/6 通过**；真实 TiDB 合成连接查询页 UI 输入顺序见 [REPORT-BUG075-077-软件实现验证](../Test/REPORT-BUG075-077-软件实现验证.md)（FROM 表名后与输入 o 出现 ORDER BY；ORDER 空格首位 BY、输入 b 命中并接受；WHERE/AND/GROUP BY 后 o 均含 ORDER BY）。TiDB 目录/执行/高亮/查询创建工具未改动；真实 TiDB 实库与用户验收未验证；未发布、未替换便携版。

## 6. 变更记录

| 日期 | 编号 | 原因与影响 |
| --- | --- | --- |
| 2026-12-30 | BUG-077 | 用户反馈 TiDB 下 SQL 查询页好像没有 ORDER BY 关键字并授权修复。查证 TiDB 已按 MySQL 协议适配、语法高亮与查询创建工具排序均含 ORDER BY；真实缺口为自动补全在 `ORDER`/`GROUP` 后不提示 `BY`，且空条件/待选表名等子句位置不提供关键字候选。已在补全分析中补充 `BY` 与低优先级关键字候选，并增补单元测试（6/6）与 TiDB 查询页 UI 验证；待真实桌面与用户验收。 |
