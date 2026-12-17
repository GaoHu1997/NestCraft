# LLD-CR163：全项目性能优化与代码复用重构方案

- 关联需求：[CR-163 全项目性能优化、问题写法治理与冗余代码复用收敛](../PRD/CR-163-全项目性能优化与冗余代码收敛.md)
- 关联特性与故事：
  - `EPIC-001 / FEAT-001`：[STORY-099](../Plan/Story/STORY-099-首启数据迁移不阻塞启动.md)（启动管线与静态首屏即时响应）
  - `EPIC-002 / FEAT-003`：[STORY-010](../Plan/Story/STORY-010-需求树与详细文档预览.md)、[STORY-096](../Plan/Story/STORY-096-项目管理与需求工作区界面修正.md)（项目列表、工作区瀑布流、需求扫描、全文预览与思维导图提速）
  - `EPIC-003 / FEAT-009`：[STORY-182](../Plan/Story/STORY-182-知识库内置Office打开与编辑.md)（CR-152 后残留 Native Office 死代码下线与知识库同步命令解绑主线程）
  - `EPIC-006 / FEAT-025` & `EPIC-010 / FEAT-031`（共享进程管控、路径规范化、DB 读写连接池与可选逆向/协议收敛）
- 当前状态：**WP-1／WP-2／WP-3 核心项已实施；WP-4 删除项与 WP-5 按用户保守策略/并行冲突暂不执行**
- 授权记录（2026-12-17）：用户先选择「暂不授权、暂不选择首个 Feature、保守保留」，随后明确「授权编码，特殊授权执行所有特性的优化，不用管单个会话的限制」。按 `AGENTS.md` §1.10 以本次明确授权为准，跨 Feature 分批实施；保守遗留策略（Native Office 不删、旧逆向只读、关闭窗口保留实例）继续有效。
- 实施与验证结果：[REPORT-CR163](../Test/REPORT-CR163-性能优化实施验证.md)。

## 0. 实施差异（相对原方案）

| 方案项 | 落地情况 | 说明 |
| --- | --- | --- |
| `synchronous=NORMAL` + 版本化迁移门控 | **已实施** | 结构迁移受 `PRAGMA user_version` 门控；含中断回收语义的 `performance`/`snapshot`/`recover_*` 保持每次执行 |
| 单事务包裹全部迁移 | **未采用** | 子模块迁移中存在混编的恢复逻辑，统一外层事务会与既有 `unchecked_transaction` 冲突；改以 `NORMAL` + 版本门控取得主要收益 |
| 读写连接池分离 | **部分实施** | 已把高频读查询改为单条聚合、把需求扫描写库改为「仅变更时发布」；未引入 `r2d2` 连接池 |
| 需求单趟增量扫描 + 栈式 `DirectoryPin` | **部分实施** | 已实现指纹增量与两阶段枚举；未改写 `RootedPath` 的深目录 pin 链（保持既有安全语义不变） |
| `read_design_models` 后端批量命令 | **替代实现** | 改为仅在预览/导图模式加载 + 前端 8 路并发，避免新增 IPC 契约 |
| `git_status` 5 进程合 1 | **改为 5→2** | 保留 `rev-parse` 取分支与提交，`status --branch -z` 一次取变更/上游/领先落后；比全量 `--porcelain=v2` 改动小、回归面可控 |
| `ProcessTreeJob` 7 合一 | **未实施** | 涉及多个执行器模块的 `unsafe` 边界，需独立回归 |
| Native Office 死代码删除 | **未实施** | 用户保守策略明确暂不删除 |

---

## 1. 架构诊断与总体技术设计原则

