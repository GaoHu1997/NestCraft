# LLD-CR184：数据库管理实现方案

- 关联：[CR-184](../PRD/CR-184-数据库管理模块.md)、[FEAT-070](../Plan/Feature/FEAT-070-数据库管理与查询工作台.md)、STORY-242～245。
- 当前阶段：首期技术事实及 STORY-243 多 SQL 标签、选区执行、结果筛选/排序与视图复制增量方案；Story-244/245 与 STORY-243 其余高级 AC 仍待实现。
- 层级授权：用户 2026-12-22 明确授权编码，并指定先开发后补文档。此文为事后记录，不声称编码前 UI 准入已完成。

## 1. 现有实现与边界

- React 外壳：`src/App.tsx` 主菜单、窗口内容分发；`src/store/app.tsx` 以 `database:<sourceId>` 为对象窗口 key。
- UI：`src/modules/database/index.tsx`、`database.css`。目前提供源清单/表单、连接提示、左侧对象树、SQL/数据/结构视图。
- API：`src/api/index.ts` 新增 8 个 `database_*` invoke 包装。
- Rust：`commands/database.rs` 保存基础资料、连接状态与查询/目录；`lib.rs` 管理进程内 `DatabaseState` 并注册 commands。
- 依赖：`odbc-api`（关闭 prompt 默认特性，仅启用 ODBC 3.8）、`aes-gcm`、`rand`；driver 由目标机安装，未随本应用打包。

## 2. 数据结构与凭据

- 设置键 `database.sources.v1` 存 `{id,name,kind,host,port,user,database,driver,encryptedPassword?}` JSON；现阶段复用已存在的 `setting_default`，不增加 schema/version migration。
- 密码使用 AES-256-GCM，12-byte OS CSPRNG nonce，source id 作 AAD，密文为 `v1:<base64(nonce+ciphertext)>`。32-byte random key 位置为 storage root 的 `secrets/database-manager.key`；Unix 创建权限 0600；缺 key 但存在旧密文时不生成替代 key。该本机文件模型仍需对照产品现有 secret-store/便携迁移策略审查，不能作跨设备可恢复承诺。
- 设置读取对未知类型、坏记录及重复 ID fail-closed；允许的数据源上限 500、密码上限 4 KiB、SQL 上限 1 MB。

## 3. Tauri 契约与连接流程

- `database_source_list() -> DatabaseSource[]`
- `database_source_save(source, password?) -> void`；空密码在编辑时保留现有密文。
- `database_source_delete(id) -> void`；先释放本地连接再删除。
- `database_source_test(source, password?) -> void`；`database_source_connect(source,password?) -> void`；`database_source_disconnect(id) -> void`。
- `database_table_list(id) -> DatabaseTable[]` 与 `database_table_columns(id,schema,table) -> DatabaseColumn[]` 通过 ODBC catalog APIs；`database_query(id,sql) -> {columns,rows,truncated}` 最多 2,048 列、1,000 行且计算 JSON 转义后的累计响应估算不超过 8 MiB，超过返回错误而不发出部分结果。ODBC `get_text` 单字段读取本身仍会先增长临时 buffer，因此序列化预算不等价于对单字段读取的完整内存上限。
- 每源维护一个 `Connection<'static>`，包在 `Arc<Mutex<_>>`；阻塞 ODBC 在 `spawn_blocking` 中运行，同一连接串行访问。关窗口/删源断开；当前不持久化活动连接。
- 类型白名单：`mysql/oracle/sqlserver/tidb/postgresql/dameng/kingbase`。默认 driver 名是可编辑模板，不是对目标机驱动已存在的事实证明。

## 4. 连接串、差异与错误

MySQL/TiDB 使用 MySQL ODBC；PostgreSQL/PgSQL 与人大金仓走 PostgreSQL ODBC；SqlService/SQL Server 使用 Microsoft SQL Server ODBC；Oracle 与达梦走其 ODBC driver。连接串根据 vendor 拼接；密码按 ODBC `{...}` 规则转义，错误截断且对常见原始/转义密码执行替换。各家 service/schema/认证/TLS/Unicode/分页/元数据行为目前仅为初始 mapping；未通过七类真实驱动矩阵前不承诺等价支持。后续如单 ODBC API 无法稳定表达某类，应按 capability 接入专用 transport，不能降低 AC 或吞掉错误。

## 5. UI、滚动与工作区

- 数据源列表在 app home 路由中；每个 source 独立窗口。进入前连接，侧边列出表/视图；右侧有 SQL、数据、表结构三种面板。
- SQL 用 plain textarea；已有 SQL tabs 与选区执行，但无 history/favorites/补全/格式化。数据预览是只读 ODBC text projection，BLOB/大字段/多结果集还未完整处理。表点击并行读取数据与字段结构，使用请求序号丢弃切换表后的迟到回执。
- `database.css` 使用 `--surface/--line/--primary/--ink` 等本项目语义色。UI-CR184-v1 静态演示后补；源码未做同视口/主题逐场景成对视觉审查。
- UI-SCROLL-001：`.db-object-tree`, `.db-result-scroll`、窗口滚动区域和模态正文应初始隐藏、真实滚动显示、停止700ms隐藏、嵌套隔离并保留编辑状态。源码只声明原生 overflow 并依赖全局 `scrollbar.ts`；动态软件验证未跑。

## 6. 剩余实现顺序与恢复

1. 先确认七类厂商 ODBC 安装、连接字符串/TLS/服务名及错误矩阵，再加入真实连接回归。
2. 在多 SQL 标签已覆盖草稿/结果基础上，再补查询历史/收藏、格式化与 completion、分页/取消/多结果/事务；随后才开放真实行编辑与安全主键更新。
3. 另行逐厂商实现结构设计、对象/例程、ER/字典/监控/调度、导入导出/备份同步、驱动与 SSH/TLS；按 AC 分批验证。
4. 现阶段 rollback：删除入口与新 module/commands/dep，重建前端/Cargo lock；已有数据库 `setting_default` 未写迁移。已创建密文/ key 时删除代码不会删除用户配置，回滚不能自动删除 key/配置。

## 7. 实际验证

- `npm run build`：最终复跑通过（TypeScript 与 Vite）；Vite 输出既存 `@tauri-apps/api/event.js` 动态/静态导入提示。
- `cargo check --offline --manifest-path src-tauri/Cargo.toml --lib`：通过（194 warnings；数据库模块参与全库检查）。数据库定向 Rust 测试需设置 `$env:NESTCRAFT_TEST_MANIFEST='1'`，用于生成 Windows common-controls v6 测试清单；本工作最近复跑 `cargo test --offline --manifest-path src-tauri/Cargo.toml --lib commands::database::tests -- --test-threads=1` 为 **6/6 通过**。之前不带清单出现的 `0xC0000139` 是已查明的测试宿主启动条件问题，不再是当前测试结论。真实数据库/驱动仍未覆盖。
- 七类数据库、Tauri WebView2、真实 ODBC driver、浅/深成对画面、窄屏及 UI-SCROLL-001 实际软件序列：未执行。

## 8. STORY-243 / AC-08 多 SQL 标签增量（2026-12-22）

- 关联：`FEAT-070 / STORY-243 / AC-STORY-243-08`；本节属于同一 Feature，不扩展到收藏、历史、事务、SQL 格式化/补全、结果分页/多结果/取消。
- 设计先行：编码前先更新可查看原型资源 `docs/UI/database-cr184/index.html`，记录为 [UI-CR184-v2](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v2sql-查询标签2026-12-22)，用本地 Edge headless检查 tab create/switch/edit/restore和对应结果摘要并保存设计截图。原型只用合成数据/假执行反馈，不连接业务端。
- 状态归属：每个 query tab 以稳定会话内 `id` 绑定 `{name, sql, result, error, running}`；活动标签另用 `activeQueryId` 指定。`useState` 本地内存保存，不迁移数据库、不持久化，退出该窗口后草稿消失。新建标签空 SQL/空结果；关闭最后一标签时生成一个空白标签，不复用已关闭 ID。
- 执行隔离：执行开始捕获 source ID、tab ID 与 SQL 字符串并把该 tab 标记 running；同一标签重复执行禁用，但不因为另一个标签正在执行而禁用当前标签；响应只通过捕获 tab ID更新仍存在的那个标签。若标签已关闭或 sourceId 对窗口变更失效，丢弃旧回执；关闭运行中的标签禁用。SQL错误存放到发起 tab 的 error，不覆盖其他 tab 的结果。
- 关闭语义：SQL 相对该标签初始内容有改动时，关闭需显式浏览器确认；取消则保留 tab/SQL/结果。未改动空白或预置 SQL 标签可直接关闭；执行中关闭入口 disabled。当前不提供持久化保存查询，dirty 标记意指离开/关闭会丢失本地改动，不代表已有保存/收藏状态。
- UI 合同：在现有 SQL/数据/结构主导航内，SQL 主面板增加横向 tab strip，标签项与关闭按钮是独立可聚焦按钮；选中态沿用 `--primary` 语义 token，dirty 仅使用 warning 语义色；明确 aria label。窄屏保持水平浏览并隐藏数据源 context，不压缩标签到不可读；浅深模式继承工作台语义变量。
- 滚动义务清单：`UI-SCROLL-001` / `UI-CR049-v1`，新增 `.db-sql-tab-strip` 横向溢出，另有 `.db-object-tree` 与 `.db-result-scroll`。验证初始透明、真实横向/纵向滚动显现、最后滚动后700ms隐藏、hover不单独唤醒、嵌套目标隔离，以及 textarea 草稿/光标保留；不能通过禁用 overflow 或改动滚动条宽度隐藏。UI v2 已在软件修改前登记上述设计覆盖；正式软件动态视觉验证仍需要执行。
- 数据设计：无持久化结构变化，无需 DB 文档；仅每个数据库窗口组件的瞬时内存状态。
- 验证状态：SQL 标签/选区/结果视图/目录与表请求守卫及数据库类型合同测试最终 **14/14** 通过，`npm run build` 与 Rust `cargo check --lib` 通过；AC-10 Edge headless 原型复验匹配/无匹配/清空、排序与标签隔离全部通过、`pageErrors=0`。定向 Rust 数据库测试随后在 `NESTCRAFT_TEST_MANIFEST=1` 下 6/6 通过，最新驱动清单增量结果以 REPORT 为准；原缺 Windows 清单的启动问题不再作为现行结论。正式 React/API fake IPC 逆序成功/失败、确认弹窗、7 类驱动、Tauri 运行、正式软件/原型成对视觉及 UI-SCROLL-001 动态软件滚动仍未执行；未有真实数据库驱动就不声称厂商验收。

## 9. STORY-243 / AC-09 选区优先执行（2026-12-22）

