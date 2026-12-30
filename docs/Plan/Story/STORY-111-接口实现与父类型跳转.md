---
id: STORY-111
type: story
title: "接口实现与父类型跳转"
parent: FEAT-007
---

# STORY-111：接口实现与父类型跳转

## 2026-12-10：类型级入口统一

- 用户明确授权编码，主代理负责；源码已实现、验证中。采用[UI-CR094-v2](../../UI/文档/UI-CR094-多语言代码阅读导航.md)，[工作包](../../LLD/WP-FEAT007-20261210-编码阅读完善.md)／[实际验证](../../Test/REPORT-FEAT007-20261210-编码阅读完善.md)。
- **AC-STORY-111-07**：Ctrl+Alt点击、Ctrl+Alt+B、右键「跳转到实现」、类型声明gutter↓共用类型关系查询；单结果定位、多结果选择，展示路径/行号/关系/预览，不默认第一项；父类型↑同样处理单/多结果。
- **AC-STORY-111-08**：方法名不以同名类型/方法猜测实现，明确提示方法级不支持；无实现/失败可见，正文/选区/保存状态不丢失。
- 不接LSP、不启动桌面或业务项目，原间接继承、C#/Python精度约束保持。原方法级语义和完整桌面未验，不标整项完成。

- 类型：用户故事（正式能力增量）
- 所属 Feature / PRD：[FEAT-007 文件草稿与分支上下文](../Feature/FEAT-007-文件草稿与分支上下文.md)／[CR-094 多语言代码阅读导航](../../PRD/CR-094-多语言代码阅读导航.md)（S2）
- 来源与确认依据：CR-094（S2）；用户 2026-11-26 原话「先支持 java/C#/python 然后尽量 ide 精确，不行就精度损失吧」「我这里主要是方便看代码，阅读代码，不会实际运行启动代码」。
- 负责人 / 优先级 / 状态 / 依赖：lead（集成）／P1／**验证中（源码已实现，技术验证通过；真机与视觉待验）**／依赖 [STORY-110](STORY-110-多语言符号索引适配层.md) 的适配层与继承关系；复用 CR-090 的 `GotoPopup`／导航历史／打开定位入口。
- 目标：作为读代码的人，我希望在一个接口上能一步跳到实现它的类、在一个实现类上能一步跳到它的父类型，以便顺着调用链读懂结构，而不用满地找 `extends`／`implements`。
- 本次包含：接口→实现类（含**间接继承**标注：经中间父类继承而来的实现要说明「经由 X」）；实现类→父类型；快捷键 `Ctrl+Alt+B`（跳实现）、`Ctrl+U`（跳父类型）、鼠标 `Ctrl+Alt+左键`，右键菜单「转到实现」「转到父类型」；多目标复用 CR-090 多目标选择器；三语言各自的精度边界提示。
- 不包含：查找引用（Find Usages）、类型层级树面板、悬停文档、用法高亮、埋点式「谁调用了它」；LSP；C/C++/Go/Vue。

## 验收标准

