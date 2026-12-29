# LLD-BUG-072：Java 注解跳转位置与导入绑定修复实现方案

- **关联需求**：[BUG-072](../PRD/BUG-072-Java注解与依赖类跳转位置及导入绑定修复.md)
- **关联 Story**：[STORY-111 BUG-072 增量](../Plan/Story/STORY-111-接口实现与父类型跳转.md#bug-072-java-注解跳转位置与导入绑定修复2026-12-29)（唯一父项不变）
- **关联 UI**：不涉及新的可见界面，沿用 [UI-CR160-v2](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md) 现有底部状态条与提示通道
- **关联 DB**：**不适用**（无表结构变更；仅新增 `<data_root>/logs/lsp-navigation.jsonl` 诊断日志，1 MiB 轮转）

## 1. 问题与证据

- 同一套 JDT.LS 启动参数与用户 JDK 17 / Maven 仓库下，项目导入完成后 `definition` 在注解名处可返回依赖 JAR 的 `jdt://…class` 或项目内源码位置，在 `@` 字符处为空；文档在导入完成前被 `didOpen` 时结果反转：注解名为空、`@` 可返回目标，且导入完成后不重绑则本会话持续为空。
- 原实现：前端把 `@` 预偏移为注解名（`lspClient.ts`），后端再次预偏移（`mod.rs`）；jdtls 首次导航才启动并立即 `didOpen`+查询；空结果仅等待 6 秒；`lsp_status` 25 秒后强制 ready；无导入后重绑。

## 2. 方案

### 2.1 位置策略（前后端）

- 前端 `lspPositionOfOffset` 改为按传入位置原样换算 UTF-16 行列；`gotoDefinitionAt` 的 LSP 查询传点击原 offset；语法索引降级与 Hover 仍沿用原有词提取/对齐逻辑（`adjustNavOffsetForAnnotation` 保留给 `wordRange` 与 Hover）。
- 后端删除强制预偏移；新增纯函数 `annotation_fallback_position(text, line, character)`：
  - 点击在 `@` → 返回其后（跳过空格/Tab）注解标识符首字符；
  - 点击在注解标识符（含限定名 `@pkg.Name` 任一段）→ 返回其前面的 `@`；
  - 非注解标识符返回 `None`。
- `lsp_navigate` 流程：按原位置查询 → 为空且 `kind=Definition` 且有备用锚点 → 用备用锚点再查一次 → 仍为空且 Java 未就绪 → 有界等待 `ServiceReady`（10 秒）→ 重绑（见 2.2）→ 原位置/备用锚点重查 → 定义类请求再尝试 `typeDefinition` 兜底（同样支持备用锚点）；仍为空且 Java 未就绪返回既有 `indexing` 状态与既有提示“Java 语言服务正在后台建立 Maven 依赖与源码索引，请稍候几秒再试”。

### 2.2 服务生命周期与导入绑定（`src-tauri/src/commands/lsp/mod.rs`）

- `ServerInstance` 以 `opened_docs: HashMap<uri, OpenedDoc{version, languageId, text}>` 取代仅记录版本，供重绑时重发完整 `didOpen`。
- Java 文档在 `service_ready == false` 时打开/首次登记，置 `pending_rebind = true`。
- `lsp_sync_document` 在 `closed` 时移除并 `didClose`；版本递增时更新缓存文本并 `didChange`；首次登记时保存语言、版本、全文并 `didOpen`。
- 启动完成后若为 `lsp-java` 且已 ready，调用 `ensure_bound_after_import()`：`pending_rebind` 置回 false，对当前打开文档按 URI 排序执行 `didClose + didOpen`（保留版本与正文；重绑过程持有 `opened_docs` 锁避免并发 `didChange` 插队写乱顺序）。后台等待任务每 150ms 检查 `service_ready`，就绪即重绑；导航路径在等待后就绪也会调用一次（幂等）。
- `get_or_start` 新增 `live_instance()` 快速路径与按 `(root_key, plugin_id)` 的异步启动锁，预热/悬停/点击并发时只启动一个 jdtls。
- 新增 `lsp_prewarm(root_uri)` 命令：根目录存在 `pom.xml`/`build.gradle`/`build.gradle.kts`/`settings.gradle`/`settings.gradle.kts`/`build.xml`/`.classpath` 时后台 `get_or_start(lsp-java)`；未安装/未配置静默返回 false。
- `lsp_status`：删除 25 秒强制 ready，`importing = !service_ready || progress pct/message`；`indexing` 时返回进度文案（无消息时给“正在导入项目与依赖索引…”），`ready` 仅在真实就绪后返回。
- `transport.rs`：`language/status` 仅 `ServiceReady` 触发就绪回调；`ProjectStatus OK` 不再单独视为全部项目/依赖就绪；`Starting`/`Loading` 仍驱动进度文案。

### 2.3 诊断日志（`src-tauri/src/commands/lsp/diag.rs`）

- `record_nav` 追加一行 JSON 到 `<data_root>/logs/lsp-navigation.jsonl`，超过 1 MiB 轮转一份 `.prev.jsonl`。
- 字段：时间戳、根哈希、相对文件/文件名、插件、kind、点击行列、备用锚点、是否使用备用锚点、就绪前后、等待毫秒、是否重绑、耗时、状态、结果数、目标 URI scheme（`jdt`/`file`/`jar`/…）、进程存活、消息；不写源码正文或绝对个人路径（`nav_diag_file` 先剥离 verbatim 前缀再取相对路径或文件名）。

### 2.4 Java 设置（`registry.rs`）

- `settings.java.configuration.updateBuildConfiguration = "automatic"`；`settings.java.project.referencedLibraries = ["lib/**/*.jar"]`；`settings.java.references.includeDecompiledSources = true`；`settings.java.import.generatesMetadataFilesAtProjectRoot = false`。
- 保持 `import.maven.offline.enabled = true`、`import.gradle.wrapper.enabled = false`、`maven.downloadSources = false`，不执行构建脚本、不联网下载依赖。

### 2.5 前端接线

- `lspClient.ts`：`lspPositionOfOffset` 原样换算；`lspHover` 仍用 `adjustNavOffsetForAnnotation` 后再换算；新增 `lspPrewarm(rootUri)`。
- `goto.ts`：`gotoDefinitionAt` LSP 调用改传原始 `offset`；语法索引解析/历史仍使用 `effectiveOffset`。
- `editor/index.tsx`：代码区挂载/项目根变化时 `void lspPrewarm(rootUri)`；卸载时沿用既有 `lspShutdownRoot` 清理。

## 3. 影响范围与不变边界

- 修改文件：`src-tauri/src/commands/lsp/{mod.rs,diag.rs(新增),registry.rs,transport.rs}`、`src-tauri/src/lib.rs`（注册 `lsp_prewarm`）、`src/modules/editor/navigation/{lspClient.ts,goto.ts}`、`src/modules/editor/index.tsx`。
- 不改：只读白名单、外部只读页签读取、依赖离线策略、数据库、可见布局/样式/文案；不新增依赖。
- `UI-SCROLL-001`：本次不新增或调整滚动容器，不涉及滚动条显隐，不适用。

## 4. 验证计划

1. Rust 单测：注解双向锚点（`@`/注解名/限定名/空格）、`nav_params` 引用上下文、`nav_diag_file` 相对路径、Java 设置新增项；`cargo check --lib --tests --offline`。
2. 前端：`npx tsc --noEmit`（关注本模块无新增错误）、`npx vite build`、既有编码区导航回归 `scripts/verify-cr160-software.mjs`、`scripts/verify-editor-reading-core.mjs`。
3. 真实 jdtls 探测：隔离夹具（临时目录/临时缓存，不写入用户仓库）验证 `@` 与注解名两种位置在导入前后都可解析，并验证导入后重绑行为；不自动联网、不执行用户构建。
4. 真实桌面 Tauri/WebView2 点按与用户验收未执行前保持「待验收」。
