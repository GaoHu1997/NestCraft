# RESEARCH-021：全项目性能审计与优化方案

- 类型：调研 + 优化方案（只读审计，**未修改任何正式源码/配置/构建产物**）。
- 日期：2026-12-02，Asia/Shanghai；负责人：lead。
- 授权与边界：用户本轮要求「给出优化方案，可参考 GitHub 优秀项目处理方案，每个点都要核查到」。据此产出调研与方案，**不构成编码授权**；正式改造须另行明确「授权开发/实现」并按 §7.2.1 单特性执行包推进。
- 审计对象：前端 `src/`（249 个 ts/tsx、约 5.05 万行）、后端 `src-tauri/src/`（137 个 `.rs`、约 7.33 万行）、构建产物 `src-tauri/dist/`、`db.rs` 数据模型与索引。
- 行号口径：证据行号基于**当前工作区**（含未提交改动），后续源码变动需复核；`dist/` 为既有产物快照，不代表最新构建。
- 关联：性能历史基线见 [LLD-CR055-大规模编码与知识库性能方案](../LLD/LLD-CR055-大规模编码与知识库性能方案.md)、[REPORT-BUG016 语义索引内存诊断](../Test/REPORT-BUG016-升级启动卡顿与语义索引内存诊断.md)、[REPORT-BUG023 打开项目阻塞修复](../Test/REPORT-BUG023-修复集成验证.md)、[REPORT-BUG001 首启迁移未响应](../Test/REPORT-BUG-001-首启迁移未响应修复验证.md)；参考项目登记见本地 `docs/参考/` 索引（不入库、不上传，正式文档不链接其文件）。

---

## 0. 结论摘要（先看这里）

**主结论**：本项目当前性能问题的根因**不在索引缺失，也不在单点算法**，而在两个架构级串行瓶颈 + 一批「全量路径」和「打包粒度」问题：

1. **后端 DB 全局单连接 + 全局 `Mutex`**：`db.rs:10` `static CONN: Mutex<Option<Connection>>`，41 个文件 **289 处** `db::conn()` 共用一把锁，任何慢查询/全量加载会让整个后端数据库访问排队（RS-01）。
2. **396 个 Tauri 命令全部为同步 `fn`、`#[tauri::command(async)]` 使用数为 0**：含重 IO/DB 的命令直接跑在 WebView 主线程，界面「假死」（RS-02）。
3. **一批全量/全表路径**：`chat_messages` 整会话无 LIMIT（RS-03）、平台会话每轮两次全量 + N+1（RS-04）、语义检索对全库向量暴力点积（RS-05）、快照每次全文件重哈希（RS-07）、检索前内联全量重建（RS-09）。
4. **前端无代码分割**：主 chunk **≈4.9 MB JS + 506 KB CSS**，codemirror / pdfjs / wangeditor / three / logicflow / xterm / prosemirror 全部静态进主包（仅 `simple-mind-map`、`marked`、worker 正确分包）（FE-01）。
5. **聊天长会话热点**：MessageList 无虚拟化、无行级 `memo`，每个 50ms 流式 flush 都 `setMsgs([...])` 触发全量 `turns` 重算（`mergeSubagentCalls` 近似 O(n²)）+ 全量 reconcile（FE-02、FE-03）。
6. **单一 `AppContext` 全量广播**：拖 AI 侧栏宽度等高频状态使 13 处消费者（含 1100+ 行 Workspace、1300+ 行 Reader）逐帧重渲染（FE-04）。

**优先顺序（收益最大、改动可控）**：`RS-01 连接池 → RS-02 命令异步化 → FE-01 代码分割 → RS-03 会话分页 → FE-02/FE-03 消息列表+流式 → FE-04 Context 拆分 → RS-07/RS-09 → RS-05`。

**已达标（避免误报/重复投入）**：SQLite 常用查询索引覆盖完整（会话、知识切片、快照成员、执行账本等均有索引）；`knowledge/performanceModel.ts`+`knowledgeWorkspace.ts` 已有缓存字节预算/LRU 淘汰/草稿不可淘汰账本；`kb_index.rs` FTS5 已是按 note 增量重建 + generation 校验；`kb_performance.rs`/`kb_snapshot.rs` 已有有界准入、逐层目录、事务批量、后台线程、阶段计时；`kb_preview.rs` PDF 已 `spawn_blocking`；前端 `FileTree`/`PagedKnowledgeTree`/`TocPanel` 已虚拟化；`MarkdownContent` 用 worker + `content-visibility`；worker/`URL.createObjectURL` 多数已清理。详见 §9。