1. **Win32 消息循环零重活原则**：Windows WebView2 的导航与首帧渲染依赖主线程 STA 消息泵。`tauri::Builder::setup()` 与同步 `#[tauri::command]` 严禁执行物理刷盘迁移、大目录递归遍历、外部子进程等待或同步 HTTP 请求。
2. **SQLite WAL 一写多读真正落地**：当前 `static CONN: Mutex<Option<Connection>>` 将所有并发只读查询退化为单锁排队，且未设 `PRAGMA synchronous = NORMAL`、迁移未包事务。改为「单写连接 + 只读连接池 + 版本化单事务迁移 + 锁外零磁盘/网络 I/O」。
3. **单一权威单趟扫描 + 元数据增量缓存**：消除同一业务动作触发前后端 2～3 遍重复全盘读取与 $O(N \cdot D)$ 目录句柄重开；文件正文权威不变（ADR-001），仅用 `(mtime_ns, size)` 加速派生投影判断。
4. **工作区安全协同**：当前仓库工作区存在多份未提交的并行特性改动（如 `orchestration/*`、`chat*`、`kb_*`、`Settings*`）。重构采用最小侵入切口，先核对行级 diff，绝不回退或覆盖既有未提交业务逻辑。

---

## 2. 分工作包详细技术方案

### 2.1 WP-1：软件启动管线、SQLite 底座与前后端首屏提速

#### A. Rust 启动管线解绑主线程（`src-tauri/src/lib.rs`、`storage_layout.rs`）
1. **`.setup()` 轻量化**：
   - `.setup()` 主线程内仅初始化内存 `WindowCloseState`、`AppBootState`（`OnceLock` / `tokio::sync::watch` 状态机：`Booting -> Ready | Failed(String)`）及窗口事件监听器，**在 <50ms 内立即返回 `Ok(())`**，使原生窗口立即泵消息并上屏 `index.html` 的 `#startup-screen`。
   - 存储迁移、SQLite `db::init`、宿主状态恢复放入后台 `tauri::async_runtime::spawn_blocking` 启动任务；完成后将 `AppBootState` 置为 `Ready` 并 `app.emit("app:boot-ready")`。
   - 在 `Booting` 期间提前到达的前端业务命令通过 `db::wait_ready()` 异步等待 `watch` 信号（无需忙等或报错）。
2. **存储迁移幂等标记**（`storage_layout.rs:79-102, 428-459`）：
   - 首次核心目录合并完成后写入 `<data_root>/.migration-v1.done`（记录已迁移源路径指纹）；后续常规启动检测到标记直接 $O(1)$ 跳过对旧 `%APPDATA%` 的全树递归 `merge_path`。
3. **首启种子与后台任务静默窗口（Startup Quiet Window）**：
   - 将 `kb_semantic::migrate_legacy_root`（41MB 模型复制，`lib.rs:111-116`）移入已有的语义后台线程内执行；
   - `examples_seed::ensure_seeded` 与 `demo_seed::ensure_seeded` 在已存在版本标记（`examples.seed.version` / `demo.seed.version`）时通过单次只读查询毫秒级跳过；首次无标记时在 `Ready` 后异步落盘并 `emit("projects-changed")`；`demo_seed` 直接批量 `INSERT` 预构造的 `requirement_index` 行，不再写盘后反调 `scan_requirements`；
   - 将 `chat::start_title_backfill`、`memory::sync_personal_metadata_at`（且将其文件读取移出 DB 锁外）、`kb_auto::start` 的首次 `EXTERNAL_SCAN`（去掉 `kb_auto.rs:210` 的 `- EXTERNAL_SCAN` 立即抢跑偏移）延迟至启动完成 **4 秒后**再触发。

#### B. SQLite 版本化单事务迁移与读写连接池（`src-tauri/src/db.rs`）
1. **连接 PRAGMA 优化**：
   ```sql
   PRAGMA journal_mode = WAL;
   PRAGMA synchronous = NORMAL;
   PRAGMA foreign_keys = ON;
   PRAGMA temp_store = MEMORY;
   PRAGMA cache_size = -16000;
   PRAGMA mmap_size = 67108864;
   ```
   WAL 模式下 `synchronous = NORMAL` 保持事务原子性与进程崩溃恢复安全，消除每次事务 commit 的 `FlushFileBuffers()`。
