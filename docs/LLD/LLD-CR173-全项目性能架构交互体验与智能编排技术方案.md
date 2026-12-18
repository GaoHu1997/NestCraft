# LLD-CR173：全项目性能架构、人机交互协同与 RepoMap 智能编排技术方案

- **关联需求**：[CR-173](../PRD/CR-173-全项目性能架构交互体验与智能编排全景升级.md)（覆盖 `AC-CR173-01～06`）
- **关联 UI 设计**：[UI-CR173-v1](../UI/文档/UI-CR173-全局命令面板与会话检查点交互设计.md)（唯一入口：[仿真原型UI.html?design=global-ux-cr173](../UI/仿真原型UI.html?design=global-ux-cr173)）
- **关联数据设计**：[DB-CR173](../DB/DB-CR173-用量物化索引与会话检查点数据设计.md)（`SCHEMA_VERSION = 3`）
- **验证报告**：[REPORT-CR173](../Test/REPORT-CR173-全项目性能架构与交互升级验证.md)

---

## 1. 架构设计与模块改动清单

### 1.1 后端并发、连接池、物化用量与连续向量矩阵（`src-tauri/src/`）

1. **进程级共享 HTTP 连接池（`src-tauri/src/http_pool.rs`）**
   - 使用 `OnceLock<Mutex<HashMap<u64, ureq::Agent>>>` 按超时毫秒档位缓存最多 16 个 `ureq::Agent`（强制 `.redirects(0)` 防止凭据重定向泄漏）。`ureq::Agent::clone()` 共享底层 `Arc` Keep-Alive TCP/TLS 连接池，接入 `providers.rs`、`model_probe.rs`、`memory.rs` 等高频探测与模型发现链路。
2. **只读连接池扩展（`db::with_read_conn`）**
   - 将 `chat::chat_sessions_page`、`schedule::{schedule_event_list, schedule_todo_list}`、`memory_tools::{memory_list_items, memory_get_item, memory_get_profile, memory_stats, memory_tier_overview}` 以及新增的 `global_search`、`chat_messages_page`、`chat_message_full_content`、`chat_checkpoint_list`、`chat_workspace_changes`、`chat_workspace_file_diff` 全部接入 WAL 只读连接池（全仓 `with_read_conn` 调用点扩展至 30 处）。
3. **免 JSON 解析的 Token 用量高水位物化缓存（`src-tauri/src/commands/usage_stats.rs`）**
   - 新增 `usage_message_parsed` 与 `usage_agg_state(lastMsgRowId, totalMsgRows)`（`SCHEMA_VERSION = 3`）。
   - `usage_stats` 查询前先在只读连接检查 `(MAX(rowid), COUNT(*))` 是否变化；仅当存在新增消息、消息删除或平台 `user` 消息原地追加 `closedSteps`（`metaLen <> length(metaJson)`）时短暂使用写连接增量同步新行，随后在只读池对窄整数列按 `idx_usage_msg_parsed_created` 索引聚合，保留原始毫秒时间戳精度，100% 兼容任意半小时/整小时时区与独立内存单测库。
4. **知识库语义向量连续扁平 `i8` 矩阵加速（`src-tauri/src/commands/kb_semantic.rs`）**
   - 新增 `VECTOR_MATRIX_CACHE`：对落盘 SQLite 库按 `(db_path, row_count, max_updated_at)` 指纹缓存 `CachedLibraryMatrix`，所有有效切片向量连续扁平存储在单一 `flat_vectors: Vec<i8>` 中，配合 4 路循环展开的 `dot_i8` 辅助编译器自动 SIMD 矢量化，并在 `upsert_embeddings` / `delete_embeddings` 提交后立即主动失效。对于单测中的 `:memory:` 库自动绕过缓存，保证裸 SQL 篡改异常测试零干扰。

### 1.2 全局统一混合秒搜与零污染 Git 检查点（`global_search.rs` & `chat_checkpoints.rs`）

1. **`global_search(query, active_project_id, limit)`（`src-tauri/src/commands/global_search.rs`）**
   - 单次 `spawn_blocking` + `with_read_conn` 并行打分聚合 6 类实体：`project`、`requirement`（`entityId` 前缀/精确匹配高优加权，活跃项目额外 +18 分）、`knowledge`（联合 `knowledge_note_index` 与 `kb_fts` 全文短语检索，严格过滤 `.ai-md/` 等隐藏路径）、`file`（基于 `ignore::WalkBuilder` 遵守 `.gitignore` 扫描当前活跃代码项目最多 3,500 个文件名，耗时 `<25ms`）、`server`、`session`。
2. **AI 会话游标分页与零污染 Git Turn Checkpoints（`src-tauri/src/commands/chat_checkpoints.rs`）**
   - `chat_messages_page`：按 `(createdAt, rowid)` 复合键集反向游标分页，可选对历史超大 `tool_result` 按 UTF-8 字符边界安全截断预览，配合 `chat_message_full_content` 单条按需拉取全文。
   - `chat_checkpoint_create`：复制 `.git/index` 到系统临时目录 `nestcraft-ckpt-<uuid>.idx`，通过环境变量 `GIT_INDEX_FILE` 执行 `git -c core.autocrlf=false add -A` 与 `git write-tree` 生成包含未跟踪文件的顶层 Git Tree 对象 `tree_oid`，立即删除临时索引文件——**对用户真实 `.git/index`、暂存区与工作区文件换行符零污染**。
   - `chat_checkpoint_restore`：回退代码前先自动创建一份 `"回退前自动保护备份"` 检查点，清理快照外新增未跟踪非忽略文件后执行 `git -c core.autocrlf=false read-tree --reset -u <tree_oid>` 精确还原文件内容，并可在同一事务内截断目标回合及后续消息。
   - `chat_workspace_changes` / `chat_workspace_file_diff` / `chat_worktree_apply_to_source`：自动识别本地目录或独立 Worktree（对比 `baseCommit`），生成二进制兼容补丁后先在主目录执行 `git apply --3way --check` 预检冲突，零冲突才执行 `git apply --3way` 合并回主工作区。