---

## 1. 审计范围、方法与基线

### 1.1 规模与产物基线（实测）
| 项 | 实测值 | 说明 |
|---|---|---|
| 前端源码 | 249 文件 / 50,590 行 | `src/`，`modules` 33,749 行最大 |
| 后端源码 | 137 文件 / 73,347 行 | `src-tauri/src/` |
| 主 JS chunk | **`index-Byjrugim.js` ≈ 4,907,302 B（4.68 MB）** | 唯一主 chunk，含几乎全部业务 + 重依赖 |
| 主 CSS | `index-C4QYTNPg.css` ≈ 506 KB | 单一文件，静态全量引入 |
| 其他 chunk | `pdf.worker` 1.34MB、`simple-mind-map` 106KB、`marked` 39KB、`tiff.worker` 84KB 等 | 已正确分包/worker 的样本 |
| 主包库特征串计数 | `xterm`79、`pdfjs`46、`THREE`35、`ProseMirror`22、`wangEditor`6、`LogicFlow`5、`CodeMirror`3 | 证明重库在主包 |
| Tauri 命令 | `#[tauri::command]` 396 个，`command(async)` **0** 个 | 后端异步化缺口 |
| `db::conn()` | **289 处 / 41 文件** | 全局单连接锁使用面 |

### 1.2 方法
静态阅读源码 + 全仓 `grep` 模式统计 + 构建产物字节与库特征串核对 + 数据模型索引清单比对（`db.rs` `CREATE INDEX` 全量枚举）。**未执行构建、未运行应用、未联网采样**；所有「耗时」均为结构性推断，实际数值须按 §7 基准脚本测得，不以本文推断冒充实测。

---

## 2. 逐点核查总表（前端）

> 影响：高=直接造成首屏/交互卡顿或内存无界；中=规模增长后可见；低=边缘场景。参考做法见 §4。