2. **版本门控 + 单事务迁移**：
   - 定义编译期常量 `CURRENT_SCHEMA_VERSION: i64`（汇总主表与各子模块 Schema 版本）。
   - `init_connection` 先读 `PRAGMA user_version`：
     - 若 `user_version < CURRENT_SCHEMA_VERSION`：开启**唯一外层 `BEGIN IMMEDIATE ... COMMIT` 事务**，依次执行所有建表、`ALTER TABLE` 及一次性历史数据回填（包括原 `db.rs:685, 767, 794` 每次无条件跑的 `model` / `session` 全表更新），最后更新 `PRAGMA user_version` 与 `schema_version`——将 200+ 次独立物理刷盘压缩为 **1 次**。
     - 若 `user_version == CURRENT_SCHEMA_VERSION`：**完全跳过全部 200+ 条 DDL 与 `pragma_table_info` 检查**（耗时 < 2ms）。
3. **宿主 `initialize_host` 去重合并**（`lib.rs:76-90`）：
   - 移除 `execution_worker`、`reverse_host`、`execution_artifact_publications`、`execution_evidence_host`、`execution_verification` 在启动期重复执行的 `ensure_schema` 与短命 `knowledge_connection()` 开闭；在 `db::init` 末尾复用同一主连接、在单个恢复事务内合并执行各表的崩溃中断状态重置（先 `SELECT EXISTS` 判断有非终态行才写，热启动无脏行时 **0 次写事务**）。
   - `browser::bridge::start` 改为首次调用浏览器工具时 `OnceLock` 按需绑定端口。
4. **读写连接分离**：
   - `db::write_conn()`：持有原有的单写 `Mutex<Option<Connection>>`（写事务统一使用 `TransactionBehavior::Immediate`）。
   - `db::read_conn()`：维护固定大小（如 4 个连接）的只读连接池（`SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`，`busy_timeout = 5000ms`），供 `list_projects`、`kb_list`、`server_list`、`get_setting`、`get_theme`、`chat_sessions_page`、`usage_stats` 等高频只读查询无锁并发执行。
   - **铁律排查修复**：将 `capabilities.rs:26-76`（`skill_list`）、`knowledge.rs:751-790`、`chat.rs:1793, 3253`、`ai_tools.rs:2829, 3253`、`sync.rs:1335`、`sync_reverse_fields.rs:102` 中在 DB 锁作用域内执行的 `std::fs` 文件读写与 `line_diff` 计算全部移至获取锁之前或释放锁之后；将 `mcp_auth_logout`（`capabilities.rs:3260`）、`fs_search/fs_read_file/fs_write_file/fs_list_dir`（`fs.rs`）、`read_doc/write_doc`（`projects.rs`）改为 `async fn` + `spawn_blocking`，并为 `providers::fingerprint_check` 补齐 `spawn_blocking`。

#### C. 前端首屏与二级 Chunk 减负、IPC 合并与轮询收敛（`src/main.tsx`、`src/App.tsx`、`src/store/app.tsx`）
1. **单次 `app_bootstrap_snapshot` IPC**：
   - 新增只读异步命令 `app_bootstrap_snapshot`，一次返回 `{ theme, profile, avatarStyle, avatarImage, projects, libraries, hosts, smokeFlags }`。
   - 正常桌面环境下 `smokeFlags` 为 `null`，`src/main.tsx:43-98` **零次 `smoke_*` IPC 调用**；`App.tsx` 首屏由 18+ 次分散 IPC 降至 **1 次**。
2. **修复 `office-seed.ts` 与 `observeServerChanges` 双发**：
   - `office-seed.ts:35-65`：当 `office.demo.seeded` 与 `office.demo.projectIds` 已就绪时，直接用 `bootstrap` 已拿到的 `projects` 填充内存 `trustedIds`，**不调用 `setSetting` 写库、不再调两次 `listProjects()`、也不触发 `App.tsx` 的 `.then(refresh)`**。
   - `HostList.tsx:20`：移除 `listen("servers-changed")` 注册回调中的立即 `refresh()` 调用。
