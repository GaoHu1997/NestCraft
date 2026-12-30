---
id: UI-CR225
type: ui
title: "编码区对齐 openidea 设计（文件图标、代码展示样式、目录树菜单与项目查找）"
status: 已实现（随 CR-225 先编码后落文档；隔离组件验证通过；真实桌面视觉对照待验收）
created: 2026-12-30
version: UI-CR225-v1
---

# UI-CR225：编码区对齐 openidea 设计（v1）

- 关联：[CR-225](../../PRD/CR-225-编码区对齐openidea图标主题文件树与查找.md)、[STORY-253](../../Plan/Story/STORY-253-编码区对齐openidea图标主题文件树与查找.md)、[LLD-CR225](../../LLD/LLD-CR225-编码区对齐openidea实现方案.md)。
- 对照基准：openidea（Apache-2.0）的 IntelliJ/PyCharm "Islands" 浅色与深色方案、expui/openidea 图标体系、Find in Files 与 Project View 菜单组织。只对接配色/图标资产/交互组织，不复用其界面产品名称。
- 可查看视觉基准与实现证据：`docs/Test/screenshots/cr225-software/`（真实 `CodeArea` 组件 + 模拟 IPC 的隔离渲染）。因用户授权「先编码后落文档」，本轮未另建独立静态原型；以下设计为编码前依据的书面化，并与实际实现及截图一致。
- 适用主题/视口：浅色、深色；1440×900 验证。窄屏（390）由既有 CR-125/CR-127 抽屉与栏宽规则承接，本轮新增查找面板与菜单沿用同一侧栏容器；窄屏截图未单列（未验证项）。
- 唯一公开原型入口仍为 [仿真原型UI.html](../仿真原型UI.html)；本 CR 不改动原型入口。

## 1. 文件与目录图标

- 资产：`src/modules/editor/icons/assets/expui/**` 与 `assets/openidea/**`（openidea expui 图标集及补充图标，许可与版权见 `src/modules/editor/icons/THIRD_PARTY_LICENSES.md`）。
- 渲染：`<Icon name>` 内联 SVG；单色图标改写为 `currentColor`；彩色图标同时内联 light / dark 两套，`oe-light` 默认显示，`html[data-theme="dark"]` 下显示 `oe-dark`；元素 id 按实例加前缀避免引用冲突。
- 文件类型映射顺序：精确文件名（`package.json`、`pom.xml`、`Dockerfile`、`Cargo.toml`、`README` 等）→ 名称模式（`*.config.ts`、`tsconfig*.json`、`license*` 等）→ 双扩展名（`gradle.kts` 等）→ 扩展名 → 代码类兜底/未知文件。
- 验证到的映射示例：`app.ts`→`file-ts`、`README.md`→`file-md`、`notes.unknownext`→`file-unknown`、`src`→`folder`、`.github`→`folder-github`、`src/main`/`src/main/java`→`folder-source`、`src/test/java`→`folder-test`、`src/main/resources`→`folder-resources`、源码根内子目录→`package`。
- 使用位置：编码区文件树（文件/目录/内联新建行/重命名行）、编辑区页签、跳转目标选择器（`GotoPopup`）。知识库/办公项目树继续使用其既有 `components/file-type-icon`，不受本轮影响。

## 2. 代码展示样式（IntelliJ Islands）

### 2.1 编辑器结构

- 编辑器岛屿背景：浅色 `#ffffff`，深色 `#191a1c`；正文主色浅色 `#080808`，深色 `#bcbec4`。
- 行号 gutter：背景同编辑器、右侧 1px 分隔线（浅 `#ebecf0` / 深 `#26282c`），行号右对齐、等宽数字、最小宽度 32px；当前行号在浅色 `#767a8a`、深色 `#a1a3ab`，更明显。
- 当前行底色：浅 `#f5f8fe`，深 `#1f2024`（gutter 与正文同步）。
- 选区：浅 `#a6d2ff`（失焦 `#c9e3ff`），深 `#214283`（失焦 `#1d3460`）；括号匹配浅 `#93d9d9` / 深 `#43454a`，不匹配用危险色。
- 光标 2px 竖线，浅 `#000000` / 深 `#ced0d6`；关闭连字，等宽字体沿用 `Consolas, "Cascadia Mono", "JetBrains Mono", monospace`。
- 缩进参考线：可见行按缩进层级绘制细竖线（`--ed-indent-guide`：浅 `#ebecf0` / 深 `#323438`），空行继承相邻行较小层级保持连续，不新增 DOM 节点。
- 折叠占位、选中匹配（`--ed-selection-match`）、补全浮层：白/深色卡片与边框，补全选中项使用强调蓝。

### 2.2 语法配色（Lezer 标签 → `--syn-*`）

