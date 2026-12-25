# WP-CR195-FEAT021：AI 工作台侧栏文件管理工作包

- 类型：Feature 工作包 / 实现与验证
- 工作层级：**已授权正式编码**（用户 2026-12-24「按照推荐执行，授权编码」；此前仅需求／设计的设计稿与截图已交付）
- 归属链：EPIC-001 → [FEAT-021](../Plan/Feature/FEAT-021-会话中心工作台.md) → [STORY-249](../Plan/Story/STORY-249-AI工作台侧栏文件管理.md) → [CR-195](../PRD/CR-195-AI工作台侧栏文件管理.md)
- 设计基准：[UI-CR195-v1](../UI/文档/UI-CR195-工作台侧栏文件管理设计.md)（`docs/UI/sidebar-files-cr195/index.html` + `cr195.css` + `cr195.js`，SHA-256 `index.html 6211E598…7B04EE`、`cr195.css AAB5350D…0F34B5`、`cr195.js 52232F18…D14783`；唯一入口 `仿真原型UI.html?design=sidebar-files-cr195`）
- 已知确认的默认取舍（用户「按照推荐执行」）：Q1 关闭侧栏再打开恢复上次视图，首次打开或「返回工具」显示卡片页；Q2 本期只读、不做写操作；Q3 仅文本/代码、Markdown、图片，其余类型明确不支持并可回退到编码页签；Q4 单层 200 项截断提示、单文件 2 MB 上限提示。
- 本次不包含：发布、构建便携版/替换外部便携版、真实用户项目数据操作、编辑/保存/文件写操作、PDF/Office/音视频预览、全文搜索、Git 状态、右键文件菜单；不改变工作台会话/输入/历史与既有浏览器、AI/链接预览标签的行为与权限。

## 1. 授权与文件边界

用户授权原话：**「按照推荐执行，授权编码」**（2026-12-24，针对上一轮交付的推荐取舍 Q1–Q4 与设计稿）。本工作包仅实现 FEAT-021 内的 STORY-249；不修改其他 Feature 的既有实现与用户/其他代理未提交改动。

允许修改/新增的正式文件（仅此范围）：

| 类别 | 文件 | 说明 |
| --- | --- | --- |
| 前端入口 | `src/modules/workbench/Workbench.tsx` | 工具卡片页/文件管理视图接入、侧栏视图状态、浏览器卡片返回、宽度控制；保留既有 AuxPreview/浏览器/会话逻辑 |
| 前端新增 | `src/modules/workbench/FileManager.tsx` | 工具卡片页与文件管理组件：目录树、筛选、只读预览（代码/Markdown/图片/状态）、键盘与滚动容器 |
| 前端样式 | `src/modules/workbench/workbench-files.css`（新增）、`src/modules/workbench/workbench.css`（仅必要的媒体查询兼容） | 新界面全部样式；沿用主题令牌；不改其他模块样式 |
| 前端 API | `src/api/index.ts` (§ 文件系统 末尾新增，不改动并发任务的其它新增) | `workbenchListFiles`、`workbenchReadFile` 及类型 |
| 后端新增 | `src-tauri/src/commands/workbench_files.rs` | 目录列举（≤200、跳过符号链接、相对路径）、只读预览（文本/图片/空/过大/不支持，安全校验）与单测 |
| 后端注册 | `src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs` | 模块声明与 2 个命令注册（仅新增行） |
| 验证脚本 | `scripts/verify-cr195-software.mjs`（新增）、`scripts/verify-cr195-rust.mjs`（如需纯文件逻辑校验） | 隔离真实组件验证与证据输出 |
| 文档 | CR-195 / STORY-249 / UI-CR195 / 本工作包 / REPORT-CR195-软件实现验证 / README/需求汇总/设计资源索引/参考索引对应小节 | 状态、授权、实际验证与未验边界同步 |

明确禁止：`src/modules/settings/*`、`src-tauri/src/commands/search_*`、`ai_tools.rs`、`capabilities.rs`、`requirement_sources.rs` 等并发任务文件；`src/modules/browser/*` 除兼容验证外不改；不新增依赖（复用已有 `marked`、`dompurify`、`base64`、`serde`）；不写数据库（**DB 不适用**：目录展开/当前文件/宽度仅保存在当前项目会话内存 `WorkbenchAuxState`，不持久化、不迁移）。

## 2. 必需义务清单（AC / UI 场景 / 技术约束 → 实现与验证）

| 编号 | 义务（源） | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| O-01 | AC-CR195-01 工具卡片页：无既有视图时开栏显示 360px 卡片页（工具/只读、工作台工具、文件管理/浏览器两张 72px 卡片、只读声明）；点文件管理进文件管理、点浏览器进现有浏览器；返回工具回卡片页 | Workbench.tsx（aux.tool 状态/渲染）、FileManager.tsx（ToolHome） | 真实组件：开栏/卡片点击/返回/关闭恢复 |
| O-02 | AC-CR195-02 进入文件管理：720px（受容器约束）、头部返回/标题/根名/刷新/最大化/关闭、248+1+预览 两栏、未选空态 | Workbench.tsx（filesMode 宽度与头部）、FileManager.tsx、workbench-files.css | 真实组件几何断言 + 截图 |
| O-03 | AC-CR195-03 目录树：根默认展开、目录优先排序、20px…按设计 28px 行/14px 缩进、展开折叠、当前文件主色高亮 aria-current、空/加载/失败重试/截断提示 | FileManager.tsx（ensureDir/列表渲染）、workbench_files.rs list | 真实组件交互 + mock 各状态 + Rust 单测 |
| O-04 | AC-CR195-04 筛选：已加载条目名称过滤、保留祖先、匹配高亮、无结果提示、清空恢复 | FileManager.tsx | 真实组件 fill/清空 + 截图 |
| O-05 | AC-CR195-05 点击文件：文件名先显示、读取骨架 role=status、读取完成原位显示、切换文件更新当前行、不改变侧栏宽度不跳页签 | FileManager.tsx（readFile seq）、Workbench.tsx | 真实组件延迟 mock 读取 + 截图 |
| O-06 | AC-CR195-06 文本/代码预览：只读、行号、轻量着色、长行软换行、头部路径/只读/复制路径、底栏元信息+在编码中打开 | FileManager.tsx（highlightCode/meta） | 真实组件断言 + 截图 |
| O-07 | AC-CR195-07 Markdown：安全渲染（marked+DOMPurify restrictResources）、预览/源码分段、切换不修改原件 | FileManager.tsx（renderMarkdown 调用） | 真实组件断言 + 截图 |
| O-08 | AC-CR195-08 图片：仅白名单位图（PNG/JPEG/GIF/WebP/BMP，魔数校验）、等比显示、图注、尺寸/大小元信息、解码失败错误态 | workbench_files.rs、FileManager.tsx | Rust 单测（魔数/大小）+ 真实组件图片/解码失败 |
| O-09 | AC-CR195-09 不支持/过大/空/失败：分别明确文案、不伪造正文、失败可重试、隐藏只读标签、保留回退 | workbench_files.rs、FileManager.tsx | Rust 单测 + 真实组件各状态 |
| O-10 | AC-CR195-10 宽/窄：≥600 两栏，内侧分隔条 180–320 拖动与键盘、aria-valuenow/互补宽度；<600 单栏树优先、点击后预览全宽并带返回目录，返回/Esc 回树保留选中 | FileManager.tsx（ResizeObserver 测内容宽/分隔条）、workbench-files.css | 真实组件 1440/1100 几何 + 交互 + 截图 |
| O-11 | AC-CR195-11 外侧宽度/最大化还原/关闭再打开恢复/返回工具保留文件状态 | Workbench.tsx（usePaneWidth 预设、aux.file）、FileManager.tsx | 真实组件交互/几何断言 |
| O-12 | AC-CR195-12 键盘与无障碍：role=tree/treeitem、aria-expanded/selected/current、roving tabindex、↑↓ Home End ← → Enter/Space；aria-label；role=status/alert | FileManager.tsx | 真实组件键盘操作断言 |
| O-13 | AC-CR195-13 主题/视口/滚动条：浅深令牌、1440×900/1100×700/390×844 无横向溢出、≤960 抽屉；`UI-SCROLL-001` 700ms 三态与嵌套隔离、无宽度跳动、无页面异常 | workbench-files.css、FileManager.tsx、workbench.css | 真实组件矩阵 + UI-SCROLL-001 动态序列 + 截图 |
| O-14 | 边界与只读：仅项目根内、现有权限允许的路径；拒绝 traversal/越界/符号链接逃逸；不跟随根外；不提供写入口；错误脱敏不泄路径；不读整文件超限；不执行 SVG/主动内容 | workbench_files.rs（canonicalize+starts_with、normalize_rel 拒绝 `..`/绝对盘符、symlink 跳过、2MB 前置检查、魔数/UTF-8 校验）；FileManager.tsx 无写控件 | Rust 单测（越界/符号链接/超限/伪装/空）+ 真实组件只读界面检查；真实 Windows 桌面权限与 WebView2 另记未验 |
| O-15 | 兼容：既有 AI/会话链接只读预览标签、浏览器 `browser:open`、会话/输入/历史不改 | Workbench.tsx（pushAux 设 tool=null 保留原逻辑；浏览器卡片复用现有浏览器） | 真实组件回归：触发 pushAux 事件显示 AuxPreview；浏览器卡片可见可返回 |
| O-16 | 文档同步：CR/Story/UI/LLD/验证报告/索引状态与实际一致 | 文档更新 | 文件审阅 + 链接检查 |

**跨切面约束**