3. **按需懒加载（Code Splitting）**：
   - `App.tsx`：`SettingsCenter`、`HostList`、`OperationApprovals` 改为 `React.lazy()`；将 `observeServerChanges` 移至独立轻量模块 `src/modules/servers/serverEvents.ts`；将 `useOfficeVersion` / `officeFileList` 下沉到 `ProjectWorkspace`；`OverviewHome.tsx` 中非默认激活的 `UsageTab` 改为 `lazy()`。
   - 二级巨型包按子视图懒加载：`Workspace.tsx` 内将 `CodePane`（CodeMirror）、`TaskViews / OrchestrationPanel`（LogicFlow）、`RequirementMindmapPane`、`DesignPane` 拆为子级 `lazy()`；`Reader.tsx` 内将 `PagedDocumentPreview`（PDF.js）、`EntityGalaxyScene` / `CardGraph`（Three.js）、`ZyDocEditor`（wangEditor）、`CsvEditor` 拆为按文档类型激活的 `lazy()`。
4. **Context 拆分、轮询事件化与关闭窗口释放**：
   - `src/store/app.tsx`：将高频变动的 `aiWidth / aiVisible` 拆入独立的 `AiLayoutContext`，避免拖拽侧栏时触发整棵 `App` 与后台隐藏窗口重渲染；若用户确认允许卸载已关闭窗口，则在 `closeWindow(key)` 时检查无活跃任务/未保存草稿后从挂载列表移除实例（切换已打开窗口 Tab 仍保持 `hidden` 瞬时切换）。
   - `App.tsx:148-170` 的 3s `serverPendingApprovals` 轮询改为后端审批入库/变更时 `emit("server:approvals-changed")` 事件驱动 + 仅存在活跃会话或待决审批时低频兜底；`orchestration::scheduler`（`scheduler.rs:100`）按最近 `nextPlannedAt` 精确 `tokio::time::sleep` + `Notify` 唤醒，无定时任务时零轮询；聊天区多个秒级计时器收敛至共享 `useNowTicker`。

---

### 2.2 WP-2：项目与需求加载、全文预览及思维导图提速

#### A. 需求单趟增量扫描与栈式目录安全句柄（`requirement_scan.rs`、`requirement_sources.rs`）
1. **栈式目录句柄复用（消除单文件 50 次系统调用）**：
   - 复用 `fs_tree.rs:121-160` 已验证的栈式 `DirectoryPin` 模型：每次扫描仅对项目根 → `docs` → `docs/Plan` 建立 **1 次** 祖先句柄链校验；遍历 `Vision / Epic / Feature / Story` 子目录时仅打开对应子目录句柄 **1 次**，组内所有 `.md` 文件直接做轻量 `symlink_metadata` 重解析点检查 + `File::open` 读取，将 324 个文件的系统调用从 >30,000 次降至 **<700 次**（降幅 >97%）。
2. **统一扫描接口 + `(mtime_ns, file_size)` 增量缓存 + 差异写库**：
   - 新增统一异步命令 `read_requirement_workspace(project_id, include_scenarios: bool)`，**单趟扫描同时产出规范树 `tree: Vec<RequirementNode>` 与完整源清单 `manifest: RequirementSources`**，前端 `RequirementsPane.reload()`（`Workspace.tsx:369`）由并发双扫合并为 **1 次调用**（同时保留原 `read_requirements` / `read_requirement_sources` 命令签名委托同一缓存内核以兼容既有 AI 工具与测试）。
   - 在后端维护按 `project_id` 分区的内存快照缓存（键为每个相对路径的 `(mtime_ns, size)`）并在 `requirement_index` 派生表补充可选列 `mtimeNs INTEGER, fileSize INTEGER`：
     - 扫描目录仅执行轻量 `DirEntry::metadata()`（324 个文件在 Windows SSD 上 < 3ms）；
     - 文件 `(mtime_ns, size)` 未变化时直接复用缓存的 `RequirementSource` 与 `contentHash`，**零文件读取、零正则/JSON 重解析**；
     - 仅当检测到新增/修改/删除文件时，才对变更文件读盘解析，并对 SQLite `requirement_index` 执行差异 `INSERT ... ON CONFLICT DO UPDATE` 与失效 `DELETE`（无文件变化时 **0 次 SQLite 写事务**）。
   - 首屏阅读与导图模式传 `include_scenarios = false`（仅解析 front-matter、标题与轻量 AC 摘要），点击「派发」进入 `compile_feature_manifest` 时再按需解析校验 `requirement-scenarios` JSON 代码块；同时在 `parse_scenarios` 中直接记录代码块起始行号 `line`，彻底删除 `requirement_sources.rs:658-664` 按场景重复重读同一文件的 $K+1$ 循环。

