---
id: BUG-082
type: bug
title: "Java 注解与外部依赖类 Ctrl+点击提示未找到定义（Windows verbatim 路径截断与 Java 插件能力修复）"
status: 已实现（代码与编译/隔离验证通过，待用户验收）
created: 2026-12-30
priority: P0
---

# BUG-082：Java 注解与外部依赖类 Ctrl+点击提示未找到定义

- **来源**：2026-12-30 用户反馈「ctrl + 左键点击注解、SpringApplication 等，提示未找到定义（若为外部包内注解或工具类，请在「设置 → 插件」安装并配置对应语言插件）这里也需要参考 openidea 调整，插件系统不满足的也同步修改即可」。
- **归属**：复用 EPIC-004 → [FEAT-007 文件草稿与分支上下文](../Plan/Feature/FEAT-007-文件草稿与分支上下文.md) → [STORY-111 接口实现与父类型跳转](../Plan/Story/STORY-111-接口实现与父类型跳转.md)（唯一父项不变）；关联 [BUG-072](BUG-072-Java注解与依赖类跳转位置及导入绑定修复.md)、[CR-170](CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md)、[FEAT-013](../Plan/Feature/FEAT-013-设置中心与能力发现.md) 语言插件能力。
- **技术方案**：[LLD-BUG082](../LLD/LLD-BUG082-Java注解跳转verbatim路径与插件能力修复.md)。
- **验证记录**：[REPORT-BUG082](../Test/REPORT-BUG082-Java注解跳转verbatim路径与插件能力修复验证.md)。

## 1. 现象与根因（真实应用 + 真实 jdtls 复核）

用户项目 `D:\work\Trust.Service.Benefit`（Spring Boot + Lombok，JDK 17.0.16，本地仓库 `D:\devlop\maven\repo`）在编码区 `Ctrl+左键` 点击 `@SpringBootApplication` / `@EnableApolloConfig` / `@PostConstruct` / `@Slf4j` 或 `SpringApplication.run` 时提示未找到定义；编码区底部也未显示 Java 插件就绪。

根因链路（全部有现场证据）：

1. **项目根与目录项是 Windows verbatim 路径**：`create_project` 经 `std::fs::canonicalize` 后把 `\\?\D:\work\Trust.Service.Benefit` 写入 `project.rootUri`；`fs_perf_dir_page` 的条目 `path` 也是 `\\?\D:\...\BenefitApplication.java`。
2. **语言识别把 `\\?\` 中的 `?` 当作 URI 查询截断**：`src-tauri/src/commands/lsp/registry.rs::extension_of` 用 `path_or_uri.split('?').next()` 去掉 URI 查询，结果 `\\?\D:\...\BenefitApplication.java` 被截成 `\\`，扩展名为空 → `spec_for_path` / `language_id_for_path` 返回不支持；`lsp_status` 返回 `supported:false`，`lsp_navigate` 直接以 `unsupported` 提前返回（不进入 `get_or_start`、不写 `lsp-navigation.jsonl`），前端落入通用提示文案。
3. **真实应用复现**：隔离便携版中同一文件用 verbatim 路径调用 `lsp_status` 返回 `supported:false/unsupported`，换成干净路径 `D:\work\Trust.Service.Benefit\...` 立即返回 `supported:true / ready / lsp-java`；目录分页与 `list_projects` 实际返回 verbatim 路径。
4. **插件能力缺口（对照 openidea）**：
   - openidea Java 配置会在项目使用 Lombok 时自动把本地缓存中的 Lombok agent 加到 jdtls JVM（`-javaagent`），使 `@Slf4j/@Data/@Getter` 生成的成员可解析；本应用原实现没有注入 Lombok agent（项目 589 个源文件使用 Lombok）。
   - openidea 对 jdtls 首次导入等待较宽松（例如其 `READY_TIMEOUT=240s` / 导入重试 90s）；本应用 `initialize` 固定 30s、首次点击 `JAVA_IMPORT_WAIT` 仅 10s，冷缓存导入实测可达 30.8s，容易把仍在启动/导入误报成初始化超时或未找到定义；且首次请求若 10s 超时，原逻辑直接进入 `degraded`，不等待 `ServiceReady` 重绑。
   - 失败提示将 `unsupported`/`uninstalled` 等情况一律归为「请安装并配置插件」，掩盖真实原因。

真实 jdtls 探测（`Trust.Service.Benefit`，与应用一致的初始化参数）确认服务端本身可以解析：`@SpringBootApplication` 的 `@` 处 0 个目标、注解名处 1 个 `jdt://` 目标；`@EnableApolloConfig`、`@PostConstruct`、`@Slf4j`、`SpringApplication` 均返回 1 个目标。

## 2. 本次修复范围

