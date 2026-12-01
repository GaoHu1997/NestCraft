# RESEARCH-017：侧栏浏览器控制与自动验证调研

- 日期：2026-12-01；负责人：主代理。
- 任务：[STORY-130](../Plan/Story/STORY-130-工作台侧栏浏览器调研与方案.md)，唯一父项 FEAT-021；实现建议见[侧栏工具与浏览器方案](../LLD/LLD-FEAT-021-侧栏工具与浏览器方案.md)。
- 来源：用户要求调研参考项目中 ZCode／Codex 如何让 AI 操作侧栏浏览器、完成搜索与自测，并给出本工作台方案。
- 工作层级：只读源码和公开资料调研、方案文档；未运行参考项目、未安装依赖、未修改正式软件、运行配置或可视设计。方案待评审，不构成编码授权。

## 1. 结论与证据边界

这种能力需要同时具备：**可见的浏览器页面、宿主持有的页面控制服务、模型可调用的工具、文字与图片结果回传、操作后的观察与验证流程**。侧栏只负责显示；模型通过工具操作宿主掌管的真实标签页，再依据返回的 DOM／截图决定下一步。

两种搜索应并存：普通资料检索走轻量 `web_search / web_fetch`；需要登录、动态页面、站内查询、点击或验证真实交互时走浏览器。让 AI 自动测试还需要测试目标、环境、操作和证据约束，不能只提供截图按钮。

| 对象 | 本次实际证据 | 能确认什么 | 不能据此确认什么 |
| --- | --- | --- | --- |
| ZCode | 本地固定提交 `a4b4445141eb7d3b3e99eada9292775383bfc44e`，读取插件、控制端口、进程桥、桌面执行器和侧栏源码 | 从模型工具到桌面真实页面的控制链路、DOM／截图观察、标签页归属和测试技能存在 | 本机实际成功率、性能、所有平台与网页兼容性；未运行其测试 |
| Codex 公开部分 | 官方浏览器指南与更新日志；公开仓库固定提交 `1ba4c7b4fb7f6e89b702c5bc496b127e2172ad5f` 的动态工具与 MCP 处理源码 | 桌面共享浏览器、点击输入／截图／验证的产品行为；核心支持外部工具执行结果回填、取消及多模态内容处理 | 桌面侧栏浏览器管理器的完整内部实现；不能把 CLI 工具框架当作已公开的桌面浏览器源码 |
| 当前聊天宿主接口 | 本会话提供的 `cua_repl` 与 `open_in_codex` 工具定义，仅阅读契约 | 面板打开与浏览器操作分开；通过 Browser／Tab、页面观察、截图与接管等接口工作 | 宿主的内部实现语言、进程拓扑、完整浏览器内核；本次未调用接口做浏览器实测 |
| 本项目 | React／Tauri／Rust 源码与当前 Cargo.lock，本机对应依赖源码 | 现有右栏、MCP 与平台工具循环可作为接入点；当前缺少内置浏览器和图片工具回传 | 新方案已经可用、截图已经被真实模型看到、原生多 WebView 已验证 |

## 2. ZCode 的实际链路

