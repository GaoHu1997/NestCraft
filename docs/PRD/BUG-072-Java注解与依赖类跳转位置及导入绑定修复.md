# BUG-072：Java 注解与依赖类点击无法跳转（点击锚点漂移 + 导入前文档绑定竞态）

- **类型 / 状态**：缺陷；**待验收（2026-12-29 用户明确「授权编码，按照推荐的来」，已实现并通过技术验证与真实 jdtls 探测；真实桌面点按与用户验收待执行）**。
- **归属**：[EPIC-004 项目文件与版本管理](../Plan/Epic/EPIC-004-项目文件与版本管理.md) → [FEAT-007 文件草稿与分支上下文](../Plan/Feature/FEAT-007-文件草稿与分支上下文.md) → [STORY-111 接口实现与父类型跳转](../Plan/Story/STORY-111-接口实现与父类型跳转.md)（唯一父项不变）。
- **关联基线**：[CR-170](CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md)、[LLD-CR170](../LLD/LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md)、[BUG-058](BUG-058-Java注解与依赖类符号跳转复发排查.md)、[UI-CR160-v2](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md)、[实现方案](../LLD/LLD-BUG072-Java注解跳转位置与导入绑定修复方案.md)。
- **来源**：2026-12-29 用户再次反馈「编码区还是有问题，Java 代码点击注解依旧不能跳转到注解类中，我看 openidea 是可以的，为什么我们不行，关于这块你先调研完毕，再给出方案」；调研后用户明确「授权编码，按照推荐的来」。

## 1. 根因（实测确认）

用与应用完全相同的 JDT.LS 启动参数、用户 JDK 17 与 Maven 配置，对 `D:\work\Trust.Service.Broker` 直接发 LSP 请求，确认两个叠加缺陷：

1. **点击锚点策略错误**：JDT.LS 对注解的 `@` 字符与注解名两个位置的 `textDocument/definition` 响应会随“文档是否已绑定到导入完成的 Java 项目”反转：
   - 项目导入完成后：注解名任意字符返回目标（依赖 JAR 返回 `jdt://…SpringBootApplication.class`，项目内注解返回源码位置），`@` 字符返回空；
   - 文档在项目导入完成前被 `didOpen`（位于 standalone 临时项目）时：注解名返回空，`@` 字符反而返回目标；导入完成后不重新绑定则本会话持续为空。
   我们原有实现前端 `adjustNavOffsetForAnnotation` + 后端 `adjust_position_for_annotation` 一律把 `@` 推进到注解名，且不做反向重试，在未导入绑定状态下必然失败。
2. **启动时机与导入绑定竞态**：jdtls 仅在首次悬停/点击时懒启动，随即 `didOpen` 并查询定义；冷启动导入约 10～14 秒，文档正好在导入完成前打开并绑定到 standalone 项目，JDT.LS 之后不会自动重绑，重试窗口只有 6 秒且 `lsp_status` 在 25 秒后强行标记 ready，进一步掩盖导入未完成状态；现有打开的便携版现场还观察到 `data/cache/lsp` 不存在、无本应用拉起的 java 进程，说明该次会话语言服务尚未启动，点击落入语法索引兜底（普通类可跳、注解与依赖类不可跳）。

## 2. 本次范围与边界

- 包含：
  1. 导航位置改为按点击原位置查询，空结果时仅对注解的另一个锚点（`@` ↔ 注解名首字符，支持限定名）重试一次；
  2. 打开含 Java 构建标记（`pom.xml`/`build.gradle(.kts)`/`settings.gradle(.kts)`/`build.xml`/`.classpath`）的项目时后台预热 jdtls；`(root, plugin)` 启动单飞；
  3. 以真实 `language/status = ServiceReady` 作为 Java 导入完成信号，去掉 25 秒强制 ready；`ProjectStatus OK` 不再单独视为全部就绪；未就绪时导航等待有界（10 秒）、重绑后重试，仍为空返回既有 `indexing` 状态与提示；
  4. Java 导入就绪后对导入前打开/修改过的文档执行 `didClose + didOpen` 重绑（保留版本号与正文）；
  5. 增加导航阶段诊断日志（`<data_root>/logs/lsp-navigation.jsonl`，1 MiB 轮转，不含源码正文、依赖内容与凭证）；
  6. Java 设置对齐：`updateBuildConfiguration=automatic`、`project.referencedLibraries=["lib/**/*.jar"]`、`references.includeDecompiledSources=true`、`import.generatesMetadataFilesAtProjectRoot=false`；保持 Maven 离线与禁止执行构建脚本/下载依赖的安全边界不变；
  7. 归属、方案、验证记录同步。