- 关联：`FEAT-070 / STORY-243 / AC-STORY-243-09`；复用 v3 设计与 UI-CR049-v1，无新增页面/滚动区域。正式实现前更新可查看原型，记录为 [UI-CR184-v3](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v3选区优先执行-sql-2026-12-22)。
- SQL 选择器 `sqlToExecute(sql,start,end)`：校验并裁剪 selection 范围；非空选区取其文本，trim 后为空时拒绝，不退回全文；无选区取全文并 trim；空白全文返回 `null`。执行按钮和 Ctrl/Meta+Enter 共用该选择逻辑，IPC只接收确定的单个 SQL 字符串，不尝试按分号自行拆分。
- 交互状态：textarea `onSelect` 更新动作标签为「执行选中 SQL」；切换 query tab 后清除旧编辑区 selection，以避免一个标签的残留 DOM 选区误导另一个标签。按钮 click 时再次读 textarea selection，而非相信之前的 React selection flag，避免 stale UI state 决定实际 SQL。执行时将选定 SQL 快照传给现有 tab-identified run path；用户可编辑下一版草稿，当前结果仍按发起 tab 返回。
- UI/滚动：沿用 SQL 编辑器既有键盘/滚动行为；没有新增滚动槽或改变 textarea overflow/尺寸。UI-SCROLL-001 仍适用于编辑区，本轮功能定向测试未代替正式动态滚轮验证。
- 验证：selector cases 覆盖 partial selection、全文、空白文本及 reversed invalid offsets；Edge headless 设计原型检查 selection button label、模拟回执标记及全选/取消选中回到全文标签。React/Tauri integration、真实连接/多语句驱动兼容与视觉成对验收仍未完成。

## 10. STORY-243 / AC-10 结果本地筛选/排序及目录请求门控（2026-12-22）

- 关联：`FEAT-070 / STORY-243 / AC-STORY-243-10`。使用 UI-CR184-v4 为正式界面增量基线，先在静态原型验证后编码。
- `resultView.ts` 纯函数对 `DatabaseQueryResult.rows` 做当前已加载行的文本包含匹配和 `Intl.Collator({numeric:true,sensitivity:'base'})` 本地列排序，NULL展示值作为空串；保留源序号作为相同值稳定排序次序。用户可切换列/方向，越界列不重排。过滤/排序只通过 `map/filter/sort` 派生渲染行，不变更 tab 的源 result。
- `QueryTabState` 每标签保存 `resultFilter/resultSortColumn/resultSortDirection`；切换不串条件，新结果回执只更新 `result`，保留 view state。结果上方展示 `视图 n/loaded 行 · 仅当前已加载数据`；无匹配时用表内单行空态保留底层 result 和清空条件后的恢复可能。截断提示独立保持，不能将视图行数称为服务端总数。只附着 SQL 结果面板，表预览组件默认无此控制。
- 目录请求门控：`loadTables` 每次递增 `catalogRequestId`，只有 epoch 仍是最新且请求 sourceId等于当前 sourceId 才能 setTables/setError/setLoading；source切换先清旧 source/tables/error并退休 epoch，避免组合标题与树短暂混合。并发同源刷新按最新 request wins。
- UI-SCROLL-001：复用现有 `.db-result-scroll` / `.db-object-tree`，不加新溢出容器、不改可滚尺寸；后续正式软件仍需动态滚动成对验收。排序控件支持按钮键盘触发/ARIA方向标签。
- 验证：`resultView` 纯函数覆盖匹配/无匹配/不改源快照、numeric sort、升降序、NULL/平手、越界、header转移；tab联测过滤/排序隔离和新result收敛；`requestGuards` 验证A/B来源与 epoch（含表数据/字段请求）；前后端七类型静态合同与数据库全部定向测试 **14/14**、Edge headless本地筛选/排序/换标签及 build 通过。以上都不是React/Tauri真实IPC和真实数据库运行验收。

## 11. STORY-243 / AC-11 当前视图 TSV 复制（2026-12-22）

- **UI 基线**：先按 [UI-CR184-v5](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v5复制当前-sql-结果视图2026-12-22) 更新并验证静态原型，才改正式 SQL 结果栏；设计截图与 hash 登记在验证报告。本次沿用既有 `.db-result-scroll`，不新建滚动区域，UI-SCROLL-001 / UI-CR049-v1 继续适用。
- **实现**：`resultView.ts` 提供当前 SQL 标签已加载 rows 投影；`resultCopy.ts` 的 `resultViewToTsv(columns, rows)` 将投影作为 TSV header + body 序列化。NULL 输出 `NULL`，包含 tab/CR/LF/双引号的字段按 TSV 双引号规则包裹并双写内引号，末尾不追加 newline。React 使用 `navigator.clipboard.writeText()`；只有 Promise resolve 后 announce 复制行数。不可用/拒绝时调用现有错误 toast，原结果及标签筛选/排序状态保持。copy feedback 带 queryId，切换查询标签不把上一标签的状态提示误显示给当前标签。
- **权限/边界**：不执行 IPC/SQL、不申请更多行、不改变数据库；不提供全量数据导出，也不涵盖表编辑/更新/撤销。clipboard API 是否可用于目标 Tauri WebView2 尚须实测。
- **验证**：`resultCopy.test.mjs` 覆盖 header/rows、空投影、NULL、tab/CR/LF/双引号和无尾 newline；原型 v5 覆盖匹配、无匹配、排序投影、双标签 filter 隔离与页面异常检查。前端正式 clipboard API/WebView2、拒绝 toast、成对视觉与 UI-SCROLL-001 动态软件验证仍未执行。

## 12. STORY-245 / AC-03 本机驱动清单基础（2026-12-23）

- 工作包：projectId=`AI_Delelovelop`，featureId=`FEAT-070`；承接用户「把未实现的都实现一下」编码授权，实现驱动检测后端基础与数据源表单检测 UI（UI-CR184-v7）。允许修改 database.rs、lib.rs 命令注册、API 类型/包装及对应测试与文档；不改其他 Feature 行为。
- `database_driver_inventory() -> {processBits, driverNames}`：在阻塞线程中通过 ODBC Environment.drivers 枚举当前进程位数可见的驱动名称，去空、去重并排序。只返回名称，不返回驱动路径/属性，不读 DSN/凭据，不连接服务、不安装驱动、不持久化数据。空列表是有效结果；枚举失败明确返回错误。
- 位数仅表示应用进程，不推断系统或驱动的版本/TLS/厂商兼容性。驱动存在不等于可连接、认证/TLS 正常或七类数据库验收完成。
- 此批无可见 UI 变化，UI-SCROLL-001 不涉及新增/变更滚动区域；后续驱动选择/诊断界面须另先更新可视设计。此批不声称完成整个 AC-03 或 STORY-245。
- 验证：纯函数测试清理/去重/排序，静态合同验证 API/命令注册/字段，Rust 定向测试与 check。真实本机枚举独立记录；七厂商矩阵另验。

## 13. STORY-243 / AC-12 SQL 轻量格式化（2026-12-23）

- **设计准入**：先更新并验证 [UI-CR184-v6](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v6sql-格式化2026-12-23)，再修改正式 React。工作区沿用现有 textarea 与 `.db-sql-editor`，无新增 overflow 节点；UI-SCROLL-001 继续适用于编辑区。
- **状态归属**：格式化读取当前 query tab 的 SQL 和 textarea selection；无选区替换整个 tab 草稿，有选区只替换该范围，结果/错误/running 不变。使用 React `replaceQueryTab` 写回草稿，dirty 依既有 baseline 规则更新；格式化后 focus 回到 textarea，选区映射到格式化结果区间。
- **算法边界**：`sqlFormat.ts` 进行确定性文本处理：保护单/双引号字面量及其内部空白；非引号区压缩空白、规范逗号和 `<>/>=/<=/=` 周围空格，在常见 `from/where/and/or/group by/order by/limit/having/join` 前换行。不是 SQL AST parser，不重排注释、子查询语义、方言关键字或复杂表达式；不能用它判断 SQL 正误。
- **执行/权限**：格式化按钮不调用 API/IPC，不触发 query request，不读写数据库；运行中禁用格式化，空白 SQL 禁用。执行按钮沿用原有 selection snapshot 规则。
- **验证**：`sqlFormat.test.mjs` 3/3 覆盖常见 SELECT、字符串保护、空白/嵌套文本；UI-CR184-v6 Edge headless 原型覆盖全文与选区格式化、status 与 `pageErrors=0`；`npm run build` 通过。正式 Tauri/WebView2、真实驱动方言兼容和视觉成对截图仍未执行。

## 14. STORY-243 / AC-13 查询历史与收藏（2026-12-23）

- **准入**：先更新并验证 [UI-CR184-v8](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v8查询历史与收藏2026-12-23) 原型，再接入正式 React；沿用 `.db-query-pane` 工具栏和 `.db-history-panel` 面板。新增 `.db-history-list` 滚动区，适用 UI-SCROLL-001 / UI-CR049-v1（全局 `scrollbar.ts` 捕获 scroll，700ms 停止隐藏），不改变工具栏宽度。
- **数据模型**：`queryHistory.ts` 定义 `QueryHistoryEntry {id, sql, at, ok, rowCount, columnCount, error, favorite}`；`addQueryHistory` 头插并截断到 200 条；`toggleQueryFavorite` 只切换目标条目；`orderedQueryHistory` 收藏优先、组内按最近执行倒序（at 降序、id 降序），不修改原数组。
- **执行记录**：`DatabaseWorkbench.run()` 在成功 settle 后记录成功条目（行数/列数），catch 分支记录失败条目（错误文本，无行数）；空白 SQL、被运行态守卫阻止的重复请求不记录。条目的 SQL 是本次实际执行快照（含选区执行文本）。历史为 Component 内 `useState`，切换 sourceId 时清空并重置 id，不写磁盘/不调用 IPC。
- **交互**：工具栏「历史 (N)」切换面板显示；条目「填入当前标签」通过 `replaceQueryTab` 写入当前标签草稿并聚焦编辑器，不执行、不改结果、不影响其它标签；运行中禁用填入；收藏切换即时重排。
- **验证**：`queryHistory.test.mjs` 4/4；数据库模块全部定向测试 27/27；UI-CR184-v8 原型 DOM 交互通过（打开面板、收藏排序、填入草稿变 dirty、pageErrors=0），截图因 Page.captureScreenshot 15s 超时未取得，视觉对照待补；`npm run build` 通过。未验证：Tauri/WebView2 实际 IPC 失败/成功记录、正式软件成对视觉与动态滚动。

## 15. STORY-243 / AC-14 SQL 本地补全（2026-12-23）