| 语义 | 浅色（Islands Light） | 深色（Islands Dark） |
| --- | --- | --- |
| 关键字 keyword | `#0033b3` | `#cf8e6d` |
| 字符串 string | `#067d17` | `#6aab73` |
| 注释 comment | `#8c8c8c`（斜体） | `#7a7e85`（正常） |
| 数字 number | `#1750eb` | `#2aacb8` |
| 类型 type | `#000000` | `#bcbec4` |
| 函数定义 function | `#00627a` | `#56a8f5` |
| 函数调用 function-call | `#080808` | `#bcbec4` |
| 属性/常量 property/constant | `#871094` | `#c77dbb` |
| 内建 builtin | `#000080` | `#8888c6` |
| 注解/装饰器 annotation/decorator | `#9e880d` | `#b3ae60` |
| 标签 tag | `#0033b3` | `#d5b778` |
| 属性名 attribute | `#174ad4` | `#bcbec4` |
| 链接 link | `#006dcc` | `#548af7` |
| 正则 regexp | `#264eff` | `#42c3d4` |
| 无效 invalid | `#f50000` | `#f75464` |

Markdown 标题加粗、斜体/删除线、链接下划线、行内代码、diff 增删改颜色同表映射。颜色变量挂在每个编辑器实例上，浅/深主题通过 Compartment 重配，切换 `html[data-theme]` 即刻生效，不影响已打开页签与草稿。

### 2.3 页签、文件树与查找面板

- 页签条背景与编辑器岛屿一致，底部边框浅 `#e9eaee` / 深 `#26282c`；选中页签浅蓝底 `#e3ebfe`、边框 `#a7c5ff`，深色底 `#2e4d89`、边框 `#4e6fbd`；页签图标使用文件类型 SVG。
- 文件树行高保持 26px 虚拟滚动；悬停底色浅 `rgba(0,0,0,.035)` / 深 `rgba(255,255,255,.045)`；选中行浅 `#d0dffe` / 深 `#2a4371`，延续整行高亮。
- 文件内查找面板（Ctrl+F/Ctrl+H）：置于底部面板区，浅底 `#f7f8f9` / 深底 `#212326`，12px 字体；文本框/按钮为轻描边圆角控件；命中高亮浅 `#fcd47e` / 深 `#114957`，当前命中浅 `#f2bf57` / 深 `#165e70`。

## 3. 目录树菜单与状态

### 3.1 菜单项（与 openidea Project View 对齐）

- 文件节点：在编辑器中打开；剪切；复制；复制绝对路径；复制相对路径；复制文件名；重命名；删除（危险色）；在资源管理器中显示；从磁盘重新加载。
- 目录节点：新建文件；新建文件夹；剪切；复制；粘贴（剪贴板为空时禁用）；复制绝对路径；复制相对路径；复制文件名；重命名；删除；在资源管理器中显示；从磁盘重新加载。
- 空白/根区域：单击打开（开关，仅当宿主提供切换回调）；新建文件；新建文件夹；粘贴；全部折叠；刷新。
- 菜单沿既有 `FileContextMenu`：指针处出现并夹紧视口、196px 最小宽、380px 最大高、键盘 ↑↓/Enter/Esc、点击外部关闭；滚动按 `UI-SCROLL-001` 显示后约 700ms 隐藏。

### 3.2 交互与状态

| 状态/操作 | 表现 |
| --- | --- |
| 复制/剪切 | 记录内部文件剪贴板（模式、路径、名称、是否目录）；不写系统文件剪贴板，不闪烁提示 |
| 粘贴到目录/根 | 目标为目录本身或文件父目录；重名按「名称 - 副本」「名称 - 副本 2」自动改名（从原名称起查找 200 个候选）；复制调用 `fs_copy_path`，剪切调用 `fs_rename` 并清除剪贴板；成功后刷新目标/来源目录并选中新路径，toast 提示目标路径 |
| 目录粘贴到自身/子目录 | 拒绝并 warning 提示「不能将目录移动或复制到其自身或其子目录中」 |
| 剪切到原目录 | 清除剪贴板并提示「已在当前目录，无需移动」 |
| 复制绝对/相对路径/文件名 | 写入系统剪贴板，toast 显示实际复制内容；失败提示系统剪贴板不可用 |
| 在资源管理器中显示 | 调用 `fs_reveal_path`，Windows 资源管理器 `/select,` 定位，macOS `open -R`，Linux `xdg-open`；失败 toast 错误原因 |
| 从磁盘重新加载 | 重新读取目标目录（文件取其父目录） |
| 全部折叠 | 折叠所有已展开目录，回到根可见行 |
| 重命名/新建 | 行内输入、自动聚焦并预选主名、Enter 提交/Esc 取消、重名与非法字符提示、失败保留输入并展示原因 |
| 删除 | 二次确认；目录只允许删除空目录，非空提示保留原状 |
| 加载中/失败/空目录 | 沿用既有：加载提示、失败保留上次结果并提供重试、空态 Empty |
| 深/浅主题 | 菜单、toast、图标、树选中与焦点描边随主题切换 |

