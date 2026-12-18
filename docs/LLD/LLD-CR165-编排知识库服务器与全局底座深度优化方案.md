# LLD-CR165：编排、知识库、服务器与全局底座深度优化技术方案

- **关联需求**：[CR-165 编排（正逆向）、知识库（图谱与文件打开）、服务器与全局底座深度优化](../PRD/CR-165-编排知识库服务器与全局底座深度优化.md)
- **关联特性与故事**：
  - 编排域：`EPIC-010 / FEAT-031`（[STORY-170](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md)）& `EPIC-002 / FEAT-005`（[STORY-142](../Plan/Story/STORY-142-纯源码语义需求候选生成.md)、[STORY-143](../Plan/Story/STORY-143-逆向候选逐项审核与安全接纳.md)）
  - 知识库域：`EPIC-003 / FEAT-045`（[STORY-179](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md)）& `FEAT-009`（[STORY-181](../Plan/Story/STORY-181-Office打开等待态合并与计时.md)、[STORY-182](../Plan/Story/STORY-182-知识库内置Office打开与编辑.md)、[STORY-014](../Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md)）
  - 服务器域：`EPIC-004 / FEAT-016`（[STORY-035](../Plan/Story/STORY-035-服务器工作台正式实现.md)）& `FEAT-017`（[STORY-007](../Plan/Story/STORY-007-运维审批与设置闭环.md)）
  - 全局底座：`EPIC-001 / FEAT-001`（[STORY-099](../Plan/Story/STORY-099-首启数据迁移不阻塞启动.md)）、`FEAT-013`（[STORY-078](../Plan/Story/STORY-078-能力管理评审调整.md)）、`FEAT-007`、`FEAT-011`
- **当前状态**：**已实现，技术验证与回归通过，待用户验收**
- **验证报告**：[REPORT-CR165](../Test/REPORT-CR165-编排知识库服务器与全局底座深度优化验证.md)

---

## 1. 编排（逆向能力增强 + 正向交接/能力/即时调度）方案

### 1.1 逆向编排能力增强
1. **跨运行续扫恢复与业务价值优先级排序**（`src-tauri/src/commands/orchestration/reverse_scan_priority.rs`、`reverse_scan_batches.rs`、`scope.rs`）：
   - 将 `reverse_scan_priority.rs` 的模板版本门控从 `!= 5` 扩展为支持 `templateVersion >= 5`（`5..=99`），修复 `reverse@6` 续扫未读优先排序失效问题；
   - 在 `scope.rs` 排除 `managed-runner-release` 等非业务产物目录，并在触及 `MAX_FILES` 上限前先按核心业务源码目录权重排序再裁剪，杜绝字母序靠前的 `scripts/` 挤出 `src/` / `src-tauri/src/`；
   - 在 `reverse_scan_batches.rs` 中以业务入口与实现权重（`lib.rs`/`main.rs`/`mod.rs`/`db.rs`/`App.tsx`/`router*`/`commands/**`/`modules/**` 优先，脚本与静态配置靠后）替代纯 ASCII 字母序切窗，确保 `92 KiB` 冻结事实窗口优先覆盖核心业务代码。
2. **多语言静态锚点扩展与取证上下文视野扩充**（`files.rs`、`reverse_facts.rs`）：
   - 升级 `files.rs` 静态导航锚点提取器，新增识别 `tauri::generate_handler!` 注册项、SQL `CREATE TABLE`、前端 `<Route` / `createBrowserRouter` 及 Python/Java/Go/Rust Web 路由注解，单文件锚点上限由 `8` 提升至 `24`；
   - 在 `reverse_facts.rs` 的 `source_excerpts` 中，保持证据原始绑定行号契约不变，将展示给取证模型的源码片段自动向前后安全扩展（前扩 12 行、后扩 36 行并合并同文件相邻重叠区间），使模型完整观察函数体、权限门禁、状态流转与异常分支。