- **准入**：先按 UI-CR184-v9 更新并验证原型（编辑器下方补全面板），再接入正式 React。新增 `.db-completion-panel`（`max-height`+`overflow:auto`）适用 UI-SCROLL-001 / UI-CR049-v1；不改变编辑器尺寸。
- **算法**：`sqlCompletion.ts`：`completionToken(sql, caret)` 在光标前匹配 `[A-Za-z_][A-Za-z0-9_]*` 尾缀得到 start/token；`completionCandidates(token, tables, columns, keywords, limit=12)` 按表名→字段名→关键字顺序大小写不敏感前缀匹配并去重；`acceptCompletion(sql, start, caret, candidate)` 用候选替换 [start, caret) 并将光标移到候选末尾，保留前后文本。
- **状态归属**：React `completion` state 存 `{start, caret, top, left, items, index}`；`onChange` 后计算候选（基于当前 `tables` 与选中表 `columns`），无候选/无 token 关闭；数据源切换、切换标签、格式化/填入历史、Esc、blur 均清除；Tab/Enter 接受并回焦编辑器，↑↓ 移动高亮，鼠标点击候选项接受（`onMouseDown preventDefault`）；Ctrl/Meta+Enter 仍优先执行。接受后不重新弹出候选。
- **边界/安全**：仅本地文本编辑，不调用 IPC、不执行 SQL、不修改结果；不是完整 SQL 解析器，无别名/子查询作用域/模糊匹配；候选列仅当前选中表的字段结构，表名来自已加载目录。
- **验证**：`sqlCompletion.test.mjs` 4/4（token、候选顺序去重/上限 12、空上下文仅关键字、接受替换与光标位置）；数据库模块定向测试 **31/31**；`npm run build` 通过。UI-CR184-v9 原型 DOM 交互通过（`in`→IN/INSERT/INTO/INDEX，↑+Enter→INSERT+dirty，`pro`→projects，Esc、无匹配隐藏）；截图因环境渲染超时未取得，正式 Tauri/WebView2 与视觉对照待补。

## 16. STORY-243 / AC-15 SQL 事务控制（2026-12-23）

- **准入**：先按 UI-CR184-v10 更新并验证原型（工具栏事务控件），再实现 Rust 命令、API 包装与 React。无新增滚动容器，UI-SCROLL-001 仍适用既有区域。
- **后端状态**：`ConnectedSource` 增加 `transaction_active: Arc<Mutex<bool>>`，与连接生命周期绑定，`database_source_connect` 重置 false；断开/重连移除旧连接对象，未提交事务由 ODBC 驱动按连接断开语义处理（不承诺自动提交）。命令：`database_transaction_begin/commit/rollback(id)`，在 `spawn_blocking` 中锁连接与标志；纯函数 `transaction_transition(active, action)` 校验状态（进行中不可重复开始、未开启不可提交/回滚）。
- **ODBC 调用**：begin → `set_autocommit(false)`；commit → `commit()` 成功后再 `set_autocommit(true)`；rollback → `rollback()` 成功后 `set_autocommit(true)`。错误经 `redact_error` 脱敏返回；若提交/回滚已成功但恢复自动提交失败，标志置 false 并返回包含「事务已提交/已回滚，但恢复自动提交失败」的错误（罕见双重错误路径，前端按失败保留原状态，需用户重连）。
- **前端**：`DatabaseWorkbench` 维护 `transactionActive/transactionBusy/transactionFeedback`；未开启显示「开始事务」，开启后显示「提交」「回滚」并展示 live status「事务进行中 · 未提交」；请求期间按钮禁用；失败 toast 且保留当前态（开始失败仍关闭、提交/回滚失败仍开启）；切换数据源、重新连接成功后重置。事务归属当前数据源连接而非 SQL 标签。
- **边界**：不支持保存点、嵌套事务、隔离级别设置或自动提交配置；事务状态不跨窗口/不持久化。查询与事务命令在同连接互斥锁下串行，长查询期间事务命令会等待。
- **验证**：`transaction_transitions_allow_only_valid_begin_commit_rollback` 通过；Rust 数据库定向测试 `NESTCRAFT_TEST_MANIFEST=1` **9 passed / 1 ignored**；数据库模块前端定向测试 **32/32**（新增事务命令 API/注册/Rust 契约）；`npm run build`、`rustfmt --check` 通过。UI-CR184-v10 原型 DOM 交互通过（txBegin→txCommit/txRollback、回滚/提交状态）；截图未取得。未验证：真实七类驱动事务语义、正式 Tauri/WebView2 IPC、视觉与滚动对照。

## 17. STORY-243 / AC-16 当前结果视图导出 CSV（2026-12-23）

- **准入**：先按 UI-CR184-v11 更新并验证原型（结果栏新增「导出 CSV」按钮与 live status），再接入正式 React。仅本地文件导出；无新增滚动容器，UI-SCROLL-001 仍适用既有结果网格。
- **序列化**：`resultExport.ts` 的 `resultViewToCsv(columns, rows)` 按可见列对齐单元格；含逗号、双引号、CR、LF 的字段用双引号包裹并双写内部双引号；NULL/缺失值为空字段；每行以 CRLF 结尾（含最后一行），零行时仍输出列头 + CRLF。`csvDownloadName(at)` 生成 `query-result-<ISO 时间中 : 与 . 替换为 ->.csv`。
- **下载流程**：`DatabaseWorkbench.exportCurrentResultView()` 用当前标签 `viewResultRows` 投影生成 CSV → `Blob(text/csv;charset=utf-8)` → `URL.createObjectURL` → 临时 `<a download>` 点击触发浏览器下载 → 移除并 `setTimeout(revokeObjectURL, 0)`；成功后 `exportFeedback`（按 queryId 归属）显示「已导出 N 行」；构造/下载异常 toast「导出 CSV 失败：…」并清空成功状态。筛选/排序变更、执行新结果、填入历史时清除导出状态。
- **边界**：只导出当前标签已加载视图（截断结果仅前 1,000 行），不执行 SQL、不写库、不额外拉取；无列结果禁用按钮；导出记录不持久化；WebView2 下载权限/保存行为未验证。
- **验证**：`resultExport.test.mjs` 5/5；数据库模块前端定向测试 **37/37**；`npm run build` 通过。UI-CR184-v11 原型 DOM 交互通过（筛选后导出 1 行、无匹配仅列头 0 行、筛选变更清状态）；截图未取得。正式 React/Tauri 下载、视觉对照与滚动动态序列待验证。

## 18. STORY-243 / AC-17 已加载结果本地分页（2026-12-23）

- **准入**：先按 UI-CR184-v12 更新并验证原型（结果栏分页控件），再实现前端。无后端改动、不改变 2,048 列/1,000 行/8 MiB 协议限制；仅对当前已加载结果切片分页，不宣称服务端分页。无新增滚动容器。
- **纯函数**：`resultPage.ts`：`RESULT_PAGE_SIZE = 100`；`resultPageCount(total, pageSize)` 空/非正至少 1 页；`clampResultPage(page,total,pageSize)` 非整数回 1、越界收束到 [1,count]；`pageResultRows(rows,page,pageSize)` 按 clamp 后页码切片且不改输入。
- **标签状态**：`QueryTabState` 新增 `resultPage: number`（`createQueryTab` 默认 1）；`settleQueryTab` 回执写入时重置 `resultPage: 1`（成功与失败）；React 筛选/排序变更时同步设 `resultPage: 1`；切换标签自然恢复各标签页码；`DatabaseWorkbench` 计算当前标签视图行 `activeViewRows`、`activePageCount`、clamp 后的 `activePage`，`ResultGrid` 传入 `page` 后用 `pageResultRows` 渲染可见行；表预览 `<ResultGrid>` 不传 `page` 保持全量显示。
- **UI**：结果栏分页控件置于复制/导出按钮前：上一页按钮（activePage<=1 禁用）、`第 X/Y 页` live status、下一页按钮（activePage>=count 禁用）；空视图仍显示 1/1 且两按钮禁用；`.db-result-pager` 仅布局样式。复制/导出仍使用完整当前视图投影，不受当前页码影响。
- **验证**：`resultPage.test.mjs` 5/5（页数、clamp、切片不修改输入、越界、标签独立与重置）；数据库模块前端定向测试 **42/42**；`npx tsc --noEmit` 与 `npm run build` 通过。UI-CR184-v12 原型 DOM 交互通过（演示每页 2 条：初始 2 行 1/2 页、下一页 1 行 2/2 页且 next 禁用、上一页恢复、筛选后回 1/1 页两按钮禁用）。截图未取得；正式 React/Tauri 视觉、滚动动态序列与真实大结果验证待补。

## 19. STORY-245 / AC-06 CSV 导入本地预览（2026-12-23）

- **准入**：先按 UI-CR184-v13 更新并验证原型（SQL 工具栏「导入 CSV」按钮打开模态框），再接入正式 React；不执行 SQL/导入写入，不新增数据库数据结构。新增 `.db-import-preview` 滚动区适用 UI-SCROLL-001 / UI-CR049-v1。
- **纯函数**：`csvImport.ts`：`previewCsv(text, hasHeader=true)` 返回 `{ok:true, preview:{headers, rows, totalRows, truncated}}` 或 `{ok:false, error}`。上限 `CSV_IMPORT_MAX_BYTES=1MiB`、`CSV_IMPORT_MAX_ROWS=5000`、`CSV_IMPORT_MAX_COLUMNS=256`、`CSV_PREVIEW_ROW_LIMIT=100`。状态机解析逗号/CRLF/LF/CR 与双引号字段（逗号、双引号双写、字段内换行）；空内容/未闭合引号/引号位置非法/引号后多余字符/超限均返回错误文本；空列名回退「列 N」；缺单元格补空串；无表头生成「列 1..N」。
- **React**：`CsvImportPreview({onClose})` 使用现有 `Modal` 展示；文件输入（>1 MiB 不读取直接报错、读取失败错误）或粘贴文本；「首行作为列名」勾选变化时若有文本自动重新解析；「清除」「解析预览」「关闭」；成功显示「解析 N 行 × M 列」与预览表格（截断时提示仅前 100 行）、仅列头时显示空数据提示；所有状态仅弹窗内，不持久化。入口按钮「导入 CSV」在 SQL 工具栏，未加载数据也可打开。UI 复用现有 token 与滚动样式，不改变已有布局。
- **边界**：仅本地预览，不执行导入、不写数据库、不生成 SQL；文本解析为严格模式（未加引号字段内出现 `"` 报错），不处理编码猜测/BOM；空行按一行空字段处理（未特别跳过）。
- **验证**：`csvImport.test.mjs` 7/7；数据库模块前端定向测试 **49/49**；`npx tsc --noEmit`、`npm run build` 通过。UI-CR184-v13 原型 DOM 交互通过（打开模态框、带引号逗号/转义解析、清除、空内容错误、未闭合引号错误、关闭）；截图未取得；正式 Tauri/WebView2 文件选择与视觉待验证。