| 编号 | 问题 | 证据(文件:行) | 影响 | 优化方案（要点） |
|---|---|---|---|---|
| FE-01 | 无路由级代码分割；全部模块与重依赖静态 import 进 ≈4.68MB 主包 | `App.tsx:12-23`；`projects/Workspace.tsx:10-11,27-28`；`knowledge/Reader.tsx:8-18,32,44`；`servers/Workbench.tsx:9`；`editor/index.tsx:12-29`；`orchestration/FlowCanvas.tsx:2` | 高 | `WindowContent`/`HomeWindow` 用 `React.lazy`+`Suspense` 包四大模块与 SettingsCenter/ChatPanel；Workspace 内 `CodeArea/GitPanel/OrchestrationPanel` 懒加载；Reader 内按文件类型动态 import 重组件；TerminalPane 随工作台懒加载 |
| FE-02 | 消息列表无虚拟滚动；`msgs` 每次变更全量重建 `blocks/turns`；`mergeSubagentCalls` 近似 O(n²)；`projectSessionStats` O(n) | `chat/MessageList.tsx:742,790,425-461,153-177`；`chat/ChatPanel.tsx:777-800,1332-1354` | 高 | 长会话按回合窗口化（只渲染视口附近）+ `mergeSubagentCalls` 预建 `Map<toolId>` 降为 O(n) + 统计改增量累加 |
| FE-03 | 流式更新 50ms `setTimeout` 合批而非 rAF；每次 `flush` `setMsgs([...turn.msgs])` 触发整列表重渲染；流式消息每次 flush 重跑 `marked`+DOMPurify | `chat/ChatPanel.tsx:886-927(50ms timer @922-925),779`；`chat/MessageList.tsx:165-177` | 高 | 50ms 定时改 `requestAnimationFrame` 合批；`MessageRow/ToolBlock/ExecutionProcess` 加 `memo` + 回调稳定化；流式 markdown 降频或段落边界解析 |
| FE-04 | 单一 `AppContext` 聚合 15 字段，任意字段变化重渲染全部 13 处消费者（含巨型 Workspace/Reader）；`aiWidth` 拖拽逐帧广播 | `store/app.tsx:51-52,144-151,130-135`；消费者 `App.tsx:34,251`、`Workspace.tsx:44,317`、`Reader.tsx:91,1184`、`ModelPicker.tsx:93` 等 | 高 | 按关注点拆 Context（Route/Theme/Panel/Feature）或引入选择器订阅（Zustand/Jotai/`useSyncExternalStore`）；`aiWidth` 用局部 state/ref，不进全局广播 |
| FE-05 | `React.memo` 几乎未用；`MessageRow/ToolBlock/ExecutionProcess/TurnNavigator` 未 memo，且 `renderMessage`/`onImageOpen`/`onOpenAgent` 等回调每次重建（即使加 memo 也无收益） | `chat/MessageList.tsx:526,581,638,785,857`（全仓仅 `MarkdownContent.tsx:14`、`PagedKnowledgeTree.tsx:30` 用了 memo） | 中 | 行组件 `memo` + 回调 `useCallback`/`useEventCallback` 稳定化 + props 扁平化 |
| FE-06 | Git 提交历史无虚拟化：`COMMIT_MAX=2000` 行，每行渲染 `CommitGraph` SVG | `git/index.tsx:22-23,1099-1119,630,1107` | 中 | 提交列表窗口化；图形列按可视区渲染（Canvas/SVG 按需） |
| FE-07 | 轮询分散、部分无可见性守卫：`App` 审批 3s 无 `document.hidden` 且每轮 `JSON.stringify` 比较；`ChatPanel` 运行态/流速各 1s 在隐藏项目窗口仍运行（ChatPanel 仅 `hidden` 不卸载） | `App.tsx:108-118(112 序列化)`；`chat/ChatPanel.tsx:1243-1264,1320-1330`；`workbench/ProjectChatHost.tsx:19-48` | 中 | 统一调度器 + `document.visibilityState`/`IntersectionObserver` 门控；能事件推送的改 Tauri `listen` |
| FE-08 | 常驻 ChatPanel + 每会话 `messageCache/turns` 全量保留不裁剪；每个打开项目窗口常驻一个 `surface` | `chat/ChatPanel.tsx:262-268,515,778`；`workbench/ProjectChatHost.tsx:10-49`；`chat/MessageList.tsx:790` | 中 | 会话切换/隐藏时裁剪旧消息或设上限；虚拟化减少 DOM；限制同时常驻会话数（LRU） |
| FE-09 | 设置中心打开即挂载全部子页（全部 `hidden` 常驻） | `settings/index.tsx:132-149` | 中 | 仅挂载当前页签；重型子页懒加载 |
| FE-10 | 编辑器一次性静态注册全部语言（java/c#/c/cpp/kotlin/scala/go/md/js/ts/py/json）+ `basicSetup` 全量；非编辑器页也加载 | `editor/index.tsx:12-29,96-135` | 中 | 按当前文件扩展名动态 `import` 语言包；CodeArea 上层懒加载 |
| FE-11 | 全部 CSS 进单一 506KB 文件；`main.tsx` 同步引入 8 个 theme + 各模块 css 全静态 | `main.tsx:8-17`（全量 `import "*.css"` 60+ 处，`chat.css`63.4KB/settings.css`47.2KB/projects.css`35.9KB`） | 中 | 随 FE-01 路由分包后 CSS 自动按块拆分；合并去重重复规则 |
| FE-12 | 少数无可见性守卫的定时器：`ThinkingIndicator` 1s、`OnlyOfficeDocument` 2s；轮询应统一节拍 | `chat/ThinkingIndicator.tsx:116`；`knowledge/OnlyOfficeDocument.tsx:24` | 低 | 统一节拍 + 可见性门控 |

**前端正面样本（已达标，勿重复优化）**：`knowledge/PagedKnowledgeTree.tsx:229,256-257` 已 `rows.slice`+spacer 窗口化并按目录分页；`MarkdownContent` worker 解析 + `content-visibility:auto`（`knowledge-performance.css:30`、`markdown-reading.css:12`）；`pdf.worker` 全局复用、worker 清理函数 `terminate()`、`URL.revokeObjectURL`（`DiagramEditor.tsx:93`、`diagramEngines.ts:34`）均已处理；`OverviewHome` 月历/热力图为有界渲染；`MessageList` 过程计时器已有 `document.hidden` 守卫（`:598-608`）。

---

## 3. 逐点核查总表（后端）

| 编号 | 问题 | 证据(文件:行) | 影响 | 优化方案（要点） |
|---|---|---|---|---|
| RS-01 | 全局单连接 `Mutex<Option<Connection>>`，所有业务命令共用一把锁，DB 访问彻底串行；任一慢查询阻塞全后端 | `db.rs:10,59-61`；41 文件 289 处 `db::conn()` | 高 | 引入连接池（`r2d2_sqlite`/`deadpool-sqlite`）；拆 `read_conn()`/`write_conn()`，WAL 下多读 + 单写者；长批走独立写连接 |
| RS-02 | 396 命令全为同步 `fn`，`command(async)`=0；重 IO/DB 命令在主线程执行卡事件循环 | `lib.rs:183+` invoke_handler；`knowledge.rs:489/496/512/943`；`capabilities.rs:21-45` | 高 | 重命令改 `pub async fn` + 复用 `kb_performance::blocking`（`kb_performance.rs:112-116`）进 `spawn_blocking`；建立「耗时超阈值必须异步」规约 |
| RS-03 | `chat_messages` 整会话一次性全量加载，无 LIMIT/分页，含大 `content/metaJson` | `chat.rs:621-641` | 高 | 键集分页 `chat_messages_page(before:(createdAt,rowid),limit)`，沿用 `idx_message_session`；大字段按需二次拉取；内部全量路径（`fork_session`/`platform_context`）保持不变 |
| RS-04 | 平台会话每轮两次整会话全量加载（`load_history` + `verify` 再 `load_history_before`）+ 逐轮 N+1 `session_context_turn` | `platform_context.rs:280-316`；`platform_context_runtime.rs:40,129` | 高 | 最近 K 轮 + 压缩摘要块加载；`verify` 改增量 hash（记录已校验 rowid+滚动 hash）；N+1 改 `IN (...)` 批量 |
| RS-05 | 语义检索每次对该库全部 `kb_embed` 行暴力 i8 点积、逐行解码 BLOB，O(N) 全表扫描 + 命中逐条 `lookup_title` N+1 | `kb_semantic.rs:563-637,640` | 高 | 引入 ANN（HNSW/IVF：`usearch`/`sqlite-vss`/`hnswlib`）；过渡期分块流式 Top-K 堆降内存；标题随结果一次带出 |
| RS-06 | 每次检索前把整库 `knowledge_note_index.relativeUri` 读入并逐条路径校验 | `knowledge.rs:879-883` | 中 | 校验结果按源版本缓存，或只校验命中项 |
| RS-07 | 快照对每个文件**先完整读+重算 SHA256/FNV** 才判断可复用；`statIdentity(size:mtime:ino)` 未用于哈希前短路 | `kb_snapshot.rs:757-767,785,607` | 高 | 哈希前先用 `stat_token` 命中 `kb_snap_member.statIdentity`+各版本号，未变则直接复用；仅变化文件重哈希 |
| RS-08 | legacy 索引整库全量重建：先 DELETE 全部再重插，全库重新分块，单一大事务长持写锁 | `knowledge.rs:259-272`；`kb_index.rs:905-924` | 中 | 按内容 hash 增量 diff，只重建变更笔记，分小批提交 |
| RS-09 | `ensure_library_indexed` 在检索路径对未索引库内联执行**完整** `scan_notes`（持全局 conn + `files::MUTATION`） | `knowledge.rs:280-301,929-936` | 高 | 检索遇 `epoch==0` 不重建，返回「索引建立中」降级并触发后台索引；重建仅走显式 `kb_scan`/`kb_index_start` |
| RS-10 | embedding `MAX_BATCH=4` + `INFERENCE` 全局 `try_lock` 串行，多库单条推理吞吐低 | `kb_semantic.rs:47,320,249-265` | 中 | 提高批大小（32/64）、按模型并发度配置、推理放独立 worker |
| RS-11 | 主连接未设 `busy_timeout`（仅 worker 连接 250ms） | `db.rs:15-18` vs `db.rs:53` | 中 | 主连接统一 `busy_timeout`（≥5s）+ `PRAGMA synchronous=NORMAL` |
| RS-12 | HTTP 全用阻塞 `ureq`，且每次 `AgentBuilder::new().build()` 新建，无连接池/TLS 复用 | `model_probe.rs:197/233/1786`；`providers.rs:613/787/947`；`capabilities.rs:1171/1714/1752` 等 30+ 处 | 中 | 进程级共享 `ureq::Agent`（或改 reqwest 单例 Client），复用连接池 |
| RS-13 | 供应商探测串行（逐密钥、逐端点 `.await`） | `providers.rs:857-891,915-927` | 中 | 多密钥/端点并发（`FuturesUnordered`/线程池）+ 并发上限 |
| RS-14 | 用量统计按时间窗扫描 `message` 并逐行解析 `metaJson` 大 JSON，全时段全表扫描 | `usage_stats.rs:218-245,249-278` | 中 | 用量落聚合表/物化视图；只读必要列 |
| RS-15 | 启动 `setup` 同步执行全部迁移、示例/演示种子、记忆库、updater 清理后才返回，延迟窗口显示 | `lib.rs:40-182(init@68,seed@141-152)`；`db.rs:63-364` | 中 | 迁移后即返回窗口；种子/清理移后台线程；首启进度提示 |
| RS-16 | `indexed()` 每次整库 note 索引读入 BTreeMap；`kb_tree` 每次递归遍历整棵目录树，均同步持全局锁 | `knowledge.rs:66-72,496-501,232-257` | 中 | 目录树按需分页/懒加载 + 内存缓存；避免每次全量 |
| RS-17 | 会话列表按 `title LIKE '%kw%'` 前导通配过滤，无法走索引 | `chat.rs:282-283,287-291` | 低 | 标题检索改 FTS5 或前缀匹配 |
| RS-18 | 多处大 `Vec`/大 payload 全量 collect 与重复 clone | `chat.rs:621-641`；`usage_stats.rs:215`；`capabilities.rs:31-39`；`sync.rs:750-760` | 中 | 流式/分页消费；引用代替 clone |
| RS-19 | `line_diff` O(n·m) DP，最大 4M 单元（约 16MB 临时表），同步执行 | `sync.rs:1012-1029` | 低 | 大文件改 Myers/histogram diff 或降采样 |
| RS-20 | `GRAPH_READ` 全局 `Mutex<()>` 在图谱 relatedness/communities 全程持有 | `kb_entities.rs:480,238/242` | 低 | 计算与读锁分离或 `RwLock`/只读快照 |

**后端正面样本（已达标）**：常用查询索引覆盖完整——`idx_message_session`、`idx_session_project_updated`、`kb_chunk(libraryId,noteId,parseGeneration)`、`kb_snap_member`、`execution_session_turn`、`tool_approval(status,createdAt)`、`model_probe_history(createdAt)` 等；批量写在事务内（`chat.rs:1015/1095/1166`、`kb_performance.rs:201-218`）；`std::sync::MutexGuard` 未跨 `await`（`chat.rs:668` 有显式约束与死锁注释）；`ureq` 普遍设超时（无「无超时」风险）；`kb_performance.rs`/`kb_snapshot.rs` 的准入、逐层、批量、后台、阶段计时设计良好；`kb_preview.rs:225/277/284-308` PDF 已 `spawn_blocking`。

---

## 4. GitHub 参考项目 / 成熟方案对照（用户点名要求）

> 下表为「本项目问题 → 开源成熟做法 → 许可与借鉴边界」。只借机制、不移植代码；引入依赖前固定版本并核传递依赖与打包成本。本地参考源码集中在 `docs/参考/`（不入库、不上传，正式方案不引用其文件路径）。

| 本项目问题 | 参考项目 / 成熟做法 | 具体机制 | 许可 / 边界 |
|---|---|---|---|
| FE-01 代码分割 | **Vite 官方** `build.rollupOptions.output.manualChunks` + React `lazy`/`Suspense`；**microsoft/vscode** 工作台按视图懒加载（`workbench` 各 part 按需 import） | 按路由/页签动态 `import()`，重依赖进独立 chunk；首屏只载概览 | MIT/Apache；vscode 仅借「按视图懒加载」机制，不复制代码 |
| FE-02 消息列表虚拟化 | **petyosi/react-virtuoso**（`virtuoso.dev`，MIT）、**TanStack/virtual**（MIT）、**bvaughn/react-window**（MIT）；Slack/Discord 类长会话窗口化 | 只渲染可视区回合 + 上下预取 + 可变高度测量 | MIT；本项目已有 `PagedKnowledgeTree` 窗口化样本可复用同一模式 |
| FE-03 流式合批 | React 官方 `requestAnimationFrame` 合批；**vercel/ai** / `react-markdown` 行级增量渲染 | rAF 每帧至多一次 setState；行组件 `memo` + 稳定回调 | 通用模式，无代码复制 |
| FE-04 状态订阅 | **pmndrs/zustand**（MIT）、**pmndrs/jotai**（MIT）、React `useSyncExternalStore` | 选择器订阅，只有相关字段变化才重渲染 | MIT；可先用 Context 拆分免加依赖 |
| RS-01 DB 串行 | **rusqlite/r2d2_sqlite**（MIT/Apache）、**deadpool-sqlite**（MIT/Apache）；SQLite 官方 WAL「多读单写」 | 连接池 + 只读连接并发 + 单写者短事务 | MIT/Apache；需调整现有单例测试夹具 |
| RS-02 同步命令 | **tauri-apps/tauri** 官方文档：`#[tauri::command(async)] async fn` + `tauri::async_runtime::spawn_blocking` | 重命令进运行时线程池，不占主线程 | MIT/Apache；本项目 `kb_performance::blocking` 已是同类封装，直接复用 |
| RS-05 向量检索 | **unum-cloud/usearch**（Apache-2.0）、**asg017/sqlite-vss**（MIT）、**nmslib/hnswlib**（Apache-2.0）；本项目已有 LightRAG/graphiti 的图/向量检索机制参考（登记于本地参考索引） | 写入同步维护 ANN 索引，检索走近邻 + 保留精确兜底 | Apache/MIT；ANN 为近似，需召回率基线 |
| RS-07 增量快照/内容寻址 | **zed-industries/zed** worktree 后台扫描 + 快照发布（本项目 BUG-023 已借鉴）；**microsoft/vscode** `fileService` 用 `size+mtime` 短路 | `statIdentity` 命中即复用，不重哈希 | MIT/GPL 并存（zed 具体部分）；仅借机制 |
| RS-12 HTTP 复用 | `ureq` 官方 Agent 复用（`ureq::Agent` 全局单例）；或 **seanmonstar/reqwest** 单例 `Client` | 连接池 + TLS session 复用 | MIT/Apache；ureq 保持现有依赖即可 |
| RS-15 启动分阶段 | **zed/vscode** 启动切面：窗口先出、重任务后台 | 窗口 ready 与种子/索引解耦 | 同上 |
| 全项目防回退治理 | **stablyai/orca** `config/performance-audit.md`（本地参考）：`ast-grep`/`oxlint` 自定义性能规则、`*.performance.test.*` contracts（操作计数/身份/队列准入/保留内存 oracle）、`recurring-timer` / `main-sync-fs` / `main-blocking-helper` **计数棘轮（ratchet，只降不升）**；GitHub Actions 跨 OS 跑性能契约 | 把「同步 fs 次数」「`setInterval` 次数」「主线程阻塞调用数」设为只降不升的棘轮，新增即失败 | 仅借治理机制，不复制规则文件；本项目可先做 `setInterval` 与同步 IO 两项棘轮 |

