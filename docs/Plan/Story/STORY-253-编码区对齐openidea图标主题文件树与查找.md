---
id: STORY-253
type: story
title: "编码区对齐 openidea：文件图标、代码展示样式、目录树操作、项目查找与语法覆盖"
parent: FEAT-007
---

# STORY-253：编码区对齐 openidea（图标、主题、文件树操作、查找与语法覆盖）

- 类型：用户故事
- 所属 Feature：[FEAT-007 文件草稿与分支上下文](../Feature/FEAT-007-文件草稿与分支上下文.md)
- 需求：[CR-225](../../PRD/CR-225-编码区对齐openidea图标主题文件树与查找.md)
- 来源与确认依据：用户 2026-12-30 要求「编码区左侧文件树、右侧代码展示区完全仿照 openidea，包括目录树操作、代码样式、插件等；可以搜索代码、代码高亮、Ctrl+单击穿透到实际类；插件可用 openidea 的轻量化版本但需完整；不需要启动项目，需要编译则加编译；文件类型图标也按 openidea 来」，并明确「授权先编码后落文档」。
- 负责人：主代理；优先级：P1；状态：**待验收**（已实现并通过隔离组件验证，真实桌面/资源管理器/LSP 交互与用户验收待执行）；依赖既有 CR-090/094/127/132/160/170/BUG-072。
- 设计：[UI-CR225-v1](../../UI/文档/UI-CR225-编码区对齐openidea设计.md)；方案：[LLD-CR225](../../LLD/LLD-CR225-编码区对齐openidea实现方案.md)；验证：[REPORT-CR225](../../Test/REPORT-CR225-编码区对齐openidea验证.md)。
- 数据设计：DB 不适用。本轮仅扩展本地文件复制/定位命令与前端展示，不新增持久化结构或迁移。
- 关联说明：Ctrl+单击语义导航沿用既有 STORY-103/111 实现，本轮不重写；本轮新增文件树操作命令 `fs_copy_path`、`fs_reveal_path` 挂在既有 `commands/fs/ops.rs`。

## 本次包含

- 编码区文件树、页签、跳转选择器使用 openidea expui/openidea SVG 图标（含浅/深变体、目录角色图标）。
- 文件树补全：剪切/复制/粘贴、复制绝对/相对路径与文件名、资源管理器定位、从磁盘重新加载、全部折叠及对应快捷键。
- 编辑器 IntelliJ Islands 浅/深主题、Lezer 语法配色、缩进参考线、gutter/选区/当前行/折叠/查找面板样式、页签与文件树选中配色。
- 项目内分组查找、命中高亮、命中计数、点击定位到行；文件内 Ctrl+F 样式与高亮。
- 语法高亮覆盖扩展到 47 种语法模式（109 个后缀）；保留既有 6 个轻量静态 LSP 插件。

## 不包含

- 多选批量操作、目录拖拽/文件夹标记、文件模板、重构/安全删除；新增 LSP 插件；项目运行/调试；页签与其他编码区既有交互语义变更；DB/配置/打包发布。

## 验收标准

