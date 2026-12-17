# LLD-CR160：编码区多语言 LSP 语义导航与包内类只读跳转实现方案（方案 C）

- 关联需求：[CR-160](../PRD/CR-160-编码区多语言LSP语义导航与包内类只读跳转.md)
- 关联 Story：
  - FEAT-007：[STORY-111 CR-160 增量](../Plan/Story/STORY-111-接口实现与父类型跳转.md#cr-160-多语言-lsp-语义导航与包内类只读跳转2026-12-17)（`AC-CR160-01`～`08`）
  - FEAT-013：[STORY-023 CR-160 增量](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-160-设置插件页接入代码语言服务2026-12-17)（`AC-CR160-09`～`10`）
- 关联 UI 设计：[UI-CR160-v1](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md)（可操作入口：[仿真原型UI.html?design=editor-lsp](../UI/仿真原型UI.html?design=editor-lsp)）
- 关联 DB 设计：**不适用（无新增数据库表或持久化迁移）**。语言插件安装状态沿用现有受管插件目录清单文件（`data/plugins/lsp/` + 既有 `kb_plugins` 租约模式），LSP 索引缓存与外部只读页签均存于应用私有缓存/内存态，不污染用户项目目录。
- 当前阶段：**正式源码已实现，隔离技术与组件验证通过，待用户验收**（2026-12-17 用户明确「授权编码实现」）。
- 实际落地源码：
  - Rust 通用 LSP 宿主与受管插件：`src-tauri/src/commands/lsp/{mod.rs,registry.rs,external.rs,transport.rs,installer.rs}`、`src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs`
  - 设置中心插件扩展：`src/modules/settings/{pluginStore.ts,SettingsPlugins.tsx,plugins-cr157.css}`
  - 编码区前端导航与只读外部库页签：`src/modules/editor/{index.tsx,EditorTabs.tsx,file-types.ts}`、`src/modules/editor/navigation/{lspClient.ts,goto.ts,GotoPopup.tsx,navigation.css}`

---

## 1. 架构总览（方案 C：LSP 语义主路径 + 受管插件 + 只读外部/反编译通道 + 语法索引降级）

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 前端编码区 (src/modules/editor/)                                            │
│  navigation/                                                               │
│   ├─ goto.ts              统一编排：LSP 优先 → 不可用时降级 sharedIndex     │
│   ├─ lspClient.ts  [新增]  Tauri IPC 封装、文档同步防抖、请求代次、状态订阅 │
│   ├─ virtualDoc.ts [新增]  外部库/反编译只读页签模型（vdoc:// / ext://）    │
│   ├─ HoverTooltip.tsx[新]  Ctrl 悬停声明签名与注释摘要浮层                  │
│   ├─ LspStatusBar.tsx[新]  底部语言服务状态条（就绪/索引中/降级/去安装）    │
│   ├─ GotoPopup.tsx [复用]  多目标选择器（新增「外部库/反编译」「方法实现」）│
│   ├─ InheritanceGutter.tsx 行号旁 ↓/↑ 标记（LSP 优先，支持方法级与类型级）  │
│   └─ symbols.ts    [保留]  纯语法索引兜底引擎（不删除，无 LSP 时平滑承接）  │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ Tauri IPC (invoke + event)
┌───────────────────────────────▼────────────────────────────────────────────┐
│ 后端 Rust 通用 LSP 宿主 (src-tauri/src/lsp/) [新增模块]                     │
│  ├─ mod.rs        LspManager：按 (rootUri, serverId) 懒启动、并发复用、回收 │
│  ├─ transport.rs  stdio Content-Length JSON-RPC 2.0 异步收发、超时与取消    │
│  ├─ registry.rs   6 个语言包描述符（后缀、root markers、静态只读初始化参数）│
│  ├─ external.rs   受控只读通道：白名单校验（LSP 返回 URI 登记表 + 只读目录）│
│  │                + 虚拟文档解码（jdt://、jar!/、csharp-meta://）           │
│  └─ installer.rs  语言插件受管安装/检测/卸载（复用 updater GitHub 加速链路）│
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ stdio JSON-RPC 2.0（纯静态分析，禁止执行用户代码）
┌───────────────────────────────▼────────────────────────────────────────────┐
│ 受管语言分析插件目录 (data/plugins/lsp/<plugin-id>/)                         │
│  [1] Java       : jdtls (+ 本机 JDK 复用 / 私有精简 JRE) + Fernflower 反编译│
│  [2] .NET / C#  : Roslyn / csharp-ls 静态分析 + ICSharpCode.Decompiler      │
│  [3] Python     : basedpyright-langserver（跑在应用私有 Node 24）           │
│  [4] TS/JS/Vue  : vtsls + @vue/language-server（跑在应用私有 Node 24）      │
│  [5] HTML/CSS   : vscode-langservers-extracted（跑在应用私有 Node 24）      │
│  [6] C / C++    : clangd 静态单文件二进制（零编译模式 + 可选 compile_db）   │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 六大受管语言分析插件包规划（覆盖 8+ 常见语言，全静态、零用户运行时负担）

为了既覆盖「`java / .net / python / ts / js / vue / html / C` 等常见语言」又避免插件列表过于零碎，将语言分析插件整合为 **6 个高内聚受管插件包**，全部纳入「设置 → 插件」统一管理：

| 插件 ID | 覆盖语言与扩展名 | 底层开源引擎（许可） | 依赖策略（零用户配置负担） | 包内类 / 反编译处理方式 | 静态只读安全防护 |
| --- | --- | --- | --- | --- | --- |
| `lsp-java` | Java (`.java`) | **Eclipse JDT.LS** (EPL-2.0) + 内置 Fernflower 反编译器 | 优先复用本机 JDK 17+；无本机 JDK 时自动拉取隔离精简私有 JRE（仅启动 `jdtls`，绝不运行用户项目） | 读取项目 `pom.xml`/`build.gradle` 依赖树指向的本地 `~/.m2`/`~/.gradle` jar；`jdt://contents/...` 请求 `java/classFileContents`，有 `-sources.jar` 返源码、无源码自动反编译 | 禁用自动 Gradle/Maven 构建任务执行与任意插件脚本；仅离线解析依赖元数据与本地 jar 索引；无本地 jar 时清晰提示缺失而非联网拉包 |
| `lsp-dotnet` | C# / .NET (`.cs`, `.razor`) | **csharp-ls** 或 **Roslyn Language Server** (MIT) + **ICSharpCode.Decompiler** (MIT) | 自包含静态二进制包（或复用本机已装 .NET SDK）；无需 `dotnet run` | 解析 `.sln`/`.csproj` 指向的本地 `~/.nuget/packages` 与参考程序集；自定义 URI `csharp-meta://` 经反编译生成只读 C# 源码 | 禁用 MSBuild arbitrary target 执行与源码生成器外部脚本执行；仅读取静态项目引用与 DLL 元数据 |
| `lsp-web-ts` | TypeScript / JavaScript / Vue (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.vue`) | **`@vtsls/language-server`** (MIT) + **`@vue/language-server`** (MIT，hybridMode 与 vtsls 联动) | **直接复用应用已有私有 Node 24**（零额外运行时，包体约 18 MB） | 原生解析 `tsconfig.json` / `jsconfig.json` / `paths` / Monorepo workspace 与 `node_modules` 中的 `.d.ts` 及源码，返回 `file://` 只读跳转 | 禁用 TS 插件任意外部代码加载（`tsserver.pluginPaths` 仅白名单内置 `@vue/typescript-plugin`） |
| `lsp-python` | Python (`.py`, `.pyi`) | **`basedpyright-langserver`** (MIT) | **直接复用应用已有私有 Node 24**（纯 JS/TS 静态分析器，**无需本机安装 Python**，包体约 12 MB） | 原生扫描项目 `.venv` / `venv` / `pyproject.toml` / 本地 `site-packages` 源码与内置 `typeshed` 标准库存根，直接只读打开 | 纯静态类型分析器，天然绝不执行任何 `.py` 或 `setup.py` |
| `lsp-web-markup` | HTML / CSS / SCSS / Less (`.html`, `.htm`, `.css`, `.scss`, `.less`) | **`vscode-langservers-extracted`** (MIT) | **直接复用应用已有私有 Node 24**（包体约 6 MB） | 支持 HTML `<link>`/`<script>`/锚点与 CSS `@import`/变量/选择器定义跳转；可同时辅助 `.vue` 模板标签 | 纯静态解析，无脚本执行 |
| `lsp-clangd` | C / C++ (`.c`, `.h`, `.cpp`, `.cc`, `.cxx`, `.hpp`) | **LLVM `clangd`** (Apache-2.0 with LLVM Exception) | 单文件原生二进制（Windows x64 官方 release，约 35 MB，**无需本机装 MSVC/GCC**） | 读取项目头文件、可选 `compile_commands.json` 以及本机/内置标准库头文件目录，支持声明↔定义互跳与 `#include` 跳转 | 绝不触发 `cmake` / `make` / `ninja`；无 `compile_commands.json` 时启用启发式头文件搜索与静态回退编译标志 |

> **关键设计说明（回应“不需要运行时，我只看不启动”）**：
> - TS/JS/Vue/HTML/CSS/Python/C/C++ 七大语言均不需要用户本机安装任何开发运行时；
> - Java 与 .NET 的静态分析引擎自身在技术上依赖 JVM / CLR 来加载其字节码与元数据解析库，但它们被**严格封装为只读静态分析器**（运行在应用私有沙箱目录，不注册系统环境变量、不提供“运行/调试”入口、不执行用户项目任何一行代码或构建脚本）。

---

## 3. 核心技术机制设计

### 3.1 Rust 通用 LSP 宿主（`src-tauri/src/lsp/`）

#### 3.1.1 实例生命周期与路由
- **实例键**：`(canonical_root_uri, server_id)`，同一项目同一语言共享一个后台子进程；
- **懒启动**：仅在用户打开受支持语言的文件、或触发该文件的 `Ctrl+左键` / `hover` / `gutter` 时启动，冷启动不阻塞界面编辑；
- **状态机**：
  `uninstalled` → `starting` → `indexing`（通过 LSP `$/progress` WorkDoneProgress 实时推送进度百分比与当前阶段，如 `正在解析 pom.xml 依赖…`）→ `ready`；异常时进入 `degraded`（退避重启上限 3 次，期间前端无缝回落语法索引）；
- **自动回收**：切换项目立即发送 `shutdown` + `exit`（超时 2s 强杀进程树，Windows 走现有 Job Object 防止孤儿进程）；闲置超过 5 分钟无编辑/跳转操作自动回收；
- **不污染用户仓库**：LSP 的工作空间索引缓存（如 `jdtls -data <dir>`、`clangd` 后台索引目录）统一写入应用私有缓存目录 `data/cache/lsp/<root_hash>/<server_id>/`，绝不在用户源码仓库里生成 `.metadata`、`.cache` 或临时文件。

#### 3.1.2 文档同步协议
- 编辑器打开文件时调用 `lsp_did_open(rootUri, uri, languageId, version, text)`；
- 文档编辑时采用 250ms 防抖发送 `lsp_did_change`（增量或全量同步，按 server capability 决定）；
- 保存时发送 `lsp_did_save`，关闭页签时发送 `lsp_did_close`；
- **只读外部库/虚拟页签**同样发送 `didOpen`（标记只读），从而让用户在打开的 jar 反编译源码或 `node_modules` 类型文件里**继续按 `Ctrl+左键` 链式跳进下一层父类/接口**。

#### 3.1.3 统一 Tauri IPC 契约
```rust
// 位置查询（definition / implementation / typeDefinition / declaration / references）
#[tauri::command]
pub async fn lsp_navigate(
    root_uri: String,
    doc_uri: String,        // 普通 file:// 或虚拟 jdt:// / csharp-meta:// / ext://
    line: u32,              // 0-based LSP 行号
    character: u32,         // 0-based UTF-16 列号
    kind: NavKind,          // Definition | Implementation | TypeDefinition | References
) -> Result<LspNavResult, String>;

// 悬停摘要（Ctrl 悬停展示类型签名与文档）
#[tauri::command]
pub async fn lsp_hover(
    root_uri: String,
    doc_uri: String,
    line: u32,
    character: u32,
) -> Result<Option<LspHoverResult>, String>;

// 批量视口内符号实现/重写探测（驱动行号旁 ↓/↑ gutter）
#[tauri::command]
pub async fn lsp_gutter_markers(
    root_uri: String,
    doc_uri: String,
    start_line: u32,
    end_line: u32,
) -> Result<Vec<LspGutterMarker>, String>;

// 读取只读外部依赖或反编译虚拟文档正文（严格受控白名单）
#[tauri::command]
pub async fn lsp_read_readonly_doc(
    root_uri: String,
    doc_uri: String,
) -> Result<ReadonlyDocPayload, String>;

// 查询当前项目各语言引擎状态（供底部状态条展示）
#[tauri::command]
pub async fn lsp_status(root_uri: String, path: String) -> Result<LspStatusInfo, String>;
```

返回结果结构约定：
```ts
export interface LspLocationTarget {
  uri: string;                 // 原始 URI（file:// 或 jdt:// / csharp-meta://）
  displayPath: string;         // 界面展示路径，如 "spring-web-6.1.jar!/.../RestTemplate.class"
  isExternal: boolean;         // 是否位于项目 rootUri 之外
  isDecompiled: boolean;       // 是否由反编译器/元数据生成
  packageLabel?: string;       // 包/依赖来源标签，如 "org.springframework:spring-web:6.1.3"
  line: number;                // 1-based 行号
  col: number;                 // 1-based 列号
  symbolName?: string;
  kind?: string;               // class / interface / method / function / field / ...
  relation?: "direct" | "indirect" | "super" | "override" | "external";
  preview: string;             // 目标行源码预览（截断 ≤200 字符）
}
```

---

### 3.2 “包中的类”只读访问与反编译安全模型（`external.rs`）

针对当前 `fs_read_file` 死卡 `rootUri` 导致包内类完全无法打开的核心阻塞，设计**独立只读通道**（绝不放宽 `fs_write_file` / `fs_read_file` 原边界）：

1. **会话级目标签发账本（Capability Token / Allowlist）**：
   - 当 `lsp_navigate` 收到 LSP 返回的任何项目外 URI（`file://` 指向 `node_modules` / `~/.m2` / `~/.gradle` / `~/.nuget` / `.venv` / 系统头文件，或 `jdt://` / `csharp-meta://` / `zipfile://`）时，后端在当前 `LspManager` 的内存白名单 `issued_readonly_uris` 中登记该规范化 URI（并校验其不是敏感系统路径如 `~/.ssh`、`AppData/Roaming` 凭证目录等）；
   - 前端打开该只读页签调用 `lsp_read_readonly_doc(root_uri, doc_uri)` 时，后端**必须校验 `doc_uri` 存在于该项目的 `issued_readonly_uris` 中**，否则拒绝访问；
2. **三类只读包内容的统一读取实现**：
   - **普通外部源码文件**（`file://`，如 `node_modules/react/index.d.ts`、`.venv/lib/site-packages/requests/api.py`、`include/stdio.h`）：以只读句柄打开，大小上限 2MB，UTF-8/自动编码解码返回，标记 `readOnly: true, sourceKind: "external-file"`；
   - **Java JAR / 反编译类**（`jdt://contents/...`）：后端向 `jdtls` 发送标准扩展请求 `java/classFileContents`（入参 `{ uri }`），直接返回源码文本（若本地存在 `-sources.jar`，`jdtls` 自动返回带完整注释的原源码；若只有 `.class`，内置 Fernflower 自动反编译为规范 Java 源码），标记 `readOnly: true, sourceKind: "decompiled"` 或 `"jar-source"`；
   - **.NET 元数据 / 反编译类**（`csharp-meta://...` 或 `csharp/metadata` 扩展）：通过语言服务器内置元数据/反编译接口取回只读 C# 声明或反编译代码，标记 `readOnly: true, sourceKind: "decompiled"`；
   - **压缩源码归档兜底**（如 JDK `src.zip` 或本地 `*-sources.jar` 的 `jar://` URI）：复用仓库已有的 `zip` crate 直接按内部条目只读解压单文件，不落盘污染磁盘。
3. **编辑区只读页签行为契约**：
   - CodeMirror 使用 `EditorState.readOnly.of(true)` + `EditorView.editable.of(false)`，彻底禁用修改、撤销写盘和自动保存；
   - 页签标题前缀小锁/包图标，悬停显示完整包路径（如 `spring-context-6.1.3.jar › ApplicationContext.class`）；
   - 底部状态条（遵循 CR-132 顶部精简原则，不插入页签与代码之间）显示「只读 · 外部库源码 / 反编译（来源：`xxx.jar`）」，并提供「复制全限定名」与「返回来源文件（Alt+←）」快捷操作。

---

### 3.3 前端导航编排与无缝降级（`src/modules/editor/navigation/`）

1. **统一路由策略（`goto.ts`）**：
   ```text
   用户触发 Ctrl+左键 / Ctrl+Alt+左键 / Ctrl+Alt+B / Ctrl+U / Gutter 点击
     │
     ├─ 1. 检查当前文件 LSP 状态
     │    ├─ ready → 调用 lsp_navigate(...)
     │    │    ├─ 命中 1 个目标 → 若为项目内文件走 openAt(path, line, col)；
     │    │    │                  若为外部/虚拟 URI 走 openReadonlyVirtual(docUri, line, col)
     │    │    ├─ 命中 N 个目标 → 弹出 GotoPopup（展示普通/外部库/反编译徽章与包来源）
     │    │    ├─ 光标本身已在定义位置（definition 回到自身）→ 自动转为查 implementation/references
     │    │    └─ 命中 0 个目标 → 提示明确原因（如「未找到定义」或「本机依赖缓存未找到该外部包」）
     │    │
     │    └─ starting / indexing / uninstalled / error →
     │         ├─ 若语言在旧语法索引支持范围内（TS/JS/Java/C#/Python）→ 自动回落 sharedIndex
     │         │  并在提示/选择器标注「当前为语法索引降级模式，安装对应语言插件可跳包内类与方法实现」
     │         └─ 若为新增语言（Vue/HTML/C/C++）→ 底部状态条与 Toast 引导一键前往「设置 → 插件」安装
   ```
2. **解除方法级实现拦截**：
   - 当 LSP 为 `ready` 且具备 `implementationProvider` 能力时，跳过原 [goto.ts:245–249](<D:\github\AI_Delelovelop\src\modules\editor\navigation\goto.ts#L245-L249>) 的方法名拦截，直接请求 `textDocument/implementation`，实现**接口方法 → 实现类重写方法**的精准跳转；仅在降级到语法索引时保留原拦截提示。
3. **Ctrl 悬停增强**：
   - `Ctrl` 按住悬停标识符时，仍保留直接点击不依赖 hover 的原则（READ-02）；同时异步触发 `lsp_hover`，若返回类型签名或简短文档注释，在光标旁以轻量卡片展示（支持最大高度内按 `UI-SCROLL-001` 滚动）。
4. **继承与重写 Gutter 标记（`InheritanceGutter.tsx`）**：
   - LSP `ready` 时仅对**视口 ±60 行**内的类型与方法声明批量请求 `lsp_gutter_markers`（500ms 防抖），渲染 `↓`（有实现/被重写）与 `↑`（实现接口/重写父方法），点击走同一多目标选择器；LSP 未就绪时沿用既有 `typesInFile`。

---

### 3.4 与设置中心「插件」页（CR-157）的集成边界

- **复用 CR-157 完整框架**：不另造第二套插件管理界面。扩展 `pluginStore.ts` 与后端插件注册表，将插件分为两大类（顶部保留「已安装 / 未安装 / 全部」Tab，增加轻量分类筛选胶囊：`全部类型 / 文档与知识 / 代码语言分析`）：
  - 文档与知识：ONLYOFFICE、BGE 语义模型（既有）；
  - 代码语言分析：Java (`jdtls`)、.NET / C# (`csharp-ls`)、Python (`basedpyright`)、TS / JS / Vue (`vtsls + vue`)、HTML / CSS (`web-markup`)、C / C++ (`clangd`)。
- **同源 GitHub 加速下载**：全部 GitHub Release 来源的语言插件（`jdtls`、`clangd`、`csharp-ls`、npm tarball 镜像）统一复用 `updater::accelerated_fetch`（直连优先 → 加速镜像回退 → SHA-256 强制校验），并在插件详情抽屉透明展示线路与环境检测结果（例如“已检测到本机 JDK 21，可直接复用，无需下载精简 JRE”）。
- **编码区联动跳转**：编码区底部 LSP 状态条在「未安装插件」状态点击「安装语言插件」，直接打开设置弹窗并切换到「插件」页定位对应语言插件详情抽屉（复用 CR-157 的 `openSettings("plugins", pluginId)` 联动机制）。

---

## 4. 按规则拆分单特性执行包（供后续编码授权使用）

依据 `AGENTS.md §7.2.1`（一个执行会话最多一个 Feature），正式获得编码授权后需拆为以下两个独立执行包按序实施：

1. **执行包 A（FEAT-013 / STORY-023 · 设置中心代码语言插件管理）**
   - 范围：`src/modules/settings/{pluginStore.ts,SettingsPlugins.tsx,plugins-cr157.css}`、`src-tauri/src/lsp/installer.rs`（插件清单、环境检测、受管下载/卸载与进度事件）。
   - 交付标准：能在「设置 → 插件」查看 6 个代码语言分析插件，按 Tab/分类/搜索筛选，真实检测本机/受管状态，复用 GitHub 加速下载校验与安全卸载。
2. **执行包 B（FEAT-007 / STORY-111 · 编码区 Rust LSP 宿主、只读包内类页签与导航升级）**
   - 范围：`src-tauri/src/lsp/{mod.rs,transport.rs,registry.rs,external.rs}`、`src-tauri/src/lib.rs`、`src/modules/editor/{index.tsx,EditorTabs.tsx,CodeArea.css}`、`src/modules/editor/navigation/*`。
   - 交付标准：覆盖 Java / .NET / Python / TS / JS / Vue / HTML / C/C++ 的项目内定义、方法级与类型级实现、包内类/jar 反编译只读打开与链式跳转、Hover 签名与语法索引平滑降级。

---

## 5. 验证与回归策略

| 维度 | 验证方式（待正式编码授权后执行） |
| --- | --- |
| 协议与生命周期 | Rust 单元测试：JSON-RPC 编解码、超时取消、崩溃退避、切换项目回收、Job Object 进程树清理 |
| 只读安全边界 | Rust 安全测试：未登记外部路径拒绝访问、目录穿越拒绝、只读外部路径尝试调用 `fs_write_file` 拒绝、不触发任何构建脚本 |
| 8+ 语言真实夹具 | 合成多语言项目夹具（含本地 mock jar/sources.jar、node_modules `.d.ts`、`.venv` 包、`.cs`、`.vue`、`.html`、`.c/.h`）实测定义、方法实现、包内链式跳转与反编译 |
| 降级与回归 | 卸载/停止 LSP 时验证旧语法索引自动接管、无报错、不阻塞编辑；CR-090/CR-094/CR-132 既有交互零回归 |
| 视觉与滚动条 | 按 [UI-CR160-v1](../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md) 同视口浅/深/390px 窄屏成对截图 + `UI-SCROLL-001`（700ms 停止隐藏）动态序列验证 |

---

## 6. 变更记录

| 日期 | 说明 |
| --- | --- |
| 2026-12-17 | 初版方案定稿（仅技术设计，未实施编码）。 |
| 2026-12-17 | 依据用户「授权编码实现」完成前后端正式实现与验证（`cargo check --lib` exit 0、Rust LSP 单测 9/9、`tsc`、`vite build`、旧编码阅读回归 40/40、CR-160 真实组件验证 15/15 及图审通过）；真机 Tauri 宿主实网下载各语言服务器与真实多语言大仓实测仍待用户验收。 |