---

## 5. 分期实施路线（建议，非承诺）

> 每期须独立工作包（§7.2.1 单特性）、独立授权、独立验证；以下为收益/风险排序，不是一次性大改。

### P0（架构级、收益最大、风险可控）
1. **RS-01 连接池**：新增 `read_conn()/write_conn()`；只读查询改走读池；统一 `busy_timeout`（并入 RS-11）。*预期*：消除「一个慢查询拖垮全后端」。
2. **RS-02 命令异步化**：优先 `kb_scan/kb_tree/kb_read/kb_search/skill_list` 等重命令改 `async`+`spawn_blocking`。*预期*：消除界面假死。
3. **FE-01 代码分割**：`App.tsx` 四模块 + Settings/ChatPanel `React.lazy`；Workspace/Reader 内重组件动态 import。*预期*：首屏关键路径 JS 从 4.68MB 大幅下降（分块后可把 codemirror/pdf/three/xterm 等移出首屏，具体数值待实测）。
4. **RS-03 会话分页**：`chat_messages_page` 键集分页 + 前端首屏取最近 N 条。*预期*：长会话打开从 O(全会话) 到 O(页)。
5. **FE-03 流式 rAF + memo**：50ms 定时改 rAF；`MessageRow` 等加 memo + 回调稳定化。*预期*：流式期间渲染次数从 ~20/s 全量降到每帧增量。