3. **模型结构化输出容错、启动竞态消除与受控并发取证**（`reverse_windows.rs`、`reverse_facts.rs`、`runtime.rs`）：
   - 解析扫描与取证 JSON 前自动剥离首尾空白与外层 ```` ```json ... ``` ```` 代码围栏；当 `fact.surfaceIds` 已指向合法组内 `surfaceId` 而 `dispositions.factIndexes` 漏填反向索引时自动补齐对称映射（仍严格校验白名单与证据绑定，绝不放行越界虚构 ID）；
   - 修复 `runtime.rs` 中 `frozen_fact_node_started` 以 DB 权威状态放行 `"running"`，消除内存旧 `"ready"` 快照引发的误取消；`call_frozen_fact_groups` 按运行并发槽位支持受控并发取证。
4. **跨槽语义归一化合成与容错对账落树**（`reverse_synthesis.rs`、`reverse_reconcile.rs`、`reverse_reconcile_store.rs`）：
   - `reverse_synthesis.rs` 对角色同义词（如“当前用户/普通用户/项目用户”→“用户”）与业务目标做去标点空白及高词汇重叠度同域归并，显著抑制跨 `interaction`/`service`/`integration` 三槽产生的重复碎片 Epic/Feature；
   - `reverse_reconcile.rs` 将新建需求正文投影升级为可读的 Markdown 键值条目（同时保持 `local_content` 往返幂等兼容旧 JSON 投影），并对存量本地文档采用单坏档/重号局部跳过记入 `blockReasons`，不再因单篇无关历史文档瑕疵一票否决整仓对账。

### 1.2 正向编排上下文交接、Header 透传、MCP 复用与即时调度
1. **需求与设计快照自动注入 + 上游产物预览指引**（`actions.rs`、`mod.rs`、`run.rs`、`runtime.rs`）：
   - 启动正向流程时若 `start.config["requirementSource"]["sources"]` 存在，自动提取关联 Epic/Feature/Story/PRD/LLD/UI/DB 路径、标题与摘要写入 `.nestcraft/orchestration-runs/<runId>/requirements-context.json` 并注入执行/评审节点输入源；
   - 为正向节点补齐 `.nestcraft/orchestration-runs/<runId>/memory/index.json` 路径指引，并在 `referenced_input_in` 引用条目中附加 `bytes`、`lines` 与 `preview` 首段摘要。
2. **供应商自定义 `headers_json` 全链路安全透传与普通正向节点 MCP 挂载**（`tool_policy_gateway.rs`、`dispatch.rs`、`dispatch/external_config.rs`、`executor_capabilities.rs`、`runtime.rs`）：
   - 统一清洗 `Provider.headers_json`（拦截 `Host`/`Content-Length`/`Transfer-Encoding` 及含 `\r\n` 头），在 `ToolPolicyGateway`、Codex `http_headers` 与外部执行器配置中全链路透传（托管认证头优先）；
   - 对非受限评审且非逆向（`!review_only && !reverse_source`）的普通正向执行节点挂载项目已启用且授权的用户 MCP 服务器，严格保持逆向与受限材料评审节点的零外部工具隔离边界。
3. **`Notify` 事件即时调度、锁外重 IO、`run::list` 单次聚合与前端事件化**（`scheduler.rs`、`runtime.rs`、`mod.rs`、`run.rs`、`src/modules/orchestration/RunView.tsx`）：
   - 新增 `scheduler::notify()` 与并发槽 `Notify`，在启动、节点落终态、审批决定与槽位释放时即时唤醒调度，串并行节点衔接延迟由 `500~1000ms` 降至 `<5ms`；
   - `orchestration_source_scope` 与 `orchestration_plan_prepare` 改为 `async spawn_blocking`，将全仓遍历与 SHA-256 移出 `with_conn` 全局 DB 锁；
   - `run::list` 改为轻量聚合 SQL 直接组装 `RunSummary`，消除最多 100 次全量 `run::get` 反序列化；
   - `RunView.tsx` 订阅 `"orchestration-changed"` 事件实时刷新，兜底轮询放宽至 `4000ms` 并在运行进入终态且无错误时自动停止 `runGet` 轮询。

---

