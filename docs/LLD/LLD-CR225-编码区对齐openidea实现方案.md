---
id: LLD-CR225
type: lld
title: "编码区对齐 openidea 实现方案（图标、主题、文件树操作、查找、语法覆盖）"
status: 已实现（隔离验证通过；真实桌面与用户验收待执行）
created: 2026-12-30
---

# LLD-CR225：编码区对齐 openidea 实现方案

- 关联：[CR-225](../PRD/CR-225-编码区对齐openidea图标主题文件树与查找.md)、[STORY-253](../Plan/Story/STORY-253-编码区对齐openidea图标主题文件树与查找.md)、[UI-CR225](../UI/文档/UI-CR225-编码区对齐openidea设计.md)。
- 授权：用户 2026-12-30「授权先编码后落文档」，本方案在实现完成后按实际代码回填，与实际实现一致。

## 1. 当前实现与受影响模块

- `src/modules/editor/index.tsx`：CodeMirror 6 宿主、Compartment（语言/主题/字号）、保存/草稿、页签、导航、Markdown 阅读。
- `src/modules/editor/FileTree.tsx`：目录懒加载虚拟树（26px 固定行高）、右键菜单、新建/重命名/删除、内容搜索浮动层。
- `src/modules/editor/FileTypeIcon.tsx` + `file-types.ts`：原为 19 类文字字形图标（如 `TS`、`Py`）。
- `src/modules/editor/syntax.ts`：按扩展名异步加载 StreamLanguage/语言包，约 25 种。
- `src/api/fs-ops.ts` + `src-tauri/src/commands/fs_ops.rs`：新建文件/目录、重命名/移动、删除、存在性检查，限制在 root 内。
- 不改动：`navigation/**`（Ctrl+单击语义导航与 LSP 客户端）、`src-tauri/src/commands/lsp/**`（6 个语言插件、安装器、静态只读边界）、页签拖拽/关闭逻辑、自动保存/草稿保护、Markdown 阅读与知识库/办公文件树样式。

## 2. 方案与实现

### 2.1 图标体系

- 复制资产：`src/modules/editor/icons/assets/expui/**`（642 文件）与 `assets/openidea/**`（188 文件），共 830 个 SVG；原样复制 openidea `THIRD_PARTY_LICENSES.md` 作为归属与许可说明。
- 实现 `src/modules/editor/icons/index.tsx`：基于 openidea `ui/icons.tsx` 机制适配本项目——
  - `import.meta.glob(["./assets/expui/**/*.svg", "./assets/openidea/**/*.svg"], { query: "?raw", import: "default", eager: true })` 打包 SVG 原文；
  - `__ID__` 占位 + `useId` 生成实例唯一 id；单色图标（仅含 `#6c707e` 浅 / `#ced0d6` 深）改写 `currentColor`；彩色图标内联 light/dark 两组 `<g>`，`icons.css` 按 `html[data-theme="dark"]` 切换 `display`；
  - 导出 `fileIconName(fileName)`、`folderIconName(kind)`、`Icon`、`iconMarkup`、`symbolLetter` 等；`Icon` 增加 `data-icon={name}` 便于样式/测试定位；
  - 未引入 `clsx`，用本地 10 行类名拼接替代，避免新增依赖。
- `folder-icons.ts`：以路径启发式把目录分类为 `github` / `source` / `test` / `resources` / `testResources` / `package` / `plain`；`folderIconFor` 映射到 openidea 目录图标名。
- `FileTypeIcon.tsx`：改为取路径 basename 后 `<Icon name={fileIconName(name)} size={16} />`；保留组件 API，因此文件树、页签 `EditorTabs`、`GotoPopup` 自动切换为新图标；删除旧 `file-types.ts`。
- `FileTree.tsx`：文件行使用 `FileTypeIcon`，目录行使用 `<EditorIcon name={folderIconFor(node.path)} size={16}/>`，内联行使用 `fileIconName`；`CodeArea.css` 将旧 `.cda-tree-row svg { color: var(--muted) }` 收敛到 `.cda-chevron svg`，避免压过彩色图标。

### 2.2 目录树操作