#### B. 设计模型单次批量首行读取（`requirementModels.ts`、`projects.rs`）
- 新增后端异步命令 `read_project_design_models(project_id)`：在 `spawn_blocking` 中扫描 `docs/DB/**/*.md`，使用 `BufReader` 逐行读取直到匹配首个 `# ` 标题行（或最多前 8KB）即停止，一次性返回 `DesignModel[]`。
- 前端 `RequirementsReading.tsx:52-59` 改为**仅在 `mode === "preview" || mode === "map"` 时**按 `(project.id, revision)` 懒加载并缓存，默认「文档」模式零 `docs/DB` I/O，彻底消除 59 次串行同步 `fs_read_file` 阻塞。

#### C. 需求全文预览与 Markdown 渲染管线优化（`RequirementsReading.tsx`、`src/components/ui.tsx`）
1. **批量读取与微批发布状态**：
   - 新增批量异步读取命令 `read_project_docs_batch(project_id, relative_uris: Vec<String>)`（单次 IPC 返回多篇 Markdown 文本，替代 324 次独立 `fs_read_file` IPC），并在 `RequirementsReading` 中将 worker 完成的结果按 `50ms` 窗口批量合并为一次 `setReads`，避免 648 次全树 React 协调。
2. **视口按需挂载 + `React.memo` 隔离 + 跳过无效 DOM 扫描**：
   - 将 `document(source)` 拆分为独立的 `React.memo(RequirementEntitySection)`，仅当该实体的 `ReadState` 变化时重渲染单节；在 `mode === "preview"` 下使用 `IntersectionObserver` / 分块增量挂载（首帧立即渲染可视区前 12 篇，滚动或空闲帧渐进渲染后续章节，未渲染章节保留轻量锚点外壳确保右侧大纲点击直达精确跳转）。
   - `RequirementsReading.tsx:147-158`：当 `mode !== "document"` 时直接跳过 `reader.querySelectorAll("h1,h2,h3,h4,h5,h6")`（预览模式右侧使用的是 `previewOutline` 而非 `toc`）。
3. **合并单次 Markdown 解析与 Front-Matter 缓存**：
   - `ui.tsx:205` 缓存已导入的 `marked` 与 `DOMPurify` 单例；通过 `marked` 自定义 heading renderer（或单次 `DOMParser`）直接完成标题级别偏移与带作用域前缀的 `id` 生成，消除 `ReadingHtml`（`RequirementsReading.tsx:383-395`）的第二次 `DOMParser.parseFromString`；在 `load()` 阶段一次性缓存 `splitReadingFrontMatter(text)` 结果。

#### D. 思维导图 $O(N)$ 邻接表预编译（`requirementMindmap.ts`、`RequirementMindmapPane.tsx`）
- 新增 `buildMindmapGraph(nodes): MindmapGraph`，在 `useMemo([nodes])` 中用一次 $O(N)$ 遍历预建 `childrenByParent: Map<string, MindmapSourceNode[]>`、`hasChildren: Set<string>` 及根节点孤儿/断链归并结果。
- `layoutMindmap` 与 `outline` 直接消费 `MindmapGraph`；`MindmapNode` 直接携带 `hasChildren: boolean` 字段；删除 `RequirementMindmapPane.tsx:236` 未使用的死变量 `hasKids`，第 `268` 行改为 `if (!node.hasChildren) return null;`。缩放（`zoom`）、平移（`panning`）与点选节点（`selectedId`）期间实现 **0 次关系搜索**，并将导图节点与贝塞尔连线拆为 `React.memo` 组件。