- **AC-STORY-111-01**（Java 接口↔实现双向跳转）：给定 Java 项目里 `interface I` 与 `class A implements I`、`class B extends A`，当在 `I` 上按 `Ctrl+Alt+B`（或右键「转到实现」、或 `Ctrl+Alt+左键`），则弹出多目标选择器列出 `A` 与 `B`，其中 `B` 标注「经由 A 间接实现」；在 `B` 上按 `Ctrl+U`（或右键「转到父类型」）则跳到 `A`，在 `A` 上再按 `Ctrl+U` 可选 `I`；全程**只读、不修改文件内容**。验证方式：设计原型操作 ＋ 手工 ＋ 自动化（解析夹具）。
- **AC-STORY-111-02**（C# 接口／抽象类跳转，父类型统一呈现）：给定 C# `class D : Base, IFoo, IBar`，当在 `IFoo` 上执行「转到实现」则列出 `D`；在 `D` 上执行「转到父类型」则**把 `Base`／`IFoo`／`IBar` 同列**，条目与标题统一写「父类型」（不出现「基类 vs 接口」的分类标签），并在提示中说明**语法索引无法区分二者**。验证方式：设计原型操作 ＋ 手工 ＋ 自动化。
- **AC-STORY-111-03**（Python 继承跳转与动态绑定不可见）：给定 Python `class Child(Base)` 与 `class Impl(ABC)`，当在 `Base` 上执行「转到实现」、在 `Child` 上执行「转到父类型」，则分别列出 `Child` 与 `Base` 并正确跳转；而对**动态注册／`getattr` 生成的子类**，结果中不出现猜测项，界面提示「基于语法索引，可能不全」。验证方式：手工 ＋ 自动化（Python 夹具含正反例）。
- **AC-STORY-111-04**（精度边界不静默给错）：给定 Java 的**匿名内部类**、**Lambda 体**、**泛型实参**（`List<Foo>` 中的 `Foo`）、**跨 jar** 实现，或 C# 的 `partial class`／源生成器实现，或 Python 的 `ABCMeta.register()` 虚拟子类，当用户在这类位置上执行跳转，则**不跳到一个看似正确的错误位置**：要么给 0 目标并提示「基于语法索引，可能不全 · 该语言限制」，要么列出候选并在选择器顶部常驻该提示；提示必须可点开查看该语言的「识别不到什么」说明（口径同 CR-094 §5.1）。验证方式：设计原型操作 ＋ 手工。
- **AC-STORY-111-05**（边界：无实现／多实现／同名跨包）：给定某接口**无任何实现**，当执行「转到实现」则提示「未找到实现（基于语法索引，可能不全）」且不弹空白选择器；给定某接口有 **20 个实现**，则选择器最多一次列 **12** 条并显示「共 20 个，已显示前 12 个」，可继续查看其余；给定**同名类型分布在不同包**（如 `a.User` 与 `b.User`），则候选条目以「包/命名空间 + 类型名 + 文件:行」区分并列展示，**不默认选中**第一项，确认后才跳转；跳转失败一律只提示，不抛异常、不影响编辑。验证方式：设计原型操作 ＋ 手工 ＋ 自动化（计数与截断分支）。
- **AC-STORY-111-06**（回归与只读）：给定 CR-090 已交付的能力，当本故事上线后，`Ctrl+点击`跳定义、多目标选择器、面包屑、`Alt+←/→` 导航历史、TS/JS 文件上的既有跳转结果**与 CR-090 一致**；所有新增跳转（`Ctrl+Alt+B`／`Ctrl+U`／`Ctrl+Alt+左键`／右键菜单）只读，**不修改文件内容、不改变页签脏点状态**，且新增快捷键不与编辑器既有快捷键冲突（`Ctrl+U` 在编辑态原有行为须先查清并在 LLD 记录）。验证方式：自动化（回归夹具）＋ 手工（CR-090 五类场景复跑）。

## 方案与准入

- 方案：`LLD-CR094`（随设计同批产出）。复用 `navigation/goto.ts` 的 0/1/N 分支与 `GotoPopup`，新增 `gotoImplementation`／`gotoParentType` 两个入口；`Ctrl+Alt+左键` 走 `modifier.ts` 的 Alt 修饰判定；右键菜单复用 `FileContextMenu` 的键盘可达与视口夹紧实现。数据设计：**不适用**（无持久化）。快捷键冲突检查是开发前必做项。
- UI 准入（涉及界面）：受影响场景＝多目标选择器（含「经由 X」「共 N 个」）、右键菜单两项、无实现提示、精度提示与语言限制说明面板、深色／窄屏；设计资源 `UI-CR094-v1`（另一子代理产出，待登记，含 UI-SCROLL-001 适用场景）；**设计未登记不得进入开发**。
- 实现位置：`src/modules/editor/navigation/goto.ts`（gotoImplementationsAt/gotoSupertypesAt）、`GotoPopup.tsx`（note 标注）、`index.tsx`（Ctrl+Alt+B / Ctrl+U / 右键菜单）。
- 验证结果：`npx tsc --noEmit` 0 错误；`npm run build` 成功；适配器断言 Java 77/77、C# 51/51、Python 55/55、TS 等价性 31/31；索引聚合 27/27（lead 复核）。详见 [REPORT-CR094](../../Test/REPORT-CR094-多语言代码阅读导航验证.md)。
- 验收结论及依据：未验收。
- 阻塞、遗留事项和下一步：等待 `UI-CR094-v1`；开发前必须先确认 `Ctrl+U` 与编辑器／系统既有键位不冲突（若冲突，取推荐替代键并在设计稿与 LLD 同步，不擅改）。