前端（`FileTree.tsx` + `file-ops.ts` + `api/fs-ops.ts`）：

- 模块级文件剪贴板 `getFileClipboard()/setFileClipboard()`（`FileClipboardEntry { mode, path, name, isDir }`），跨组件重挂载保留会话内剪切板。
- `copyNameCandidate(name, isDir, index)`：`name` / `name - 副本` / `name - 副本 2`…；`nextAvailableName` 通过 `fs_path_exists` 最多尝试 200 个候选。
- `performPaste(targetDir)`：校验目录不得粘贴到自身或子目录、剪切到原目录直接清空剪贴板；复制调 `fs_copy_path`、剪切调 `fs_rename`；成功后 `tree.removeSubtree` + `tree.refreshParents([...])` 原位刷新、选中并聚焦新路径、toast 结果；月剪切时调用 `onPathRenamed(from, to)` 让 `CodeArea` 更新已打开页签路径；使用 `generation` 令牌避免旧项目异步结果污染新会话。
- `absolutePath(rel)`：节点路径若已是绝对路径（盘符/UNC/前导 `/`）原样返回，否则与 root 拼接；`copyNodeText` 用 `navigator.clipboard.writeText`，失败回退隐藏 textarea + `execCommand("copy")`，toast 反馈。
- 右键菜单（`menuEntries`）按文件/目录/根区域区分；新增 `cut/copy/paste/copyAbs/copyRel/copyName/reveal/reload/collapseAll` 分支；根菜单新增粘贴与全部折叠；`collapseAll` 遍历 `tree.nodes` 置 `expanded=false` 并 `publish()`。
- 键盘：树容器 `onKeyDown` 在输入框外处理 Ctrl/Cmd+C（Shift 时复制绝对路径）、Ctrl+X、Ctrl+V，沿用 F2/Delete/F5/方向键/Enter；与页签/编辑器快捷键互不冲突（作用域为树容器焦点）。
- 菜单项受 `disabled` 支持（无剪贴板时粘贴禁用）；避免使用组件库不存在的图标名（剪切/粘贴不传 icon，防止缺失告警）。

后端（`src-tauri/src/commands/fs_ops.rs`，注册于 `src-tauri/src/lib.rs`）：

- `fs_copy_path(root_uri, from_rel, to_rel)` → `copy_path_sync`：复用 `resolve`（`ensure_under` 越界校验、拒绝符号链接）；源必须存在、目标不得已存在、目标父目录必须存在；目录递归复制使用 `VecDeque` 迭代 + `symlink_metadata` 拒绝任何符号链接，最多 `COPY_MAX_ENTRIES = 50_000` 项；禁止目标位于源目录内部（canonicalize 后比较）；失败时清理半成品目录；文件用 `std::fs::copy`。
- `fs_reveal_path(root_uri, rel_path)` → `reveal_path_sync`：校验路径存在并在 root 内；剥离 Windows `\\?\` 前缀；Windows 通过 `CommandExt::raw_arg` 向 `explorer.exe` 直接传 `/select,"<abs>"`（兼容含空格/中文路径），macOS `open -R <abs>`，其他 Unix `xdg-open <dir>`；`spawn` 失败返回中文错误。
- 单测（`#[cfg(test)]`）：`copy_file_and_directory_tree_succeeds`、`copy_path_rejects_existing_descendant_and_escape` 覆盖文件/递归目录、重名拒绝、父目录缺失、源缺失、复制目录到自身/子目录拒绝、跨根越界。

### 2.3 编辑器主题与语法样式

- 新增 `src/modules/editor/editor-theme.ts`：
  - `HighlightStyle.define` 将 Lezer 标签映射到 `--syn-*` CSS 变量（关键字/字符串/注释/数字/类型/函数/注解/属性/内建/标签/链接/正则/diff 等），机制同 openidea `cm/highlight.ts`，色值取 Islands Light/Dark。
  - `editorTheme(mode)` 返回 `[syntaxHighlighting(editorHighlightStyle), EditorView.theme({...}, { dark: mode === "dark" })]`；为每个编辑器实例注入 `--syn-*`、`--ed-*` 变量并定义 scroller/content/cursor/selection/activeLine/matchingBracket/gutter/lineNumbers/fold/placeholder/indent guides/search panel/search match/tooltip/autocomplete 样式。
  - 将原 `oneDark` 替换为 `editorTheme(themeRef.current)`，仍经 `themeComp.reconfigure` 切换；未缓存语言与字号 Compartment 保持不变。