#### E. 项目列表单 SQL 聚合、工作区直传、Git 单进程合并与 `AuxPreview` 修复
1. **`list_projects` 单 SQL + 索引 + 状态兼容**（`projects.rs:120-187`、`db.rs`）：
   - 在 `db.rs` 新增覆盖索引：
     ```sql
     CREATE INDEX IF NOT EXISTS idx_requirement_index_proj_type_status
         ON requirement_index(projectId, type, status);
     ```
   - 删除 2 次 `sqlite_master` `table_exists` 与 `2N` 循环查询，改为在只读连接池上执行 1 条聚合查询（同时匹配 `status IN ('completed', '已完成')`）：
     ```sql
     SELECT p.id, p.name, p.type, p.rootUri, p.icon, p.iconColor, p.createdAt, p.updatedAt,
            p.owner, p.description, p.tagsJson,
            COALESCE(r.storyTotal, 0), COALESCE(r.storyDone, 0), COALESCE(t.runningCount, 0)
     FROM project p
     LEFT JOIN (
       SELECT projectId,
              COUNT(*) AS storyTotal,
              SUM(CASE WHEN status IN ('completed', '已完成') THEN 1 ELSE 0 END) AS storyDone
       FROM requirement_index
       WHERE type = 'story'
       GROUP BY projectId
     ) r ON r.projectId = p.id
     LEFT JOIN (
       SELECT projectId, COUNT(*) AS runningCount
       FROM execution_task
       WHERE status NOT IN ('succeeded','failed','cancelled','blocked','paused')
       GROUP BY projectId
     ) t ON t.projectId = p.id
     ORDER BY p.updatedAt DESC
     ```
2. **消除进入工作区瀑布流**：`App.tsx` 将 `projects.find(p => p.id === projectId)` 作为 `initialProject` 传给 `ProjectWindow` → `ProjectWorkspace`；`ProjectHome.tsx` 也优先消费顶层 `projects` 做首帧即时渲染（后台静默刷新，不闪骨架屏）。
3. **跨页签共享缓存与在途合并**：`ProjectWorkspace` 层通过 `mergeInFlight` 共享当前项目的需求快照，`TaskViews`、`RequirementFlowPicker`、`CreateNodeModal` 直接复用；后端 `project_slot` 改为共享在途 `Broadcast/Watch` 结果而非直接抛 `BUSY_RETRY`。
4. **修复 `AuxPreview.tsx:29-35`**：按 `entityId` 从当前项目需求缓存（或单条 `requirement_index` 查询）定位 `sourceUri` 后调用单文件读取，不再全盘扫 `readRequirementSources` 并强转错误类型。
5. **`git_status` 5 进程合 1**（`gitcmd.rs:82-145`）：改用 `git status --porcelain=v2 --branch -z` 单次子进程输出同时解析 `# branch.oid`、`# branch.head`、`# branch.upstream`、`# branch.ab` 与文件变更条目（仅 detached HEAD 需要 tag/short-sha 兜底时才补 1 次调用），将进入项目时的 `git.exe` 进程派生数削减 70%～80%。

---

### 2.3 WP-3：通用基础设施提取与重复代码收敛

1. **`src-tauri/src/process_job.rs`（7 份合 1）**：
   - 统一封装安全的 `ProcessTreeJob`（基于已声明依赖 `windows-sys` 的 `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject` + `TerminateJobObject` + `Drop` 自动 `CloseHandle`）。
   - 替换 `subagent.rs:649`、`orchestration/runtime.rs:4970`、`kb_onlyoffice.rs:110`、`external_chat/driver.rs:640`、`sdk/managed.rs:990`、`execution_worker.rs:3002`（移除手写 `extern "system"`）、`execution_verifier_windows.rs:158`（移除手写 `extern "system"`）。