- 无数据库：不新增表/迁移；状态按项目保存在 `Workspace.tsx` 既有的内存 `auxByProject` 中。
- 安全：文件读取仅只读；不写日志/上报文件内容；前端不把根目录绝对路径写入界面（仅显示项目名/相对路径）；后端错误只返回可操作原因，不回显绝对路径。
- 不动会话运行时：不修改 ChatPanel、ProjectChatHost、会话订阅/草稿/队列/统计；侧栏切换不重挂 ChatPanel。
- 性能：目录逐层懒加载、每层 ≤200 条；文件预览 ≤2 MB；请求序号防陈旧覆盖；Markdown 运行时懒加载并 sanitize。

## 3. UI-SCROLL-001（滚动条按需显示）义务登记

- 稳定义务：**UI-SCROLL-001**；采用版本 **UI-CR049-v1**（[规范](../UI/文档/UI-CR049-滚动条按需显示.md)，SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；[需求](../PRD/CR-049-滚动条仅在滚动时显示.md)）。复用正式软件共享机制 `src/components/scrollbar.ts`（应用启动安装一次、700ms 独立计时、仅实际滚动事件唤醒）与 `src/theme/base.css` 的全局规则，不在业务组件重复绑定监听，也不新增测试专用隐藏样式。
- 本次受影响滚动容器与状态（真实组件验证时必须逐项提供动态证据）：
  1. 目录树列表滚动区（`.wb-fm-tree-scroll`）：长目录真实溢出；初始/静止滑块透明；实际滚动（真实滚轮/滚动位置变化）仅该容器加 `.scrollbar-active`、显现 `--muted-2` 滑块；连续滚动保持；停止 700ms 后隐藏；不唤醒预览区。
  2. 只读预览滚动区（`.wb-fm-preview-body`）：长文本/代码/Markdown 溢出；同上；与目录树嵌套隔离（同一侧栏内不互相唤醒）；滚动显隐不改变目录树/预览宽度、行号与文本位置（原生滚动占位保持）。
  3. 工具卡片页滚动区（`.wb-tool-home`，`.home-body` 样式类）：窄/矮视口溢出时同规则；1440×900 无溢出时不显示。
  4. 代码块横向溢出（Markdown 内）与预览纵向滚动共用同一全局机制，原本永久隐藏的既有横向条不改。
  5. 既有工作台历史/会话滚动区沿用全局机制，未修改其 DOM/样式；本轮回归确认未被新容器唤醒。
- 禁止：以 `overflow:hidden` 禁用滚动、切换滚动条宽度/`display`、`--hide-scrollbars` 或改变正文宽度实现隐藏；悬停/聚焦不作为唤醒条件；不重绘/不清空目录筛选输入或预览文本选区。
- 责任实现文件：`src/modules/workbench/FileManager.tsx`（容器与真实可滚动内容）、`src/modules/workbench/workbench-files.css`（仅语义布局/令牌；不覆盖全局滚动条规则）、复用 `src/components/scrollbar.ts` + `src/theme/base.css`。
- 验证方法：真实组件隔离 harness 中通过真实 `page.mouse.wheel`（避免仅设 scrollTop 的替代）分别滚动目录树与预览区，采集同条件软件截图序列（初始隐藏 / 滚动中显现 / 停止 700ms 后隐藏）与 DOM 类/计算样式/宽度位置量测，并断言嵌套隔离；对照设计稿同条件截图。**当前不宣称原生桌面 WebView2 已经验证**，列为未执行。

## 4. 实现方案摘要

### 4.1 后端命令（`src-tauri/src/commands/workbench_files.rs`）

- `workbench_list_files(root_uri, rel_path) -> { entries: [{name, path, isDir, size}], truncated }`
  - 根 canonicalize 校验存在且为目录；相对路径统一 `/`，拒绝 `..`、空段、绝对路径与冒号盘符；`canonicalize` 后必须 `starts_with(root_canonical)`（符号链接逃逸拒绝）；读取目录前 `symlink_metadata` 跳过符号链接；目录在前、文件在后、名称忽略大小写排序；超过 200 条截断并置 `truncated`；返回相对路径（相对项目根）不暴露绝对路径；错误消息脱敏（不存在 `ENOENT` / 无权限 `EACCES` / 其他）。
- `workbench_read_file(root_uri, path) -> WorkbenchPreview`
  - 同样路径校验；读取元数据；`len == 0` → `empty`；`len > 2*1024*1024` → `tooLarge { bytes, limit }`（不读正文）；
  - 图片扩展名 png/jpg/jpeg/gif/webp/bmp：读取 ≤2MB，校验魔数与扩展名一致（不一致返回错误「文件内容与扩展名不匹配」），base64 `data:<mime>;base64,...` 返回 `{kind:"image", dataUrl, mime, bytes}`；
  - 文本白名单扩展名/常见文件名：读取，拒绝含 NUL 或非 UTF-8（返回错误「文件内容不是有效的文本」），返回 `{kind:"text", text, bytes}`；
  - 其他（PDF/Office/压缩包/可执行等）→ `{kind:"unsupported", bytes}`；SVG 不渲染为图片，若扩展名 svg 归文本源码显示（不执行）；
  - 并发/大文件使用 `spawn_blocking`；不触碰现有 `fs_*` 命令，不改其行为。
- 注册：`commands/mod.rs` 添加 `pub mod workbench_files;`；`lib.rs` handler 列表添加两个命令。
- 单测（`#[cfg(test)]`）：相对路径/排序/截断、traversal/越界/符号链接、空/过大/不支持/文本 UTF-8/图片魔数/伪装错误；本机测试二进制若受 `0xC0000139` 阻断，编译通过但运行未执行须如实登记。

### 4.2 前端状态与组件

- `WorkbenchAuxState` 新增：`tool: "home" | "files" | "browser" | null`、`file: { expanded: string[]; selected: string | null; treeWidth: number }`；`emptyAuxState()` 默认 `tool:null, file:{expanded:[""],selected:null,treeWidth:248}`。
- 视图优先级：`tool==="files"` → `FileManager`；`tool==="home"` → `ToolHome`；`tool==="browser"` 或既有 active browser tab → 现有浏览器；`tool===null` 且 tabs 存在 → 既有标签/AuxPreview。`pushAux` 保持既有预览/AI 请求行为并将 `tool=null`。卡片页/文件管理头部与关闭按钮、最大化按钮按 UI 稿。
- `Workbench.tsx` 宽度：新增 `filesWidth = usePaneWidth(project, "wb-files", { default:720, min: filesMin, max:1000, side:"right", containerRef:shellRef, minCenter:360, disabled:!active||!aux.open||!filesMode, overlayInset:24 })`；`filesMin` 随视口可用预算自适应（1440 下 480；1100 下夹到 452 仍保持非覆盖窄栏；≤960 抽屉 min 320），避免触发 usePaneWidth 的 overlay 误切换；最大化按钮切换 `expanded` 仅文件管理（800→? 设计：最大化 1000 夹到可用上限，还原 720；原型行为）。`toggleAux`：开→关；关→若 tool home/files/browser 恢复对应；否则 tabs 恢复；否则打开 home（不再自动浏览器）。`data-tool` 属性供 CSS 抽屉宽度兼容。
- `FileManager.tsx`：
  - `ToolHome`：头部/引导/两张卡片/只读声明；`onOpenFiles` / `onOpenBrowser` 回调。
  - `FileManager`：从 `aux.file` 读写持久视图状态（通过 `onFileState` 局部更新），`dirs` 缓存与 `loading/error/truncated` 状态；`ensureDir` effect 根据 `expanded` 懒加载；`refresh` 清缓存重载；`preview` 状态 `{status, data, error}` + `requestSeq` 防止陈旧响应；筛选（仅已加载）；树 flatten/filter；键盘 roving；分隔条 pointer + 键盘；`ResizeObserver` 监测侧栏内容宽 `<600` → 单栏；`narrowView` 状态 `'tree'|'preview'`；Esc 返回树；代码高亮/行号；Markdown 渲染（`renderMarkdown(content,{restrictResources:true})` 懒加载 + sanitize，等待时骨架）；图片 `<img>` onLoad/onError；底栏元信息与回退提示（用父级 toast? Workbench 可接收? 简化：点击「在编码中打开」调用 `onOpenInTab({kind:'file', key:'file:'+path, title:name, path})` 真正回退到编码页签并关闭侧栏? 设计里原型是提示；正式实现应该执行真实回退：`onOpenInTab` 打开编码页签并定位文件? Workspace.openInTab 目前对 kind file 直接 changeTab('code') 无定位；可沿用，并关闭侧栏？设计当前仅显示提示；为了不制造假按钮，我们可以调用 `onOpenInTab` 真实切换编码页签并关闭侧栏。不过 Hmm AC/设计文案「在编码中打开」回退，正式行为应当真实跳转；`onOpenInTab({kind:'file',...})` in Workspace just changeTab("code") (doesn't open file specifically). That's existing fallback; clicking works (switch to code tab). We'll pass `onOpenInTab` prop to FileManager and call it, maybe also `closeAux`? Existing AuxPreview footer button calls `onOpenInTab(activeTarget)` without closing sidebar? It changes tab; sidebar is part of workbench; on code tab the AI side bar appears maybe; anyway follow existing behavior: call onOpenInTab(target). Good. Copy path button uses navigator.clipboard.writeText with fallback/toast? We don't have toast in Workbench; can show local transient "已复制" state on button/aria-live (2s). Or omit copy? Design includes copy; implement with navigator.clipboard.writeText and small local `copied` label/tooltip? We'll implement copy button with an `aria-live` status `fm-copy-note` maybe tiny tooltip "已复制路径" fade; simpler change title/aria-label temporarily? We'll add state `copied` and a small `span.fm-copied` in footer or header. Keep robust.)
  - 预览元信息：typeLabel、lines、bytes; for text preview backend gives bytes; image bytes; unsupported/tooLarge bytes; empty 0. No need fetch metadata separately.