- 新增 `src/modules/editor/indent-guides.ts`：`ViewPlugin` 对 `visibleRanges` 每行计算缩进列（空格/制表符按 tabSize 对齐），空行取上下最近非空行较小层级，行装饰 `.cm-ed-guides` 用 CSS `repeating-linear-gradient` 画参考线；样式变量 `--ed-guide-levels/--ed-guide-step`。`DocChanged/viewportChanged/tabSize 变化` 时重算。
- `CodeArea.css`：删除与主题冲突的旧 `.cm-editor`/`.cm-gutters` 背景覆盖；增加 `.cda` 级 `--cda-*` 变量（浅/深）并用于页签选中、文件树悬停/选中、查找面板高亮/计数；新增 `.cda-find*` 查找面板样式。原有虚拟树 26px 行高、gutter/sidebar 宽度与响应式规则不变。
- `index.tsx`：在 `basicSetup` 后追加 `indentGuides` 扩展；注释更新为 Islands 浅深主题。

### 2.4 项目内查找与文件内查找

- 文件内查找：复用 `basicSetup` 的 `searchKeymap` / search panel（Ctrl+F/Ctrl+H），仅通过主题样式 `.cm-panel.cm-search`、`.cm-searchMatch` 定制外观；匹配高亮、当前匹配、替换、关闭行为由 CodeMirror 原生提供。
- 项目内查找（`FileTree.tsx`）：
  - 状态：`searchOpen/query/searchedQuery/hits/searchInfo/searching/searchInputRef`；打开时文件树容器 `hidden={searchOpen}` 但保持挂载，ResizeObserver 依赖增加 `searchOpen` 以便关闭查找后重新测量虚拟树高度。
  - 使用既有 `perf.searchStart/searchPoll/cancel` 后端流式搜索，保留取消/部分范围/失败保留结果语义；`runSearch` 记录 `searchedQuery` 用于高亮与空态区分。
  - `hitGroups` 按 `hit.path` 分组（保持首次出现顺序），计算相对路径、目录、文件名；组头吸顶；每行点击调用 `onLocateFile(path, lineNo)`，`CodeArea` 传入 `locateTargetRef.current(p, line)` 复用既有定位/高亮逻辑（`.cda-line-hl`），没有回调时回退打开文件。
  - `highlightQueryNodes` 大小写不敏感拆分匹配片段输出 `<mark class="cda-find-mark">`，每行最多 80 个标记避免极端行开销。
  - 空状态区分：搜索中「正在搜索…」、无结果「没有找到匹配项」、未搜索展示操作引导。

### 2.5 语法高亮覆盖与插件核对

- `syntax.ts`：新增扩展名映射与懒加载器：
  - 真实语言包：`@codemirror/lang-html`（`html()` 支持内嵌脚本/样式，Vue 继续用该映射）、`@codemirror/lang-css`（`css()`），替换原 XML 模式对 HTML/CSS 的近似高亮；
  - StreamLanguage 模式新增：Ruby、Lua、Perl、R、Julia、Haskell、Clojure、Dart、Objective-C、Objective-C++、F#、OCaml、Groovy、Protobuf、Diff/Patch、HTTP、VB、Swift、Erlang、Sass、Stylus、CMake（连同既有 Java/C#/C/C++/Kotlin/Scala/Go/Rust/YAML/XML/SCSS/LESS/SQL/Shell/PowerShell/TOML/Properties/Dockerfile 等共 47 种模式 / 109 个后缀映射）；加载失败回退空扩展，保持编辑器可用。