## 20. STORY-243 / AC-18 多结果集切换（2026-12-23）

- **准入**：先按 UI-CR184-v14 更新并验证原型（结果栏结果集切换按钮），再改 Rust `database_query`、API 类型、查询标签状态与 React。无新增滚动容器。
- **Rust**：新增 `DatabaseResultSet {columns, rows, truncated}`；`DatabaseQueryResult` 增加 `extraResultSets`（skip_serializing_if empty，单结果集响应形态不变）。`database_query` 改为循环 `cursor.more_results()`：每集合列数 ≤ 2,048 且累计列数 ≤ 2,048；跨集合累计行数 ≤ 1,000，达到上限时停止读取并标记当前集合 `truncated`（不再返回后续集合）；JSON 转义后累计预算 8 MiB（跨集合共享；每列名另计 8 字节保守开销），超预算返回错误。首集合仍位于顶层 columns/rows/truncated；后续集合放 `extraResultSets` 各自带 truncated。错误脱敏复用 `redact_error`。无结果语句返回空集。
- **API/标签状态**：`DatabaseResultSet` 接口与 `DatabaseQueryResult.extraResultSets?`；`QueryTabState.resultSetIndex` 默认 0，`settleQueryTab` 重置 0。`resultSets.ts` 的 `resultSetsOf`（主集 + extra）、`resultSetAt`（非整数回 0、越界 clamp 至末集）供渲染/复制/导出复用。
- **React**：`DatabaseWorkbench` 由 `activeSets/activeSetIndex/activeSet` 驱动结果头行数/截断提示、筛选框禁用、排序/分页/网格/复制 TSV/导出 CSV（都针对当前选中集合）；`selectResultSet(index)` 切换 `resultSetIndex` 并清空该标签结果筛选、排序、页码（回 1），清复制/导出/格式化提示与补全列表；`activeSets.length>1` 时显示结果集按钮组（aria-pressed、active 高亮），单集不显示。
- **验证**：`resultSets.test.mjs` 3/3；数据库模块前端定向测试 **52/52**；Rust `NESTCRAFT_TEST_MANIFEST=1` 数据库定向测试 **10 passed / 1 ignored**（新增 `query_result_serialization_separates_extra_result_sets`：extraResultSets camelCase 字段/截断标记、空 extra 时字段省略）；`npm run build`、`rustfmt --check` 通过。UI-CR184-v14 原型 DOM 交互通过（2 个结果集按钮、切换首行 agg_01、元信息更新、切回恢复、其它标签隐藏、返回显示）；截图未取得。未验证：真实驱动 SQLMoreResults 多结果集（存储过程/多语句）、正式 React/Tauri 运行态与视觉/滚动对照。

## 21. STORY-243 / AC-19 表结构主键元数据（2026-12-23）

- **准入**：先按 UI-CR184-v15 更新并验证原型（表结构页「主键」列），再实现 Rust 命令、API 与 React。只读元数据；无写入/行编辑；无新增滚动容器。
- **Rust**：`database_table_primary_keys(id, schema, table) -> Vec<String>`：经 `conn.primary_keys(None, schema_none_if_empty, &table)`（ODBC SQLPrimaryKeys）读取 `PrimaryKeysRow { catalog, schema, table, column, key_seq }`，按既有字段结构过滤目录（忽略大小写与 source.database 比较）、模式、表名；忽略空列名；`primary_key_names` 按 key_seq 升序、列名次序排序并去重，最多 2,048 列；SQLPrimaryKeys 失败返回 `读取主键信息失败：…`（`redact_error`）。`lib.rs` 注册命令；`src/api/index.ts` 包装 `databaseTablePrimaryKeys`。
- **React**：`DatabaseWorkbench` 新增 `primaryKeys` state；`openTable` 用 `Promise.all` 同时读数据、字段、主键，主键请求独立 `.catch(() => [])` 故其失败不阻塞预览；切换表或数据源先清空主键，请求 epoch 守卫保持；`StructureGrid` 新增「主键」列（字段之后），主键列显示 `.db-pk-badge` 「PK N」（N 为按 KEY_SEQ 排序后的位置+1），否则「—」；无主键/失败时全「—」。
- **边界**：仅展示驱动声明的主键（不推断隐式 rowid 或唯一索引）；复合主键按 KEY_SEQ；列名比较区分大小写，与现有结构列读取一致；不缓存；不改变表预览/编辑边界。
- **验证**：Rust `primary_key_names_sort_by_sequence_deduplicate_and_skip_blank` + 前端 API/宿主/Rust 命令合同测试；Rust 数据库定向测试 `NESTCRAFT_TEST_MANIFEST=1` **11 passed / 1 ignored**；数据库模块前端定向测试 **53/53**；`npm run build`、`rustfmt --check` 通过。UI-CR184-v15 原型 DOM 交互通过（表头含「主键」，id 行 PK 1，其余「—」）；截图未取得。未验证：真实七类驱动 SQLPrimaryKeys 返回/大小写/不支持驱动的行为、正式 React/Tauri 运行态、视觉与滚动对照。

## 22. STORY-243 / AC-20 表数据按主键单行更新（2026-12-23）

- **准入**：先按 UI-CR184-v16 更新并验证原型（数据预览面板行内编辑、待保存计数、撤销/保存按钮），再实现 Rust 命令、API 与 React。仅「表数据」预览面板编辑；SQL 结果网格保持只读。无新增滚动容器。
- **Rust**：`quote_identifier(kind, value)` 按类型转义标识符（mysql/tidb 反引号双写、sqlserver `]` 双写且方括号、其余双引号双写）；`build_update_sql(kind,schema,table,key_columns,set_column)` 生成 `UPDATE table SET col = ? WHERE pk1 = ? AND pk2 = ?`；`database_update_row(id,schema,table,keyColumns,keyValues,setColumn,setValue) -> Option<u32>` 校验表名/列名/值长度（≤1 MB 值、≤256 列名、无控制字符、键列 1..=64 且与值等长），经 `conn.prepare` 绑定 `Vec<VarCharSlice>`（`into_parameter`）执行，返回 `Prepared::row_count()` 的受影响行数（驱动不报告为 null）。所有值不拼接进 SQL。`lib.rs` 注册；`src/api/index.ts` 包装 `databaseUpdateRow`。
- **React 状态/交互**：`editingCell {row,col}`、`editingValue`、`pendingEdits[{row,col,value}]`、`savingEdits`。`canEditPreview = pane==="data" && selected && primaryKeys.length>0 && !loading && !error && result?.columns.length>0`；数据源切换/openTable 清空草稿与编辑态。ResultGrid 增加 `editing?: ResultGridEditing`：编辑中的单元格渲染 `<input className="db-cell-input" autoFocus>`（Enter/失焦 `onCommit`，Esc `onCancel`）；按 `editing.primaryKeys.includes(columnName)` 与 `value !== null` 判断可点编辑，点击调用 `onStart(row,col)`；待保存单元格高亮 `.db-cell-pending` 并显示草稿值；主键列与 NULL 不可编辑。键盘 Esc 取消当前单元格；草稿值等于原始值时不产生草稿项。
- **撤销/保存**：数据面板工具栏显示「未修改 / 待保存 N 项」、`撤销更改`（清空 pending/editing，不改已提交数据）与 `保存更改 (N)`（无草稿或保存中禁用）。`savePendingEdits` 逐个草稿：从原始 `result.rows[edit.row]` 取主键列位置的值（缺失/NULL 报错），调用 `databaseUpdateRow(sourceId, schema, table, primaryKeys, keyValues, columnName, value)`；`affected === 0` 抛失效行错误并中止；源码切换数据源（sourceIdRef 变化）时停止后续写入。全部成功后 toast「已保存 N 项更改」；任何失败 toast「保存更改失败：…（已应用 K 项）」；finally 中重新 `openTable(table)` 显示数据库真实状态（丢弃剩余草稿，已应用项保留，不自动补偿；可配合事务回滚）。
- **边界**：仅单列单格 UPDATE（N 项即 N 条语句，非原子）；不支持 NULL 改写/置空、插入、删除、主键修改、批量行内多列原子提交、乐观版本；以原始主键 WHERE 做最简并发检测（0 行受影响视为失效）；无主键/驱动不返回主键时保持只读。真实写入仅在隔离测试库验证。
- **验证**：Rust `update_sql_quotes_identifiers_and_binds_every_value`（MySQL 复合键、SqlServer `]` 转义、PostgreSQL schema、Oracle 双引号转义）；数据库模块前端定向测试 **54/54**（新增更新命令 API/注册/Rust 参数绑定合同）；Rust 定向测试 `NESTCRAFT_TEST_MANIFEST=1` **12 passed / 1 ignored**；`npx tsc --noEmit`、`npm run build`、`rustfmt --check` 通过。UI-CR184-v16 原型 DOM 交互通过（4 个可编辑 input、修改→待保存 1 项/高亮/按钮启用、撤销还原与 status、保存后 defaultValue 更新/计数归零/禁用）；截图未取得。未验证：真实七类 ODBC 的 UPDATE 参数化/受影响行数/0 行语义、正式 React/Tauri 交互与视觉/滚动对照。

## 23. STORY-245 / AC-07 驱动版本与 ODBC 级别只读诊断（2026-12-23）