- CSS `workbench-files.css` port from prototype (tokens same; use actual app CSS variables). Avoid `wb-scroll-start` conflicts; prefix `.wb-tool-` / `.wb-fm-`. Ensure existing `.wb-aux` width rules: `.wb-aux` inline width; `.wb-aux-head` existing etc. We'll write dedicated CSS using existing variables (`--surface`, etc.). Note existing app `.tag` styles maybe elsewhere; define `.wb-fm-tag` etc scoped to avoid collisions.
- Existing app design tokens include `--mono`, `--r-*`, `--shadow-pop`, `--shadow-card`, `--ring`, `--font`, etc; dark theme selectors `html[data-theme='dark']`. File icon `FileTypeIcon` requires CSS `cr051.css` already loaded globally (`src/main.tsx` imports cr051.css? It imports `cr051.css` yes line... Actually `src/main.tsx` imported "./theme/cr051.css"; check it contains cr080-file-icons.css? file-type-icon.tsx imports `@/theme/cr080-file-icons.css` itself; good).
- For `FileTypeIcon` folder icon uses kind "folder"; for unknown etc. Our `kindOf` can use `fileKindOf(name)`; for directories kind folder; file with extension unknown => unknown. Note fileKindOf maps `.ts` to `text`, `.svg` to `image` (would show purple image icon though preview as text). To match design, maybe override `svg`? Could keep actual component mapping; design doc said CR080 icons including image for svg. Preview says SVG not rendered as image; icon can be image. Fine. `.pdf` pdf; `.png` image; `.json` json; `.md` md; `.css` text. Good.
- For typeLabel map from ext; for `.ts` "TypeScript", `.tsx` "TypeScript React", `.css` CSS, `.json` JSON, `.md` Markdown, `.png` PNG; for pdf PDF; csv CSV; else uppercase ext or 文本. Meta uses bytes & lines from backend content. For image: "PNG · W × H · size"? We don't know width/height until image loads; after onLoad set natural dims in state; meta initially "PNG · 84 KB" then includes dims once loaded? Design expects "PNG · 1200 × 640 · 84 KB". We can get dimensions in frontend onLoad; compute meta from loaded dims; before load show "PNG · 84 KB". Good. MIME→ PNG/JPEG/GIF/WebP/BMP label.
- For markdown render: `renderMarkdown` strips resources if restrictResources true; might remove images but leave text; fine. Async effect keyed by content; show `.wb-fm-md-loading` skeleton or text while loading; after result render. On error fallback to `<pre>` (safe? content is text; show source). Add `data-md-html`? We'll render `<div className="wb-fm-md" dangerouslySetInnerHTML={{ __html: mdHtml }} />`; sanitized.
- Code syntax highlighting: implement lightweight highlight function in FileManager.tsx similar to prototype but escape and return React nodes or HTML? Prefer React nodes to avoid dangerouslySetInnerHTML for code; write tokenizer into spans; simpler implement `highlightLine(line): ReactNode[]` with regex scanning; no raw HTML. Use keys indices. For Markdown we use sanitized HTML.
- "在编码中打开" button disabled? Always enabled when selected; for preview error too; click calls onOpenInTab(fileTarget) + maybe clear? We'll let Workbench handler close aux? Actually `onOpenInTab` prop passed from Workspace switches tab; the workbench hidden; aux state remains open. When return to workbench later sidebar still open file manager. Fine.
- `refresh` button: `aria-label="刷新目录"`; shows spinning icon via CSS `.is-spinning`; on click clears cache and triggers reload; set `refreshing` state maybe and aria-live status; after reload done maybe show `refreshNote`? Could skip toast; but test expects button spin or data maybe. We'll implement `.is-spinning` while any active dir loading after refresh; at least immediate feedback. Maybe add inline `role=status` text in footer? Not necessary but nice: keep `title` & spin.
- Restore of root loading: on mount, if `expanded` includes others, ensureDir loads root + those expanded. If restored selected in a dir that was expanded yes ancestors remained in expanded because we only persist expanded set; when expanding/collapsing we preserve; selecting adds ancestors. Good. If saved expanded contains paths that no longer exist or dir errors, we attempt to load them; errors noted on rows only if their parent is loaded and expanded. okay.
- Filter: only loaded entries; if parent not expanded/loaded, filter won't see children. Design says filters only loaded entries. Implement tree filter over loaded dirs only; if dir not expanded, only its known entry name can match (dir itself); okay.
  - When query nonempty: build filtered rows from current loaded directory tree; auto-expand matching ancestors? Since only loaded entries exist under expanded dirs, we can treat all loaded dirs that lead to matched files as visible/expanded regardless of `expanded`. Implementation: recursive render over tree using loaded dirs entries; for query, only traverse directories whose entries loaded (including collapsed ones if we have cache? Cache may only have loaded when previously expanded; fine); include dirs that match name or have matching descendants; force expand path; matching file names highlight; child dirs not loaded & matched by name show as matched dir with no children; fine. Clear query returns expanded set. Good.
- Keyboard roving: implement on tree container with event handler; rows as `<div role="treeitem" tabIndex=...>`; focus path state; ArrowDown etc; when expanding via right arrow, setExpanded; focus stays; after load new children may appear; fine. Since list re-renders, restore focus via effect on `focusPath`? On keydown after set state, call `requestAnimationFrame(() => document.querySelector(...).focus())`. Or simpler use `useEffect` after render if `pendingFocus` ref; focus row. We'll implement helper `focusRow(path)` that queries `.wb-fm-row[data-path="..."]`; for path '' use data-path="" attribute (CSS.escape('') maybe selector `[data-path=""]` works). We'll use `CSS.escape` if available or simple escaping function. Use `requestAnimationFrame` after state changes. Tests need deterministic; we'll test arrow keys with small waits.
- Sidebar width/narrow detection in FileManager: Use a ref on root `.wb-fm` and `ResizeObserver` to track root width; initial width from `element.getBoundingClientRect().width`; if < 600 narrow. The root width includes? `.wb-fm` should flex:1 width equal aux content width (aux width minus border 1). At 1440 aux 720 → content 719; at 1100 aux 452 → content 451; narrow threshold 600 works both. At 390 overlay aux width 366 (CSS) → content 365; narrow. Good. We can also compute via prop `width` from Workbench (`filesWidth.width` 720/452) but at ≤960 CSS width may differ; using ResizeObserver on actual DOM is robust, and compares content width threshold: 719 vs 451; same as earlier (design effective width 720 -> content 719 ≥600; 452 ->451<600). Threshold should use 599? design says sidebar effective width <600; content 599 when outer 600; if outer 600 exactly, content 599 <600 would wrongly narrow. Use content width < 599? Outer 600 => content 599 → should split; set threshold `< 599`? Outer width 599 => content 598 narrow. So condition `contentWidth < 599` approximates outer <600. Our tests: 452 outer content 451 narrow; 632 outer content 631 split; 720 content 719 split. Use `< 599`. Document same.
  - Outer resize via `ResizeHandle` (usePaneWidth) triggers container width change → ResizeObserver updates root width → narrow state. Good.
  - `filesWidth` dynamic min helper uses `window.innerWidth`; in harness viewport set 1440/1100. For 1100: innerWidth 1100 >960: budget = 1100 - 288 - 360 =452; min = clamp(480 within [320..?])? formula `Math.max(320, Math.min(480, window.innerWidth - 648))` = max(320,min(480,452))=452. preferred 720 upper 452 → lower min(452,452)=452 → effective 452. For 1440: budget 792 → min=min(480,792)=480; preferred 720 upper 792 → effective 720. For 1024: budget 376 → min 376; effective 376. For 1280: budget 632 → min 480; pref 720 upper 632 → 632. For 960 ≤ overlay: filesMin 320; usePaneWidth: budget = 960 - 0 - 360? Wait getPaneLayout: containerBudget = containerWidth - reserve - minCenter = 960 -0 -360=600; budget = min(max 1000, 600, maxAvailable 1000) = 600; visible true; overlay = budget < min? 600<320 false → overlay false! Hmm for files hook I planned overlayInset 24 but did not set overlay:true. At window 900: containerBudget = 900-360=540 ≥ min 320 → overlay false, effective pref 720 clamped to 540 — but CSS at ≤960 treats `.wb-aux` as absolute overlay; inline width 540 vs CSS !important files width min(876,1000)=876? Wait CSS override `.wb-aux[data-tool="files"] { width: min(calc(100vw - 24px), 1000px) !important; }` => 876 at 900. usePaneWidth inline width 540 overridden by CSS 876, but internal `filesWidth.width` = 540 used by `ResizeHandle` label? ResizeHandle uses pane styles; drag widths based on `effective` 540; mismatch. Hmm need align usePaneWidth behavior at ≤960 to overlay with width formula. Existing side/browser hooks also have this mismatch? For existing side: used only non-overlay? At ≤960, `.wb-aux` CSS forces 340; inline width maybe clamped 540 or 360 but CSS overrides visually; ResizeHandle perhaps hidden? Not sure. For our files mode, let's explicitly compute options for ≤960? `usePaneWidth` doesn't accept overlay toggle; `overlay` option true forces overlay always, not desired on desktop. Could pass dynamic `overlay: window.innerWidth <= 960`? Option `overlay: boolean` if true => open/overlay true always; but if we recompute per render based on window.innerWidth and listen to resize? Workbench re-renders via usePaneWidth's ResizeObserver maybe; but `overlay` option is for "always float" (like history) and would make `pane-overlay` class maybe; and still width upper = containerWidth - overlayInset; with overlay true at ≤960: upper = containerWidth - 24 (if overlayInset 24), preferred 720 => 720 (or 876 on 900) matches CSS formula. At >960 overlay false. Need rerender on window resize for overlay switch; currently Workbench doesn't listen window resize; `usePaneWidth` itself listens window resize and rerenders (refresh), so options updated from `window.innerWidth <= 960` on that rerender. Good. But `pane-overlay` class added to aux when overlay true? `paneProps.className` includes `resizable-pane pane-overlay`; existing `.wb-aux` has inline style width etc. `PaneOverlay` CSS maybe positions? Let's check pane-resize.css / `.resizable-pane.pane-overlay`. Could conflict. Alternatively don't rely on inline width at ≤960; use CSS and keep hook non-overlay for width state; the mismatch only at ≤960 when CSS overrides; but our FileManager measures actual DOM so layout works; ResizeHandle at overlay? ResizeHandle rendered before aside; at ≤960 maybe hidden by CSS? Existing works okay for home. For files at 900 we want 720 overlay; if hook gives 540 inline overridden to 876? Wait CSS formula I proposed min(vw-24,1000) at 900=876; I'd rather CSS use `width: min(calc(100vw - 24px), 720px) !important`? But maximized should allow larger? Design at 390/900 maybe not critical. Let's simplify: at ≤960, don't apply special CSS for files; let inline width from `usePaneWidth` apply, but make hook give desired overlay width. How does existing `.wb-aux` absolute overlay work with inline width? `.wb-aux { position:absolute; top:0; bottom:0; right:0 }`; inline width maybe 540 at 900; with CSS `.wb-aux { width: min(88vw,340px) !important; }` overrides unconditionally. So if we remove/override width !important for data-tool files with a rule using inline? Can't use inline due !important. We can change CSS for files to `width: var(--pane-width) !important`? `usePaneWidth` sets style `--pane-width: ${layout.effective}px`; we can use CSS `width: var(--pane-width) !important` for `[data-tool="files"]` at ≤960. Then actual width = hook effective. So need hook effective to equal design desired overlay width. At 900, with min 320, budget 540 (since it thinks non-overlay) → effective 540, too narrow but still works (narrow single-column since <600). Actually 540px overlay at 900 works fine; single-column; not terrible. At 960 budget 600 → effective 600 (split threshold content 599 → narrow? content=599 <599 false → split at 600 outer; preview 350px, tree 248; okay). At 700 budget 340 → effective 340; single column. At 390 budget 30 (<min 320) → usePaneWidth overlay automatically: budget < min => overlay true; upper = min(max, containerWidth - overlayInset=390-24=366) → effective=min(pref 720, 366)=366. CSS width var(--pane-width) = 366. Good. At 500 window: budget 500-360=140 < min 320 → overlay upper = 500-24=476, pref720→476. So for 390 overlay 366 matches design; for 700/900 effective 340/540 (narrow single-column), which is sensible overlay drawer though not exactly 92vw. Home cards use side hook default 360 min280: at 390 budget 30<280→overlay upper=366→effective 360 → CSS currently `width: min(88vw,340px) !important` overrides to 340; we could change CSS for `data-tool="home"` to `width: var(--pane-width) !important` → 360 at 390; at 900 budget 540≥280 non-overlay effective 360 → 360; matches design. For preview/browser remain existing CSS 340/340? Browser has own 92vw rule. So CSS:
```
@media (max-width: 960px) {
 .wb-aux[data-tool="home"], .wb-aux[data-tool="files"] { width: var(--pane-width, 360px) !important; }
}
```
Since `.wb-aux` inline style includes `--pane-width` (usePaneWidth style sets it) and width; `width: var(--pane-width) !important` overrides !important rule with same specificity? `.wb-aux[data-tool="files"]` specificity (0,2,0) > `.wb-aux` (0,1,0), and comes after; works even with earlier !important (specificity wins). Or simply for files/home we don't need width !important at all since inline style has width; but existing `.wb-aux { width: min(88vw,340px) !important }` has !important beating inline non-important, so we need our own !important var rule. Good. So no need overlayInset special (use default 16 or 24? at 390 overlay auto gives upper=390-16=374 → pref 360 for home => 360; for files pref 720 => 374; design 366. Use overlayInset:24 on filesWidth to get 366 at 390. For home side hook cannot change overlayInset; at 390 effective = min(360, 374)=360 anyway. Good. At 700 files: budget 340 ≥ min (dynamic min? at ≤960 set filesMin 320) so non-overlay effective 340; CSS absolute width var(--pane-width)=340; good. At 390: budget 30<320 → overlay effective 390-24=366. Great.
  - So `filesWidth` options: min = `window.innerWidth <= 960 ? 320 : Math.max(320, Math.min(480, window.innerWidth - 648))`, max 1000, overlayInset 24. Good. For browser mode existing usePaneWidth options `overlay?` no; browser CSS at ≤960 sets 92vw. Fine.
  - Maximize toggle in Workbench: `filesWidth.setWidth(expanded ? 720 : 1000)` like browser; icon restore/maximize. Note at 1440 effective max 792 both pref setups: default 720; maximize sets current.filesWidth preference 1000 → getPaneLayout clamps to budget 792; restore sets 720. Good. The `expanded` state in Workbench currently shared browser/four; `const [expanded,setExpanded]` used for browser; we can use for files too; when switching views, maybe reset? fine.

- Header rendering in Workbench:
  - For tool home/files we render dedicated `<ToolHome>` / `<FileManager>` which include their own headers; do not render the old `.wb-aux-head` around them. AI request banner `aux.requestedByAi` applies to existing previews; for tool views requestedByAi likely false. Tabs hidden for tool home/files. Footer only existing previews.
  - Browser with tool==='browser' (from card) or legacy browserSelected: old header shows `browser-control-slot`; add back arrow before `<b>...</b>`? Existing structure:
```
<div className="wb-aux-head">
 {!browserSelected&&<><b>工具</b><span className="tag">只读</span></>}
 <div ref={setBrowserControl} .../>
 {!browserSelected&&<span className="spacer"/>}
 {browserSelected&&<button expand .../>}
 <button close .../>
</div>
```
Add when `browserSelected && aux.tool === "browser"` a back button `<button className="browser-icon wb-browser-back" title="返回工具" aria-label="返回工具" onClick={backToTools}><Icon name="arrowLeft" size={16}/></button>` before controlSlot; CSS browser.css `.wb-browser-aux .wb-aux-head` gap 4px; add styling maybe `.wb-browser-aux .wb-aux-head > .wb-browser-back { margin-left: 2px; }`. When browser opened via legacy event pushAux/tool null, browserSelected true but tool null; design only card flow requires back; we can show back whenever browserSelected to allow returning to cards? If opened via AI? It wouldn't hurt but alters existing browser header. Let's show back button whenever browserSelected, with onClick `onAuxChange({...aux, tool:"home", requestedByAi:false})`; if aux.tool was null (legacy) this navigates to cards; acceptable. Test existing expectations? Search scripts for `.wb-aux-head` or browser header controls; maybe verify-cr119 etc. We can run relevant build not all tests. To minimize regression risk, show back button only when `aux.tool === "browser"`? Then legacy browser unchanged. Design card flow sets tool browser. Closing/reopening with tool browser retains. Good. We'll condition on `aux.tool === 'browser'`.
  - What about "返回工具" on file manager header: `onAuxChange({...aux, tool:"home"})`. Retain tabs/preview state. Then re-enter files card sets tool files and file state remains. Good.
  - AI/links previews while tool home? `pushAux` sets tool=null and open true; existing preview shows. Good.
  - `toggleAux` when currently in browser via card tool==='browser' and close then reopen → should restore browser view; since tool remains 'browser' and tabs contains browser, reopen just `onAuxChange({...aux, open:true})`; browserSelected computed by tool browser; existing BrowserPane gets visible true. When aux closed, BrowserPane visible prop = active && auxVisible && browserSelected; auxVisible false → browser hidden; existing hide_panel call. Good.
  - Closing X from tool home/files uses closeAux; preserves tool; reopen restores.
  - Existing `browserMode` width calculation currently `aux.tabs.find(t=>t.key===aux.active)?.kind==="browser"`. Update to `const browserSelected = aux.tool === "browser" || (aux.tool == null && activeTarget?.kind === "browser")` but activeTarget defined later; reorder. Use `const activeTarget = useMemo(...)` before browserSelected. `browserMode = browserSelected`. `filesMode = aux.tool === "files"`. `homeMode = aux.tool === "home"`.
  - `auxVisible`: `aux.open && (aux.tool !== null || aux.tabs.length > 0)`.
  - Width reservation: browserWidth hook uses `reserve: expanded?0:hist.effective, minCenter: expanded?240:360` and `disabled: !active || !aux.open || !browserMode`; existing. filesWidth similar without reserve (like side). toolWidth = browserMode ? browserWidth : filesMode ? filesWidth : side.
  - `ResizeHandle` label currently "辅助栏"; could change label based on mode? design maybe not required; use `label="辅助栏"` or dynamic: `filesMode ? "文件管理宽度" : browserMode ? "辅助栏" : ...`? Keep "辅助栏" for compatibility? For tests maybe not. Use label="辅助栏" unchanged.
  - Sidebar `<aside ... aria-label="辅助栏" data-tool={aux.tool ?? "preview"}>`; class include mode classes: `wb-files-aux` when files mode maybe for CSS; `wb-browser-aux` only browserSelected as existing; `wb-home-aux` for home.
  - Body: if tool home → render `<ToolHome .../>` (direct child flex? aside is flex column). if files → `<FileManager project=... file={aux.file} onFileChange=... onBackHome=... onClose=... expanded=... onToggleExpand=... width... onOpenInTab .../>`. For browser tool / existing previews → existing markup and BrowserPane hidden conditions adapted. `BrowserPane` render condition: existing `aux.tabs.some(t=>t.kind==="browser")&&<div style={{display:browserSelected?"flex":"none",...}}><BrowserPane ... visible={active&&auxVisible&&browserSelected} .../></div>`; if browserSelected via tool browser we ensure tabs includes browser; fine. But if tabs browser exists but active target not browser & tool browser? tool browser should show BrowserPane; sets display flex, BrowserPane visible. Existing aux.tabs bar hidden when all tabs browser; with tool browser, `hidden={aux.tool !== null || aux.tabs.every(...)}`; good.
  - Rendering previews: only when `aux.tool === null`; for browser we don't show AuxPreview footer? Existing `!browserSelected` checks. For tool home/files we render dedicated component so existing header/tabs/body not rendered. Structure:
```
{aux.tool === "home" && <ToolHome .../>}
{aux.tool === "files" && <FileManager .../>}
{aux.tool !== "home" && aux.tool !== "files" && (<>
  <div className="wb-aux-head">...</div>
  {aux.requestedByAi && ...}
  {tabs...}
  <div className=...>... existing ...</div>
  {!browserSelected && <div foot>...</div>}
</>)}
```
  - Wait `aux.tool === "browser"` falls in old rendering branch; browserSelected true; header needs back button added when tool==='browser'; fine. Body: browser pane plus maybe AuxPreview hidden when browserSelected? Existing body `{!browserSelected && (activeTarget ? <AuxPreview.../> : empty)}` so fine. Foot hidden when browserSelected. Good.
  - `ToolHome` needs close button, cards callbacks. Should it be inside component with headers? yes.
  - AI request border etc stays.

- The sidebar state stored via `onAuxChange`; FileManager updates `aux.file` with callback. Be careful stale closures: use functional updates? `onAuxChange` accepts next state only. In FileManager call `onFileChange({ expanded, selected, treeWidth })` whenever those change via helper `updateFile(patch) => onFileChange({...file, ...patch})`. Since Workbench's `onAuxChange` sets whole aux; need merge with latest aux. Provide `onFileChange` from Workbench as `(file) => onAuxChange({ ...aux, file })`; potential stale aux if rapid updates; acceptable; or use latest ref. Use `auxRef.current` in Workbench? `aux` prop re-renders synchronously each state update; handlers get fresh closures next render; rapid sequential updates in same tick? Expanded toggles one at a time. Fine. Cleaner: Workbench callbacks defined with `aux` dependency. Good.
- FileManager local focus / query / narrowView / mdView; when switching home→files component unmounts/remounts; restored from aux.file: expanded, selected, treeWidth. Query reset; narrowView initial 'tree'. If selected restored and narrow at 1100, tree shows first (narrowView tree) as design rule. Good.
- `treeWidth` clamp 180..320 and max content width-300; stored aux.file.treeWidth (default 248). Drag handle adjust; persist to aux on pointerup? Could update state local + aux file each move (Workbench re-render, FileManager stays mounted, fine). Better keep local state initialized from file.treeWidth and update aux at end? We need FileManager receives file prop changes; local state `treeWidth` initialized from file; on drag updates local state only, on pointerup call `onFileChange({...file, treeWidth})`. Similar selected/expanded need aux persistence on every change because users may close sidebar mid-load? Use props file as source of truth for expanded & selected: call `onFileChange` directly. That updates Workbench aux → re-render FileManager with new props. Fine. For treeWidth, maintain local for smooth drag and sync on end.
  - expanded as string[] in aux; convert to Set for logic; toggling builds new array. Default `[""]`.
  - When clicking file: `onFileChange({...file, selected:path, expanded:[...ancestorsExpanded]})` and trigger preview fetch; since selected prop updates asynchronously through parent, we can also set local `pendingSelected`? Hmm clicking file needs immediate loading state; if relying on prop `file.selected`, parent update triggers render quickly; then effect on selected loads preview. During that render, selected set; preview status starts loading set by effect? Effect runs after paint; initial render after click may show stale preview of previous file briefly with new header? We can manage local `preview` state and explicitly start loading in click handler before updating parent; effect also handles selected changes (for initial restore or external). Let's design:
```
const [preview, setPreview] = useState<PreviewState>({status:'idle'});
const loadedForRef = useRef<string|null>(null);
const reqSeq = useRef(0);
const loadPreview = useCallback((path) => { const seq = ++reqSeq.current; loadedForRef.current = path; setPreview({status:'loading', path}); api.workbenchReadFile(project.rootUri, path).then(res => { if(seq!==reqSeq.current) return; setPreview({status:'ready', path, data:res}); }).catch(err => { if(seq!==reqSeq.current) return; setPreview({status:'error', path, message:sanitizeError(err)}); }); }, [project.rootUri]);
useEffect(() => { const sel = file.selected; if (!sel) { reqSeq.current++; setPreview({status:'idle'}); loadedForRef.current=null; return; } if (loadedForRef.current !== sel) loadPreview(sel); }, [file.selected, loadPreview]);
```
In click handler: call `onFileChange({...})`; also call `loadPreview(path)` immediately so loading state visible; effect sees loadedForRef.current===path skip duplicate. If parent update delayed, preview state loading with `path` new but selected prop old until render; we can render based on local `preview.path`? Simpler keep local `selected` mirror? Hmm parent update is synchronous enough: setState in parent → re-render same tick batch with file.selected new and preview loading state both; since both called in event handler, React batches updates across components? Parent setState from child callback and child setState both batched; re-render shows new selected + loading. Good. If parent were delayed, negligible. loadedForRef prevents duplicate effect. On initial mount if file.selected set, effect loads.
  - For narrowView: local state; clicking file in narrow sets narrowView 'preview'; also narrow computed via ResizeObserver; `narrow` state initial from measurement effect. If preview is loading/error/ready show preview overlay when narrow && narrowView==='preview' && file.selected. Use `data-narrow-view`.
  - Retry: `loadPreview(file.selected)`; ensures skeleton then ready.
  - Refresh: clear dirs cache + errors, set `refreshTick` or call loadDir('') and expanded dirs. Since dirs in state, setDirs({}); then effect triggered? Dependencies `[expandedKey, dirsReloadKey]`; manage `reloadNonce` state increment; effect with nonce loads. We'll implement explicit reload function that resets `dirsRef.current = {}` etc. Simpler state `dirs` and in-flight refs:
```
const [dirs, setDirs] = useState<Record<string,DirState>>({});
const dirsRef = useRef(dirs); // keep sync? setState updater uses prev.
const inflight = useRef(new Set());
const loadDir = useCallback((path) => {
  if (!project.rootUri) return;
  if (inflight.current.has(path)) return;
  inflight.current.add(path);
  setDirs(prev => ({...prev, [path]: { status:'loading', entries: prev[path]?.entries ?? [], truncated: false }}));
  api.workbenchListFiles(project.rootUri, path).then(res => {
    if (disposed/current root mismatch) return...
    setDirs(prev => ({...prev, [path]: {status:'ready', entries: res.entries, truncated: res.truncated}}));
  }).catch(err => setDirs(...error...)).finally(() => inflight.current.delete(path));
}, [project.rootUri]);
useEffect(() => {
  if (!project.rootUri) return;
  // ensure all expanded dirs (including root '') have attempted load; if error, don't auto retry loops (only load if status undefined)
  expandedList.forEach(path => { if (!dirsRef.current[path] && !inflight.current.has(path)) loadDir(path); });
}, [expandedKey, project.rootUri, ...]);
```
Need dirsRef updated in effects / synchronously in setDirs? Use functional setState + track `attemptedRef = useRef(new Set())`. When root/expanded changes: for each expanded path ('' and strings), if !attemptedRef.current.has(path) {attemptedRef.current.add(path); loadDir(path)}. On error keep attempted so no automatic retry loop; retry button deletes attempted & calls loadDir; refresh clears attempted/dirs/inflight and re-triggers via reloadNonce state. `loadDir` sets state; on error `setDirs`. Good.
  - When root listing error → root dir state error; tree page shows root error block if path==''; other dir errors shown inline under their row when parent expanded. If root loading -> show skeleton `.wb-fm-tree-loading`; if root not attempted yet? show loading.
  - `expandedKey = file.expanded.join('\n')`; after refresh nonce changed triggers effect; set `attemptedRef.current.clear()` before increment nonce; also `inflight.current.clear()`; stale in-flight responses? Use generation ref `dirGenRef` incremented on refresh; callbacks check gen. Good. Implement robustly.
  - Empty state when root ready entries empty: root row then note "空文件夹" because root dir expanded & children empty → we should show "空文件夹" under root. Good.
  - Tree flatten render:
    - Frontend builds children entries from `dirs[path].entries`; entries relative paths with name/isDir/size. `entries` sorted by backend. For filter query: recursively traverse loaded dirs; produce list with depth. For normal: include root row path ''; if root expanded (file.expanded includes '') and root dir ready → render entries; for each dir entry, row; if expanded and dirs[entry.path] exists: loading/note/error/children/truncated; if not loaded (pending) show loading note? Effect triggers load; render `<div note>正在读取目录…</div>` + spinner row? Use row `.row-spin` if loading/undefined while expanded. For file entry row.
    - For filter: implement function buildFilteredRows(entries of loaded dirs): recursively; include dir if name matches or has matching descendants; if dir name matches, include dir (as matched) and maybe do not auto-expand unless loaded & has matches? Prototype's filterNode self-match returned whole subtree and auto-expanded all; but simpler: include dir if matches or descendants; if self matches and children loaded, include all children (force expand). We'll mimic. Render with `forceExpand = query !== ""`; for collapsed dirs not loaded no children; dir self match shows row; highlight. Root always included; if no matches show search empty.
  - Code syntax highlighting and metadata helpers can be in same FileManager.tsx or separate `filePreview.tsx`; keep single file maybe ~800 lines. That's acceptable, but easier maintain separate `FilePreview.tsx`? Work package lists only FileManager.tsx; can add helpers inside. Fine.