- **AC-STORY-253-CR225-01（文件与目录图标）**：给定含常见语言文件、未知扩展名文件、`.github`、`src/main/java`、`src/test/java`、`src/main/resources` 的项目，当在编码区文件树、页签或跳转选择器中展示文件/目录，则按 openidea 映射显示对应内联 SVG 图标（`app.ts`→TypeScript、`README.md`→Markdown、未知→unknown、`.github`→GitHub 目录、源码根→source 目录），深色主题切换为 `_dark` 变体，浅色显示 light 变体。
- **AC-STORY-253-CR225-02（目录树右键菜单与快捷键）**：给定文件树中的文件/目录/空白区域，当打开右键菜单，则文件包含「在编辑器中打开/剪切/复制/复制绝对路径/复制相对路径/复制文件名/重命名/删除/在资源管理器中显示/从磁盘重新加载」，目录额外包含新建文件/新建文件夹/粘贴，空白区域包含新建文件/新建文件夹/粘贴/全部折叠/刷新；快捷键 Ctrl+C/X/V、Ctrl+Shift+C、F2、Delete、F5 与菜单语义一致。
- **AC-STORY-253-CR225-03（复制/剪切/粘贴与安全边界）**：给定已复制文件或目录，当在目标目录粘贴，则同名冲突自动改用「名称 - 副本」序号名、不覆盖已有文件；目录不可粘贴/移动到自身或子目录；剪切粘贴后页签路径随 `onPathRenamed` 更新；后端拒绝越界、符号链接、源不存在、目标已存在、目标父目录不存在，复制目录递归且限制 50,000 项；根目录不可删除。
- **AC-STORY-253-CR225-04（代码展示样式与主题切换）**：给定浅色/深色主题，当打开 Java/TypeScript 等源码文件，则编辑器背景分别为 Islands Light `#ffffff` / Islands Dark `#191a1c`，文字主色 `#080808` / `#bcbec4`，行号 gutter、当前行、选区、括号匹配按主题着色，Java 关键字/字符串/注释显示 `#0033b3`/`#067d17`/`#8c8c8c`（浅）或 `#cf8e6d`/`#56a8f5` 等 Darcula 色，缩进行渲染参考线，页签选中色为 `#e3ebfe`/`#2e4d89`，主题切换无需重新打开文件。
- **AC-STORY-253-CR225-05（文件内搜索）**：给定编辑器中的文本文件，当按 Ctrl+F 输入关键字并回车，则显示 IntelliJ 风格搜索/替换面板并高亮全部匹配、当前匹配突出显示；Esc 关闭。
- **AC-STORY-253-CR225-06（项目内分组查找与定位）**：给定项目内多个文件含相同关键词，当打开查找面板输入关键词并搜索，则结果按文件分组、组头显示文件图标/文件名/相对目录/命中数、命中行显示行号与关键词高亮，状态显示已检查文件数与命中总数；点击命中结果打开对应文件并定位高亮到命中行；取消/清空/关闭/Esc 状态保持正确。
- **AC-STORY-253-CR225-07（语法覆盖与语言插件）**：给定新增语言/格式文件（如 `.rb`/`.lua`/`.swift`/`.proto`/`.cmake`/`.html`/`.css` 等），当打开文件，则按对应语法高亮模式渲染且延迟加载失败不阻塞编辑器；既有 6 个语言插件与 Ctrl+单击语义导航入口、配置入口不被破坏。
- **AC-STORY-253-CR225-08（滚动条与构建/验证）**：给定项目查找结果区内容溢出，当实际滚动时显示滚动条且宽度不变，停止约 700ms 后隐藏，初始静止隐藏（`UI-SCROLL-001`）；`npm run build`、`npx tsc --noEmit`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 通过；隔离组件验证 `node scripts/verify-cr225-editor.mjs` 全部通过并保存浅/深截图与滚动动态证据。

## 方案与实现位置

- 方案：LLD-CR225。
- 前端：`src/modules/editor/icons/`（图标解析与资产、THIRD_PARTY_LICENSES.md）、`folder-icons.ts`、`FileTypeIcon.tsx`、`file-type-icon.css`、`editor-theme.ts`、`indent-guides.ts`、`syntax.ts`、`FileTree.tsx`、`file-ops.ts`、`CodeArea.css`、`index.tsx`；删除旧 `file-types.ts` 文字字形表。
- 后端：`src-tauri/src/commands/fs_ops.rs`（`fs_copy_path`、`fs_reveal_path` 与单测）、`src-tauri/src/lib.rs`（命令注册）。
- 验证：`scripts/verify-cr225-editor.mjs`、`scripts/cr225-harness/`；结果 `docs/Test/cr225-software-results.json`，截图 `docs/Test/screenshots/cr225-software/`。

## 验证结果

见 [REPORT-CR225](../../Test/REPORT-CR225-编码区对齐openidea验证.md)：隔离组件验证 **49/49、0 页面异常、10 图**；`npm run build` exit 0；`cargo check --lib --offline` exit 0；`cargo check --lib --tests --offline` exit 0。`cargo test --lib commands::fs::ops` 本机链接超 900 秒未完成（未执行）；真实 Tauri/WebView2、资源管理器与剪贴板原生行为、真实 LSP 点按及用户验收未执行。

## 验收结论及依据

**待验收**：实现完成、隔离验证与编译检查通过；待真实桌面环境与用户验收。未提交、未打包、未发布。