- **准入**：先按 UI-CR184-v17 更新并验证原型（检测成功后的诊断行），再扩展 Rust inventory、API 类型与数据源表单。无新增滚动容器/弹窗。
- **Rust**：`DatabaseDriverInfo {name, odbc_version, driver_version, api_level, sql_level}`；`DatabaseDriverInventory` 增加 `drivers: Vec<DatabaseDriverInfo>`（保留 processBits/driverNames）。`driver_attribute(attributes, key)` 对 `HashMap<String,String>` 按 `eq_ignore_ascii_case` 查找对应键，trim 后过滤空/长度>64/含控制字符 → None。`normalize_driver_infos` 只读取 `DriverODBCVer`、`DriverVer`、`APILevel`、`SQLLevel` 四个白名单键（其余如 InstallDir/Driver 路径不映射、不序列化），过滤空驱动名，按 name 排序去重。`driver_inventory` 以同一 `drivers` 源列表生成 `driver_names` 与 `drivers`。仍只读枚举，不连接数据库/不读 DSN。
- **API**：`DatabaseDriverInfo` 接口（各诊断字段 `string | null`）；`DatabaseDriverInventory` 增加 `drivers: DatabaseDriverInfo[]`。`databaseContracts.test.mjs` 更新 inventory/driverInfo 字段断言、Rust 白名单键断言。
- **React**：`DatabaseSourceForm` 的 `drivers` state 改为 `DatabaseDriverInventory | null`；`detectDrivers` 开始时 `setDrivers(null)`（检测中隐藏旧诊断与列表）、成功 `setDrivers(inventory)`、失败 setDrivers(null)；`driverDetail` 由 `drivers.drivers.find(name === driver.trim())` 匹配当前输入驱动，拼接存在的 `ODBC x` / `版本 y` / `API 级别 z` / `SQL 级别 w` 并以「驱动信息：…」显示（无属性/无匹配为空不显示）。datalist 使用 `drivers.drivers.map(name)`。样式 `.db-driver-detail`。
- **边界**：诊断属性来自本机驱动管理器，不代表 TLS/认证/连接成功；不推断缺失值；不持久化、不自动刷新；空清单/失败保留原有数量/错误状态且不显示诊断；切换驱动名后需重新检测才更新诊断。
- **验证**：Rust `driver_diagnostics_expose_only_whitelisted_sanitized_attributes`（白名单键大小写不敏感、trim、错误值过滤、InstallDir 不序列化、长值拒绝）；更新 inventory 序列化合同测试；Rust 数据库定向测试 `NESTCRAFT_TEST_MANIFEST=1` **13 passed / 1 ignored**，显式运行本机驱动枚举探针 **1/1 通过**（64-bit, 2 visible drivers）；数据库模块前端定向测试 **54/54**；`npx tsc --noEmit`、`npm run build`、`rustfmt --check` 通过。UI-CR184-v17 原型 DOM 交互通过（检测中 detail 空、成功 detail「驱动信息：ODBC 3.8 · 版本 8.0.32 · API 级别 2 · SQL 级别 1（合成演示）」、切到无属性驱动重新检测 detail 空）；截图未取得。未验证：真实驱动属性内容/大小写差异、正式 React/Tauri 运行态与视觉。

## 24. STORY-243 / AC-21 表数据编辑支持 NULL 改写（2026-12-23）

- **准入**：在 v16 表数据编辑上增量扩展，先按 UI-CR184-v18 更新并验证原型（编辑态「置为 NULL」按钮、待保存 NULL 草稿），再修改 Rust/API/React。无新增滚动容器。
- **Rust**：`build_update_sql(..., set_null: bool)`：true → `SET col = NULL`；false → `SET col = ?`；WHERE 主键占位不变。`database_update_row` 参数 `set_value: Option<String>`：校验仅对 Some 检查长度；绑定 `values` 时仅 `if let Some(ref value)` push 该文本参数，None 只绑定主键参数。`Prepared::execute` + `row_count()` 与错误脱敏不变。测试更新为四类标识符 set_null=false 断言并新增 mysql set_null=true SQL 断言。
- **API**：`databaseUpdateRow` 的 `setValue: string | null`；Tauri 参数 `setValue` null 映射到 Rust `None`（Tauri 可选参数），非 null 字符串映射 Some。
- **React**：`PendingCellEdit.value: string | null`；`ResultGridEditing` 增加 `onSetNull: () => void`。`renderCell`：`editable = !!editing && !editing.primaryKeys.includes(columnName)`（不再排除 NULL 原值）；编辑态 `<td className="db-cell-editing">` 渲染 input + `<button className="db-cell-null-btn">置为 NULL`（onMouseDown preventDefault 后调用 `onSetNull`）；待保存渲染 null 显示 `<i>NULL</i>`，字符串显示文本。`startEditCell` 允许 original null：`editingValue = draft ? draft.value ?? "" : original ?? ""`；`commitEditCell` 原值为 null 时 `editingValue === ""` 视为未修改，否则非 null 比较；`setNullEditCell` upsert `{row,col,value:null}` 并关闭编辑态；`savePendingEdits` 以 `edit.value`（string|null）调用 API。
- **边界**：NULL 写入依赖数据库列可空/类型检查；不把空字符串当 NULL；待保存 NULL 与已保存 NULL 以高亮/待保存计数区分；逐格 UPDATE 非原子、0 行失效/部分失败重载语义同 v16；主键、SQL 结果网格、插入/删除/批量仍不在此切片。
- **验证**：Rust `update_sql_quotes_identifiers_and_binds_every_value` 扩展 NULL SQL 分支；前端定向测试 **54/54**（合同未变仍通过）；`npx tsc --noEmit`、`npm run build`、`rustfmt --check` 通过；Rust `NESTCRAFT_TEST_MANIFEST=1` 数据库定向测试 **13 passed / 1 ignored**。UI-CR184-v18 原型 DOM 交互通过（置 NULL 按钮→待保存 1 项/nullDraft/placeholder NULL/高亮；撤销恢复值/清空 placeholder/未修改/状态；再次置 NULL 保存后 defaultValue 空、计数未修改、保存禁用/状态）；截图未取得。未验证：真实数据库 SET NULL 写入、NOT NULL/类型约束错误、七类驱动绑定 None 参数与 0 行语义、正式 React/Tauri 与视觉/滚动。

## 25. STORY-243 / AC-22 表数据按主键删除行（2026-12-23）

- **准入**：先按 UI-CR184-v19 更新并验证原型（数据预览「操作」列 + 删除两步确认），再实现 Rust 命令、API 与 React。仅表数据预览；SQL 结果网格不显示操作列；无新增滚动容器。
- **Rust**：抽取 `qualified_table(kind,schema,table)` 供 UPDATE/DELETE 复用；`build_delete_sql(kind,schema,table,key_columns)` 生成 `DELETE FROM table WHERE pk1 = ? AND pk2 = ?...`（标识符按类型引用转义）。`database_delete_row(id,schema,table,keyColumns,keyValues) -> Option<u32>` 校验表名/键列 1..=64/键值等长/键值 ≤1MB/列名 ≤256 且无控制字符；`conn.prepare` 后以 `key_values` 的 `into_parameter()` 切片刻绑定并 `execute`，返回 `row_count()`（None 允许）。错误 `redact_error` 脱敏；`lib.rs` 注册；`src/api/index.ts` 包装 `databaseDeleteRow`（`invoke<number | null>`）。
- **React**：`ResultGridEditing` 增加 `onDeleteRow(rowIndex)` 与 `deleteDisabled`；`ResultGrid` 在 `editing` 存在时表头追加「操作」列，每个数据行若所有主键列存在且值非 NULL 则渲染 `.db-row-delete`「删除」按钮（disabled=deleteDisabled，title 提示），否则「—」；空视图 colSpan 加 1；表预览之外调用 ResultGrid 不传 editing，无操作列。`DatabaseWorkbench` 新增 `deletingRow: number|null`，数据面板编辑配置传入 `onDeleteRow: row => setDeletingRow(row)` 与 `deleteDisabled: pendingEdits.length>0 || savingEdits || !!editingCell`；来源切换/openTable 清空 deletingRow。点击删除按钮仅设置待确认行并显示既有 `<Confirm title="删除这一行？" message=... danger onCancel onOk>`；确认调用 `confirmDeleteRow`：取当前预览原始行主键值（缺失/NULL 中止报错 toast），sourceId 失效终止，`databaseDeleteRow` 返回 0 → 抛「未匹配主键（该行可能已被修改或删除）」并 toast 删除失败；成功 toast「已删除 1 行」；finally 在来源未切换时 `openTable(table)` 刷新（清空草稿/编辑态）。删除确认不改变草稿；`savingEdits` 期间禁用其它编辑控件。
- **边界**：每次单行、按原始主键定位；无批量/多选删除、无回收站/撤销、无版本乐观锁；无主键或主键 NULL 行不可删；有待保存草稿时禁用删除以避免静默丢草稿；删除进入当前事务（如开启）由用户提交/回滚；取消确认不写库。
- **验证**：Rust `delete_sql_quotes_identifiers_and_requires_every_key_placeholder`（MySQL 复合键、SqlServer `]`、Oracle 双引号/内嵌双引号）；数据库模块前端定向测试 **55/55**（新增删除命令 API/宿主/Rust 参数绑定合同）；Rust `NESTCRAFT_TEST_MANIFEST=1` 定向测试 **14 passed / 1 ignored**；`npx tsc --noEmit`、`npm run build`、`rustfmt --check` 通过。UI-CR184-v19 原型 DOM 交互通过（表头含「操作」、2 个删除按钮、首次点击变「确认删除」+confirm class 行数不变、二次点击行数 1/剩余首格 prj_02/status 已删除 1 行（合成演示）、剩余按钮恢复「删除」）；截图未取得。未验证：真实七类 ODBC DELETE 参数绑定/受影响行数/外键或触发器行为、正式 React/Tauri Confirm 交互与视觉/滚动对照。

## 26. STORY-243 / AC-23 表数据预览导出 CSV（2026-12-23）

- **准入**：先按 UI-CR184-v20 更新并验证原型（数据预览工具栏导出按钮+status），再改 React；无后端改动/无新滚动容器。
- **实现**：`resultExport.ts` 的 `csvDownloadName(at, prefix="query-result")` 增加可选前缀，SQL 结果导出默认不变；表数据预览导出时使用 `table-preview` 前缀。`DatabaseWorkbench` 新增 `previewExportText` 状态与 `exportTablePreviewCsv`：仅在 `result && result.columns.length > 0` 时显示「导出 CSV」按钮；`resultViewToCsv(result.columns, result.rows)` 生成 CSV → `Blob(text/csv;charset=utf-8)` → `URL.createObjectURL` → 临时 `a[download]` 点击 → 移除并异步 `revokeObjectURL` → 成功 `setPreviewExportText(已导出 N 行)`；构造/下载异常清空状态并 `toast(导出 CSV 失败：…)`。状态复位：数据源切换、`openTable` 开始、`startEditCell`、`commitEditCell`、`setNullEditCell` 清空 `previewExportText`；预览工具栏在刷新按钮前显示 `small[role=status]`。
- **边界**：仅导出当前已加载的表数据预览（`SELECT … LIMIT/TOP/FETCH FIRST 100` 结果），不包含草稿修改（`result.rows` 非草稿），不重新查询/不写库、不是整表全量导出；SQL 结果导出（AC-16）仍按当前筛选/排序/结果集投影，两条路径互不影响。
- **验证**：`resultExport.test.mjs` 新增 table-preview 前缀断言（5/5，数据库前端定向测试 **55/55**）；`npx tsc --noEmit`、`npm run build` 通过。UI-CR184-v20 原型 DOM 交互通过（导出按钮可见/status 空→点击后 `window.__databaseDemoPreviewExport` 为 `id,name,kind\r\nprj_01,工作台性能优化,code\r\nprj_02,数据库模型迁移,code\r\n`、status「已导出 2 行（合成演示）」、`pageErrors=0`）；截图未取得。未验证：正式 React/Tauri WebView2 下载/文件保存、视觉与动态滚动。