- CSS: port from prototype with prefixed classes `.wb-tool-*`, `.wb-fm-*`; ensure body/global conflicts avoid. We can largely reuse prototype CSS names but prefix all with `wb-` and scope under `.wb-aux`? e.g. `.wb-fm-head`, `.wb-fm-body`, etc. Use existing vars: `--surface`, `--surface-2`, `--surface-3`, `--line`, `--line-strong`, `--line-soft`, `--ink`, `--ink-2`, `--muted`, `--muted-2`, `--primary`, `--primary-strong`, `--primary-soft`, `--primary-line`, `--danger`, `--danger-soft`, `--mono`, `--font`, `--shadow-card`, `--ring`, `--r-sm`, etc. Need define dark token overrides for `--tok-*` within `.wb-fm` selectors or use existing tokens? App tokens don't have syntax colors; define `.wb-fm { --fm-tok-k: ... }` and `html[data-theme='dark'] .wb-fm { ... }`. Also existing app `.tag` class may already exist with own styles (from base.css? search `.tag` in base.css). Our prototype used class `tag`; formal app may have `.tag` global styles conflicting; use `wb-fm-tag` to scope. Same for `.spin`? Use `.wb-fm-spin`. `.btn` exists global (height 32 default; `.btn.sm` 26px). Use our own `.wb-fm-btn` / `.wb-fm-iconbtn` to fully control and match design; avoid global `.btn` overrides? Design prototype `.btn sm` 26–28px; global `.btn.sm` has min-height 26, padding etc; we can define scoped `.wb-fm-btn` for precise; simpler own classes. 
  - Need styles for Markdown content (`.wb-fm-md h1...`), code view (`.wb-fm-code-line`), image, states, skeleton, home cards, header etc.
  - Existing `.wb-aux` flex column; our `.wb-fm` should `flex:1; min-height:0; display:flex; flex-direction:column; width:100%;` and contain header + body. Home `.wb-tool-home` similar.
  - Ensure `.wb-aux` at ≤960 with data-tool files/home uses CSS var `--pane-width` override. Add to workbench.css at end of media query:
```
.wb-aux[data-tool="home"], .wb-aux[data-tool="files"] { width: var(--pane-width, 360px) !important; }
```
Wait `.wb-aux` inline style sets `--pane-width`? usePaneWidth returns style { width: layout.effective, minWidth:0, maxWidth:"none", flexShrink:0, "--pane-width": `${layout.effective}px` }. In Workbench, aside uses `style={auxVisible?toolWidth.style:{display:"none"}}`; so var is set. Good. At ≤960 for files/home data-tool attribute set; our CSS var rule after existing `.wb-aux` rule specificity higher. For previews/browser data-tool maybe `preview` or `browser`; old rule 340 remains (browser has own rule 92vw). Wait data-tool attr values: we'll set `data-tool={aux.tool ?? "preview"}`; for browser legacy tool null? browserSelected with tool null → data-tool "preview"; but existing browser `.wb-browser-aux` CSS 92vw overrides? `.wb-aux.wb-browser-aux` specificity higher; fine. For tool browser data-tool="browser"; CSS old 340 then `.wb-aux.wb-browser-aux` 92vw; fine.
  - Width in aside: existing `style={auxVisible?toolWidth.style:{display:"none"}}`; our `filesWidth` style includes width 452/720 etc. Good.
  - `.wb-aux` at ≤960 is absolute; when tool home/files width var rule; at 390 files inline width 366 via filesWidth computed? Let's verify usePaneWidth with `filesMin = window.innerWidth <=960 ? 320 : ...`; `filesWidth` options `min:320, max:1000, default:720, overlayInset:24, minCenter:360`; at 390: container width shellRef maybe 390; budget = containerBudget = 390 - reserve0 - minCenter360 =30; budget = min(1000,30)=30; open=true (visible aux.open, no overlay option); overlay = budget < min (30<320) = true; upper = min(max 1000, measured? container 390 - 24 = 366); lower=min(min 320,366)=320; effective=clamp(pref720,320,366)=366. Great. At 700: budget=700-360=340 ≥ min 320 → overlay=false; upper=340; effective=340; CSS width var 340; fine. At 900: budget=540; effective 540; narrow (content 539 <599) single column; fine. At 1440: container width maybe 1440; budget=1440-360=1080 but max 1000; effective 720. Wait hist not reserved in filesWidth (like side hook) → budget ignores hist 288! At 1440: min(1000,1440-360=1080)=1000; effective 720; at 1440 max available due hist is actually 792 but our filesWidth hook without `reserve: hist.effective` could allow maximize 1000 causing conv squeezed below 360? Layout: flex shell: hist 288 fixed + conv flex min-width:360 + aux width 1000 = total 1648 > 1440, shell overflow hidden; conv min-width 360 keeps 360; aux flex:none width 1000 → total 1648 > 1440, overflowing/hiding part of aux or conv? `.wb-shell overflow:hidden`, flex items shrink? hist flex:0 0 auto; aux flex:0 0 auto; conv flex:1 min-width:360; total exceeds container → flex may shrink? flex-shrink 0 for hist/aux, conv min-width 360 so overflow clipped right side of aux. Bad. So filesWidth must reserve hist like browserWidth: pass `reserve: hist.effective` (288 normally), minCenter 360. Then budget at 1440 = 1440-288-360=792; effective default 720; maximize 1000→792. At 1100 = 1100-288-360=452; effective 452. At 1280=632. Good. But at ≤960 `.wb-hist` is display none (CSS), hist.effective still 288 from hook maybe; overlay true due budget? At 900 budget=900-288-360=252 < min 320 → overlay true → upper = containerWidth - overlayInset 24 = 876 → effective pref 720 =720; CSS width var(--pane-width) => 720 (but design says min(100vw-24,720)=720) good. At 700 budget=700-648=52<320 → overlay upper=676 → effective 676? Wait pref default 720 → min(720,676)=676; CSS width 676 (fine; narrow single column). At 390: upper=366 effective 366. At 800: overlay upper=776 pref720→720. So at 900/800 files overlay gets full 720 even though existing home overlay 340; good; design says 文件管理 preferred 720 clamped to vw-24. At 1100 (>960) budget=452≥min dynamic 452 → overlay false → 452; CSS media not applied → 452. Great.
  - `filesMin` at ≤960: 320; usePaneWidth with budget=vw-648; for vw 961: budget=313 <320 → overlay true (upper=961-24=937, pref720→720). Hmm 961 is just above 960; CSS media not applied; usePaneWidth adds `.pane-overlay` class and effective 720; at 961 a 720 overlay over chat? `.pane-overlay` CSS positioning? `resizable-pane pane-overlay` maybe absolute in `.wb-shell`? We don't want 720 overlay at 961; our filesMin dynamic for >960 should be `Math.max(320, Math.min(480, available))` where available = vw-648; at 961 available 313 → max(320, min(480,313)=313)=320 > budget 313 → overlay still triggers! Because min 320 > budget 313. To avoid overlay for width 961..~968, set min = Math.max(240, Math.min(480, available)) for non-overlay? Available at 961=313; min=313; effective 313 narrow; fine. At 320 viewport overlay? ≤960 min 320; okay. So dynamic min = `window.innerWidth <= 960 ? 320 : Math.max(240, Math.min(480, window.innerWidth - 648))`; at 961 budget313 min313 non-overlay effective313; at 1024 budget376 min376; at 1440 min480. Good. Minimum 240 only at vw 889? below 960 branch uses 320. Fine. This dynamic min changes when resized; okay.
  - `browserWidth` hook has reserve hist; good.
  - For `side` home width: at >960 budget=vw-360 no hist reserve (existing) → preferred 360; but at 1100 budget=740, effective 360; fine (center = 1100-288-360=452 ≥360). At 961 budget 601, effective 360, center 313 <360? total 288+360=648; 961-648=313 < min center 360 — existing side hook ignores hist causing center <360 at 961? But at ≤960 overlay; at 961 barely above threshold = 313 center; edge minor existing behavior. Not our concern; but our home tool at 961 maybe center 313 violating min center; existing aux side already same for previews. Fine.

- Workbench `expanded` state reused for browser/files; when clicking files maximize icon; `filesWidth.setWidth(expanded ? 720 : 1000)`. Header back/home? FileManager handles.

Now formal Rust tests and frontend tests. Let's start with work package doc & story/PRD updates? Could do WP first then code. Let's write WP file; update Story status maybe after verification to avoid repeated edits, but rule says before coding. We'll update Story minimally now: status "已授权编码 · 开发中（2026-12-24 用户「按照推荐执行，授权编码」）", add coding authorization & UI准入 implementation record; update work package link. For PRD add confirmation record at end. Let's do WP file first, then targeted edits to Story/PRD, then code. Time is fine.<｜end▁of▁thinking｜>

<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="write">
<｜｜DSML｜｜ parameter name="content" string="true"># WP-CR195-FEAT021：AI 工作台侧栏文件管理工作包

- 类型：Feature 工作包 / 实现与验证
- 工作层级：**已授权正式编码**（用户 2026-12-24 针对上一轮设计截图与推荐取舍回复「按照推荐执行，授权编码」）
- 归属链：EPIC-001 → [FEAT-021](../Plan/Feature/FEAT-021-会话中心工作台.md) → [STORY-249](../Plan/Story/STORY-249-AI工作台侧栏文件管理.md) → [CR-195](../PRD/CR-195-AI工作台侧栏文件管理.md)
- 设计基准：[UI-CR195-v1](../UI/文档/UI-CR195-工作台侧栏文件管理设计.md)（`docs/UI/sidebar-files-cr195/index.html`，SHA-256 `6211E59895D4CFB7ECD91CC864ABFFC31029FBB8F5276D9A11090BE3417B04EE`；`cr195.css` `AAB5350D9A2A6EEB9CF06375A85D3F74FB119FA8647C8B09FF6B6BE2590F34B5`；`cr195.js` `52232F18F66614E7D7C36DDCE816CDB71687A4EF04752A9CC639E41034D14783`；唯一入口 `仿真原型UI.html?design=sidebar-files-cr195`）。设计状态、覆盖与 UI-SCROLL-001 条款见该文档 §1–§5。
- 用户确认的取舍（「按照推荐执行」）：Q1 关闭再打开恢复上次视图；Q2 本期只读不做写操作；Q3 首期仅文本/代码、Markdown、图片，其他类型明确不支持并回退；Q4 单层 200 项截断提示、单文件 2 MB 上限提示。
- 本次不包含：发布、构建便携版或替换外部便携版、真实用户项目数据操作、编辑/保存/文件写操作、PDF/Office/音视频预览、全文搜索、Git 状态、右键文件菜单；不改变会话运行时/输入/历史与既有浏览器、AI/链接预览标签行为和权限。

