# LLD-CR170：Java 注解 / 工具类跳转修复与语言插件显式配置实现方案

- **关联需求**：[CR-170](../PRD/CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md)
- **关联 Story**：
  - `FEAT-007`：[STORY-111 CR-170 增量](../Plan/Story/STORY-111-接口实现与父类型跳转.md#cr-170-java-注解工具类跳转修复与语言插件显式配置2026-12-18)（`AC-CR170-01` ～ `04`）
  - `FEAT-013`：[STORY-023 CR-170 增量](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-170-语言分析插件显式参数配置与去隐式默认2026-12-18)（`AC-CR170-05` ～ `07`）
- **关联 UI 设计**：[UI-CR160-v2](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md#cr-170--ui-cr160-v2-增量插件显式参数配置与待配置联动2026-12-18)
- **关联 DB 设计**：**不适用（无 SQLite 表结构变更）**。语言分析插件配置独立存储于 `<data_root>/plugins/lsp-configs.json`（与插件二进制目录分离，卸载重装插件不丢失用户已配置路径）。

---

## 1. 核心架构与数据契约

### 1.1 插件显式配置模型与去隐式默认策略（`src-tauri/src/commands/lsp/config.rs`）

1. **按插件声明可配置元数据（`fields_for_plugin`）**：
   - `lsp-java`（`configurable: true, requires_config: true`）：
     - `jdkHome`（必填，目录）：驱动 JDT.LS 1.43 静态分析引擎并关联 `lib/src.zip` 标准库源码，强制校验 `java -version` 主版本 `>= 17`；
     - `mavenLocalRepo`（目录）：自定义 Maven 本地仓库路径（如 `D:\maven\repo`）；
     - `mavenSettingsPath`（文件）：自定义 `settings.xml` 路径（支持剥离 XML 注释提取 `<localRepository>` 并展开 `${user.home}` / `${env.*}`）；
     - `mavenHome`（目录，可选）、`gradleUserHome`（目录，可选）、`jvmMaxHeapMb`（512～8192 MB，可选）。
   - `lsp-dotnet`（`configurable: true`）：`dotnetRoot`（`DOTNET_ROOT`）、`nugetPackagesDir`（`NUGET_PACKAGES`）。
   - `lsp-python`（`configurable: true`）：`pythonPath`、`extraPaths`（注入 `basedpyright.analysis.extraPaths`）。
   - `lsp-clangd`（`configurable: true`）：`compileCommandsDir`（`--compile-commands-dir`）、`queryDriver`（`--query-driver`）。
   - 无需外部路径配置的插件（`lsp-web-ts`、`lsp-web-markup`、`onlyoffice`、`model`）`configurable: false`，卡片不渲染冗余配置按钮。
2. **禁止静默回退 `~/.m2`**：
   - 当 `lsp-java` 已安装但 `lsp-configs.json` 中尚未保存用户配置时，`inspect_plugin_state` 与 `resolve_launch` 均返回 `phase / status = "needs_config"`，绝不暗中拼凑 `~/.m2` 或未知默认 `JAVA_HOME` 启动进程；
   - `lsp_plugin_config_detect` 仅在用户主动点击配置面板「扫描本机候选填入草稿」按钮时返回候选键值供前端填入草稿，不落盘、不自动生效。
3. **桥接 `nestcraft-maven-settings.xml` 与缓存重置**：
   - 当用户显式配置了 `mavenLocalRepo`，`prepare_effective_maven_settings` 在该项目私有 `workspace_cache` 中生成 `nestcraft-maven-settings.xml`（若同时配置了原 `settings.xml` 则保留其 mirrors/profiles 并覆写非注释 `<localRepository>`），同时在 JDT.LS JVM 参数注入 `-Dmaven.repo.local=<repo>` 与 `-Dfile.encoding=UTF-8`；
   - `lsp_plugin_config_save` 校验通过落盘后，立即调用 `shutdown_plugin` 终止运行中旧实例并执行 `clear_plugin_caches` 清理 `<data_root>/cache/lsp/*/<plugin_id>`，确保 Eclipse OSGi `-data` 工作空间以新仓库路径干净重建 Classpath 索引。

### 1.2 LSP 协议层与 URI / 路径规范化修复

1. **`workspace/configuration` 标准响应与 `ServiceReady` 同步（`transport.rs` / `mod.rs` / `registry.rs`）**：
   - 修复 `LspTransport` 对服务端 `workspace/configuration` 请求的处理：按 `params.items[].section` 点分路径在 `workspace_settings` 中提取对应子树返回等长 JSON 数组；在 `initialized` 后主动发送 `workspace/didChangeConfiguration`；
   - `lsp-java` 启用 `java.autobuild.enabled: true`（JDT 内存静态类型索引）并维持 `import.maven.offline.enabled: true`、`import.gradle.offline.enabled: true`、`import.gradle.wrapper.enabled: false`，严格零用户代码/构建脚本执行；
   - 监听 JDT.LS `language/status`（`ServiceReady`）与 `$/progress` `end` 事件：首次启动导入 Maven 依赖尚未 `ServiceReady` 且 `definition` 返回空时，有界轮询等待（最长 6s）后自动重试一次，必要时继续尝试 `textDocument/typeDefinition` 兜底；采集子进程 `stderr` 尾部 12 行用于崩溃透明诊断。
2. **Windows 单斜杠 `file:/` 与 `\\?\` 路径归一化（`external.rs` / `editor/index.tsx`）**：
   - `file_uri_to_path` 兼容 `file:///...`、`file://localhost/...` 与 Eclipse JDT.LS 单斜杠 `file:/d:/...` / `file:///d%3A/...`，并由 `strip_windows_verbatim` 统一剥离 `\\?\` 前缀；
   - 前端 `CodeArea` 通过 `sameTabPath` 对 `\\?\` 与普通路径归一化比对，同文件跳转直接复用已有页签并精准滚动高亮目标行。
3. **注解 `@` 偏移对齐与深层包语法索引增强（`lspClient.ts` / `goto.ts` / `symbols.ts` / `adapters/java.ts`）**：
   - `adjustNavOffsetForAnnotation` 与后端 `adjust_position_for_annotation` 在点击 `@Annotation` 的 `@` 字符时自动推进至注解名首字符；
   - 降级语法索引扫描深度 `MAX_DEPTH` 从 `12` 提升至 `20`，`java.ts` 兼容 `@ interface` 与工具类静态字段，`symbols.ts` 新增 Java/C# 点分 `import` 路径匹配与 `Qualifier.member` 限定调用优先解析。

---

## 2. 涉及源码清单与 UI 滚动条义务

- **后端 Rust**：`src-tauri/src/commands/lsp/{config.rs,mod.rs,installer.rs,registry.rs,transport.rs,external.rs}`、`src-tauri/src/lib.rs`
- **前端 TS/React/CSS**：`src/modules/settings/{pluginStore.ts,SettingsPlugins.tsx,plugins-cr157.css,index.tsx}`、`src/App.tsx`、`src/modules/editor/index.tsx`、`src/modules/editor/navigation/{lspClient.ts,goto.ts,symbols.ts,navigation.css}`、`src/modules/editor/navigation/adapters/java.ts`
- **`UI-SCROLL-001` 义务登记**：插件参数配置面板内嵌于 `.plug-drawer-scroll`（复用 `UI-CR049-v1` 700ms 动态按需滚动机制，不引入独立嵌套常显滚动条，不改变容器宽度与输入框焦点/选区）。