## 27. 第二批：表数据分页 / 新增行 / 原子批量保存 / CSV 真实写入 / 查询构造器（2026-12-23）

- 关联：`FEAT-070`；STORY-243 AC-STORY-243-24～27、STORY-245 AC-STORY-245-08。用户要求按参考项目加速补齐数据库管理功能，数据源仍限七类。授权来源为用户直接指令；本批沿用「先开发后补文档」惯例，设计说明在交付时登记（UI-CR184-v21～v23），原型可视页与正式桌面视觉证据未同步产出，已在 REPORT 记为未验证。
- **表数据服务端分页（AC-24）**：新命令 `database_table_page(id, schema, table, limit?, offset?) -> {columns, rows, hasMore}`。`build_table_page_sql` 按方言生成：MySQL/TiDB/PostgreSQL/人大金仓/达梦 `SELECT * FROM t LIMIT {limit+1} OFFSET {offset}`；Oracle `OFFSET {offset} ROWS FETCH NEXT {limit+1} ROWS ONLY`；SQL Server `ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {limit+1} ROWS ONLY`。多取一行只用于判定 `has_more`，返回前截断；`limit` 1–1,000、`offset` ≤100,000,000；列数 ≤2,048、单页 JSON 转义后预算仍为 8 MiB。无 ORDER BY 的 OFFSET 分页不保证跨页稳定顺序（驱动可能返回不同顺序）。前端 openTable 改用该命令，数据面板提供上一页/下一页、每页 50/100/200/500 行、本页行数与是否到末尾提示；刷新/保存后回到第 1 页。SQL 结果的服务端分页与取消仍未实现。
- **新增行（AC-25）**：数据面板「新增行」在 `newRows` 草稿加入一行空字符串输入框（每列一个，显示列名），可「移除」单行；草稿只在本地，任意草稿（更新或新增）变更清零导出状态。保存时空单元格写为 NULL，`database_insert_rows(id, schema, table, columns, rows: (string|null)[][])` 逐行构造 `INSERT INTO t (c1, c2) VALUES (?, NULL)`——NULL 用字面量、非 NULL 值全部走 ODBC 参数绑定；校验表名/列名（非空、≤256、无控制字符、列不重复）、行数 ≤5,000、单元格 ≤200,000、单值 ≤1 MB、总字节 ≤16 MiB。插入不要求主键；自动增长/IDENTITY 身份列由用户留空时写 NULL，部分数据库（如 SQL Server IDENTITY）会拒绝显式 NULL，需显式给出符合约束的值，属已知限制。SQL 结果网格保持只读。
- **原子批量保存（AC-26）**：更新草稿由前端一次性组装 `DatabaseRowEdit {keyColumns, keyValues, setColumn, setValue}` 调 `database_apply_row_edits(id, schema, table, edits) -> u32`。后端在连接互斥锁内执行 `run_in_connection_transaction`：当前没有手动事务时 `set_autocommit(false)` → 逐项 `build_update_sql` 参数化执行（`setValue=null` → `SET col = NULL`，`row_count==Some(0)` → 「第 N 项未匹配主键」）→ 全部成功 `commit()` 并恢复 `set_autocommit(true)`；任一失败 `rollback()` 并恢复自动提交，返回错误附「本次更改已全部回滚」；回滚或恢复自动提交失败时如实报错要求重连。若用户已开启手动事务（AC-15），批次并入该事务由用户提交/回滚。旧单行 `database_update_row` 保留兼容但前端不再调用。新增与更新是两次独立调用（先插入批、后更新批），两者之间非单一事务；更新批失败时提示「已新增 N 行」。
- **CSV 真实写入（STORY-245 AC-08）**：`csvImport.ts` 抽取 `parseRecords/normalize`，`previewCsv` 行为不变，新增 `parseCsv(text, hasHeader)` 返回全部数据行（仍受 1 MiB / 5,000 行 / 256 列限制）。新增 `importMapping.ts`：`autoMapColumns(headers, targetColumns)` 按名称大小写不敏感匹配且同一目标字段只匹配一次；`buildImportPayload(headers, rows, mapping, targetColumns, emptyAsNull)` 校验映射长度、目标越界/重复、至少一列映射，按目标表字段顺序输出 `columns` 与 `rows`，`emptyAsNull` 时空串写 NULL。`CsvImportDialog.tsx` 替代此前未渲染的 `CsvImportPreview`（旧组件仅在文件中定义、从未挂载，导致「导入 CSV」按钮无反应）：步骤为来源文件/粘贴与预览、目标表下拉（过滤掉视图）、目标字段加载、逐列映射与空值选项、写入按钮；写入调用 `database_insert_rows`，成功显示「已写入 N 行到 schema.table」并通知父级刷新当前表，失败显示后端脱敏错误（含回滚说明）。对话框内映射列表 `.db-import-mapping` 与预览 `.db-import-preview` 为溢出滚动区，适用 UI-SCROLL-001。
- **查询构造器（AC-27）**：`queryBuilder.ts` 纯函数：`queryDialect(kind)` 将 mysql/tidb→mysql、postgresql/kingbase→postgres、sqlserver→mssql、oracle/dameng→oracle；`buildSelectQuery(dialect, table, spec)` 校验目标表与输出字段来自已加载表结构白名单、字段不重复、limit 1–100,000 整数、过滤 ≤20 条；运算符 `= <> > >= < <= LIKE NOT LIKE IN NOT IN IS NULL IS NOT NULL`；文本字面量 MySQL 用 `CONVERT(X'hex' USING utf8mb4)`、PostgreSQL 用带反斜杠双写的 `E'...'`、SQL Server 用 `N'...'`、Oracle 用 `'...'`（单引号双写），数字须为有限十进制、布尔 Oracle/SQL Server 转 1/0 其余用 TRUE/FALSE，LIKE 仅允许文本，IN 列表最多 500 项；分页 MySQL/PostgreSQL 用 `LIMIT n`、SQL Server 用 `TOP n`、Oracle 用 `FETCH FIRST n ROWS ONLY`。`QueryBuilderDialog.tsx` 提供目标表、输出字段多选（默认全选）、过滤条件增删、单字段排序与方向、最大行数及实时生成的 SQL 预览与错误提示；「覆盖当前标签」仅在无错误且当前标签非执行中时把 SQL 写入当前 SQL 标签草稿并聚焦编辑器，不执行 SQL、不调用写库命令。
- **其他修正**：数据预览工具栏重复的「导出 CSV」按钮与 status 去重；`index.tsx` 移除已被后端引用转义取代的前端 `quoteIdentifier`。
- **验证**：`node --test src/modules/database/*.test.mjs` **72/72**（新增 queryBuilder 7、importMapping 4、csvImport 追加 2、databaseOps 合同 4）；`npx tsc --noEmit` 通过；`npm run build` 通过；`$env:NESTCRAFT_TEST_MANIFEST='1'; cargo test --offline --manifest-path src-tauri/Cargo.toml --lib commands::database::tests -- --test-threads=1` **18 passed / 1 ignored**（新增 insert SQL、insert 校验、row edit 校验、分页 SQL 方言 4 项）；`cargo check --offline --lib` 通过。未验证：真实七类数据库的分页方言（尤其达梦 LIMIT/OFFSET、Oracle FETCH 与 SQL Server ORDER BY (SELECT NULL)）、INSERT 参数绑定/约束错误回滚、IDENTITY 列、事务并入、Tauri/WebView2 实际交互、UI-CR184-v21～v23 可视原型与桌面成对视觉/UI-SCROLL-001 动态滚动。本机仅安装 SQL Server ODBC 驱动，无法连接本机运行的 MySQL（缺 MySQL ODBC 驱动），该运行限制属于后续原生协议或驱动管理范围。

## 28. 2026-12-23 直接复制参考项目工作台（当前生效方案）