2. **`src-tauri/src/util.rs` & `db.rs` 高频原语统一**：
   - `util::strip_windows_verbatim(path: &Path) -> PathBuf`：统一正确处理 `\\?\UNC\server\share` → `\\server\share` 与 `\\?\D:\...` → `D:\...`，替换 `chat_recovery.rs:26`、`chat_work_timing.rs:45`、`knowledge_files.rs:271`、`server_local.rs:16`、`dispatch/external_config.rs:448` 等 12 处散落实现，彻底修复 UNC 路径截断 Bug。
   - `util::is_reparse_or_symlink(meta: &Metadata) -> bool`：收敛 26 处手写 `file_attributes() & 0x400 != 0`。
   - `util::sha256_hex(bytes: &[u8]) -> String` 与 `util::sha256_prefixed(bytes: &[u8]) -> String`：收敛散落的 SHA-256 辅助函数。
   - `util::icons::{PROJECT_ICON_IDS, ICON_COLOR_IDS, resolve_icon, resolve_icon_color}`：供 `projects.rs` 与 `knowledge.rs` 共用。
   - `db::with_read_conn` / `db::with_write_conn` / `db::with_immediate_tx`：替代 7 处私有 `with_conn`。
3. **前端共享工具收敛**：
   - `src/api/core.ts`：统一导出 `isNativeApp()` 与 `invoke<T>()`，收口 5 处绕过门面直调 `@tauri-apps/api/core` 的文件及 4 处重复 `window.__TAURI_INTERNALS__` 检测。
   - `src/utils/displayPath.ts`：扩展 `normalizeComparablePath(path)`（正确处理 `//?/UNC/`），替换 `Workspace.tsx`、`editor/index.tsx`、`requirementSources.ts`、`office-seed.ts` 等 15 处手写正则。
   - `src/hooks/useNowTicker.ts`：全局共享单一定时器按订阅者数量自动启停（0 订阅者时自动 `clearInterval`，窗口 `visibilityState === 'hidden'` 时暂停高频重绘），替换聊天与等待区分散的 6 个独立 `setInterval`。
   - 修复 `src/modules/projects/requirementForm.tsx:38-41` `stripFrontMatter` 的 `indexOf("---", 3)` 截断隐患，对齐按行首 `^---\r?$` 匹配闭合分隔符。

---

### 2.4 WP-4：死代码与生产环境测试后门清理

1. **移除生产二进制测试后门与隔离 Smoke 套件**：
   - 删除 `src-tauri/src/db_ipc_goal_temp.rs`（含硬编码 `D:\devlop\NestCraft_portable\data`）及 `src-tauri/src/bin/ipc_goal_temp.rs`，从 `main.rs:5-7` 与 `lib.rs:16-18` 移除入口。
   - 为 `cr151_native_validation` 补齐 `#[cfg(debug_assertions)]` 编译期门控（与 `cr151_model_relay` 一致）；将 `commands::smoke` 30 个测试命令收敛在 `#[cfg(any(debug_assertions, feature = "smoke-test"))]`（或运行时非 `TAURI_SMOKE=1` 快速拒绝且前端零预检调用）。
2. **移除已废弃的 Native Office 残留死代码（待用户确认后执行）**：
   - 删除前端 `src/modules/knowledge/native/` 整个目录（3,584 行）及空壳转发器 `src/modules/knowledge/OfficeDocument.tsx`，`Reader.tsx` 直接引用 `OnlyOfficeDocument.tsx`；核查 `jszip` / `saxes` 若无其他模块引用则一并从依赖移除。
   - 删除后端 `src-tauri/src/commands/kb_native_office.rs`、`src-tauri/src/commands/knowledge/native_office/xlsx/` 子 crate、`Cargo.toml` 中 `knowledge_xlsx` 路径依赖及 `lib.rs` 中注册的 12 个无用 `kb_native_office_*` 命令。
3. **移除设置迁移后的孤立死组件**：
   - 删除全仓零引用的 `src/modules/knowledge/KnowledgePlugins.tsx`。

---

### 2.5 WP-5（可选进阶工作包）：CLI 协议/网关基座提取与双套逆向收敛