### P1（消除剩余全量路径与广播）
6. **FE-02 虚拟化 + 增量统计**：消息回合窗口化 + `mergeSubagentCalls` O(n²)→O(n) + 统计增量。
7. **FE-04 Context 拆分**（或选择器 store）：拖拽/主题不再全量广播。
8. **RS-07 快照 stat 短路**：哈希前 `statIdentity` 命中即复用。
9. **RS-09 检索不内联重建**：未索引库降级 + 后台建索引。
10. **RS-12 共享 HTTP Agent**；**RS-11 busy_timeout/synchronous** 收口。

### P2（规模与边缘）
11. **RS-05 ANN 向量检索**（含召回率基线）；**RS-04 上下文窗口/增量校验**；**RS-14 用量聚合表**；**RS-06 校验缓存**；**RS-08 增量重建**；**RS-16 目录树懒加载**；**RS-17 会话标题 FTS**；**RS-19 diff 算法**。
12. 前端 **FE-06 Git 虚拟化**、**FE-09 设置页惰性挂载**、**FE-10 语言包按需**、**FE-11 CSS 去重**、**FE-07/FE-12 轮询统一门控**、**FE-08 会话 LRU 裁剪**。

### 风险与回退
- 连接池：现有测试大量依赖 `CONN` 单例（`ai_tools.rs:1622` 等），须同步改夹具；跨连接同一逻辑操作要同连接以保证快照一致。
- 命令异步化：`async` future 需 `Send`，`MutexGuard` 必须 `await` 前释放（现有代码已按此写，改造面大需逐命令回归）。
- 代码分割：懒加载 `Suspense` 边界与现有 `hidden` 保活（VisitedPane/ProjectChatHost）需避免重复挂载；补加载/错误态。
- 分页/虚拟化：滚动贴底、历史/引用定位、可变高度（markdown 异步撑高）是回归重点。
- 回退：各期独立特性、独立 worktree；保留旧路径（如全量 `chat_messages`）作为兼容内部接口，前端切换可回退。

