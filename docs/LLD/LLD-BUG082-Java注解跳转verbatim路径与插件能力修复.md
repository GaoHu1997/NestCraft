---
id: LLD-BUG082
type: lld
title: "Java 注解跳转 verbatim 路径截断与插件能力修复实现方案"
status: 已实现
created: 2026-12-30
---

# LLD-BUG082：Java 注解跳转 verbatim 路径截断与插件能力修复

- 关联：[BUG-082](../PRD/BUG-082-Java注解跳转verbatim路径截断与插件能力修复.md)／[STORY-111](../Plan/Story/STORY-111-接口实现与父类型跳转.md)／[BUG-072](LLD-BUG072-Java注解跳转位置与导入绑定修复方案.md)／[CR-170](LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md)。
- 对照参考：openidea（Apache-2.0）Java 语言配置与 jdtls 集成：项目使用 Lombok 时自动从已安装插件或 Maven/Gradle 缓存加入 Lombok agent；jdtls 导入/就绪等待使用较长预算（`READY_TIMEOUT` 240s、导入重试 90s），并支持 `resolveAdditionalTextEditsSupport` 等客户端能力。

## 1. 根因定位证据

1. 隔离真实应用（独立数据根 + 带调试端口的便携版副本）调用 `lsp_status`：verbatim 路径 `\\?\D:\work\Trust.Service.Benefit\...\BenefitApplication.java` → `supported:false / unsupported`；同文件干净路径 `D:\work\...\BenefitApplication.java` → `supported:true / ready / lsp-java`。
2. `list_projects` 与 `fs_perf_dir_page` 实际返回 `\\?\D:\work\Trust.Service.Benefit...`，`project.rootUri` 与目录条目路径均为 verbatim；`registry.rs::extension_of` 的 `split('?')` 把 `\\?\` 的 `?` 当作 URI 查询起点，扩展名为空。
3. `lsp-navigation.jsonl` 无记录（`lsp_navigate` 在 `spec_for_path` 返回 `None` 时直接返回 `unsupported` 不写日志），与用户只看到前端通用提示一致。
4. 真实 jdtls 探测（`Trust.Service.Benefit`）：服务端能解析 `@SpringBootApplication`（`@` 0、注解名 1 个 `jdt://` 目标）、`@EnableApolloConfig`、`@PostConstruct`、`@Slf4j`、`SpringApplication`（各 1 个目标）；首次冷导入耗时约 30.8s，超过原 30s `initialize` 超时；应用内首次导航第一条查询在导入期 10s 超时进入 `degraded`（实测 10.8s）。
5. Lombok 项目识别原型测试：原深度上限 `depth > 8` 在从项目根扫描时因 LIFO 弹出深层目录直接 `break`，导致 `src/main/java/com/...` 深层源码漏判（`project_uses_lombok=false`）；调整后 `true`，候选 jar 可找到 1.18.22/24/28/30/32。

## 2. 改动方案

### 2.1 `src-tauri/src/commands/lsp/registry.rs`

- `extension_of`：识别 verbatim 前缀 `\\?\` / `//?/`，verbatim 路径不做 `?` 截断，其余（`jdt://`、`file://`、`file:` 等 URI）仍去查询串；随后按 `/ \ !` 取 basename 与最后一个 `.` 取小写扩展名。
- 新增单测 `windows_verbatim_paths_are_not_truncated_at_question_mark`：覆盖 `\\?\D:\...\BenefitApplication.java`、`//?/D:/work/demo/Worker.PY`、`jdt://...Foo.class?=...`、`file:///...Main.java?rev=1`。
- `initialization_options("lsp-java")` 的 `extendedClientCapabilities` 增加 `resolveAdditionalTextEditsSupport: true`。

### 2.2 路径规范化（`projects.rs`、`fs_performance.rs`、`fs.rs`、`fs_tree.rs`）