> 注：鉴于当前工作区 `orchestration/*` 与 `chat*` 存在较多未提交的活跃功能改动（CR-151 / CR-155），建议在 WP-1～WP-4 稳定验收后作为第二批次独立实施：
1. 抽离纯数据结构 `cli_protocol::FrameDecoder`，移除 `chat_execution_projection.rs:33` 构造假 `tauri::ipc::Channel` 的耦合写法。
2. 抽取本机 Loopback HTTP/SSE 转发基座供 `model_routing_gateway` 与 `tool_policy_gateway` 复用。
3. 将旧 `sync/reverse_*` 收敛为只读历史记录适配器，新逆向任务与快照/覆盖率计算统一走 `orchestration/reverse_*`。

---

## 3. 数据设计（DB）与界面/滚动条约束核查

### 3.1 数据设计结论（遵循 §6.3）
- **无需破坏性迁移，完全向后兼容**：
  1. `PRAGMA user_version` 用于记录已应用的 Schema 迁移代数；
  2. `requirement_index` 表新增覆盖索引 `idx_requirement_index_proj_type_status(projectId, type, status)`，以及可选的增量元数据列 `mtimeNs INTEGER`、`fileSize INTEGER`（`requirement_index` 本身按 [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md) 为 Markdown 正文的纯派生投影表，旧行两列为 `NULL` 时自动触发一次文件核验回填，不影响任何用户数据或历史备份回退）。
- 回退策略：新增索引与可空派生列对旧版二进制完全透明兼容，无需停机或导出导入数据。

### 3.2 界面基准与 `UI-SCROLL-001` 义务清单（遵循 §6.3.1 & §6.3.3）
- 已读取 [UI-CR049-v1 滚动条按需显示规范](../UI/文档/UI-CR049-滚动条按需显示.md) 与 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。
- **视觉基准保持**：本次不修改任何页面的视觉结构、配色、排版令牌或交互契约，各页面继续沿用其现行有效 UI 设计版本（如启动首屏 `UI-CR140-001-v2`、项目管理 `UI-CR158-v1`、需求工作区 `UI-CR066 / UI-CR073 / CR-153`、知识库与服务器 `UI-CR159-v1`）。
- **`UI-SCROLL-001` 影响核查**：
  - `src/components/scrollbar.ts` 全局滚动显隐机制保留不改；
  - **特别约束**：在 `WP-2` 优化需求「全文预览」（`RequirementsReading.tsx`）的分块/视口按需挂载时，**外层滚动容器 `readerRef` 的 DOM 节点、样式类名、`overflow` 属性及宽度必须保持恒定**，禁止改变滚动容器结构、禁用原生滚动或造成滚动条宽度跳动；实施后须对 `SC-049-02`（需求正文／全文预览／导图目录）验证初始隐藏、实际滚动显示、停止 700ms 隐藏及嵌套隔离不退化。

---

## 4. 验证与基准测量计划（遵循 §8.1 & §8.2）

正式编码实施后，必须执行并如实记录以下前后对照测量与回归证据（未测项严禁写通过）：

1. **启动分段计时对照**：采集优化前后新库冷启动与同库热启动的 `data_root_ms`、`storage_ready_ms`、`database_ready_ms`、`host_ready_ms`、`setup_ready_ms` 及前端首帧挂载耗时、首屏期间 IPC 调用总次数。
2. **需求工作区加载基准测试**：以本仓库（324 篇 `docs/Plan` + 59 篇 `docs/DB`）为只读样本，测量首次加载需求树、二次增量重入、加载设计模型列表、切换全文预览首帧可交互时间及导图缩放帧耗时。
3. **静态检查与构建**：`cargo check --all-targets`、`tsc --noEmit`、`vite build`（核对首屏主入口 chunk 与二级 lazy chunk 体积变化）。
4. **单元与回归测试**：
   - Rust：SQLite 单事务迁移幂等与热启动版本跳过测试、只读连接池并发读写不锁死测试、`list_projects` 单 SQL 聚合（含 `'已完成'` / `'completed'` 双口径）测试、`DirectoryPin` 增量需求扫描与符号链接拦截测试、`strip_windows_verbatim`（含 `\\?\UNC\`）测试、`ProcessTreeJob` 子进程树回收测试、`git_status --porcelain=v2` 解析回归测试。
   - 前端：现有需求阅读（含 CR-153 60/60）、导图布局、项目管理与设置/编码区回归脚本。