---

## 6. 防回退治理（性能预算与门禁）

参考 orca 的 performance-audit 治理机制（本地参考索引已登记），建议分三步落地（先低成本共识，后 CI 强制）：
1. **性能预算**：主 JS chunk 首屏关键路径目标值、单会话首屏消息条数、DB 查询 P95、启动到窗口 ready 时长，写入 `docs/Test`；超出即拦截。
2. **计数棘轮（ratchet，只降不升）**：`setInterval` 数量、同步 `std::fs` 调用数、主线程阻塞调用数各建基线文件；新增即失败，需评审签署。
3. **性能契约测试**：对热点路径用「操作计数/队列准入/保留内存」oracle 断言（如 `chat_messages` 分页后单次加载条数不超过页大小），避免机器相关的毫秒门禁。CI 跨 OS 运行（参考 `performance-contracts.yml` 思路）。

> 注意：门禁不能证明「整个应用很快」；它只防退化。数值正确性由 §7 基准脚本在真实桌面测得，不以门禁通过代替。

---

## 7. 验证方法（改造后如何证明达标）

| 维度 | 方法 | 指标 |
|---|---|---|
| 首屏/打包 | `vite build` 产物分块清单；首屏请求的关键 chunk 字节总和 | 首屏关键 JS 目标值（待定，建议 <1.5MB 或显著低于 4.68MB）；非首屏库确认不在首屏请求 |
| 前端交互 | Chrome/WebView2 Performance 面板 + `performance.mark/measure`；长会话（≥500 回合）流式记录帧时长 | 流式期间长任务数、每帧渲染次数、输入延迟 |
| 列表/内存 | 虚拟化后挂载 DOM 节点数；`performance.memory`/任务管理器；会话切换后 retained heap | DOM 节点数有界；切换后内存回落 |
| DB/后端 | `EXPLAIN QUERY PLAN` 核对索引；`chat_messages_page` 单次返回条数；并发压测（多命令并行时 P95） | 无全表扫描；串行锁等待消失；单页 ≤ limit |
| 语义检索 | 构造 1 万/10 万 chunk 库，测单次检索 P50/P95 + 召回率 | 检索耗时不随库线性爆炸；召回率基线达标 |
| 快照/索引 | 未变库二次扫描耗时（应≈0 重哈希）；变更文件数 vs 重建量 | 未变文件零重哈希；仅变更重建 |
| 启动 | `storage_layout` `startup.log` 阶段耗时；窗口 ready 时间 | 窗口先出；种子/索引后台完成 |
| 防回退 | 棘轮计数与性能契约测试 | 计数只降不升；契约通过 |