## 2. 知识库（知识图谱秒开 + 多格式文件打开提速）方案

### 2.1 知识卡片图谱瞬时呈现与后端增量提速
1. **前端按库 SWR 缓存 + 空闲预取 + 隐藏保活 + Canvas $O(N)$ 渲染**（`src/api/knowledge-cards.ts`、`src/modules/knowledge/CardGraph.tsx`、`Reader.tsx`）：
   - `knowledge-cards.ts` 新增按 `libraryId` 隔离的 SWR 内存缓存与在途请求合并（`prefetchCardGraph` / `invalidateCardGraphCache`），遇 `KB_ACCESS_DENIED` 立即清空对应库缓存；
   - `Reader.tsx` 进入知识库空闲 `550ms` 后自动后台预取图谱数据并预热 `CardGraph` / `MarkdownInlineEditor` chunk；
   - `CardGraph.tsx` 命中缓存首帧同步渲染微星画布（零空白加载等待），隐藏保活不销毁已渲染状态；同 `revision` 已完成零剩余自动整理时切回不重跑 `kbCardRecheck` / `kbCardsAutoRun`，且 `autoRun` 无新增变更时跳过末尾冗余 `load()`；Canvas `draw()` 预建 `cardById: Map` 并在帧首单次读取 CSS 颜色令牌，消除每帧 $O(N^2)$ 查找与数百次 `getComputedStyle`。
2. **后端图谱命令异步化、`.cards` 指纹跳过、`hydrate` 单卡索引与 `recheck` 去重**（`src-tauri/src/commands/kb_cards.rs`）：
   - `kb_cards_graph`、`kb_card_review_queue`、`kb_cards_quality`、`kb_cards_faces`、`kb_cards_search` 升级为 `pub async fn` + `spawn_blocking`（保留 `knowledge_connection()` 250ms `busy_timeout` 与有界重试契约）；
   - `sync_files` 单次批量预取 `kb_card_file_projection`，对稳定期（`mtime` 距今 `>2s`）且 `(path, len, mtime)` 未变的 `*.card.md` 命中进程内哈希缓存，免去每次查图全盘重读卡片与逐卡 SQL；
   - `hydrate` 在 `cards.len() == 1` 时补充 `AND cardId=?2` 命中索引，消除抽取写卡期间的三表全表扫描；
   - `auto_run_scoped` 批量预加载 `kb_card_auto_document`；`recheck_scoped` 去重首轮 `sync_files`、单次预取 `source_documents` 并按 `note_id` 缓存本轮原文件校验结果与切片，避免多卡同源时重复整文件算 SHA-256。

### 2.2 知识库首包拆解与多格式文件打开提速
1. **`Reader` 二级按需拆包**（`src/modules/knowledge/Reader.tsx`、`knowledgeHtmlUtils.ts`、`ZyDocEditor.tsx`、`previewOutline.ts`）：
   - 抽离轻量 `knowledgeHtmlUtils.ts`（`safeKnowledgeHtml` / `exportKnowledgeWord`），将 `ZyDocEditor`（`@wangeditor`）、`PagedDocumentPreview`（`pdfjs-dist`）、`MarkdownInlineEditor`（`prosemirror-*`）、`CardGraph`、`DiagramEditor`、`CsvEditor`、`ImageZoomViewer` 全部改为 `React.lazy` + 局部 `<Suspense fallback={null}>`，`Reader` 主 chunk 由 **1,824.52 kB 降至 259.06 kB（-85.8%）**。