## 1. 授权与文件边界

用户授权原话：**「按照推荐执行，授权编码」**（2026-12-24）。本工作包只实现 FEAT-021 的 STORY-249；不修改其他 Feature 的实现、不覆盖工作区中其他代理未提交的改动（并发任务正在修改 `src/api/index.ts`、`src-tauri/src/commands/search_*` 等，本任务对共享文件只做精确追加）。

| 类别 | 文件 | 说明 |
| --- | --- | --- |
| 前端入口 | `src/modules/workbench/Workbench.tsx` | 工具卡片页/文件管理视图接入、`WorkbenchAuxState` 扩展、浏览器卡片返回、宽度控制；保留既有 AuxPreview/浏览器/会话逻辑 |
| 前端新增 | `src/modules/workbench/FileManager.tsx` | `ToolHome` 与 `FileManager`：目录树、筛选、预览（代码/Markdown/图片/状态）、键盘、分隔条、滚动容器 |
| 前端样式 | `src/modules/workbench/workbench-files.css`（新增）、`src/modules/workbench/workbench.css`（仅媒体查询兼容追加） | 新界面只用主题令牌；不改其他模块样式 |
| 前端 API | `src/api/index.ts`（仅 § 文件系统 末尾追加） | `WorkbenchDirEntry/WorkbenchDirListing/WorkbenchPreview/WorkbenchFileState` 类型与 `workbenchListFiles`、`workbenchReadFile` |
| 后端新增 | `src-tauri/src/commands/workbench_files.rs` | 目录列举（≤200、跳过符号链接、相对路径）、只读预览（文本/图片/空/过大/不支持）、路径安全与单测 |
| 后端注册 | `src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs`（仅追加行） | 模块声明与 2 个命令注册 |
| 验证脚本 | `scripts/verify-cr195-software.mjs`（新增）、`scripts/verify-cr195-rust.mjs`（Rust 文件逻辑独立校验，若需要） | 真实组件隔离 harness + 真实浏览器动态滚动证据 |
| 文档 | `docs/UI/文档/UI-CR195-工作台侧栏文件管理设计.md`、本工作包、`docs/Test/REPORT-CR195-软件实现验证.md`、Story/PRD/README/需求汇总/设计资源索引/参考索引对应小节 | 授权、状态、实际验证与未验边界同步 |

明确禁止：`src/modules/settings/*`、`src-tauri/src/commands/search_*`、`ai_tools.rs`、`capabilities.rs`、`requirement_sources.rs` 等并发任务文件；不新增依赖（复用 `marked`、`dompurify`、`base64`、`serde`、React、现有 pane-resize/scrollbar 机制）；不写数据库（**DB 不适用**：目录展开、当前文件、树宽按项目保存在现有 `Workspace` 的内存 `auxByProject`，不持久化、不迁移）。

## 2. 必需义务清单（完整 AC / UI 场景 / 技术约束 → 实现与验证）

| 编号 | 义务（源） | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| O-01 | AC-CR195-01 工具卡片页：无既有可恢复视图时开栏显示卡片页（头部 工具/只读/关闭、工作台工具、文件管理/浏览器两张 72px 卡片、只读声明）；点文件管理进文件管理、点浏览器进现有浏览器；返回工具回卡片页 | Workbench.tsx（`aux.tool`）、FileManager.tsx（`ToolHome`） | 真实组件：开栏/卡片点击/返回/关闭恢复 |
| O-02 | AC-CR195-02 文件管理：默认 720px（受容器约束）、头部返回/标题/根名/刷新/最大化/关闭、248+1+预览 两栏、未选空态 | Workbench.tsx（files 宽度/头部）、FileManager.tsx、workbench-files.css | 真实组件几何断言 + 截图 |
| O-03 | AC-CR195-03 目录树：根默认展开、目录优先排序、28px 行/14px 缩进、展开折叠、当前文件主色高亮 aria-current、空/加载/失败重试/截断提示 | FileManager.tsx、`workbench_files.rs` | 真实组件各状态 + Rust 单测 |
| O-04 | AC-CR195-04 筛选：已加载条目名称过滤、保留祖先、匹配高亮、无结果提示、清空恢复 | FileManager.tsx | 真实组件 fill/清空 + 截图 |
| O-05 | AC-CR195-05 点击文件：文件名先显示、读取骨架 `role=status`、读取完成原位显示、切换文件更新当前行、不改变侧栏宽度不跳页签 | FileManager.tsx（请求序号）、Workbench.tsx | 真实组件延迟 mock 读取 + 截图 |
| O-06 | AC-CR195-06 文本/代码预览：只读、行号、轻量着色、长行软换行、头部路径/只读/复制路径、底栏元信息 +「在编码中打开」 | FileManager.tsx | 真实组件断言 + 截图 |
| O-07 | AC-CR195-07 Markdown：安全渲染（`renderMarkdown` + `restrictResources`）、预览/源码分段、切换不修改原件 | FileManager.tsx | 真实组件断言 + 截图 |
| O-08 | AC-CR195-08 图片：仅白名单位图（PNG/JPEG/GIF/WebP/BMP，魔数校验）、等比显示、图注、尺寸/大小元信息、解码失败错误态 | `workbench_files.rs`、FileManager.tsx | Rust 单测 + 真实组件图片/错误态 |
| O-09 | AC-CR195-09 不支持/过大/空/失败：分别明确文案、不伪造正文、失败可重试、隐藏只读标签、保留回退 | `workbench_files.rs`、FileManager.tsx | Rust 单测 + 真实组件各状态 |
| O-10 | AC-CR195-10 宽/窄：≥600 两栏，内侧分隔条 180–320 拖动与键盘、`aria-valuenow`/互补宽度；<600 单栏树优先、点击后预览全宽带返回目录，返回/Esc 回树保留选中 | FileManager.tsx、workbench-files.css | 真实组件 1440/1100 几何与交互 + 截图 |
| O-11 | AC-CR195-11 外侧宽度/最大化还原/关闭再打开恢复/返回工具保留文件状态；浏览器卡片入口与返回 | Workbench.tsx、FileManager.tsx | 真实组件交互/几何断言 |
| O-12 | AC-CR195-12 键盘与无障碍：`role=tree/treeitem`、`aria-expanded/selected/current`、roving tabindex、↑↓ Home End ← → Enter/Space；`aria-label`；`role=status/alert` | FileManager.tsx | 真实组件键盘操作断言 |
| O-13 | AC-CR195-13 主题/视口/滚动条：浅深令牌、1440×900/1100×700/390×844 无横向溢出、≤960 抽屉；`UI-SCROLL-001` 700ms 三态与嵌套隔离、无宽度跳动、无页面异常 | workbench-files.css、FileManager.tsx、workbench.css | 真实组件矩阵 + 真实滚轮动态序列 + 截图 |
| O-14 | 边界与只读：仅项目根内、现有权限允许路径；拒绝 traversal/越界/符号链接逃逸；不跟随根外；无写入口；错误脱敏；超限不读正文；不执行 SVG/主动内容 | `workbench_files.rs`（规范化 + canonicalize + `starts_with` + `symlink_metadata` 跳过 + 2 MB 前置检查 + 魔数/UTF-8 校验）、FileManager.tsx | Rust 单测（越界/符号链接/超限/伪装/空）+ 真实组件只读界面检查；真实桌面权限另记未验 |
| O-15 | 兼容：既有 AI/会话链接只读预览标签、浏览器 `browser:open`、会话/输入/历史不改 | Workbench.tsx（`pushAux` 保留、`tool=null`）、FileManager.tsx | 真实组件回归：`panelRequest` 触发预览、浏览器卡片可见可返回 |
| O-16 | 文档同步：CR/Story/UI/LLD/验证报告/索引状态与实际一致 | 文档更新 | 文件审阅 + 链接检查 |

**跨切面约束**：无数据库/无迁移；不在日志或界面输出绝对根路径或文件内容；不动 ChatPanel/ProjectChatHost/会话订阅/草稿/队列/统计；目录逐层懒加载且每层 ≤200；单文件 ≤2 MB；请求序号防陈旧覆盖；Markdown 渲染懒加载并 DOMPurify 清洗（禁止外部资源，SVG 不渲染为图片）。

## 3. UI-SCROLL-001（滚动条按需显示）义务登记（强制）

