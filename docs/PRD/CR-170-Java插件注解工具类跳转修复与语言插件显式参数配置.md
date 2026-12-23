# CR-170：Java 插件注解 / 工具类跳转修复与语言插件显式参数配置

- **状态**：已确认 · 已授权编码实现 · 待用户验收（2026-12-18）
- **来源与授权依据**：2026-12-18 用户直接提出诉求与编码次序授权——「安装了 java 插件，ctrl + 左键 点击注解/工具类 提示未找到定义，同时插件有些参数比如 maven/jdk 现在都是默认的，如果插件需要配置，需要增加一个配置操作，不要默认，就比如我的 maven 就不在.m2。授权先修复编码后写文件」（遵循 `AGENTS.md §1.10` 记录本次明确先编码后落文档授权例外）。
- **关联 Epic / Feature / Story**：
  - 主归属（编码区 LSP 与语法导航）：[FEAT-007 文件草稿与分支上下文](../Plan/Feature/FEAT-007-文件草稿与分支上下文.md) → [STORY-111 CR-170 增量](../Plan/Story/STORY-111-接口实现与父类型跳转.md#cr-170-java-注解工具类跳转修复与语言插件显式配置2026-12-18)（`AC-CR170-01` ～ `AC-CR170-04`）
  - 跨域归属（设置插件页显式配置）：[FEAT-013 统一设置入口与菜单](../Plan/Feature/FEAT-013-统一设置入口与菜单.md) → [STORY-023 CR-170 增量](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-170-语言分析插件显式参数配置与去隐式默认2026-12-18)（`AC-CR170-05` ～ `AC-CR170-07`）
- **关联设计与验证文档**：
  - 技术方案：[LLD-CR170](../LLD/LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md)
  - UI 设计：[UI-CR160-v2](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md#cr-170--ui-cr160-v2-增量插件显式参数配置与待配置联动2026-12-18)（可操作入口：[仿真原型UI.html?design=editor-lsp&scene=needs-config](../UI/仿真原型UI.html?design=editor-lsp&scene=needs-config)）
  - 验证报告：[REPORT-CR170](../Test/REPORT-CR170-Java注解工具类跳转与插件显式配置验证.md)

---

## 1. 背景与根因归类

### 2026-12-22 插件配置修订（BUG-STORY023-CONFIG-20261222）

用户反馈设置/插件路径出现 `//?/`，Maven 应以 settings 自动关联其它配置，逐项配置容易冲突，并明确「授权编码修复插件相关问题」。本修订只归属 FEAT-013／STORY-023；替代下文“所有路径同级展示”的旧交互，不改变 Java 导航与离线安全约束。Java 基础配置收敛为 JDK + settings.xml，派生仓库只读反馈，高级覆盖折叠；扫描不重复填派生仓库、不覆盖非空草稿，更换 settings 清空旧仓库/安装目录覆盖草稿，保存后生效。保留旧显式高级覆盖但标明其优先级。其它插件仅独立必要参数可选，不新增必填项。AC、方案与未验证边界见 [执行工作包](../LLD/WP-STORY023-插件主配置与路径规范化.md) 与 [Story 增量](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#插件主配置与路径规范化2026-12-22)。

用户安装 `lsp-java`（Eclipse JDT.LS）后在编码区按 `Ctrl + 左键` 点击 Java 注解（如 `@Slf4j`、`@Autowired`、`@AuditLog`）与工具类（如 `StrUtil.isBlank`、`StringUtils`、项目内工具类）提示「未找到定义」，且无法自定义不在 `~/.m2` 的 Maven 仓库与 JDK 路径。经全链路代码审计定位到以下核心根因：

1. **硬编码隐式默认环境与仓库路径**：原实现未提供任何插件配置入口，JDT.LS 固定只认默认 `~/.m2` 与系统默认 `JAVA_HOME`/`PATH`；当用户的 Maven 仓库位于自定义盘符（不在 `.m2`）或系统默认 Java 版本低于 17 时，JDT.LS 要么启动即退出，要么因离线模式读不到自定义 Maven 仓库而使全部外部注解与工具类 JAR 缺失 Classpath。
2. **JDT.LS 协议与参数缺陷**：
   - `transport.rs` 对服务端发来的 `workspace/configuration` 请求一律错误回复 `null` 而非按 `items[].section` 返回配置数组；
   - `registry.rs` 将 `java.autobuild.enabled` 设为 `false`，关闭了 Eclipse JDT 内部内存静态 AST / Classpath 类型模型构建；且未传 `-Dfile.encoding=UTF-8`、`-Dmaven.repo.local` 与桥接 `userSettings`；
   - 未监听 JDT.LS `language/status`（`ServiceReady`），首次启动异步解析 `pom.xml` 期间立即查询返回空并静默掉入语法索引报「未找到定义」。
3. **Windows 单斜杠 `file:/` URI 与 `\\?\` 路径失配**：Eclipse JDT.LS 在 Windows 上常返回单斜杠 `file:/d:/...`，原 `file_uri_to_path` 仅识别 `file:///` 与 `file://`，导致项目内注解/工具类跳转结果被直接丢弃；且 `fs_perf_dir_page` 返回的 `\\?\` 前缀与干净路径混用易重复打开页签。
4. **注解 `@` 符号点击偏移与深层包降级索引不足**：光标点在 `@Annotation` 的 `@` 字符上时未推进至注解标识符首字符；语法索引深度上限 12 层不足以覆盖 Java 多模块深层包目录，且未解析 Java 点分 `import` 与 `ToolClass.method()` 限定调用。

---

## 2. 本次范围与不做事项

### 本次包含
1. **插件显式参数配置操作（拒绝静默默认）**：
   - 在「设置 → 插件」为需要外部工具链或缓存路径的插件（`lsp-java`、`lsp-dotnet`、`lsp-python`、`lsp-clangd`）新增独立的**「配置 / 配置参数」**操作入口与抽屉内嵌**「插件参数配置」**面板；
   - **`lsp-java` 强制显式配置（`requiresConfig = true`）**：安装后未保存配置前标记为**「待配置」（`needs_config`）**，表单初始为空，**绝不静默默认使用 `~/.m2` 或未知默认 JDK**；提供「选择目录 / 选择文件」原生对话框与按需「扫描本机候选填入草稿」辅助按钮（仅填草稿供用户核对修改，点「保存配置」并校验通过后才持久化生效）；
   - 实时校验 JDK 17+ 主版本号（拦截 JDK 8/11 并给出清晰说明）与自定义 Maven 本地仓库 / `settings.xml` 路径，保存后自动关闭旧实例并清理旧工作空间索引缓存（`-data`），生成桥接 `nestcraft-maven-settings.xml` + `-Dmaven.repo.local` 双通道直指用户自定义仓库。
2. **Java 注解与工具类全链路跳转修复**：
   - 修复 `workspace/configuration` 反向请求按 `section` 返回配置数组，并在 `initialized` 后主动推送 `workspace/didChangeConfiguration`；
   - 开启 JDT 内存静态 Classpath 索引（保持 `maven.offline=true`、`gradle.offline=true`、`gradle.wrapper=false` 纯静态零执行铁律），注入 `-Dfile.encoding=UTF-8`；
   - 接入 `language/status` `ServiceReady` 有界等待重试与 `typeDefinition` 自动兜底；
   - 修复 `file_uri_to_path` 支持单斜杠 `file:/D:/...` 并全链路剥离 Windows `\\?\` 前缀，复用同一编码区页签；
   - 点击 `@Annotation` 的 `@` 字符自动对齐到注解名；升级降级语法索引至 20 层目录深度，补齐 Java 点分 `import` 与 `Qualifier.method()` 限定工具方法跳转；
   - 编码区底部状态条新增「待配置」状态与一键「配置插件 / 插件配置」直达入口。

### 明确不包含
- 不执行任何用户项目构建命令（`mvn compile`、`gradlew`、`dotnet run` 等），不联网自动下载用户项目的 Maven 依赖包，不新增任何运行或调试入口；
- 不自动替换便携版 `NestCraft.exe` 或推送远端仓库。

---

## 3. 验收标准索引（单一事实源见对应 Story）

- `FEAT-007 / STORY-111`：`AC-CR170-01` ～ `AC-CR170-04`（见 [STORY-111](../Plan/Story/STORY-111-接口实现与父类型跳转.md#cr-170-java-注解工具类跳转修复与语言插件显式配置2026-12-18)）
- `FEAT-013 / STORY-023`：`AC-CR170-05` ～ `AC-CR170-07`（见 [STORY-023](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-170-语言分析插件显式参数配置与去隐式默认2026-12-18)）

---

## 4. 确认与变更记录

| 编号 | 日期 | 说明与依据 |
| --- | --- | --- |
| CR-170 | 2026-12-18 | 用户明确提出修复 Java 插件 `Ctrl+左键` 点击注解/工具类未找到定义问题，并要求需要配置的插件增加显式配置操作、不要默认（如 Maven 不在 `.m2`），同时明确「授权先修复编码后写文件」。前后端代码、测试与文档已同批闭环。 |