- `projects.rs` 新增 `clean_stored_root_uri`（复用 `lsp::external::strip_windows_verbatim`，同时处理 `\\?\UNC\` → `\\`）；`list_projects_inner`、`update_project_inner` 读库时规范化，`accessible_project_directory` 返回剥离 verbatim 后的规范路径，`create_project` / `update_project` / `ensure_default_project` 均写入并返回干净路径；不改写既有库内原始值（读取即兼容）。
- `fs_performance.rs` 目录页条目 `path`（`item.path()`）与搜索命中 `path` 统一经 `strip_windows_verbatim` 后再输出；`fs.rs` 的 `fs_list_dir` / `fs_search` 与 `fs_tree.rs` 的 `FileNode.path` 同样规范化。内部 `RootedPath` 仍用 canonical 路径做越界/符号链接安全校验，仅在对外响应处呈现干净路径。
- 前端无需改路径格式；文件树继续把返回 path 作为绝对路径回传给目录分页/打开/保存，`guard::RootedPath::new` 对干净绝对路径同样接受。

### 2.3 Java 插件 Lombok 自动注入（`installer.rs` + `config.rs` + `mod.rs`）

- `config.rs::resolve_maven_repository` 提为 `pub(crate)` 供启动解析复用。
- `installer.rs` 新增：
  - `append_java_lombok_agent(launch, project_root)`：
    1. 已有 `javaagent:` 参数直接返回（防重复）；
    2. `project_uses_lombok(root)`：先读根构建文件（`pom.xml`、`build.gradle(.kts)`、`settings.gradle(.kts)`、`gradle.properties`）；未命中则在项目内做有界扫描（深度上限 16、最多检查 1200 个 `.java`/构建文件、文件 ≤512KB、跳过 `target/build/.git/node_modules/.idea/.settings/out` 与符号链接），命中 `lombok` 即返回；
    3. 候选 jar：受管插件目录深度 3、已配置 Maven 本地仓库 `org/projectlombok/lombok` 深度 3、`gradleUserHome`/`GRADLE_USER_HOME` 的 `caches/modules-2/files-2.1/org.projectlombok/lombok` 深度 4；`parse_lombok_version` 只接受 `lombok-<x.y.z>.jar`（排除 `-sources/-javadoc/-test`）；
    4. `lombok_version_compatible`：JDK ≥21 要求 ≥1.18.30，JDK ≥17 要求 ≥1.18.22，否则不限；按版本降序取第一个兼容候选；
    5. 注入：args 含 `-jar` 时在 `-jar` 前插入 `-javaagent:<干净路径>`；否则在 `-data` 前（或末尾）追加 `--jvm-arg=-javaagent:<路径>`（jdtls.bat 包装器）。
  - `mod.rs::get_or_start` 中 `let mut launch = resolve_launch(...)` 后，仅对 `lsp-java` 调用 `installer::append_java_lombok_agent(&mut launch, &root_path)`。
- 单测：`lombok_versions_are_parsed_and_checked_against_jdk`、`detects_lombok_in_deep_java_source_tree`、`lombok_agent_is_added_only_when_project_uses_lombok_and_jar_exists`。

### 2.4 Java 冷启动与导入等待（`mod.rs`）

- `initialize` 超时：`lsp-java` 240s，其余语言 30s。
- `JAVA_IMPORT_WAIT`：10s → 30s。
- `lsp_navigate`：首次 `query_nav` 返回空**或错误/超时**且 `needs_import_binding()`、未 `ServiceReady`、服务存活时，都进入等待；就绪后 `ensure_bound_after_import()` 重绑、清空 `first_err`，重试原位与备用锚点（注解 `@` ↔ 注解名）。结果判定顺序：有目标 → `ready`；无目标且未就绪、服务存活 → `indexing`（提示稍候重试）；否则保留真实错误 `degraded` / 正常 `ready` 空目标。
- 诊断日志字段保持不变；修复后 `lsp_navigate` 会正常写入 `status/resultCount/targetSchemes`。

### 2.5 前端提示（`src/modules/editor/navigation/goto.ts`）

- `buildMissMessage` 细分：`needs_config`、`indexing`、`degraded`（保留后端原因）、`uninstalled`（用后端未安装文案）、`unsupported`（用后端不支持文案）、`!lspRes`（调用失败提示重试）、`engineReady` 空目标（本地仓库未定位提示）、其余未就绪提示；沿用并行会话的「设置 → 插件管理」命名，不改布局、交互与滚动容器。

## 3. 影响范围与不变边界

- 修改文件：`src-tauri/src/commands/lsp/{registry.rs,installer.rs,config.rs,mod.rs}`、`src-tauri/src/commands/{projects.rs,fs_performance.rs,fs.rs,fs_tree.rs}`、`src-tauri/src/commands/fs_ops.rs`（修复既有复制单测 `String`/`&str` 类型错误使测试目标可编译）、`src/modules/editor/navigation/goto.ts`。
- 不改：`navigation/**` 除错误文案外的点击/装饰逻辑、LSP 只读白名单/外部只读读取、插件安装来源与版本、Maven 离线/禁 wrapper 设置、`autobuild.enabled=true` 内存构建、DB schema、其他页面。
- `UI-SCROLL-001`：不适用（无新增/调整滚动容器）。
- 回退：还原上述文件即可；无数据迁移（读取时规范化不写旧库，新写为干净路径）。如 Lombok agent 引起异常，可临时注释调用；已按项目是否使用 Lombok + JDK 兼容版本双重门槛降低风险。

## 4. 验证计划与结果

见 [REPORT-BUG082](../Test/REPORT-BUG082-Java注解跳转verbatim路径与插件能力修复验证.md)：真实 jdtls 探测、隔离真实应用 CDP 验证（路径识别、导航返回 jdt 目标、诊断日志、路径输出）、Rust 单测编译、`tsc`/`cargo check`、Lombok 识别与候选 jar 探针。未完成项：本机 `cargo test` 二进制运行（历史 `0xC0000139`/链接超时限制）、释出包重建与真实桌面手工点按、完整视觉与用户验收。