- 稳定义务：**UI-SCROLL-001**；采用版本 **UI-CR049-v1**（[规范](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；[需求](../PRD/CR-049-滚动条仅在滚动时显示.md)）。复用正式软件共享机制 `src/components/scrollbar.ts`（启动时安装一次，捕获阶段被动监听 scroll，独立 700ms 计时，仅实际滚动事件唤醒）与 `src/theme/base.css` 全局规则；不在业务组件重复绑定监听，不新增测试专用隐藏样式，不使用 `--hide-scrollbars`。
- 本次受影响滚动容器与状态（真实组件验证必须逐项提供动态证据）：
  1. **目录树列表**（`.wb-fm-tree-scroll`）：长目录真实溢出；初始/静止滑块透明；真实滚轮滚动仅该容器加 `.scrollbar-active` 显现 `--muted-2`；连续滚动保持；停止 700ms 后隐藏；不唤醒预览区。
  2. **只读预览区**（`.wb-fm-preview-body`）：长文本/代码/Markdown 溢出；同上；与目录树嵌套隔离；显隐不改变树/预览宽度、行号与文本位置（保留原生滚动占位）。
  3. **工具卡片页**（`.wb-tool-home-body`）：矮视口溢出同规则；1440×900 无溢出时不显示。
  4. **Markdown 代码块横向溢出**与预览纵向滚动共用全局机制；原本永久隐藏的横条保持隐藏。
  5. 既有工作台历史/会话滚动区沿用全局机制未修改，本轮回归确认未被新容器唤醒。
- 禁止：`overflow:hidden` 禁用滚动、切换滚动条宽度/`display`、改变正文宽度、悬停/聚焦唤醒、重绘导致筛选输入或预览选区丢失。
- 责任实现文件：`src/modules/workbench/FileManager.tsx`（容器与真实溢出内容）、`src/modules/workbench/workbench-files.css`（仅布局/令牌，不覆盖全局滚动条规则）、复用 `src/components/scrollbar.ts` + `src/theme/base.css`。
- 验证方法：真实组件隔离 harness（真实 React + 真实 CSS + `installScrollbarReveal()`）中通过真实 `page.mouse.wheel` 分别滚动目录树与预览区，采集同条件软件截图序列（初始隐藏 / 滚动中显现 / 停止 700ms 后隐藏）与类/计算样式/宽度位置量测、嵌套隔离断言；对照设计稿同条件截图。**原生桌面 WebView2 滚动条外观本轮未验证**，列入未验边界。

## 4. 实现方案摘要

### 4.1 后端（`src-tauri/src/commands/workbench_files.rs`）

- `workbench_list_files(root_uri, rel_path) -> { entries: [{name, path, isDir, size}], truncated }`：`canonicalize` 根并校验为目录；相对路径规范为 `/`，拒绝 `..`、绝对路径、盘符冒号与 NUL；解析后 `canonicalize` 必须位于 `root_canonical` 之下；`symlink_metadata` 跳过符号链接；目录在前文件在后按名称忽略大小写排序；最多返回 200 条并置 `truncated`；返回相对项目根的路径，不暴露绝对路径；错误脱敏（不存在→ENOENT、无权限→EACCES、其他→通用原因）。
- `workbench_read_file(root_uri, path) -> WorkbenchPreview`：同一路径校验；`spawn_blocking` 读元数据；`len == 0`→`empty`；`len > 2*1024*1024`→`tooLarge { bytes, limit }` 不读正文；位图扩展名 png/jpg/jpeg/gif/webp/bmp → 读取 ≤2MB、魔数校验、base64 data URL → `{kind:"image", dataUrl, mime, bytes}`；文本扩展/常见文件名白名单 → 读取、拒绝 NUL/非 UTF-8 → `{kind:"text", text, bytes}`；其余→`{kind:"unsupported", bytes}`；SVG 不渲染为图片（若扩展名 svg 按文本源码显示）。
- 注册：`commands/mod.rs` 添加 `pub mod workbench_files;`；`lib.rs` handler 列表追加两个命令；不改现有 `fs_*` 行为。
- 单元测试（`#[cfg(test)]`）：排序/截断/traversal/越界/符号链接拒绝、空/过大/不支持/UTF-8 错误/图片魔数与伪装；本机测试二进制如受 `0xC0000139` 阻断则记录「编译通过、运行未执行」。

### 4.2 前端

- `WorkbenchAuxState` 增加 `tool: "home" | "files" | "browser" | null` 与 `file: { expanded: string[]; selected: string | null; treeWidth: number }`（默认 `tool:null`、`file:{expanded:[""],selected:null,treeWidth:248}`）。`emptyAuxState()` 更新；`Workspace` 的 `auxByProject` 无需结构改动。
- 视图优先级：`tool==="files"` → `FileManager`；`tool==="home"` → `ToolHome`；`tool==="browser"` 或既有 active browser 标签 → 现有浏览器（卡片进入时在标签栏确保 browser 标签并设 active）；`tool===null` 且有 tabs → 既有 AuxPreview/标签。`pushAux` 保持预览/AI 请求逻辑并设 `tool=null`。文件管理内文件预览不会新增 AuxTab；`onOpenInTab` 沿用既有回退。
- `toggleAux`：开则关；关时若 `tool` 为 home/files/browser 恢复对应视图；否则有 tabs 恢复 tabs；否则打开 home（不再自动浏览器）；`browser:open` 事件仍进入浏览器（`tool="browser"` 或现有 openBrowser）。关闭保留 `tool` 与 `file` 状态；`backToTools` 设 `tool="home"`。
- 宽度：`filesWidth = usePaneWidth(..., "wb-files", {default:720,min:filesMin,max:1000,side:"right",containerRef:shellRef,reserve:hist.effective,minCenter:360,overlayInset:24,disabled:!active||!aux.open||!filesMode})`；`filesMin` 在 >960 时取 `max(240, min(480, window.innerWidth-648))`，≤960 取 320（避免 `usePaneWidth` 在 1100 视口把可用 452 误判为 overlay）；`toolWidth = browserMode ? browserWidth : filesMode ? filesWidth : side`；最大化切换 `filesWidth.setWidth(expanded?720:1000)`；≤960 时在 workbench.css 为 `data-tool="home"/"files"` 设置 `width: var(--pane-width) !important` 以覆盖既有 340px 抽屉宽度限制。
- `FileManager.tsx`：
  - `ToolHome`：卡片页头部、引导、两张卡片、只读声明；回调 `onOpenFiles / onOpenBrowser / onClose`。
  - `FileManager`：`dirs` 缓存（ready/loading/error/truncated）与 `attempted/inflight/gen` refs；`ensureDir` 按已展开路径懒加载；`refresh` 清缓存并按当前展开重载；`preview` 状态与 `requestSeq`；筛选仅已加载条目；键盘 roving；分隔条 pointer + 键盘；`ResizeObserver` 量侧栏内容宽（<599 → 单栏）；`narrowView` local；Esc 回树；代码高亮/行号；Markdown 用 `renderMarkdown(content,{restrictResources:true})` 异步渲染并 DOMPurify 清洗；图片 `onLoad` 取尺寸/`onError` 报错；复制路径 `navigator.clipboard.writeText`（失败仍提示可手动复制）；底栏元信息与「在编码中打开」调用 `onOpenInTab`。
- CSS `workbench-files.css`：按 UI-CR195-v1 §2–§3 规格（数值/颜色/间距/字号）使用主题令牌；类前缀 `.wb-tool-*` / `.wb-fm-*`；不动其他模块样式；`workbench.css` 仅追加媒体查询覆盖。

## 5. 验证与完成门槛

1. `npm run build`（含 `tsc --noEmit`）通过；`cargo check --offline --all-targets`（或在依赖/并发错误下的可归因结果）通过；新增 Rust 单测 `cargo test --lib workbench_files --offline --no-run` 编译通过，运行若受 `0xC0000139` 阻断如实记录，并尝试运行；不修改其他任务导致的既有失败。
2. `node scripts/verify-cr195-software.mjs`（真实 `Workbench` + 新 `FileManager` + 真实 CSS/harness mock IPC）：1440×900 浅色主流程与全部 UI 状态、1100×700 窄侧栏、390×844 抽屉、深色；AC-CR195-01～13 界面与交互断言；`UI-SCROLL-001` 真实滚轮动态三帧（初始隐藏/滚动中/停止 700ms 后）与嵌套隔离、宽度不变；设计稿/软件同条件代表性截图成对保存到 `docs/Test/screenshots/cr195-software/`。
3. 未验证/边界：真实 Tauri/WebView2 整窗与原生滚动条外观、真实用户项目文件与 Windows 权限/ACL、真实桌面键盘与读屏、发布与便携版替换。报告如实标注；用户验收前状态保持「待验收」，不宣称用户已验收或已发布。
4. 文档同步：UI 设计文档状态→已授权编码并实现/待验收（附实现位置、软件验证与差异）；Story 状态/实现位置/验证结果/授权记录；PRD 确认记录；README/需求汇总/设计资源索引/参考索引；验证报告 `REPORT-CR195-软件实现验证.md` 与结果 JSON。

## 6. 执行结果（2026-12-24）

- 授权与变更文件：按 §1 范围完成，未触碰禁止的并发任务文件、其他模块业务逻辑或依赖；新增只读命令与前端组件/样式/验证脚本；无数据库变更。
- 验证结果：`npm run build` 通过；`cargo check --lib --offline` 通过；`cargo test --lib workbench_files --offline --no-run` 编译通过；`cargo test --lib workbench_files --offline` 进程退出 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（6 项 Rust 新单测未执行）；`node scripts/verify-cr195-software.mjs` **73/73 通过、0 页面异常**，22 张软件截图。
- 义务结果：O-01～O-16 在隔离真实组件层验证通过（O-14 的前端只读/无写入口与安全路径负向逻辑见 §1；Rust 侧运行时安全断言因测试执行环境受限未验证，见报告 §6）；UI-SCROLL-001 真实 `page.mouse.wheel` 动态三态、连续保持、停止 700ms 隐藏、嵌套隔离与宽度不变通过（截图帧 10-/11-scroll-*）。
- 交付证据：[REPORT-CR195-软件实现验证](../Test/REPORT-CR195-软件实现验证.md)、[cr195-software-results.json](../Test/cr195-software-results.json)、`docs/Test/screenshots/cr195-software/`；设计证据保持 [REPORT-CR195-设计验证](../Test/REPORT-CR195-设计验证.md)（81/81）。
- 未闭环（待验收）：Rust 新命令运行时测试（换可运行环境）、真实 Tauri/WebView2 桌面整窗、真实项目/权限/位图解码、原生滚动条外观与用户验收；未发布或替换便携版。