2. **同版本缓存瞬开、小文件单次 IPC 直读与引用降噪**（`Reader.tsx`、`knowledgeWorkspace.ts`、`DocumentReferences.tsx`、`ImageZoomViewer.tsx`、`LocalFilePreview.tsx`、`kb_links.rs`）：
   - `session.fileRevisions` 记录已缓存文件对应的目录 `sourceRevision`，未变文件切换直接 0ms 内存命中瞬开（不弹等待层、零阻塞 IPC）；
   - 目录已知大小的常规小文本（`≤1MB`）与光栅图片（`≤25MB`）在 `loadFile` 直接单次调用 `kbReadFile`（省去前置重复 `kbFileInfo`），`resolveUnlisted` 复用已取回的 `metadata`；只读模式下的 Office 文档切走时后台异步释放旧会话、立即打开目标文件；
   - `Reader.tsx` 外链查询依赖由实时草稿 `body` 改为已保存 `info?.hash`；`DocumentReferences.tsx` 延迟 `300ms` 在后台单程调用 `kbReadFile` 补全引用章节，`kb_links_backlinks` / `kb_links_outgoing` 升级为 `async spawn_blocking` 并优先走只读连接池；
   - `LocalFilePreview.tsx` 分块步长由 `64KB` 升至 `256KB`；大图查看器改为按当前索引渐进预取相邻图片。
3. **PDF 与 OnlyOffice 打开提速**（`PagedDocumentPreview.tsx`、`kb_preview.rs`、`OnlyOfficeDocument.tsx`、`knowledge.rs`、`kb_onlyoffice.rs`、`kb_office_open_task.rs`）：
   - **PDF**：`PagedDocumentPreview.tsx` Range 块由 `64KB` 升至 `256KB`（减少 75% Range IPC），书签大纲改为 16 路并发分批解析；`kb_preview.rs` 按 `(entity_id, bytes, mtime_ns)` 缓存原件 SHA-256，二次打开大 PDF 免去最高 512MB 全文件同步哈希；
   - **OnlyOffice**：`kb_list` 检测到启用库且非 `TAURI_SMOKE` 时单次延迟 3s 后台调用 `onlyoffice::prewarm()` 隐藏冷启动；`install_scroll_adapter` 通过 3 个 `sdk-all.js` 的 `(len, mtime)` 指纹跳过每次启动几十 MB 双倍读盘；nginx `front` 优先绑定固定本地高端口 `28761/28762` 稳定 Origin 以激活 WebView2 HTTP 缓存与 V8 编译缓存；`kb_office_open_task.rs` 按 `(entity_id, size, mtime_ns)` 缓存原件 SHA-256；`OnlyOfficeDocument.tsx` 在插件已安装而服务未启动时自动调用 `open()` 拉起服务进入统一等待层。

---

## 3. 服务器管理与运维工作台优化方案

1. **单次握手直连与超时保护**（`src/modules/servers/Workbench.tsx`、`HostForm.tsx`、`src-tauri/src/ssh/mod.rs`、`commands/servers.rs`）：
   - 依托 `open_connection` 内置的认证前 `trust::required_global` 与 KEX 阶段 `check_server_key` 零信任门禁，前端连接与测试连接直接发起 `serverConnect` / `serverTestConnection`，仅在捕获 `SSH_HOST_UNTRUSTED` 或 `SSH_HOST_KEY_CHANGED` 时按需调用 `serverHostKeyProbe` 弹出信任确认框，已信任主机省去 1 次完整 TCP+SSH KEX 握手；
   - `ssh::connect` 增加 `12s` 总超时保护；连接成功后后台异步首采 `serverMetrics`，不阻塞工作台可交互状态。
2. **切页签终端无损保活、原生 `window_change` 与零 SQLite 按键队列**（`Workbench.tsx`、`TerminalPane.tsx`、`ssh/mod.rs`、`commands/servers.rs`）：
   - `Workbench.tsx` 从隐藏页签切回同一 `hostId` 时保留 `host` 实例不置 `null`，防止 `<TerminalPane>` 卸载销毁远端 PTY，同时静默 `reload()` 对账连接态；
   - `ssh/mod.rs` 通过 `mpsc::UnboundedSender<TermControl>` 向独占 `russh::Channel` 的读取协程发送 `Resize` / `Close` 指令，调用原生 `channel.window_change(cols, rows, 0, 0)` 与 `channel.eof()` + `channel.close()`，彻底根除 `stty` stdin 污染与远端僵尸 shell；
   - `server_term_input` / `server_term_resize` 直接校验内存 `TermSession` 与原子 `conn.ensure_active()`，消除每次按键的全表 SQLite 查询与 DDL；`TerminalPane.tsx` 使用单协程有序微批（≤16KB）队列消除快打与粘贴乱序。