| 编号 | 要求 |
| --- | --- |
| R-BUG082-01 | **路径识别鲁棒**：`extension_of`/`spec_for_path`/`language_id_for_path` 不得把 Windows verbatim 路径中的 `?` 当作查询串截断；URI（`jdt://`、`file://` 等）查询串处理保持不变。 |
| R-BUG082-02 | **路径出口规范化**：项目根（`list_projects` / 更新返回 / 默认项目）与文件列表、目录分页、搜索命中、目录树输出统一剥离 Windows `\\?\` / `\\?\UNC\` 前缀；已有数据库中的 verbatim 根只在读取时规范化，不破坏原数据；创建/更新项目写入干净路径。 |
| R-BUG082-03 | **Java 插件 Lombok 自动注入**（对齐 openidea）：项目使用 Lombok 时从受管插件目录、Maven 本地仓库或 Gradle 缓存的 `org.projectlombok:lombok` 中选择与本机 JDK 兼容的最新 `lombok-*.jar`，以 `-javaagent` 加入 jdtls 启动参数（jar 方式插在 `-jar` 前，脚本方式为 `--jvm-arg=`）；未使用 Lombok、找不到 jar、版本过旧或已有 javaagent 时不注入，不改变离线/禁构建脚本边界。 |
| R-BUG082-04 | **冷启动与导入等待鲁棒**（对齐 openidea）：Java `initialize` 超时 30s → 240s（其他语言维持 30s）；首次点击若在服务未就绪时返回空或超时，等待 `ServiceReady`（最多 30s）并重绑/重试原位与备用锚点（`@`/注解名），就绪后仍失败才按真实错误或未找到定义返回；未就绪且服务存活时返回 `indexing` 而非降级超时。 |
| R-BUG082-05 | **前端失败提示准确**：区分 `needs_config` / `indexing` / `degraded` / `uninstalled` / `unsupported` / 服务调用失败 / 已就绪未定位；提示保留「设置 → 插件管理」入口语义（沿用并行 CR-226 文案），不再把未安装/不支持/调用失败都笼统归为安装配置提示。 |
| R-BUG082-06 | **JDT 客户端能力补齐**：`initializationOptions.extendedClientCapabilities` 增加 `resolveAdditionalTextEditsSupport=true`（与 openidea 一致）；保持 `autobuild.enabled`、离线 Maven/Gradle、`generatesMetadataFilesAtProjectRoot=false` 等既有安全设置与「不启动用户项目、不执行构建脚本」边界不变。 |

## 3. 不做事项

- 不修改用户项目源码，不写项目根 `.project/.classpath/.settings`；不联网下载依赖/JDK，不执行 Maven/Gradle/wrapper 或用户代码。
- 不改数据库 schema、不改 LSP 只读白名单与外部依赖只读页签协议、不改其他 5 个语言插件语义、不改 Ctrl+Alt+B/Ctrl+U/右键菜单入口。
- 不引入 openidea 的 JDK 自动下载/完整运行调试系统；仅补齐与本次问题直接相关的路径、Lombok agent、导入等待与提示准确性。
- 不改页面布局/新增滚动容器（`UI-SCROLL-001` 不适用：无新增或调整滚动区域，仅文字提示与后端行为修复）。

## 4. 验收标准

- **AC-BUG082-01**：给定项目根/文件路径为 `\\?\D:\...\BenefitApplication.java`，`extension_of` 返回 `java`、`spec_for_path` 为 `lsp-java`、`language_id_for_path` 为 `java`；`jdt://...class?=...` 与 `file:///...java?rev=1` 仍正确。
- **AC-BUG082-02**：项目列表中历史 verbatim 根被返回为 `D:\work\Trust.Service.Benefit`；目录分页条目、搜索结果、目录树路径均不带 `\\?\`；新创建/更新项目保存干净路径；前端文件打开/保存/目录懒加载正常。
- **AC-BUG082-03**：真实应用隔离实例中 `lsp_status` 对 verbatim 与干净路径均返回 Java 插件就绪；`lsp_navigate` 对 `@SpringBootApplication` 的 `@` 点击经备用锚点返回 1 个 `jdt` 目标，干净路径返回 1 个 `jdt` 目标，并写入 `lsp-navigation.jsonl`（status ready / resultCount≥1 / targetSchemes 含 jdt）。
- **AC-BUG082-04**：使用 Lombok 的项目（深层 `src/main/java/...` 源码含 `import lombok`）启动 Java 插件时参数包含 `-javaagent:<最新兼容 lombok jar>`；项目未使用 Lombok 或未找到兼容 jar 时不注入；已有 javaagent 不重复。
- **AC-BUG082-05**：冷启动/导入未完成时首次点击不立即失败：`initialize` 允许 240s；未就绪且服务存活时等待 `ServiceReady` 并重试，返回 `indexing` 或就绪后结果；就绪后超时/未命中返回准确原因。
- **AC-BUG082-06**：前端 `tsc --noEmit` 通过；Rust 定向新增单测编译通过；既有编码区导航/插件配置不允许回归。