## CR-160：多语言 LSP 语义导航与包内类只读跳转（2026-12-17）

- 来源：2026-12-17 用户反馈编码区仍有部分类、实现类及包中类无法 `Ctrl+左键` 跳转，确认采用方案 C 并指定「支持 java/net/python/ts/js/vue/html/C 等常见的语言，不需要运行时，我只看不启动」。
- 归属与状态：主归属 FEAT-007（设置插件目录扩展跨域关联 FEAT-013 / STORY-023）；当前状态为**待验收（2026-12-17 用户明确「授权编码实现」，已完成前后端正式源码实现与隔离验证）**；既有 CR-094 实现与验收记录保持不变。
- 实现位置：`src-tauri/src/commands/lsp/{mod.rs,registry.rs,external.rs,transport.rs,installer.rs}`、`src/modules/editor/{index.tsx,EditorTabs.tsx,file-types.ts}`、`src/modules/editor/navigation/{lspClient.ts,goto.ts,GotoPopup.tsx,navigation.css}`。
- 验证结果：`cargo check --lib` 通过；Rust `commands::lsp::` 单元/安全测试 **9/9 通过**；`npx tsc --noEmit` & `npx vite build` 通过；既有编码阅读回归 `verify-editor-reading-core.mjs` **40/40 通过**；真实软件组件验证 `verify-cr160-software.mjs` **15/15 通过（0 错误）**，含 3 场景图审修正与 `UI-SCROLL-001` 动态显隐验证（[cr160-software-results.json](../../Test/cr160-software-results.json)）。未验证：真实 Tauri 原生桌面窗口、外网实装各语言服务器及真实大仓端到端跳转、发布与用户验收。
- 关联文档：[CR-160 需求](../../PRD/CR-160-编码区多语言LSP语义导航与包内类只读跳转.md) ／ [LLD-CR160 技术方案](../../LLD/LLD-CR160-编码区多语言LSP语义导航与包内类只读跳转.md) ／ [UI-CR160-v1 设计说明](../../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md) ／ [唯一原型入口](../../UI/仿真原型UI.html?design=editor-lsp)
- 验收标准：
  - **AC-CR160-01**（8+ 常见语言语义定义跳转）：给定已安装对应语言分析插件的 Java / .NET(C#) / Python / TS / JS / Vue / HTML / CSS / C / C++ 项目，当用户按 `Ctrl+左键`（macOS `⌘+左键`）点击项目内类、接口、方法、组件或头文件符号，则通过 LSP 精准定位至真实定义（无 5000 文件 / 12 层深度截断）；若光标本身位于定义处，则提示或列出其引用/实现。
  - **AC-CR160-02**（方法级与类型级实现/父类型跳转）：给定接口、抽象类或其成员方法，当用户触发 `Ctrl+Alt+左键`、`Ctrl+Alt+B`、右键「跳转到实现」或点击行号旁 `↓` gutter，则通过 LSP `textDocument/implementation` 精准列出所有项目内及依赖包内的实现类与重写方法；`Ctrl+U` 与 `↑` gutter 精准跳回父类型或被重写声明。
  - **AC-CR160-03**（包内类与反编译只读打开）：给定指向外部依赖包的符号（Java 本地 Maven/Gradle jar、.NET NuGet dll、Python `.venv/site-packages`、TS/Vue `node_modules` `.d.ts`/源码、C/C++ 头文件），当 `Ctrl+左键` 跳转时，后端经受控只读通道读取外部源码或由 LSP 反编译（`jdt://`、`csharp-meta://`），在编码区以只读页签打开，页签带只读/反编译标识，底部展示依赖包来源且严格禁止写入。
  - **AC-CR160-04**（外部库内链式导航与历史）：给定已打开的外部库或反编译只读页签，当在其中继续 `Ctrl+左键` 或点击父类型跳转时，可继续链式跳入下一层父类或更深层包类，且 `Alt+←/→` 导航历史完整记录并可返回原项目文件。
  - **AC-CR160-05**（纯静态只读零运行安全边界）：在任意项目开启 LSP 导航全过程，软件绝不编译运行用户代码、绝不自动执行 `mvn`/`gradle`/`npm`/`dotnet`/`cmake`/`setup.py` 等构建脚本，编码区不新增运行或调试按钮；`lsp_read_readonly_doc` 严格校验会话级白名单，拒绝未登记外部路径与写操作，索引缓存写入软件私有目录不污染项目仓库。
  - **AC-CR160-06**（平滑降级与缺失缓存明确提示）：当目标语言分析插件未安装或处于首次索引中时，TS/JS/Java/C#/Python 自动降级至既有语法索引并在底部状态条与选择器明示降级原因及「前往设置 → 安装语言插件」入口；当本机依赖缓存确实缺失某第三方包时，明示静态只读不自动拉包，不给出错误跳转。
  - **AC-CR160-07**（Ctrl 悬停签名摘要与代次取消）：按住 `Ctrl` 悬停标识符时异步展示 LSP 类型签名与文档摘要浮层（不影响直接点击速度）；切换项目、切文件或编辑内容后过期请求与旧选择器立即失效，且后台 LSP 进程在切换项目或闲置后自动回收无进程泄漏。
  - **AC-CR160-08**（视觉与滚动条义务）：继承 CR-132 40px 页签紧邻代码布局与 CR-156 351px 左侧栏；支持浅/深主题与 390px 窄屏无横向溢出；文件树、代码区、只读包页签、多目标选择器与 Hover 浮层均满足 **UI-SCROLL-001 / UI-CR049-v1**（静止隐藏、实际滚动显示、停止 700ms 隐藏、悬停不唤醒、嵌套隔离）。

## CR-170 Java 注解/工具类跳转修复与语言插件显式配置（2026-12-18）

- 来源：2026-12-18 用户明确反馈「安装了 java 插件，ctrl + 左键 点击注解/工具类 提示未找到定义，同时插件有些参数比如 maven/jdk 现在都是默认的，如果插件需要配置，需要增加一个配置操作，不要默认，就比如我的 maven 就不在.m2。授权先修复编码后写文件」。
- 归属与状态：归属 FEAT-007（设置插件页显式配置跨域关联 FEAT-013 / STORY-023）；当前状态为**待验收（用户明确「授权先修复编码后写文件」，已完成前后端正式源码实现、隔离端到端验证与技术检查；真实 Tauri 桌面宿主与用户实操待验收）**；CR-094 / CR-160 既有实现与验收记录保持不变。
- 实现位置：`src-tauri/src/commands/lsp/{config.rs,mod.rs,installer.rs,registry.rs,transport.rs,external.rs}`、`src-tauri/src/lib.rs`、`src/modules/editor/index.tsx`、`src/modules/editor/navigation/{lspClient.ts,goto.ts,symbols.ts,navigation.css}`、`src/modules/editor/navigation/adapters/java.ts`。
- 验证结果：`npx tsc --noEmit`、`npx vite build`、`cargo check --all-targets` 全部 exit 0；Rust `commands::lsp` **16/16 通过**；既有 `verify-cr160-software.mjs` **15/15**、CR-170 端到端 `verify-cr170-software.mjs` **18/18（0 错误）**、设计 `verify-cr160-design.mjs` **26/26** 通过，含 `UI-SCROLL-001` 700ms 动态显隐与浅/深成对截图（[cr170-software-results.json](../../Test/cr170-software-results.json)）。未验证：真实桌面宿主与本机真实 `jdtls` 进程手工点按、便携版替换与用户验收。
- 关联文档：[CR-170 需求](../../PRD/CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md) ／ [LLD-CR170 技术方案](../../LLD/LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md) ／ [UI-CR160-v2 增量设计](../../UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md#cr-170--ui-cr160-v2-增量插件显式参数配置与待配置联动2026-12-18) ／ [唯一原型入口](../../UI/仿真原型UI.html?design=editor-lsp&scene=needs-config) ／ [验证报告](../../Test/REPORT-CR170-Java注解工具类跳转与插件显式配置验证.md)
- 验收标准：
  - **AC-CR170-01**（自定义 Maven / JDK 的注解与工具类精准跳转）：给定用户在「设置 → 插件 → Java → 配置」中显式保存了 JDK 17+ 与非默认 `~/.m2` 的 Maven 本地仓库（或 `settings.xml`），当用户在 Java 源码中 `Ctrl+左键` 点击第三方注解（如 `@Slf4j`、`@Autowired`）与工具类 / 工具方法（如 `StrUtil.isBlank`、`StringUtils`），则经桥接 `nestcraft-maven-settings.xml` 与 `-Dmaven.repo.local` 解析后的 JDT.LS Classpath 精准定位，并以 `JAR 源码只读` 或 `反编译只读` 页签打开；绝不自动执行 `mvn`/`gradle` 构建脚本或运行用户代码。
  - **AC-CR170-02**（Windows 路径兼容与页签归一）：给定 Eclipse JDT.LS 在 Windows 上返回单斜杠 `file:/d:/...` 或百分号编码盘符的 URI，以及文件树条目带 `\\?\` verbatim 前缀，当用户执行定义跳转，则路径解析与页签匹配归一化成功，同文件不重复打开第二个页签，目标行高亮定位准确。
  - **AC-CR170-03**（JDT.LS 配置协商与首次索引等待）：LSP 宿主必须按 `params.items[].section` 正确应答 `workspace/configuration` 数组、在 `initialized` 后推送 `workspace/didChangeConfiguration`；JDT.LS 首次启动尚未发送 `language/status = ServiceReady` 时，定义查询返回空须有界等待后自动重试，必要时以 `typeDefinition` 兜底，不得在索引期间误报「未找到定义」。
   - **AC-CR170-04**（深层包内注解与限定工具方法降级跳转）：当语言插件未就绪或降级至语法索引时，给定超过 12 层目录深度的 Java 多模块项目，当用户点击项目内自定义注解（含点在 `@` 字符上）或 `ToolClass.staticMethod()` 限定调用，则自动对齐注解标识符偏移并通过点分 `import` 路径与限定调用解析精准跳转，不被当前文件同名方法截胡。

## BUG-058：Java 注解与依赖类符号跳转复发排查（2026-12-22）

- 来源：用户再次反馈「项目/编码区 ctrl + 左键 点击 java 的注解/依赖中的类，还是没有办法跳转到类中」，并要求查 GitHub 同类实现、处理问题。
- 归属：FEAT-007 → 本 Story（唯一父项不变）；关联 CR-170 与 [BUG-058 需求](../../PRD/BUG-058-Java注解与依赖类符号跳转复发排查.md)。
- 状态：验证中（2026-12-22 用户明确「授权编码」并实施一项导航快照版本修复）；前端构建及版本状态回归通过，Rust 测试二进制编译成功但运行受本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 阻断；真实用户项目、JDT.LS 与桌面端尚未验证，不含推送、发布或替换便携版。CR-170 历史验证结论保留。
- 验收标准：`AC-BUG058-01～05`，以 BUG-058 文档为唯一验收正文。
- UI 准入：先复用 UI-CR160-v2 编码区导航与状态条。若实际修复需改变提示、状态或交互，另补可查看设计与状态覆盖；纯后端/LSP 协议修复不改变 UI 时不新增 UI 设计。
- 当前代码审计线索（不是已证实根因）：导航入口按 Ctrl 左键位置启动 `gotoDefinitionAt`；JDT 定义查询最多等待一次后重试，并可能在空结果后继续走语法索引回退；`language/status` ServiceReady 及超过 25 秒的 indexing 状态归一需与项目 classpath 实际可用性区分。真实交互、依赖导入和 `jdt://`/`jar:` 目标打开尚无本次运行证据。
- 已实施修复：`lspClient.ts` 不再让导航走固定 LSP document version `1`，改为与 `didOpen/didChange` 共用当前单调版本；Rust `lsp_navigate` 接收该版本并在定义查询前同步当前缓冲区。测试 `documentVersions.test.mjs` **2/2** 通过，`npm run build` exit 0；`cargo test --lib commands::lsp::` 编译完成，但测试进程因本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 未能运行。
- 未验证：用户最小复现、真实 JDT.LS 日志、Maven/Gradle 项目导入状态、依赖缓存、Windows 桌面交互、外部类 source attachment/反编译链路、自动化回归与用户验收。

## BUG-072：Java 注解跳转位置与导入绑定修复（2026-12-29）

- 来源：用户再次反馈「编码区还是有问题，Java 代码点击注解依旧不能跳转到注解类中，我看 openidea 是可以的，为什么我们不行，关于这块你先调研完毕，再给出方案」；调研确认根因后用户回复「授权编码，按照推荐的来」。
- 归属：FEAT-007 → 本 Story（唯一父项不变）；关联 [BUG-072 需求](../../PRD/BUG-072-Java注解与依赖类跳转位置及导入绑定修复.md)／[LLD-BUG072 实现方案](../../LLD/LLD-BUG072-Java注解跳转位置与导入绑定修复方案.md)。CR-094/CR-160/CR-170/BUG-058 既有验收记录保持不变。
- 状态：**待验收（2026-12-29 授权编码，已实现并通过技术验证与真实 jdtls 探测；真实桌面点按与用户验收待执行；未提交、未打包、未发布）**。
- 根因摘要：JDT.LS 对注解 `@` 与注解名的 `definition` 响应随文档是否绑定到导入完成的 Java 项目而反转；原实现一律把 `@` 预偏移为注解名且不做反向重试；jdtls 首次点击才启动并立即 `didOpen` 查询，冷启动导入完成前打开的文档永久停留在 standalone 绑定（不自动重绑），6 秒等待与 25 秒强制 ready 进一步掩盖未导入状态。
- 修复摘要：后端 `annotation_fallback_position` 支持 `@`↔注解名（含限定名）双向备用锚点，先按点击原位置查询、空结果再查另一锚点；前端不再对 LSP 位置预偏移（Hover 与语法索引词提取保留原对齐）；`lsp_prewarm` 按构建标记后台预热 + `(root, plugin)` 启动单飞；`ServerInstance.opened_docs` 存全文/版本/语言，`ServiceReady`（仅真实信号）后 `didClose+didOpen` 重绑导入前打开的文档；未就绪时有界等待 10 秒并重试，仍为空返回既有 `indexing` 状态；新增 `<data_root>/logs/lsp-navigation.jsonl` 阶段诊断；Java 设置补 `updateBuildConfiguration=automatic`、`referencedLibraries=["lib/**/*.jar"]`、`references.includeDecompiledSources=true`、`import.generatesMetadataFilesAtProjectRoot=false`（保持 Maven 离线与禁构建脚本）。
- 验收标准：`AC-BUG072-01～06`，以 BUG-072 文档为唯一验收正文。
- UI 准入：不涉及新布局、样式、文案或交互控件，沿用 UI-CR160-v2 现有索引状态与提示通道，无需新增 UI 设计稿；`UI-SCROLL-001` 不适用（未新增或调整滚动容器）。DB 不适用。
- 实现位置：`src-tauri/src/commands/lsp/{mod.rs,diag.rs,registry.rs,transport.rs}`、`src-tauri/src/lib.rs`、`src/modules/editor/navigation/{lspClient.ts,goto.ts}`、`src/modules/editor/index.tsx`。
- 验证结果：见 [REPORT-BUG072](../../Test/REPORT-BUG072-Java注解跳转修复验证.md)（技术验证、真实 jdtls 探测、未验证范围与用户验收状态以该报告为准）。

## BUG-082：Java 注解/外部依赖类 Ctrl+点击未找到定义（verbatim 路径与 Java 插件能力修复，2026-12-30）

- 来源：用户反馈「ctrl + 左键点击注解、SpringApplication 等，提示未找到定义（若为外部包内注解或工具类，请在「设置 → 插件」安装并配置对应语言插件）这里也需要参考 openidea 调整，插件系统不满足的也同步修改即可」。
- 归属：FEAT-007 → 本 Story（唯一父项不变）；关联 [CR-170](../../PRD/CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md)、[BUG-072](../../PRD/BUG-072-Java注解与依赖类跳转位置及导入绑定修复.md)、[BUG-082](../../PRD/BUG-082-Java注解跳转verbatim路径截断与插件能力修复.md)／[LLD-BUG082](../../LLD/LLD-BUG082-Java注解跳转verbatim路径与插件能力修复.md)。
- 状态：**验证中/待验收**（代码修复完成；真实 jdtls 探测、隔离真实应用路径与导航验证、`tsc`/`cargo check --lib`/`--lib --tests` 通过；最终调试构建复核、释出包与用户验收待完成；未提交、未打包、未发布）。
- 根因摘要：用户项目根与目录项为 Windows verbatim 路径（`\\?\D:\...`），`registry.rs::extension_of` 以 `split('?')` 去 URI 查询把 `\\?\` 的 `?` 截断，扩展名为空导致 `spec_for_path` 判为不支持，`lsp_status` 返回 `unsupported`、`lsp_navigate` 提前返回且无诊断日志；同时 Java 插件缺口：未按 openidea 在 Lombok 项目自动加载 lombok agent、jdtls `initialize` 30s 超时短于冷导入约 30.8s、首次导航超时未等待 `ServiceReady`、失败提示笼统。
- 修复摘要：`extension_of` 保护 verbatim 路径；项目根（读/写）与目录分页/搜索/目录树输出统一剥离 `\\?\`；`append_java_lombok_agent` 在项目使用 Lombok 时从受管目录/Maven 仓库/Gradle 缓存选择 JDK 兼容的最新 `lombok-*.jar` 注入 `-javaagent`；Java `initialize` 超时 240s、首次未就绪等待 30s 并重绑重试、未就绪且存活返回 `indexing`；`buildMissMessage` 按状态输出真实原因；`resolveAdditionalTextEditsSupport=true`。
- 验收标准：`AC-BUG082-01～06`，以 [BUG-082](../../PRD/BUG-082-Java注解跳转verbatim路径截断与插件能力修复.md) 为唯一验收正文。
- UI 准入：无新增布局/控件/滚动容器，仅失败提示文案按状态准确化，沿用 UI-CR160-v2 提示通道，`UI-SCROLL-001` 不适用；DB 不适用。
- 实现位置：`src-tauri/src/commands/lsp/{registry.rs,installer.rs,config.rs,mod.rs}`、`src-tauri/src/commands/{projects.rs,fs_performance.rs,fs.rs,fs_tree.rs,fs_ops.rs}`、`src/modules/editor/navigation/goto.ts`。
- 验证结果：见 [REPORT-BUG082](../../Test/REPORT-BUG082-Java注解跳转verbatim路径与插件能力修复验证.md)。
