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

---

## 3. BUG-058：CR-170 后复发排查方案（2026-12-22）

- **关联**：[BUG-058](../PRD/BUG-058-Java注解与依赖类符号跳转复发排查.md)；复用 FEAT-007／STORY-111 与 UI-CR160-v2。2026-12-22 用户明确「授权编码」后，本节在 FEAT-007／BUG-058 内进入实施；未授权发布、推送或替换便携版。
- **当前代码观察**：前端 Ctrl 点击由 CodeMirror `mousedown` 取得坐标位置后进入定义导航；后端 `lsp_navigate` 发送 `textDocument/definition`，在首次启动且尚未标记 ready 时对空结果作有界等待/重试，再试 `typeDefinition`；无目标时前端仍可能落入语法索引。JDT 的 ServiceReady/ProjectStatus 以及固定 25 秒状态阈值是服务生命周期信号，不足以证明 Maven/Gradle 项目的 classpath 已成功解析。因此下一步必须由实际样例和诊断记录确认失败发生在点击、文档同步、项目导入、classpath、LSP 响应、URI 解析/白名单还是外部只读打开阶段；不得预判为 CR-170 已修复的同一根因。

### 3.1 取证与隔离

1. 以脱敏最小项目逐项覆盖项目内注解、外部注解、依赖类/方法、Maven 单/多模块、Gradle、依赖已缓存/缺失及源码包有/无。Gradle wrapper 和用户构建脚本始终不执行。
2. 为一次查询建立关联诊断：项目根标识、源文件、符号位置、LSP server/plugin、进程存活、初始化/项目导入/依赖解析阶段、最近进度/错误、请求耗时、definition response 的形态与 URI scheme、路径解码/allowlist 结果、readonly payload 与页签结果。日志避免记录源码内容、凭证；用户盘符路径按最小化/脱敏处理。
3. 诊断信号应区分 `process alive`、LSP `initialized`、workspace/project import、classpath dependency resolved、definition query completed。若当前语言服务协议无法可靠提供某一阶段，状态必须标为未知/超时，不能从“没有错误”或固定时长推导依赖就绪。
4. 用 mock transport/夹具分别覆盖空结果、错误响应、项目 URI、`jdt://` 与 `jar:`、路径白名单拒绝、源码文档缺失/反编译、多个位置；最后再用用户许可的真实最小项目验证 E2E。

### 3.2 修复与验收原则

- 按首个失败边界最小修复；服务/索引尚未 ready 时保留可重试的明确状态，依赖不可解析时展示具体可行动原因，不得把“server started”当作“依赖可导航”。
- 若 LSP 返回成功目标，必须证明 URI 能安全归一化、通过会话白名单并进入只读内容读取/打开流程；不得为兼容而放宽任意外部路径权限。
- 外部包支持依赖本地现有 Maven/Gradle cache 与项目 classpath；缺包只提示本地不可用，不联网下载、不调用 Maven/Gradle、不执行 wrapper。
- UI 若需新增状态文案或交互，先补 UI 原型与覆盖；纯后台协议/状态修复应维持当前 UI 基线。UI 发生变化时按 UI-SCROLL-001 规范验证适用滚动容器。
- 不改数据库；配置仍复用既有 `plugins/lsp-configs.json`。自动化回归必须覆盖 AC-BUG058-01～05；原生 WebView2/真实 JDT.LS 证据与单测分开记录，不能以组件隔离测试代替真实端验证。

### 3.3 依赖的外部机制调研

外部项目调研结论仅供本地方案核对；正式设计采用本项目术语，不依赖或复制外部实现。来源、具体文件/issue 与许可登记在本地唯一参考索引；没有克隆或运行上游。

机制结论（外部报告／源码不是本产品行为保证，必须由本地复现确认）：

1. Java 定义服务先将当前文件定位为 Java 类型根，再依据选区解析 `IJavaElement`；选区解析为空可以直接产生空定义，因此应把 Ctrl 点击 token/位置与 Java binding 解析分开取证。
2. 依赖目标定位与目标呈现是两层：定义位置可落到源码、classfile 或 decompiled 内容；source attachment、反编译偏好和客户端消费 `jdt://` / jar URI 会影响最终显示，但不能将“未能显示源码”误归成“未解析到符号”。
3. JAR 文件出现在磁盘或 workspace symbol 能搜索到，不代表其已成为当前 Java project 的 resolved classpath entry；Maven/Gradle 导入失败、多模块刷新时序和 classpath 模型需单独检查。workspace symbol/search、definition、implementation 与 references 是不同请求/打开链路，任一成功不能替代其他链路的验收。
4. 修复前需要保存本地 LSP 请求的文档 URI、0-based UTF-16 位置、响应或错误以及返回目标 URI scheme，再比较客户端 URI/content/open 处理；只有服务端返回空结果时才进一步检查项目与依赖解析。对 source jar / 反编译的验证另列，不应作为 classfile definition 的先决条件。

故而 BUG-058 的首要方案是“分阶段观测 + 失败分类 + 最小修复”，不是继续盲目调整固定等待时间或扩大语法索引。本轮已修复导航快照版本不一致并完成前端类型/构建与版本状态回归；用户项目、真实 JDT.LS 和桌面端尚未复现验证。不新增依赖、插件或运行时。

### 3.4 2026-12-22 实施：导航请求文档版本一致性

- **证据与根因边界**：`lspClient.ts` 已维护 `rootUri + docPath` 的递增版本，并通过 `lsp_sync_document` 把版本传给 Rust；但 `lsp_navigate` 的导航前同步原先固定传 `1`。Rust 对已打开文档只接受高于 `opened_versions[uri]` 的 `didChange`，因此编辑到 version > 1 后导航同步被忽略，definition 查询可能仍基于旧的服务端文档快照。这是代码中可确认的缺陷；由于没有用户仓库样例，不能断言它是本次依赖类故障的唯一原因。
- **实现**：新增纯状态模块 `src/modules/editor/navigation/documentVersions.ts`，`lspSyncDocument` 与 `lspNavigate` 共用同一版本；`lsp_navigate` IPC 接收该 `version`，同步当前缓冲区后再请求 definition/implementation/typeDefinition/references。没有修改可见 UI、插件协议之外的项目导入策略、数据库或安全白名单。
- **回归**：`src/modules/editor/navigation/documentVersions.test.mjs` 通过 Node 24 原生 TypeScript stripping 测试连续递增、导航读取当前版本及 close/reopen 重置。前端 `npm run build` 通过。Rust `cargo test --lib commands::lsp::` 编译成功，但二进制运行时因本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 异常退出，故 Rust 单测运行未验证。
- **尚待真实验证**：当前未获得用户项目/符号或日志，未在真实 Tauri + JDT.LS 环境验证 Maven/Gradle classpath 与 JAR URI 导航。AC-BUG058-01～05 整体保持验证中；本修复不授权联网补包、执行构建脚本、运行用户代码、推送或发布。
