# LLD-CR190：需求与任务加载提速实现方案

- 关联需求：[CR-190](../PRD/CR-190-需求与任务加载提速及加载态美化.md)、[STORY-010 AC-49／50](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-190需求与任务加载提速及加载态美化2026-12-24)、[STORY-039 AC-15／16](../Plan/Story/STORY-039-项目任务工作区与追溯.md#cr-190任务页加载提速与加载态美化2026-12-24)
- UI：[UI-CR190-v1](UI-CR190-需求与任务加载态设计.md)／原型 `docs/UI/cr190-loading/index.html`
- 工作层级：正式编码（用户 2026-12-24 授权「授权编码实现（推荐）」）。

## 1. 当前实现与根因

见 CR-190「背景与问题」：`collect_requirement_sources` 无缓存且逐文件 `RootedPath` 钉扎（实测单趟 1.4–2.7 s，冷跑 17.3 s，普通读盘 57 ms）；`compile_feature_manifest` 在任务包预览与 3.5 s 状态轮询中被反复全量执行；多条只读命令为同步 `#[tauri::command]` 并共用全局 `CONN` 互斥锁；任务页首屏把任务列表与需求树扫描绑在同一个 `Promise.allSettled`；编排面板挂载时重复调用两次能力查询；加载态只是纯文本 / 静止图标。

## 2. 选定方案

### 2.1 目录级钉扎快速读取（`requirement_scan.rs`）

- 新增 `PinnedDir`：对目录调用一次 `guard::RootedPath::new(root, relative_dir, false)` 建立祖先句柄钉扎（保留 `PATH_LINK`／`PATH_ESCAPE`／`ROOT_CHANGED` 校验与目录身份 verify）。
- 该目录下的文件用 `guard::read_file(path)` 打开（`OPEN_REPARSE_POINT` + 拒绝重解析点 + 必须是普通文件），校验 1 MiB 上限后读取；读取前后以 `PinnedDir::verify()` 校验目录身份未变化（每次按目录一次，而非每文件多次重开全部祖先）。
- `read_source` 保留为单文件公共入口（仍走 `RootedPath` 全量钉扎，用于 `read_requirement_source`），扫描路径改用 `PinnedDir`。
- 文件集合仍由既有的 `enumerate` / `collect_files` 校验（目录非链接、拒绝重解析点、深度与数量上限）。

### 2.2 需求源清单指纹缓存（`requirement_sources.rs`）

- 新增 `Fingerprint = Vec<(path, mtime_nanos, size)>`（按相对路径排序）与 `ManifestCache`，键为规范化根路径。
- `collect_requirement_sources` 流程：`plan_scope` → 枚举文档并采集指纹（仅 `symlink_metadata`）→ 命中缓存且指纹相同则 `pinned.verify()` 后返回缓存克隆；否则读取、解析、计算 `manifest_hash` 并写缓存。
- 仅当 `complete == true` 的完整结果写入缓存；读取失败/不完整不缓存。
- 根目录缺失分支保持原行为，不写缓存。
- 语义校验（编号冲突、父项合法性、成环、响应预算）仍对完整结果执行；命中缓存的内容与上次完整结果等价。

### 2.3 `compile_feature_manifest` 结果缓存（`requirement_sources.rs`）

- 新增 `FEATURE_CACHE: HashMap<(root, feature_id), FeatureCacheEntry>`，条目保存 `manifest`、清单指纹与冻结文件指纹（`frozen_sources` 全路径的 `(mtime, size)`，含 Feature／Story／祖先、设计引用文档、`AGENTS.md`）。
- 命中条件：当前清单指纹一致 且 所有冻结文件 `symlink_metadata` 的 `(mtime, size)` 一致 → 直接返回克隆。
- 否则按原逻辑完整编译并更新缓存。这样任务状态轮询、工作包预览在源未变时只付出一次目录指纹遍历（约 30 ms 级），源变更时仍完整重编。
- 结果正确性依赖「文件内容变化 ⇒ mtime 或 size 变化」，与既有 CR-163 缓存同一假设。

### 2.4 只读命令异步化（`execution.rs`、`execution_worker.rs`、`orchestration/mod.rs`）

- `execution_task_package_preview`、`execution_forward_task_list`、`execution_event_list`、`execution_plan_task_status`、`execution_approval_pending`、`execution_worker_status`、`orchestration_capabilities`、`orchestration_flow_list`、`orchestration_flow_get` 改为 `pub async fn ...`，通过 `tauri::async_runtime::spawn_blocking` 执行原同步主体；同步内核函数保留原名与签名供内核与测试调用（命令体调用内部 helper）。
- 至少使 IPC 不再阻塞 WebView 主线程；DB 互斥保持既有语义（不变更事务与权限边界），但耗时已因 2.2/2.3 显著下降。
- 其它调用方（测试、内部函数）如依赖原同步命令，随实现同步调整调用名或走 helper。

### 2.5 前端等待解耦与去重

- `Workspace.tsx` 的 `TaskViews`：把 `Promise.allSettled([任务列表, 逆向记录, loadRequirementTree])` 拆成三个独立 `then`：任务列表先写入 `tasks`；逆向记录独立写入 `runs`；需求标题独立写入 `names`；各自失败分别汇总到 `historyError`，互不阻塞上屏。
- `OrchestrationPanel.tsx`：项目切换 effect 不再调用 `loadCapabilities()`（由 `active` effect 在激活时统一触发一次）；保留手动「重新读取执行能力」。
- 其余请求守卫、草稿/保存逻辑不改。

### 2.6 加载态实现

- 按 [UI-CR190-v1](UI-CR190-需求与任务加载态设计.md)：`src/theme/base.css` 增加 `.ui-skel` / `.ui-spinner` / `.ui-loading-caption` 与骨架面板类；`src/components/ui.tsx` 新增 `useDelayedFlag(flag, delay)`、`SkeletonBlock`、`PanelSkeleton`（供 Suspense fallback）。
- `RequirementsReading.tsx`：`loading` 时树区渲染 REQ-LOAD-01，阅读区无当前文档或当前文档 `state === "loading"` 时渲染 REQ-LOAD-02；使用延迟标志防闪烁；保留 `role="status"` 文本。
- `OrchestrationPanel.tsx`：列表空且 `loading` 时渲染 TASK-LOAD-01；`loading || detailLoading` 时渲染 TASK-LOAD-02 取代原 `.orch-empty` 静止图标；错误与空态保持原样。
- `Workspace.tsx`：两处 `<Suspense fallback={<Empty title="加载编排画布…" />}>` 改为 `<PanelSkeleton title="加载编排画布…" />`。
- 不改任何滚动容器属性；UI-SCROLL-001 本次不适用。

## 3. 数据、权限与兼容性

- 数据库：不适用；无表、索引、迁移变更。缓存为进程内只读派生数据，不持久化。
- 权限与安全边界：`plan_scope`、`PinnedDir::verify`、`guard::read_file` 的重解析拒绝、根一致性、文件/条目/深度/响应预算上限全部保留。
- 兼容性：IPC 命令名与返回结构不变；命令由同步改异步对前端 `invoke` 透明。

## 4. 实现步骤

1. `requirement_scan.rs`：`Fingerprint` 可见性、`PinnedDir`、快速读取；`read_entries` / `collect_requirement_sources` 接入。
2. `requirement_sources.rs`：清单缓存 + `compile_feature_manifest` 缓存。
3. `execution.rs` / `execution_worker.rs` / `orchestration/mod.rs`：只读命令异步化（保留同步内核 helper）。
4. 前端：解耦等待、去重能力查询；新增骨架组件与样式；接入需求页/任务页/Suspense。
5. 验证：Rust 定向单测（新增缓存命中/失效/变更/安全回归）、本机基准对比、`cargo check --lib`、`npm run build`、隔离软件截图与视觉对照、报告 `docs/Test/REPORT-CR190-验证记录.md`。

## 5. 未决项与假设

- 缓存失效假设：文件内容变化必然更新 `(mtime, size)`；与既有 CR-163 索引缓存一致。
- 实际 Tauri 桌面端启动计时与用户验收不在本机自动验证范围；构建后需用户在便携版重建后确认。
- Tauri 同步命令是否阻塞主线程以框架默认行为为准；本次统一异步化消除该风险。