- 授权与定位：用户明确要求「不要自己重新写，直接复制参考项目……功能都直接搬过来……授权你先编码再回写文档」。此前 §1～§27 记录的自写 ODBC 切片与增量作为历史保留；当前路由与后端由从参考项目 NavKit 直接复制的 `dbkit` 工作台承担，目标是与参考项目功能一致并仅保留七种数据源。
- 后端复制：`src-tauri/src/dbkit/` 为参考项目 `src-tauri/src` 的完整副本（排除 lib.rs/main.rs 入口；lib.rs 的模块声明转为 `dbkit/mod.rs` 并将各模块声明为 pub）。全部 .rs 内 `crate::` → `crate::dbkit::`；`russh::` → `russh64::`（Cargo 重命名依赖 russh 0.64，本项目 ssh 仍用 russh 0.45）；`quick_xml::` → `quick_xml37::`；保留同目录 Java 资源（NavkitJdbc.java/NavkitH2.java/JdbcMutationSupport.java）与 `#[path]` 子模块相对关系。移除 `updater` 模块（其 4 个 Tauri 命令与栖造自有 `commands::updater::{update_check,update_download,update_status,update_apply}` 同名冲突）；前端嵌入模式下也不启动 NavKit 更新徽标。`lib.rs` 声明 `pub mod dbkit;`，在 `run()` 中构造 `storage::Store::load()`、`datasource_sync::Service::new(&store)`、`db::DbRegistry` 与 `commands::AppState`（manage 给 Tauri），注册 tauri-plugin-dialog/fs，setup 中创建并启动 `scheduler_desktop::SchedulerHost`（数据根 `store.data_root()`）。`tauri::generate_handler!` 追加参考项目的 189 个数据库相关命令。`Cargo.toml` 依赖与参考项目对齐（sqlx 0.8 mysql/postgres/sqlite/tls-rustls、sqlparser 0.62、tiberius 0.12、mongodb 3、redis 0.27、scylla/rskafka/rumqttc/zookeeper-client/nebula 等协议模块为完整编译保留；parking_lot、futures、anyhow、thiserror、tokio full、uuid serde、serde_json raw_value、reqwest json/form/gzip/stream 等）；`Cargo.lock` 以参考项目锁文件为基线由 cargo 重新解析（解决 ecdsa 0.17.0 yanked 等离线解析问题）。
- 前端复制：`src/dbkit/` 为参考项目 `src/` 完整副本（149 文件）。样式隔离：脚本用 postcss 解析全部 21 个 CSS 文件并将每条规则选择器（除 @keyframes 内部）加 `.dbkit-root` 前缀，`:root`/`html`/`body` 规则映射为 `.dbkit-root`，因此 NavKit 的 CSS 变量、字体与组件样式只作用于嵌入根，不影响栖造其它页面；`src/dbkit/embedded.css` 补充容器尺寸（填满栖造内容区而非 100vh）、隐藏 NavKit 自带窗口按钮等嵌入调整。浮层（Dialog backdrop、MenuBar 菜单、popover、SqlEditor 右键菜单、DataGrid 拖拽提示层、TaskCenterPanel、toast host）由 `core/mountHost.ts#overlayHost()` 挂载到当前可见 `.dbkit-root` 内。`embedded.css` 与 `.dbkit-root > .dbkit-app-root` 负责布局。`core/App.ts` 调整：applySettings 写 `this.root` 而非 `document.documentElement`；键盘全局监听在挂载根不可见/已断开时直接返回；标题/空状态/帮助/退出/about 文案去除参考产品名；`mount.ts` 导出 `mountDbkit(container)`（安装 searchable 组件、new App(container)、await init、移除 data-tauri-drag-region），`DbKitPage.tsx` 负责挂载/卸载并隔离 React 生命周期。依赖 @codemirror/lang-sql、@tauri-apps/plugin-dialog、elkjs 从参考项目 node_modules 复制到本项目 node_modules（package.json 未新增声明，需后续补录以保证别人 npm install 可复现）。
- 类型收敛：前端 `core/dbcatalog.ts` 将 `DB_KINDS` 原地过滤为七种 id（mysql/oracle/sqlserver/tidb/postgresql/dameng/kingbase），`DB_CATEGORIES` 过滤为仍含可用类型的分类，标签调整为 SqlService/PgSQL/达梦/人大金仓；后端 `commands.rs` 新增 `ensure_allowed_kind` 并在 `save_connection`、`test_connection` 返回 `KIND_UNSUPPORTED`。其余 dbkit 内部能力（原生 MySQL/PostgreSQL/SQL Server 驱动、ODBC/JDBC 的 Oracle/达梦/金仓路径、表设计器、ER/字典、导入导出、备份还原、同步、用户、监控、调度、驱动管理等）随复制整体可用；七类之外类型不再在 UI 出现且后端保存/测试入口拒绝。
- 数据位置：NavKit `storage::data_dir()` 为 `<exe 所在目录>/data`（便携模式与栖造数据根一致，文件 config.json/connections.json/key.bin 等与栖造现有目录不冲突；dev 构建在 `src-tauri/target/debug/data`，与栖造通过 storage-root.txt 指向的根可不同）。自写阶段保存在 `setting_default` 的 `database.sources.v1` 与密文文件未迁移到 connections.json，旧条目不会出现在新工作台。
- 验证：`cargo check --offline --lib` 通过（283 warnings）；`npx tsc --noEmit` 通过；`npm run build` 通过（dbkit 挂载块约 2.25MB）；`cargo build --offline` dev 通过；以 Vite dev(1420) 启动 `agent-workbench.exe`，实际打开「数据库管理」页面显示完整工作台，并实际用默认值保存 MySQL 连接成功（详见 REPORT Round 26）。未验证：release 便携版重建、真实数据库连接/查询/表设计与各高级功能、除 MySQL 外其余类型命令运行时行为、旧数据源迁移。

## 29. 2026-12-23 数据源管理卡片页与单数据源工作区（栖造优化）

- 关联：FEAT-070 / STORY-242 AC-08 / STORY-243。来源为用户指令「数据源管理页面，卡片式数据源，点击后进入数据源，左侧只显示这个数据源的内容。其他不变。新建数据源放到管理页面，内部不要有」。在直接复制的 `dbkit` 工作台前端内做最小侵入式改造，后端与协议不变。
- App 状态与骨架：`src/dbkit/core/App.ts` 新增 `viewMode: "manage" | "source" = "manage"`、`activeSourceId`、`managerEl`、`backBar`。`buildSkeleton` 在 ribbon 与 workarea 之间插入 `.source-manager` 容器；`init` 在左侧树上方插入返回按钮 `← 数据源管理`；默认进入 `manage` 模式。`applyViewMode()` 切换 `.source-manage-mode` / `.source-workspace-mode`（管理页隐藏 ribbon/menubar/workarea，仅留标题栏 + 管理页 + 状态栏）、管理页与返回按钮显隐，并按查看偏好恢复 sidebar/splitter/ribbon 内联显隐。
- 管理页：`renderManager()` 渲染标题、「＋ 新建数据源」主按钮（`runCommand("new-connection")`，沿用参考项目的类型选择器/连接表单/保存流程）、无数据空态卡、以及从 `this.connections` 生成的卡片网格（类型图标 `kindIcon`/类型标签 `kindMeta`、分组、只读、名称、`host:port`、用户、数据库）；点击卡片调用 `enterSource(id)`。`refreshTree()` 末尾调用 `renderManager()`，连接新增/编辑/删除/同步后卡片同步更新。
- 单数据源：`enterSource(connId)` 设置 `viewMode="source"` 与 `activeSourceId`，若当前活动标签不属于该源则切到该源最后打开的标签或置空；`refreshTree()` 在数据源模式下只对 `activeSourceId` 对应连接调用 `TreePanel.buildGroups([conn], [])`（不传分组），因此左侧只有该数据源根与子对象；随后选中、调用 `selectNode` 展示信息，并 `toggleNode` 自动展开根节点读取库/对象。若活动数据源被移除/同步删除，`refreshTree` 自动退回管理页。`showSourceManager()` 清空活动源并返回卡片页（不清标签与连接）。
- 新建入口收敛：空状态去掉「＋ 新建连接/打开现有连接」按钮并改写引导文案；`renderActiveView` 无标签分支与有标签分支均用 `sourceRibbonItems` 在源模式过滤 `new-connection`（「连接」按钮）；`MenuBar.renderBar` 新增可选 `hiddenIds` 并递归裁剪菜单项，`App.hiddenMenuIds()` / `sourceSafeMenu()` 在源模式过滤 `new-connection*`、`tree-new-group`、`group-new-connection`、`group-rename`、`tree-duplicate`（文件菜单、树空白右键、连接右键等入口）；`commandUnavailableReason` 对源模式下的 `new-connection*` 返回「新建数据源请在数据源管理页面操作」。其他菜单与命令条保持不变。
- 标签隔离：`renderTabs()` 在源模式只把 `tab.connectionId === activeSourceId` 的标签传给 `TabStrip`；`this.tabs` 仍保留全部，切换数据源恢复各自标签。
- 样式：`src/dbkit/embedded.css` 追加 `.source-manage-mode`、`.source-manager*`、`.source-card*`、`.source-back-btn` 规则，使用 NavKit 设计参数（`--bg-app/--bg-surface/--bg-chrome/--border/--accent-* / --shadow-* / --r-* / --font-mono`）且全部限定 `.dbkit-root`；窄屏由 auto-fill 网格自适应。
- 验证：`npx tsc --noEmit` 通过；`npm run build` 通过；dev 实机（Vite dev 1420 + `agent-workbench.exe`）验证：打开数据库管理显示卡片页（1 个 MySQL 卡片、右上角新建数据源按钮）；点击卡片进入后左侧仅 MySQL 树 + 返回按钮，命令条不再有「连接」，空态无新建按钮；点击返回回到卡片页；管理页「＋ 新建数据源」可打开参考项目的新建连接类型选择器。真实数据库凭据未配置，自动展开 MySQL 时信息栏显示原有 `MYSQL_AUTH_REJECTED` 认证失败；release 便携版未重建。

### 2026-12-23 顶部融合补丁（对 §29 的增量）

- 用户进一步要求去掉嵌入工作台内重复的「数据库管理」标题与「文件/编辑/查看/工具/设置」顶部菜单，顶部与栖造外壳融合。
- 实现仅在 `src/dbkit/embedded.css`：`.dbkit-root .titlebar, .dbkit-root .menubar, .dbkit-root .source-manage-mode .titlebar { display: none !important; }`。App.ts 的标题栏/菜单栏构建与 renderBar 逻辑保持原样（仅不再显示），快捷键、右键菜单、对话框、ribbon 事件不受影响；管理页与单数据源工作区均以此为前提重新验证。
- 验证：`npx tsc --noEmit` 通过；`npm run build` 通过（23.22s）；dev 实机截图 08/09（见 REPORT Round 29）。

### 2026-12-23 工具入口补丁（对 §29 的增量）

- 顶部菜单栏隐藏后恢复常用工具入口：`src/dbkit/ui/Ribbon.ts` 的 `RIBBON_MAIN` 末尾增加 `{ id: "tool-menu", icon: "ribbon_tools", label: "工具", dropdown: true }`，`PICT_BY_KEY` 增加 `ribbon_tools: "其它"`；`App.ribbonDropdown` 对 `tool-menu` 调用 `menu.showContext(this.toolMenuEntries(), x, y)`。
- `App.toolMenuEntries()` 定义菜单项：打开 SQL 文件（open-sql-file）；导入(import)/导出(export)/SQL 转储(dump-sql)/数据传输(transfer)；数据同步(data-sync)/数据生成(data-generation)/数据字典(data-dictionary)；驱动管理(driver-manager)/数据库监控(server-monitor)/历史日志(history-log, Ctrl+L)。数据源管理页 `renderManager` 头部 actions 增加「工具 ▾」按钮（同类下拉，位置为按钮左下）。
- 管理页无当前连接时：`data-sync` 移除「请先选择源连接」硬拦截，source 允许 undefined 由 `openSyncDialog` 内部空选；`data-generation` 以 `this.connections.find(!read_only) ?? this.connections[0]` 作为初始上下文（对话框内仍提供连接下拉）；`server-monitor`/`data-dictionary` 原本接受可选连接；其余工具与连接无关。单数据源工作区内 `currentConnectionId()` 由选中根节点解析，语义不变。
- 验证：`npx tsc --noEmit` 通过、`npm run build` 通过（24.41s）；dev 管理页可见「工具 ▾」按钮（截图 10）；下拉菜单实机点击因 CUA 遮挡未取得截图。

### 2026-12-23 发布与 CI 适配（v0.0.15）

- 依赖落库：`package.json` 正式声明 `@codemirror/lang-sql`、`@tauri-apps/plugin-dialog`、`elkjs`，`package-lock.json` 重新生成后在 lock 中包含三者并同步版本 0.0.15，`npm ci` 可复现（此前 §29 记录的「未新增声明」已补齐）。
- 测试适配：`dbkit` 挂在 `dbkit::` 模块下，复制来的子进程夹具 `--exact` 名补前缀；`sqlite` 连接测试改为验证七类收敛下 `KIND_UNSUPPORTED` 拒绝；导出协议测试夹具脚本 `tools/tests/database-export-protocol-fixture.py`、`tools/acceptance/simulation/native/tds_server.py` 随仓库纳入（仅测试用的 MySQL/TDS 线路模拟器）。
- 同时修复 main 既有 CI 4 项失败（评审提示断言空格、生图适配句改为仅工具可用时注入、cr115 夹具窗口 131072），详见 REPORT Round 31。
- 流水线：`.github/workflows/ci.yml` 任务超时 60→180 分钟、`release-windows.yml` 90→180 分钟，以容纳新增依赖编译与约 1500 项 dbkit 单测的串行执行；检查项与跳过清单本身不变。