- 不包含：自动联网下载依赖、执行 `mvn`/`gradle` 或用户代码、开放在线解析开关（保持离线，缺包仍如实提示）；`.NET`/Python/C/C++ 的导入竞态另行评估；修改可见界面布局或新增可见文案（复用既有 `indexing` 状态与提示）。
- UI：不新增页面、布局、文案或交互控件；沿用 UI-CR160-v2 既有底部状态条/提示通道，无需新增 UI 设计稿。`UI-SCROLL-001` 不适用（本次未新增或调整任何滚动容器，无滚动条相关改动）。
- 数据：无持久化表结构变更，仅在 `<data_root>/logs/` 新增诊断日志文件；DB 不适用。

## 3. 验收标准

- **AC-BUG072-01（注解名点击）**：给定正常导入完成的 Maven Java 项目，在自定义注解、依赖 JAR 注解（如 `@SpringBootApplication`）、JDK 注解（如 `@PostConstruct`）的注解名任意字符 `Ctrl+左键`，打开正确目标（源码或 `jdt://` 只读反编译页签），不错误跳到同名类。
- **AC-BUG072-02（`@` 字符点击）**：在 `@` 字符上点击同一组注解同样能打开正确目标；项目导入前/后两种文档绑定状态都能命中（原位置为空时改查另一锚点，最多两次请求）。
- **AC-BUG072-03（项目导入竞态与重绑）**：冷启动/清空 `cache/lsp` 后首次点击 Java 注解时，语言服务被预热或按需启动，导入完成前打开过的文档在 `ServiceReady` 后重绑；导航等待有界且不误报普通“未找到定义”；不重复拉起多个 jdtls 进程。
- **AC-BUG072-04（状态如实）**：Java 导入未完成时 `lsp_status` 返回 `indexing` 与进度消息，不在固定 25 秒后伪装 `ready`；导入完成后恢复 `ready`；进程退出/初始化失败仍返回 `degraded` 及原因。
- **AC-BUG072-05（诊断可复核）**：每次导航在 `<data_root>/logs/lsp-navigation.jsonl` 留下一条记录，含 `rootHash`、相对文件、kind、点击位置、备用锚点、`serviceReadyBefore/After`、等待耗时、是否重绑、耗时、状态、结果数、目标 URI scheme、进程存活与消息；通过该记录可确认点击是否触发 LSP、命中的锚点与目标形态。日志不包含源码正文、依赖内容、凭证或绝对个人路径（仅相对路径或文件名）。
- **AC-BUG072-06（安全与回归）**：保持纯静态只读、会话级只读白名单、Maven/Gradle 离线、禁止 wrapper/构建脚本执行；普通类/方法跳转、实现/父类型/引用、Hover、外部只读页签链式跳转等既有行为不回归；语法索引降级路径保持可用。

## 4. 确认记录与遗留

- **确认记录**：2026-12-29 用户回复「授权编码，按照推荐的来」，授权在 FEAT-007 / STORY-111 / BUG-072 范围内修改正式源码并运行相关测试；不包含推送、发布或替换便携版。
- **遗留**：真实桌面（Tauri/WebView2）点按与逐场景视觉证据、用户项目端到端复跑、便携版替换与用户验收待执行；`java.import.generatesMetadataFilesAtProjectRoot=false` 是否对 m2e 导入完全阻止项目根 `.project/.classpath` 生成仍需在隔离夹具复核（探测时曾观察到生成，已清理）。