### 1.3 前端性能生命周期与跨模块交互（`src/`）

1. **多窗口 `Active / Warm / Cold` 分级生命周期（`src/store/app.tsx`、`src/App.tsx`）**
   - 记录每个 `WorkspaceWindow` 的 `lastActiveAt`；`closeWindow` 最多保留最近 3 个已关闭的后台 Warm 实例以便秒切恢复，超出按 LRU 自动卸载释放 CodeMirror / Three.js / Xterm DOM；同时提供 `discardWindow`（「释放内存并关闭」）立即卸载。
2. **编码区语法动态微包化、Git 虚拟滚动与跨模块一键投喂 AI**
   - `src/modules/editor/syntax.ts`：剥离全部顶层静态语言库 import，维护 `loadedModes` 与 `inflightModes`（去 `async` 包装确保并发请求共享同一 Promise 引用），`editor/index.tsx` 通过 `Compartment` 热重配语法高亮；新增 `Mod-l`（`Ctrl+L`）与顶栏「发送到 AI」按钮派发 `app:inject-ai-context`。
   - `src/modules/git/index.tsx`：对 `commits.length > 60` 的提交历史（含 SVG 分支图）及 `lines.length > 300` 的超长 `DiffView` 实现视口窗口虚拟化。
   - `src/modules/projects/RequirementsReading.tsx` 与 `src/modules/servers/TerminalPane.tsx`：分别支持将当前需求节点引用、终端选中报错日志一键投喂至对应项目/服务器 AI 会话并自动展开侧栏聚焦。
   - `src/theme/base.css`：将裸 `::-webkit-scrollbar*` 修正为 `*::-webkit-scrollbar*`，修复在 `html { color-scheme: light/dark }` 下嵌套子滚动容器静止时暴露原生滚动条的问题，确保 `UI-SCROLL-001` 全局一致生效。

### 1.4 轻量确定性 `RepoMap` 与浏览器自动化提速（`repomap.rs` & `browser/`）

1. **跨文件符号图与阻尼 PageRank（`src-tauri/src/commands/orchestration/repomap.rs`）**
   - 纯 Rust + `regex` 提取 Rust / TS / JS / Python / Java / Kotlin / C# / Go / SQL 导出定义、导入路径与标识符引用，特别建立**前端 `invoke("cmd")` → 后端 `#[tauri::command] fn cmd` 跨端高权重 IPC 桥接边**。
   - 经 20 轮幂迭代 PageRank（阻尼系数 `0.85`）与有界贪心凝聚聚类（单簇上限 12 文件）：
     - 在 `reverse_scan_batches.rs` 中辅助同批/同域路径按业务内聚相邻排列（严格保持 `pathDenominator` 100% 完整不丢任何路径）；**针对 >800 文件大仓（如本仓 839 个生产源码文件）专项加固**：`build_frozen_repomap` 将文件上限提升至 `1600`，优先过滤支持符号分析的源码扩展名并按 `(domain_priority, source_file_weight, path)` 预排序后再截取，根除按字母序遍历导致 `src-tauri/` 尾部模块被非代码文件挤掉的问题；
     - 在 `reverse_windows.rs` 增强 `strip_markdown_json_fence`，使其在兼容顶层纯 JSON 与标准 ```` ```json ```` 代码围栏外，还能穿透模型在单个代码块或唯一顶层 `{ ... }` JSON 对象前后附带的解释文本（同时对多并列对象与残缺 JSON 保持失败关闭）；
     - 在 `reverse_facts.rs` 对同槽 `surfaces` 按 `(domainId, 原序)` 稳定聚类后再切分 16-surface 取证组，避免跨扫描批次的同一业务域入口被拆散到不同模型请求中；
     - 在 `reverse_reconcile_store.rs`（仅限 `reverse@6` `automatic_reconcile`）新增 `resolve_claimed_sibling_false_renames`：当已精确匹配父项下的**全部存量本地子需求均已 1:1 `matched`**（确定无任何存量子项消失或被改名）时，将同一父项下标题唯一但因共享领域术语被标为 `possible_rename / ambiguous` 的新增兄弟 Story/Feature 安全归位为 `unmatched_candidate` 自动创建，彻底解决多轮增量逆向中同特性新增 Story 被领域共词误拦的问题（同时保持 `reverse@5` 人工审核 `compare_requirements` 建议契约 100% 不变）；
     - 在 `runtime.rs` 普通正向执行节点（非逆向、非 `review`、无 `review_manifest`）按 run 幂等生成 `.nestcraft/orchestration-runs/<runId>/repo-map.md`（≤12 KiB）。
2. **侧栏浏览器增强（`src-tauri/src/browser/{compact.rs, batch.rs}`）**
   - `compact.rs` 折叠多行空白并为非密码输入控件附加当前 `value` 摘要（截断 64 字符，严格过滤 `protected` / `inputType=password`）；`batch.rs` 保持 `MAX_STEPS = 6` 安全契约同时扩充 `Backspace / Space / PageDown / PageUp / Home / End` 导航按键。