> 每个具体改造的验收须按其 Feature/Story 的 AC 单独登记，本文只给通用口径；真实桌面性能、多机型与安装版另验。

---

## 8. 边界、未做与待确认

- **未做**：未修改任何源码/配置/构建产物；未执行构建；未在真实桌面采集性能数据；未验证 ANN/连接池选型在本项目的实际收益。本文全部为结构性审计与方案。
- **待确认**（影响方案取舍，需用户决定后才进入设计/实现）：
  1. 首屏性能预算目标值（影响代码分割粒度与是否引入路由骨架）。
  2. 是否接受「首次检索短暂『索引建立中』无结果」以换取不阻塞（RS-09 行为变化）。
  3. 语义检索是否引入 ANN 新依赖（涉及打包体积与近邻召回权衡），或先做过渡期流式 Top-K。
  4. 是否引入 Zustand/Jotai 等状态库（FE-04），或仅做 Context 拆分（不加依赖）。
  5. 性能门禁是否进 CI（含棘轮基线），以及允许的维护成本。
- **不适用/已达标项**：见 §9，逐项有依据，不重复投入。

---

## 9. 核查覆盖清单（逐点闭环）

> 「判定」三态：**瓶颈**（本次应优化）/ **可接受**（当前规模无碍，观察）/ **已达标**（已有实现，勿重复）。确保「每个点都核查到」。

