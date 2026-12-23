# STORY-023 插件主配置与路径规范化工作包

- projectId: NestCraft；featureId: FEAT-013；维护编号 BUG-STORY023-CONFIG-20261222。
- 授权：2026-12-22 用户「授权编码修复插件相关问题」。仅设置插件配置、关联配置解析、回归及文档；不修改导航、构建策略、依赖、用户配置文件或发布产物，不推送/发布。
- 基线：HEAD a34348ddab438dff4f7c472e6d6f96c539ec9160，工作区有大量无关改动，全部保留。
- 来源：STORY-023 CR-170 AC-05～07；本增量修正重复配置，不撤销显式保存要求。
- DB：复用 plugins/lsp-configs.json，键不变；不做自动落盘迁移，旧值在读取/保存时规范化。

## 验收与方案（先设计后实现）

1. CFG-01：\\\\?\\、//?/ 的盘符及 UNC 路径在草稿、保存、返回值及安装路径展示中规范化；不破坏正常 UNC、POSIX 和非路径字段。
2. CFG-02：Java 基础表单只展示 JDK 与 Maven settings.xml，仓库/安装目录/Gradle/内存移入默认折叠高级覆盖；高级错误自动展开。显式覆盖保留兼容，但必须有清晰优先级提示。
3. CFG-03：扫描只填主配置，不再把 settings 内派生仓库复制成独立覆盖；扫描不覆盖已有非空用户草稿。Maven 仓库解析与实际启动共用同一解析器，优先级为显式高级仓库 > user settings > global settings，无内容时可继续查 global；不猜测 ~/.m2、不调用 Maven/Gradle、不联网补包。配置不可读须报错。
4. CFG-04：审查全部八插件。四个可配置插件保留独立可选参数：.NET SDK 与 NuGet 是独立输入，Python 解释器与 extraPaths 分别定义环境与附加源，clangd 编译数据库与驱动是独立输入；不把它们设为必填。TS/Web、Office、语义模型不新增配置。共同路径清理覆盖四个可配置插件，extraPaths 按列表处理。
5. CFG-05：UI-SCROLL-001 / UI-CR049-v1：列表/详情抽屉保持实际滚动显示、停止700ms隐藏、嵌套隔离和输入草稿/选区保持，不修改滚动样式或宽度。

## UI 准入与验证

- 可视基准：../UI/editor-lsp-cr160/index.html 的 2026-12-22 主配置增量（UI-CR160-v3-config），公开入口仍为 ../UI/仿真原型UI.html?design=editor-lsp。
- 正式源码修改前已更新可视原型并运行 verify-cr160-design.mjs：最终 27/27、0错误；已查看生成的浅色 Java 配置截图，主配置与折叠覆盖可见。现有卡片窄按钮问题不作为本增量修复。
- 状态覆盖：未配置/已配置、主配置/高级展开、字段错误、扫描草稿与保存反馈、浅深/窄屏。无权限/加载继承原行为，未完成全部对照不得报视觉通过。
- 实现文件：src/modules/settings/{SettingsPlugins.tsx,pluginStore.ts,pluginConfigPaths.ts}；src-tauri/src/commands/lsp/config.rs；定向测试。
- 验证计划：路径纯函数单测、Rust配置回归与编译、既有组件回归；真实桌面及完整同条件视觉与动态证据未做前保持未验证。
- 当前状态：已实现，技术验证通过，待用户验收（2026-12-22）。前端路径单测 4/4、CR-160 设计 26/26、CR-170 组件 21/21、tsc 通过；Rust 配置模块隔离测试 6/6。完整 `cargo check --lib` 被 `review_artifacts.rs` 的工作区既有/并行字段错误阻断；真实桌面、完整同条件视觉/动态对照与用户验收未执行。详见 [验证记录](../Test/REPORT-STORY023-插件主配置与路径规范化验证.md)。