- 2026-12-24 兼容性修复：首轮 CI 暴露 mongodb 默认依赖 bson 2.15 无条件启用 `serde_json/preserve_order`，改变全应用 JSON 键序与 cr107/receipt/policy 哈希契约（16 项失败）。已改 mongodb `bson-3` + `compat-3-3-0` 并直接依赖 bson 3.1（`serde_json-1` 用于扩展 JSON），适配 5 处 bson 3 API；`preserve_order` 归零，本地定向 93 项通过。另将 `@tauri-apps/api`、`@tauri-apps/plugin-dialog` 精确锁定为 2.12.5／2.8.4 以通过 Tauri CLI 版本校验（首轮 Release 失败原因）。

## 30. BUG-065 全局下拉作用域修复（2026-12-25，已授权编码）

- 关联：BUG-065／STORY-242 AC-STORY-242-12；工作包 [WP-BUG065-FEAT070](WP-BUG065-FEAT070-全局下拉作用域修复工作包.md)；缺陷 [BUG-065](../PRD/BUG-065-数据库搜索增强全局劫持所有下拉框.md)；关联 FEAT-031／STORY-170（编排执行节点下拉被波及）。
- 根因：`mountDbkit` 调用 `installSearchableSelects()`／`installSearchableInputs()` 未传作用域，默认 `document`；`SearchableSelect` 以 `root.contains(target)` 判断，root 为 document 时接管全应用所有 `<select>`（`preventDefault` 并打开自定义浮层）。浮层追加到 `select.closest(dialog… ) ?? doc.body`，在普通页面落到 `.dbkit-root` 外，`searchable-select.css` 全部 `.dbkit-root` 限定规则不命中，只剩浏览器 `[popover]` 默认黑框、`<ul>` 圆点与裸搜索框。`SearchableInput` 同构；`mountDbkit.dispose()` 未调用安装函数返回的清理句柄，文档级监听持续残留。
- 修复：`mount.ts` 以 `container.closest(".dbkit-root") ?? container` 为作用域显式安装并保存两个清理句柄，`dispose()` 与 `app.init()` 失败路径均释放；`main.ts` 同样显式作用域；`SearchableSelect.ts`／`SearchableInput.ts` 的 `root` 改为必填，新增 `scopeRoot`，浮层优先挂所属对话框、否则挂 `scopeRoot`／最近 `.dbkit-root`／`document.body`，`MutationObserver` 只观察 `root`。
- 不改宿主全局样式、编排源码、dbkit 业务逻辑、Rust、数据库结构或依赖。
- 验证：`node scripts/verify-bug065-software.mjs`（真实 `mountDbkit` + 真实 `SearchableSelect`／`SearchableInput` + 真实 `NodeInspector` 同页，合成 dbkit IPC）**12/12 通过、0 页面异常**；`node scripts/verify-cr199-software.mjs` **15/15 通过、0 页面异常**；`npx tsc --noEmit`、`npm run build` 通过。真实 Tauri／WebView2 桌面、真实数据库与用户验收未执行，待验收，未发布、未替换便携版。

## BUG-075/076/077 增量：首次加载优化、结果选字复制与列导航、SQL 补全关键字（2026-12-30，用户授权修复正式软件）

- 关联：[BUG-075](../../PRD/BUG-075-数据源管理页首次打开耗时较长.md)（AC-STORY-242-13）、[BUG-076](../../PRD/BUG-076-SQL结果单元格无法选字复制与多列无横向滚动.md)（AC-STORY-243-28）、[BUG-077](../../PRD/BUG-077-SQL自动补全缺少ORDER-BY关键字.md)（AC-STORY-243-29）；设计基准 UI-CR184-v31（`docs/UI/database-cr184/v31/index.html`，设计验证 18/18）；工作包 [WP-BUG075-077-FEAT070](WP-BUG075-077-FEAT070-数据库三项修复工作包.md)。
- 数据/后端/依赖：无 DB 结构或 Rust 命令变更，无依赖变更。

### 1. BUG-075 首次加载优化

- 现状：宿主 `src/App.tsx` 以 `lazy(() => import('@/dbkit-mount/DbKitPage'))` 按需进入，`DbKitPage` 再 `import('@/dbkit/mount')`；生产入口包 2.26 MB JS（其中 `dbIcons.ts` 约 1.00 MB）与 245 KB CSS 在首次点击才加载/求值，`App.init()` 串行等待 6 个 IPC 且后台数据源同步阻塞 `mountDbkit` 完成，等待期空容器。
- 方案：
  1. `src/dbkit/ui/dbIcons.ts` 仅保留本产品开放的 7 种数据源（mysql、oracle、sqlserver、tidb、postgresql、dameng、kingbase）在用的品牌图（含 `_off` 变体与 UI 实际引用的图标项）；`kindIconBody/kindIconBodyOpen` 对缺失 id 返回 null，`icons.ts` 既有字母徽标兜底不变；未开放类型在 UI 中仍不可选。
  2. 宿主 `src/App.tsx` 在应用首屏空闲（`requestIdleCallback`，回退 `setTimeout`）时预取 `@/dbkit-mount/DbKitPage` 与 `@/dbkit/mount`，失败静默不弹错；点击「数据库管理」时模块已在内存，不再承担首次取块/解析/求值。
  3. `src/dbkit/core/App.ts` `init()`：设置、连接、分组、收藏（保留 try/catch 错误读取语义）、最近记录并行 `Promise.all` 发起；`datasourceSync.start()` 改为不阻塞挂载完成的异步启动（错误处理与调度语义不变）；`renderManager()` 仍在数据就绪后绘制。
  4. `src/dbkit-mount/DbKitPage.tsx`：挂载前渲染轻量 `role=status` 提示「正在加载数据源…」，`mountDbkit` 成功/卸载时清除；错误仍走既有 `dbkit-boot-error`。

### 2. BUG-076 结果选字复制与常驻横向滚动控件

- 选字：`DataGrid` 新增只读结果网格选项（`textSelectable`，由 QueryTabView 传入），给 `.grid-wrap` 加 `grid-text-selectable` 类；`base.css` 仅对该类 `tbody td` 设 `user-select:text; cursor:text`，表头 `thead th` 与行号列保持 `user-select:none`；不改变表数据页其它网格。
- Ctrl+C：`App.setupKeyboard()` 在映射复制命令前检查活动网格内是否存在非折叠且文本非空的 `window.getSelection()` 且选区锚点在 `.grid-wrap` 中；满足时直接返回放行浏览器原生复制（不 `preventDefault`），不触发 `cmdCopy`/toast；否则保持既有应用级复制与右键菜单 `GRID_CONTEXT_MENU` 全部模式。
- 列导航（常驻横向滚动控件）：`DataGrid` 新增选项（由 QueryTabView 传入 `columnNavigator: true`）在 `.grid-wrap` 内、`.grid-scroll` 上方渲染 30px 高 `.grid-col-nav`（`‹`、`列 a–b / 共 N 列`、`›`、灰字提示）；仅在 `scrollWidth - clientWidth > 1` 时显示，否则 `hidden` 不占位。计算可见列范围按表头 `th` 与 `.grid-scroll` 视口的实际交集（含部分可见列）；左右按钮点击按 `max(120, 0.8*clientWidth)` 滚动；在 `scroll`、`setData/setState`、容器 ResizeObserver 回调与列宽拖拽后刷新；最左/最右禁用对应按钮；按钮提供 `aria-label` 与 `disabled`。原生滚动条仍由宿主 `scrollbar.ts` 与 `UI-SCROLL-001` 管理（不改 `src/theme/base.css`，不改宽度/overflow）。
- 键盘：`DataGrid.moveFocus()` 在纵向滚动外补充横向 `scrollLeft` 调整，使目标列完整进入视口。
- 滚动事件由 `DataGrid` 的 `.grid-scroll` `scroll` 监听触发原生 `.scrollbar-active`（宿主捕获阶段监听），列导航点击同样触发滚动与按需滑块。

### 3. BUG-077 SQL 自动补全关键字

- 结论：TiDB 已按 `kind=tidb / protocol=mysql` 适配（目录、关键字表、查询创建工具、执行均支持 ORDER BY），缺陷在补全分析通用分支。
- `src/dbkit/core/sqlCompletion.ts`：
  1. 在 `group`/`order` 分支且前一个未完成关键字（光标前最后一个词为 `GROUP` 或 `ORDER`、尚未出现 `BY`）时补充 `BY` 候选（boost 高，不受字段/表名干扰）；`ORDER BY ` 后仍按既有逻辑给字段与 `ASC/DESC/LIMIT/OFFSET/UNION`。
  2. 在尚未成条件/待选对象的子句分支（`from/join` 表名待选、`where/on/having` 空条件及 `AND/OR/(` 之后等）以 boost 0 追加完整 SQL 关键字候选（含 `ORDER BY`、`GROUP BY`、`WHERE`、`HAVING`、`LIMIT`、`UNION` 等），使输入 `o/ord` 可出现 `ORDER BY`，同时字段/表名/子句候选保持更高 boost 排前。
  3. 语句起始（空编辑器）语义不变。
- 测试：`src/dbkit/core/sqlCompletion.test.mjs` 增加 TiDB/通用上下文用例；隔离软件脚本用真实查询页输入验证候选含 `ORDER BY`/`BY`。

### 4. 验证与回退

- 验证：`npx tsc --noEmit`、`npm run build`；`node scripts/verify-bug075-077-design.mjs`（设计 18/18）；新增 `node scripts/verify-bug075-077-software.mjs`（真实 dbkit + 宿主主题/滚动脚本、合成 IPC，覆盖 BUG-075/076/077 行为、剪贴板复制、列导航、UI-SCROLL-001 三态、补全候选与截图）；单测 `node --test src/dbkit/core/sqlCompletion.test.mjs`（或项目现有运行方式）。
- 回退：全部为前端增量与选项化行为（`textSelectable`/`columnNavigator` 默认关闭，仅查询结果网格启用）；预取、图标收敛与 init 并行互不改变业务语义，可独立回退。
- 未验证：真实 Tauri/WebView2 桌面冷启动绝对耗时、真实系统剪贴板权限、真实 TiDB 数据库连接、用户验收；不发布、不替换便携版。