### 3.3 快捷键

| 场景 | 按键 | 行为 |
| --- | --- | --- |
| 树聚焦且非输入 | Ctrl+C | 复制选中节点 |
| 同上 | Ctrl+Shift+C | 复制选中节点绝对路径 |
| 同上 | Ctrl+X | 剪切选中节点 |
| 同上 | Ctrl+V | 粘贴到选中目录或选中文件父目录（无选中则根） |
| 同上 | F2 / Delete / F5 | 重命名 / 删除确认 / 刷新已加载目录 |
| 编辑器 | Ctrl+F / Ctrl+H | 文件内查找 / 替换面板 |
| 编辑器 | Ctrl+S / Ctrl+L | 既有保存 / 发送到 AI，不变 |

## 4. 项目内查找面板（Find in Files）

- 触发：文件树头部放大镜按钮（`aria-label="搜索文件内容"`），再次点击关闭；打开时文件树主体隐藏，查找面板占满侧栏。
- 输入行：搜索图标 + 输入框（占位「在项目中查找」）+ 清空按钮（仅有输入时）+ 搜索/取消按钮；Enter 搜索，Esc 关闭；输入法组合输入期间不误触发。
- 状态行：搜索中/完成/已取消/失败/部分范围说明 + 命中总数（如「4 处匹配」）；搜索进行中可取消并保留已返回结果。
- 结果列表：按文件分组；组头吸顶，显示文件类型图标、文件名、相对目录、命中数胶囊；命中行显示右对齐行号与代码行，关键词高亮标记（每行最多 80 个标记块）；结果为空时展示引导/无匹配说明。
- 点击命中：优先 `onLocateFile(path, line)` 打开文件并定位高亮该行（`.cda-line-hl`），无该回调时回退为打开文件。
- 滚动：结果区为独立滚动容器，遵循 `UI-SCROLL-001`（静止隐藏、滚动显示、停止约 700ms 隐藏、不改变内容宽度）。

## 5. 场景与验证覆盖

| 场景 | 覆盖 | 证据 |
| --- | --- | --- |
| 文件树图标/目录角色/展开 | 是 | `01-tree-icons-expanded.png` + 断言 8 项 |
| 编辑器浅色主题/语法色/gutter/当前行/页签/缩进参考线 | 是 | `02-editor-light-theme.png` + 断言 7 项 |
| 文件内 Ctrl+F | 是 | `03-editor-find-in-file.png` + 断言 1 项 |
| 项目查找分组/高亮/统计/定位行 | 是 | `04-project-find-grouped.png`、`05-project-find-jump-line.png` + 断言 7 项 |
| 查找结果区滚动三态 | 是（动态） | `04`（静止隐藏）→ `05c-project-find-scroll-active.png`（滚动显示）→ `05b-project-find-scroll.png`（停止后隐藏）+ 宽度不变断言 |
| 深色主题（编辑器/语法/图标变体/页签/当前行） | 是 | `06-editor-dark-theme.png` + 断言 4 项 |
| 文件右键菜单与标签 | 是 | `07-tree-context-menu.png` + 断言语义 10 项 |
| 复制→粘贴、复制绝对路径、资源管理器定位、全部折叠 | 是（模拟后端） | `08-tree-collapsed.png` + 断言 5 项 |
| 新建/重命名/删除 | 既有 CR-090 规则保留（本轮只改菜单图标/标签，不重写逻辑） | 未在本轮脚本重复截图 |
| 窄屏 390 / 深色菜单截图 / 真实桌面视觉 | 否 | 未验证项，见 REPORT-CR225 |

## 6. 与实现对应

- 图标：`src/modules/editor/icons/index.tsx`、`icons.css`、`assets/**`、`folder-icons.ts`、`FileTypeIcon.tsx`、`file-type-icon.css`。
- 主题与语法：`src/modules/editor/editor-theme.ts`、`indent-guides.ts`、`syntax.ts`、`CodeArea.css`、`index.tsx`（Compartment 重配）。
- 文件树与菜单：`FileTree.tsx`、`file-ops.ts`、`FileContextMenu.tsx`（沿用）、`src/api/fs-ops.ts`、`src-tauri/src/commands/fs_ops.rs`、`lib.rs`。
- 查找：`FileTree.tsx` 内查找面板与 `CodeArea.css` 的 `.cda-find*` 样式、`index.tsx` 的 `onLocateFile` 接线。
- 视觉一致性边界：本代理已完成同条件浅/深截图目视检查（布局、配色、图标、菜单与查找面板无明显结构缺失）；与 openidea 逐像素对照、真实 Tauri WebView2 字体渲染与用户验收未执行，不声称完全一致。