3. **长驻 `SftpSession` 复用、流式截断防 OOM 与部署日志并发读取**（`ssh/mod.rs`、`ssh/deployment.rs`、`ssh/sftp_fixture.rs`）：
   - `SshConnection` 缓存共享 `Arc<SftpSession>`（通道失效自动重建一次，断开主动清理），目录展开由 `3 RTT` 降至 `1 RTT`；对符号链接条目通过 `sftp.metadata` 识别软链目录并规范化远端路径；
   - `sftp_read` 采用 `AsyncReadExt::take(320 * 1024 + 1)` 流式限流、前 8KB 二进制 NUL 检测及 UTF-8 截断边界保护；`exec_command` 输出限制 `2 MiB` 防内存撑爆；
   - `ssh/deployment.rs` 将 `run/logs` 父目录规范校验提至循环外单次执行，日志帧采用 8 路 `tokio::try_join!` 流水线读取。
4. **真实瞬时 `ΔCPU` 采样、磁盘容量展示与 SQLite 解绑**（`commands/servers.rs`、`server_approvals.rs`、`ssh/trust.rs`、`MonitorPane.tsx`、`DeploymentPane.tsx`）：
   - 修复原 `/proc/stat` 解析中 `strip_prefix("cpu")` 把 `cpu0` 核心号 `0` 误计入 `user` 列的偏移缺陷；新增按 `host_id` 的 `LAST_CPU_SAMPLES` 计数器差分计算真实瞬时总 CPU 与各核占用，并节流广播 `notify_servers_changed()` 联动列表机架卡；
   - `MonitorPane.tsx` 补齐 `diskUsedMb / diskTotalMb` 容量与进度条展示，并在窗口隐藏/最小化时暂停 5s 远端轮询；`DeploymentPane.tsx` 在任务 `completed` 后停止 2s 轮询；
   - `find_host` 改为单行主键点查；`trust::migrate`、`server_approvals::migrate` 与 `expire_pending` 采用连接级 `prepare_cached` 只读完备性快检跳过无变更写 DDL/UPDATE；`server_list/save/delete/host_key_trust/pending_approvals/exec_reject` 升级为 `async spawn_blocking` 且将 `secrets` 文件读写移出 DB 锁外。

---

## 4. 系统全局底座与前端高频交互优化方案

1. **SQLite WAL 只读连接池、索引增补与锁外 IO 异步化**（`src-tauri/src/db.rs`、`commands/weather.rs`、`usage_stats.rs`、`providers.rs`、`capabilities.rs`、`general.rs`、`projects.rs`、`fs.rs`、`fs_ops.rs`、`search_tools.rs`）：
   - `db.rs` 新增 `with_read_conn`（维护最多 4 个长驻 `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX` 预热连接，峰值无锁临时扩展，stdio 消费模式平滑回退共享连接）；为 `message` 表新增 `idx_message_role_created(role, createdAt)` 与 `idx_message_created(createdAt)`，递增 `SCHEMA_VERSION = 2`；
   - `weather_current/refresh` 剥离 DB 锁内最高 20s 的公网 HTTP 请求并改为 `async spawn_blocking`；`skill_list` 短锁批量查询后在锁外读取 `SKILL.md`；`load_providers_inner` 由 `3N+1` 次循环 SQL 合并为 4 条批量查询，`provider_save/delete` 将 `secrets_read` 提至锁前；`search_session_dirs_add/remove` 将 `canonicalize` 提至写锁前；`fs_list_dir/read_file/write_file/delete_file/search`、`fs_ops::*`、`read_doc`、`mcp_auth_logout`、`usage_stats`、`provider_list` 全面升级为 `async spawn_blocking`，`list_projects` 与 `get_setting` 改走只读连接池。