- 语言分析插件核对（未改动）：`src-tauri/src/commands/lsp/registry.rs` 的 6 个插件为 Java JDT.LS、.NET csharp-ls、TS/JS/Vue vtsls+Volar、Python basedpyright、HTML/CSS vscode-langservers、C/C++ clangd，均为轻量静态语言服务器，与 openidea 的选择一致；JDT 内存自动构建配置 `autobuild.enabled=true` 仅用于静态 Classpath 索引，不执行 Maven/Gradle 构建脚本或启动用户项目。本轮不新增语言服务器、不更改安装器与静态只读边界。

## 3. 安全、兼容与依赖

- 文件操作全部限制在项目根内：复用 `ensure_under` + `resolve`；新增复制拒绝符号链接（源与递归内全部项）、限制 5 万项目；`fs_reveal_path` 仅启动系统文件管理器定位，不经过 shell：Windows 用 `raw_arg` 传 `/select,"<路径>"`，macOS/Linux 用独立参数。
- 根目录不可删除；切根/卸载后通过 `generation` 忽略旧操作结果；未改动保存/草稿保护。
- 依赖：全部使用已有依赖（`@codemirror/lang-html`、`@codemirror/lang-css`、`@codemirror/legacy-modes`、`@codemirror/language`、`@lezer/highlight` 已在 `node_modules`/lockfile 中，未修改 `package.json`/lockfile）；无 DB 变更、无迁移。
- 兼容：`FileTypeIcon` 对外 API 不变；`FileTree` 仅新增可选属性 `onLocateFile`；`fs_ops` 既有命令签名不变；`FileContextMenu` 未改。
- 回退：如需回退本轮，撤销 `src-tauri/src/lib.rs` 两个命令注册、移除新文件与 `icons/` 目录、恢复 `file-types.ts` 与旧 `FileTypeIcon` 即可；无数据迁移与不可逆状态。

## 4. 实现步骤与文件清单

1. 复制图标资产与许可 → 实现 `icons/index.tsx`、`icons.css` → 改造 `FileTypeIcon`、`FileTree` 图标与 `CodeArea.css`。
2. 后端 `fs_copy_path`/`fs_reveal_path` + 注册 + 单测 → 前端 `api/fs-ops.ts` → `file-ops.ts` 剪贴板/候选名/写剪贴板 → `FileTree.tsx` 菜单、处理函数、快捷键。
3. `editor-theme.ts` + `indent-guides.ts` → `index.tsx` 接入 → `CodeArea.css` 主题变量与查找样式。
4. `FileTree.tsx` 查找面板分组/高亮/定位 → `index.tsx` `onLocateFile` 接线 → `CodeArea.css` `.cda-find*`。
5. `syntax.ts` 语言覆盖扩展。
6. 验证：`npm run build`、`tsc --noEmit`、`cargo check --lib [--tests] --offline`、`node scripts/verify-cr225-editor.mjs`。
7. 回填 PRD/UI/Story/LLD/Report/需求汇总/导航/设计资源索引。

## 5. 验证、交付与未验证项

- 见 [REPORT-CR225](../Test/REPORT-CR225-编码区对齐openidea验证.md)：隔离组件验证 49/49、0 页面异常、10 图（含深浅主题、查找分组、定位行、右键菜单、滚动三态）；`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` exit 0。
- 未验证：Rust 新单测二进制未能在本机完成链接（`cargo test` 900s 超时，未执行）；真实 Tauri/WebView2 下 `fs_reveal_path` 打开资源管理器、系统剪贴板写入、原生字体渲染；真实 LSP 进程与 Ctrl+单击点按（沿用既有实现，本轮未回归）；窄屏 390 与逐像素对照；用户验收。未提交、未打包、未发布。

## 6. 未决项、假设与变更记录

- 假设：`rootUri` 与目录项 `path` 可能为绝对路径或相对路径，前端 `absolutePath`/`displayRelative`/`folderIconFor` 均做兼容；真实后端 `fs_perf_dir_page` 返回路径形态由既有实现保证。
- 未决：目录拖拽移动、多选批量操作、更多语言 LSP 插件（如 rust-analyzer）如需补充另开 CR；真实桌面验收后可登记缺陷跟进。
- 变更记录：2026-12-30 初版，随 CR-225 实现回填。