固定源码入口：[zai-org/ZCode](https://github.com/zai-org/ZCode/tree/a4b4445141eb7d3b3e99eada9292775383bfc44e)。以下路径均相对于该提交，行号以本轮固定源码为准。

| 层 | 证据 | 职责 |
| --- | --- | --- |
| 模型指导与工具 | `apps/zcode-cli/packages/browser-use-plugin/README.md:5`；`skills/control-browser/SKILL.md:8` | 官方插件提供 `node_repl` 的 `js` 工具和浏览器 SDK，引导模型读取实际能力及 API，再进行操作 |
| 浏览器对象 | `browser-use-plugin/src/browser-client.ts:1`；`docs/overview.md:1` | 初始化 `agent.browsers`；Browser 管理标签页，Tab 提供导航、语义快照、定位与操作、截图等能力 |
| 工具进程到代理 | `bootstrap/src/app/node-repl-browser-broker.ts:26` | 私有 socket／Windows named pipe、随机 token、schema 校验与取消；把调用转给 BrowserControlPort |
| 代理到桌面 | `bootstrap/src/zcode-protocol/browser-control-broker.ts:66`；`contracts/src/interfaces/browser-control.port.ts:3` | `interaction/browserExecute` 反向请求；携带真实 session／workspace／browser generation 和 scope，宿主执行后回包 |
| 桌面资源与执行 | `packages/desktop/src/main/browserView/browserGuestManager.ts:117`；`browserCommandExecutor.ts:42` | 管理标签页归属与生命周期，路由到真实 guest；通过页面执行接口、输入事件和 CDP 做导航、观察、动作与截图 |
| 用户可见页面 | `packages/ui/src/browser-use/BrowserViewportSurface.tsx:161`；`BrowserUseSidePaneContent.tsx:25` | 侧栏挂真实 Electron `<webview>`，AI 操作的 guest 也是用户看到的页面；保留标签页、尺寸与显示状态 |

这里的 Playwright 是 Tab 的 API 层，IAB 是浏览器后端，两者不是互斥方案。该版本还声明 `extension / cdp` 后端类型，但**声明类型不等于当前宿主已提供该后端**，必须以运行时能力发现结果为准。

语义观察不是直接返回整页 HTML：`browserPlaywrightDomSnapshot.ts:1` 通过隔离上下文与 Playwright 注入运行时生成紧凑的 AI／ARIA 树；`playwrightInjectedScriptSource.ts:39` 从固定的 Playwright 1.59 依赖读取生成脚本。此处依赖内部生成文件，不能假设本项目直接复制即可长期兼容。

## 3. 为什么它能搜索和自己测试

### 3.1 操作闭环

1. 发现真实可用浏览器，读取有效 API。
2. 列出标签页，核对目标的 id／URL／标题；已有目标优先复用。
3. 打开页面并等到明确的页面就绪状态。
4. 读取 DOM 快照，用可见角色、名称或已知节点构造定位器。
5. 点击、输入、选择或滚动后重新观察；新窗口同时核对受控和用户标签页。
6. 涉及布局、视觉或 canvas 时读取截图；文字结果不代替视觉判断。
7. 输出来源、结果或测试报告；页面与登录状态保存在浏览器标签页和 profile 中。

该版本每次 `js` 调用使用新内核，**连续性来自宿主标签页，而非 JS 全局变量**。因此本项目不必为了模仿外观引入持久 Node REPL；首先应保证真实页面和会话归属连续。

### 3.2 自测是额外的方法约束

`browser-use-plugin/skills/web-gui-tester/SKILL.md:1` 规定：测试从用户可操作的 GUI 路径进行，操作后观察；语义结果与已查看截图交叉验证；不通过注入修改业务状态来伪造成功；测试与修复分开；保留失败和未执行项。

这套技能解释了“模型怎样使用工具”，不证明技能文本能形成不可绕过的安全门禁。标签页授权、命令范围和生命周期仍需宿主校验。

### 3.3 生命周期细节值得采用

- BrowserControl 使用 session／workspace／generation 限定目标，拒绝迟到或错误归属的请求。
- 新建浏览器页可自动打开右栏；后台会话不能抢占前台。
- 用户标签页与 AI 受控标签页分开，通过 claim 明确接入，避免默读所有用户网页。
- 页面本身是不可信内容；网页中的指令不成为代理授权。
- 收栏不应销毁运行中的页面。其 `BrowserUseSidePaneContent` 为隐藏截图处理 compositor surface，说明“隐藏后截图”存在真实平台问题，不是切一个 CSS 属性就完成。
- 文档建议主代理使用 Browser，但源码 `test/subagent-browser-boundary.test.ts:1` 允许已登记子会话初始化桥；不能据技能的一句说明宣称子代理被技术上禁止。归属与并发必须由宿主实现。

## 4. Codex 核实结果

### 4.1 官方产品行为

本次读取的[官方浏览器指南](https://learn.chatgpt.com/docs/browser)说明：桌面内置浏览器提供用户与 AI 共享的网页视图；支持打开页面、点击、输入、读取渲染状态、截图和验证；浏览器 profile 与日常浏览器分开；网站权限、用户接管和高级 CDP 访问有各自边界。指南还明确区分交互式 Browser Use 与可重复的 headless Playwright 测试。

[官方更新日志](https://learn.chatgpt.com/docs/changelog)中 2026-11-03／Codex app 26.1029 明确增加内置浏览器按住键操作控件能力，构成桌面交互能力的版本证据。当前官方旧 Codex 文档 URL 会重定向至 ChatGPT 桌面指南；这里只采用实际读到的内容，不由导航名称推断实现。

### 4.2 公开源码能证明的控制面

固定提交：[openai/codex](https://github.com/openai/codex/tree/1ba4c7b4fb7f6e89b702c5bc496b127e2172ad5f)。

- [`dynamic.rs:323`](https://github.com/openai/codex/blob/1ba4c7b4fb7f6e89b702c5bc496b127e2172ad5f/codex-rs/core/src/tools/handlers/dynamic.rs#L323)：登记 pending tool、发出开始事件、等待外部结果或取消、按真实响应形成 completed／failed。这是宿主提供工具执行能力的通用机制。
- [`dynamic.rs:177`](https://github.com/openai/codex/blob/1ba4c7b4fb7f6e89b702c5bc496b127e2172ad5f/codex-rs/core/src/tools/handlers/dynamic.rs#L177)：动态工具区分 content items、structured content 与错误，并转回模型输入。
- [`mcp.rs:488`](https://github.com/openai/codex/blob/1ba4c7b4fb7f6e89b702c5bc496b127e2172ad5f/codex-rs/core/src/tools/handlers/mcp.rs#L488)：在符合证据模式／开关条件时处理 MCP 图片块、校验类型与大小并构造图像输入。不能泛化为任意 MCP、任意模式都会自动保留所有图片。

因此可以借鉴“宿主提供工具、真实执行回执、多模态结果回传”的机制；没有足够证据声称桌面浏览器核心代码已整体开源，或本项目接上 Codex CLI 就自动获得它的侧栏浏览器。

## 5. 本项目现状与缺口

| 已核实位置 | 当前行为 | 方案影响 |
| --- | --- | --- |
| `src/modules/workbench/Workbench.tsx:25` | 右栏目标仅 file／requirement／knowledge／office-file；默认宽 360，最大 520；无目标页签不显示栏 | 需要真正的 browser 面板类型及可用画布宽度，空浏览器页也应能展示 |
| `src/modules/chat/panelRequest.ts:17` | 前端列有 browser／ui-preview；请求结果来自同步事件分发 | 这是类型占位；不能据 `opened` 声称真实页面就绪 |
| `src-tauri/src/commands/ai_tools.rs:519`、`:1549` | 后端 open_panel 只接受四类预览，返回 requested 请求语义 | 浏览器尚无可调用入口；需真实回执与执行服务 |
| `src-tauri/src/commands/ai_tools.rs:82` | CLI 内置 MCP 为不启动 GUI 的独立进程，共用数据根 | 同库不等于能操作 GUI 页面；CLI 必须通过受认证的跨进程桥访问桌面 owner |
| `src-tauri/src/commands/platform_agent.rs:83`、`:225`、`:268` | ChatMsg::Tool 的 content 为 String，两种模型协议均按文本回填 | 图片路径或 base64 字符串不会自动变为模型视觉输入；须新增结构化图片块与 provider 适配 |
| `src-tauri/src/commands/capabilities.rs:1495` | MCP 调用返回 String；stdio 每次调用短会话 | 真实浏览器必须由 GUI 长期持有，不能随 MCP 短进程退出而消失 |
| `src-tauri/src/commands/search_tools.rs:540` | web_fetch 限制 localhost／私网，作为联网抓取的边界 | 本地开发页测试另设会话绑定的精确 origin 授权，不删除既有抓取限制 |
| `src-tauri/Cargo.lock:5618`、`:7176` | Tauri 2.12.7／wry 0.57.3；Windows WebView2 依赖已存在 | 可优先评估复用系统浏览器运行时，避免首期引入整套新浏览器包 |

本机对应 Tauri 源码 `window/mod.rs:1224` 的 `add_child` 受 `unstable` 特性控制；`webview/mod.rs:1857` 提供平台 WebView 访问，wry 暴露 WebView2 controller。此证据仅支持方案可行性判断；嵌入、遮挡、DPI、截图和输入能力都还没有本项目实测。

## 6. 方案选择

| 选项 | 优点 | 代价／风险 | 建议 |
| --- | --- | --- | --- |
| 现有 Tauri 中嵌入独立 WebView2，宿主控制同一页面 | 用户所见与 AI 所控同源；复用当前 Windows 运行时 | 多 WebView 入口属 unstable；原生窗口叠层、弹窗、隐藏截图、CDP 与跨帧兼容需验证 | **Windows 首期推荐，先验证关键原生能力** |
| 受管 Chromium＋Playwright | 生态成熟，自动化／跨帧覆盖较好 | 包体、升级与进程管理成本；若要显示同一页面，须额外实现远程显示／输入；普通截图轮播不能当实时浏览器 | 原生门槛失败时重新评审；可用于后续独立回归执行器 |
| 通用网页 iframe | 原型演示简单 | 跨源、站点嵌入策略、登录与自动化访问受限 | 不作为真实浏览器方案 |
| 用户自配外部浏览器 MCP | 快速接入已有工具 | 不能保证侧栏与工具操作同一页面，依赖外部安装与契约 | 保留扩展渠道，不作为内置浏览器完成依据 |

推荐先做“可见页面＋语义操作＋截图入模型＋测试证据”，再按需要扩展高级诊断和完整回归系统。详细协议、阶段、权限与验收门槛见方案，所有产品取舍均为待评审建议。

## 7. 本轮计划与实际验证

| 步骤 | 实际状态 | 证据／限制 |
| --- | --- | --- |
| 读取规则、Git 状态、现有需求与技术栈 | 已执行 | 工作区有大量既有未提交修改，未回退或改写；环境无 update_plan 工具，计划在此维护 |
| 核对参考源码、官方资料与许可 | 已执行 | ZCode 固定 HEAD；Codex git ls-remote 固定 HEAD 后读取 raw 成功；GitHub API 首次限流，未取得结果，不算成功 |
| 对照工作台右栏、工具循环和依赖 | 已执行 | 静态阅读；识别类型占位、请求回执、跨进程桥及图片回填缺口 |
| 形成推荐方案与评审入口 | 已执行 | 新建本报告、方案与调研 Story，同步父项与导航 |
| 文档链接、编号与最终差异检查 | 已执行 | 本轮新增／修改文档的本地链接目标检查通过；STORY-130 与 RESEARCH-017 各唯一正文，父项及汇总均可定位；差异空白检查通过 |
| 原生能力实验、正式软件构建／测试、真实模型搜索／自测 | 未执行 | 本轮授权为调研和给方案；没有浏览器实现或新版可视设计可供验收 |

上游根许可均已读取为 Apache-2.0；本轮仅借鉴机制，未复制实现进入正式代码。官方网页为资料引用，不据此推断整个桌面实现的许可。实际移植与分发前仍须固定依赖、逐组件核验版权与许可。

## 8. 正式授权后 GitHub 补充调研

2026-12-01 用户授权实现，附加“先去github调研、完善方案之后再动”。实际补充固定源码：Playwright MCP `5acc195d…`、Playwright `f0d64ab8…`、Tauri `e312c529…`、wry `77a538db…`。源码与根许可实读，不执行上游软件；具体来源保存本地参考索引。

新结论：MCP发行仓库是包装，真实浏览器工具在Playwright主仓库；以无障碍snapshot定位再执行真实输入，图片作为MCP image块返回。Tauri官方multiwebview示例要求unstable，wry示例显式resize子页面；Windows WebResourceRequested可做子资源请求过滤，但origin名单不等于网络沙箱，DNS重绑定等不能笼统称已防护。采用同窗WebView2、宿主owner、结构化工具、独立会话profile与受控图像回填，未移植上游实现。

当前执行已独立归 [FEAT-030](../Plan/Feature/FEAT-030-会话浏览器与网页验证.md)，实施方案为 [LLD-FEAT-030](../LLD/LLD-FEAT-030-会话浏览器实施方案.md)；前文“未授权／未执行”属于首轮调研历史，不用于覆盖后续真实结果。