2. **启动管线减负与静默窗口**（`src-tauri/src/lib.rs`、`storage_layout.rs`、`commands/kb_auto.rs`）：
   - `storage_layout.rs` 对已完成迁移的旧 `%APPDATA%` 源记录 `logs/.legacy-migrated-v1` 顶层分类时间戳指纹，后续常规启动 $O(1)$ 跳过全树递归扫描（空源或同根不写任何额外文件，100% 保持隔离测试快照契约）；
   - `lib.rs` 将 `updater::cleanup` 与最高 41MB 的 `semantic::migrate_legacy_root` 移入后台线程，并为个人记忆元数据同步与 `kb_auto` 首轮外部全量扫描预留 1.2s～3s 首屏静默窗口。
3. **前端全局重渲染切断与高频模块交互加速**（`src/App.tsx`、`OverviewHome.tsx`、`Workspace.tsx`、`settings/index.tsx`、`editor/index.tsx`、`InheritanceGutter.tsx`、`components/ui.tsx`、`chat/MessageList.tsx`、`ChatPanel.tsx`、`ThinkingIndicator.tsx`）：
   - `App.tsx` 移除拖拽 AI 侧栏时每帧 `setAiWidth(ai.preferred)` 对全局 `AppCtx` 的回写，彻底消除全应用 12 个模块 60fps 同步重渲染；精细化 `app:settings-changed` 过滤（如聊天切换 `chat.lastModel` 不再触发全局列表重刷）；`OverviewHome` 的 `UsageTab` 改为 `React.lazy`；`Workspace.tsx` 挂载时直接采用已透传的 `initialProject`；
   - `SettingsCenter` 一级分类采用 `visitedTabs` 按需挂载并 `hidden` 保活（进入 `abilities` 时完整挂载四子页以保持 `UI-CR164-v1` 四页签实时计数），避免打开默认「通用」页时并发触发 35+ 次 IPC 与 6 路 `npm` 进程；
   - 编码区 `onUpdate` 持有 O(1) `u.state.doc` 不可变引用，仅在 250ms 防抖触发时调用 `snapDoc.toString()`；`InheritanceGutter` 一次计算全文件继承标记，纯滚动视口不再每 400ms 重算；
   - `ui.tsx` 模块级缓存 `marked` 与 `DOMPurify` 单例；`MessageList.tsx` 对流式增长中的 Markdown 施加 85ms 节流（闭合瞬间 0ms 渲染）并用 `requestAnimationFrame` 合并滚动测量；`CliRunWatch` 用单次 `setTimeout` 睡至 5 分钟静默阈值再唤醒；`ThinkingIndicator` 在窗口或容器隐藏时暂停 60fps 粒子绘制。

---

## 5. 数据设计（DB）、视觉基准与 `UI-SCROLL-001` 核查

### 5.1 数据设计结论（遵循 §6.3）
- **纯增量索引，100% 向后兼容**：`db.rs` 新增 `idx_message_role_created(role, createdAt)` 与 `idx_message_created(createdAt)` 两个只读加速索引，`SCHEMA_VERSION` 由 `1` 升至 `2`。无表结构破坏、无数据重写、无需停机迁移；旧版或回退二进制可直接读写同一数据库文件。

### 5.2 界面基准与 `UI-SCROLL-001` 义务清单（遵循 §6.3.1 & §6.3.3）
- 已读取现行 [UI-CR049-v1 滚动条按需显示规范](../UI/文档/UI-CR049-滚动条按需显示.md)（hash `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`）与 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。
- **逐区域核查结论**：
  - 全局 `src/components/scrollbar.ts` 与 `CardGraph.tsx`（700ms `.scrolling`）、设置能力管理（`.set-scroll` / `.cap-scroll`）、聊天消息流（`.chat-msgs`）、知识库阅读区（`.kb-main` / `.kw-sidebar-scroll`）、服务器工作台（`.wb-root` / `.mon-root`）的所有滚动容器 DOM 层级、类名、`overflow` 属性及轨道占位均**零改动**；
  - `verify-cr164-software.mjs`（含 `UI-SCROLL-001` 动态滚动显示、700ms 停止隐藏与嵌套隔离实测）等自动化浏览器回归已复跑通过。