| 点 | 判定 | 依据 |
|---|---|---|
| 打包/代码分割 | 瓶颈 | FE-01，主包 4.68MB，重依赖静态 |
| CSS 体积 | 瓶颈 | FE-11，506KB 单文件 |
| 消息列表渲染 | 瓶颈 | FE-02，无虚拟化 + O(n²) 合并 |
| 流式更新 | 瓶颈 | FE-03，50ms 全量 flush |
| 全局状态订阅 | 瓶颈 | FE-04，单 Context 广播 |
| 行级 memo | 瓶颈 | FE-05，几乎未用 |
| Git 提交列表 | 瓶颈 | FE-06，2000 行无虚拟化 |
| 轮询/定时器 | 部分瓶颈 | FE-07/FE-12 全局组件无门控；局部多数已守卫（正面） |
| 会话常驻内存 | 瓶颈 | FE-08，无裁剪 |
| 设置页挂载 | 瓶颈 | FE-09 |
| 编辑器语言包 | 瓶颈 | FE-10 |
| 知识库目录树虚拟化 | 已达标 | `PagedKnowledgeTree` 窗口化+分页 |
| 知识正文渲染 | 已达标 | worker 解析 + `content-visibility` |
| 知识缓存内存预算 | 已达标 | `performanceModel.ts`/`knowledgeWorkspace.ts` LRU+预算+草稿保护 |
| worker/URL 释放 | 已达标 | `terminate()`/`revokeObjectURL` 已处理 |
| DB 全局锁串行 | 瓶颈 | RS-01 |
| 命令主线程阻塞 | 瓶颈 | RS-02 |
| 会话消息全量加载 | 瓶颈 | RS-03 |
| 平台会话上下文 | 瓶颈 | RS-04 |
| 语义向量检索 | 瓶颈 | RS-05 |
| 检索前路径校验 | 可接受→瓶颈边界 | RS-06，规模大时需缓存 |
| 快照重哈希 | 瓶颈 | RS-07 |
| 索引全量重建 | 瓶颈 | RS-08 |
| 检索内联重建 | 瓶颈 | RS-09 |
| embedding 批/并发 | 瓶颈 | RS-10 |
| DB busy_timeout | 瓶颈 | RS-11 |
| HTTP 连接复用 | 瓶颈 | RS-12 |
| 探测串行 | 瓶颈 | RS-13 |
| 用量统计 | 瓶颈 | RS-14 |
| 启动同步种子 | 瓶颈 | RS-15 |
| 目录树全量读 | 瓶颈 | RS-16 |
| 会话标题 LIKE | 可接受 | RS-17，量小，低优先 |
| 大 payload clone | 可接受→瓶颈边界 | RS-18，随会话增长 |
| diff DP | 可接受 | RS-19，受 4M 单元上限约束 |
| 图谱读锁 | 可接受 | RS-20，低优先 |
| SQLite 索引覆盖 | 已达标 | 常用路径均有索引（§3 正面样本） |
| 批量写事务 | 已达标 | 事务内批量（§3 正面样本） |
| Mutex 跨 await | 已达标 | 未见持锁跨 `await` |
| HTTP 超时 | 已达标 | 普遍设置 timeout |
| 有界准入/后台索引框架 | 已达标 | `kb_performance.rs`/`kb_snapshot.rs` 设计良好 |

---

## 10. 变更记录

| 日期 | 内容 |
|---|---|
| 2026-12-02 | 初版：全项目只读性能审计 + 优化方案（前端 FE-01~12、后端 RS-01~20、参考对照、分期路线、防回退治理、验证口径、逐点闭环清单）。未改源码，无编码授权。 |
