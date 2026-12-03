# RESEARCH-023：AI 侧栏浏览器操作性能调研（MiMo 对照与开源方案）

- 日期：2026-12-03；负责人：主代理。
- 类型／归属：只读调研，关联 [FEAT-030](../Plan/Feature/FEAT-030-会话浏览器与网页验证.md)／[STORY-131](../Plan/Story/STORY-131-会话浏览器搜索与验证闭环.md)；本轮不新增开发任务、不改变既有验收状态。
- 来源：用户反馈「用 AI 操作侧栏浏览器感觉太慢，xiaomimimo 感觉很快」，要求调研原因，并参考 GitHub 上优秀项目的做法，给出调研报告。
- 工作层级：只读源码、公开资料与本地合成基准；未改正式源码、运行配置、依赖、设计稿或构建产物，不构成编码授权。
- 证据边界：本项目侧为静态源码核查＋独立 Chromium CDP 合成基准，**未启动完整 Tauri GUI、未接真实模型、未采集用户现场时延**；MiMo Desktop 闭源，只核验安装包形态与官网功能声明，不推断其内部实现；MiMoCode 与 Playwright CLI 为开源固定提交，可逐行核对。文中所有「估算」均单独标注，不作为实测结论。

## 1. 结论摘要（先看这里）

**一句话答案：MiMo 快，是「更快的模型 + 更省的工具协议 + 更小的观察结果 + 浏览器不挤在 UI 主线程」四层同时成立；本项目慢，是「每一步都重新读整棵无障碍树、每个动作后强制再读一遍、所有 CDP 调用回到 UI 主线程、每一步都要一次模型往返、默认权限下每个浏览器工具还要审批一次」五件事叠加。任何一项都足以把单步推到数秒，叠起来后还会随步数累积变慢。**

按证据强度排序：

1. **【实测】每次 `browser_snapshot` 都会整棵读取无障碍树。** 在 2780 个 DOM 节点、6632 个 AX 节点的合成页面上，`Accessibility.getFullAXTree` 返回 **2.77 MB JSON、耗时 405–419 ms**；本项目只取前 500 个非 ignored 节点，但传输和解析仍是整棵树。见 [`native.rs`](../../src-tauri/src/browser/native.rs:6)、[`mod.rs`](../../src-tauri/src/browser/mod.rs:635)。
2. **【实测】返回给模型的快照仍有约 61 KB。** 同一页面，本项目形态的 500 节点载荷为 **61,072 B**（约 1.5–3 万 token，按中英混合 2–4 B/token 估算）；去掉 `properties`、收窄 `name` 后 21 KB；只保留可交互节点的紧凑语义快照 **9.6 KB、生成 11 ms**。每一步都把这些塞进上下文，越走越慢。
3. **【源码】每个动作后强制全量重观察。** `click`/`fill`/`press`/`scroll` 执行完直接 `snapshot(tab)`，模型没有「只回动作结果」的选项。见 [`mod.rs`](../../src-tauri/src/browser/mod.rs:782)。
4. **【源码＋官方文档】所有 CDP 都经 Tauri 的 `with_webview` 回到 UI 主线程执行。** Tauri 文档原文 “The closure is executed on the main thread”；`native::cdp` 再同步 `recv_timeout(8s)`。宿主事件循环还要处理窗口/WebView 操作、其他同步 Tauri 命令（RESEARCH-021 记录 396 个同步命令）以及 `layout` 引发的 `set_bounds/show/hide`；WebView 的 React 渲染虽在独立进程，但主线程一忙，CDP 与界面更新同样排队。见 [`native.rs`](../../src-tauri/src/browser/native.rs:26)、[Tauri `webview/mod.rs:1797`](https://docs.rs/tauri/2.12.7/src/tauri/webview/mod.rs.html)。
5. **【源码】浏览器工具被当成「写工具」：默认 Limited 权限下每次调用都要一次审批，Full 权限下每次调用都要写操作日志。** `browser_snapshot` / `browser_tabs` 这类纯读工具不在只读白名单，还会被「同参数副作用去重」拦截（同一轮内第二次相同快照直接报“已执行过”）。见 [`platform_permission.rs`](../../src-tauri/src/commands/platform_permission.rs:48)、[`platform_policy.rs`](../../src-tauri/src/commands/platform_policy.rs:17)、[`platform_agent.rs`](../../src-tauri/src/commands/platform_agent.rs:687)。
6. **【源码】工具循环上限 8 轮、单轮 8 次、总计 24 次；每个动作一步，一个 10 步任务必然超出单轮预算。** 超出后要用户再发一条消息继续，体感就是“一直不动”。见 [`platform_agent.rs`](../../src-tauri/src/commands/platform_agent.rs:661)。
7. **【开源证据】MiMoCode 的浏览器能力不是自研内核，而是 `playwright-cli` 技能**：浏览器由常驻 daemon 持有，快照是紧凑 YAML（带 `e1` 这类 ref），动作自带 Playwright 自动等待，快照支持 `--depth`、`--filename`、按元素截取、`find` 检索；一条 shell 命令可以串联多个动作，减少模型往返。
8. **【开源证据】MiMoCode 对工具输出做了专门治理**：超限输出写文件、回文件路径与 `grep/read` 提示；bash 输出还有一层“只减不增”的 token 效率清洗。这些机制让每步上下文保持小，而本项目把工具结果原样写入历史。
9. **【安装包证据】MiMo Desktop 是 Electron 应用**（356 MB 安装包含 `LICENSE.electron.txt`、Chromium 的 `.pak`/`icudtl.dat`、`app.asar`），浏览器与 UI 不在同一个 WebView2 主线程上竞争；其具体浏览器实现闭源，不能把“Electron”直接等同于“Playwright”，但进程模型差异是确定的。

**最快的改进不需要换架构**：快照裁剪＋缓存、动作后只回摘要、事件驱动等待、浏览器工具分级（只读不审批不记账）、前端 layout 节流。做完这五项，单步的固定开销可以从「数百毫秒＋数万 token」降到「数十毫秒＋数千 token」。架构级（独立浏览器进程）收益更大，但会动到 FEAT-030 的「所见即所得 + 单宿主安全边界」，需要另立设计评审。

## 2. 调研对象与证据类型

| 对象 | 本轮实际证据 | 能确认什么 | 不能确认什么 |
| --- | --- | --- | --- |
| 本项目 NestCraft | 工作区源码（固定到本轮文件行号）、独立 Chromium CDP 合成基准 | 调用链、每步 CDP 次数、快照体积与耗时、权限与工具循环行为 | 完整 GUI 下 WebView2 的真实时延、真实模型端到端时长、用户现场的唯一根因 |
| Xiaomi MiMo Desktop | 官网功能页；官方安装包（Windows x64，356,228,096 B，SHA-256 `CA5EE2C2…681E5B`）的文件清单 | 产品确有“浏览器操控”能力；安装包是 Electron 形态 | 浏览器内核、快照算法、工具协议、权限模型（闭源，未逆向） |
| Xiaomi MiMoCode | 开源仓库固定提交 `a2ad358ac6612a567240e143124b32978f31ebd6`（MIT，13.8k stars）；`playwright` 内置技能与 wrapper 源码 | 浏览器能力的真实接入方式、输出截断与 token 治理 | MiMo Desktop 是否原样复用；未运行其 CLI |
| microsoft/playwright-cli | 开源仓库固定提交 `bca79d3697a752a0b7fbfaeb09bcff18b9dab0a2`（Apache-2.0，15.6k stars）；README 与入口源码 | daemon 会话、快照命令与选项、自动快照行为、输出形态 | 未在本项目环境运行；版本为访问时固定提交 |
| GitHub 其他项目 | 公开 README/文档（browser-use、Stagehand、Playwright MCP、Nanobrowser、Skyvern） | 业界通用机制与取舍 | 未逐一克隆运行，不以其宣传替代本项目实测 |

本地参考源码仅用于本轮核对，存放于不纳入版本管理的参考目录；正式文档不链接该目录。

## 3. 本项目一次浏览器操作到底做了什么

### 3.1 调用链

```text
模型（平台会话 / CLI 会话）
  → 工具调用 browser_snapshot / browser_act / browser_navigate
  → [平台] 平台工具循环（权限判断、审批、journal、去重）
     [CLI] workbench MCP stdio 子进程 → 本机 HTTP bridge → GUI 主进程
  → browser::execute（校验会话、取 tab、串行锁）
  → native::cdp → Tauri with_webview（UI 主线程）→ WebView2 CallDevToolsProtocolMethod
  → 同步等待回调（最长 8s）
  → 结果 JSON 回填为 ChatMsg::Tool，原样进入下一轮模型上下文
```

关键位置：工具定义 [`ai_tools.rs`](../../src-tauri/src/commands/ai_tools.rs:319)、工具入口 [`mod.rs`](../../src-tauri/src/browser/mod.rs:812)、CDP 封装 [`native.rs`](../../src-tauri/src/browser/native.rs:6)、CLI 桥 [`bridge.rs`](../../src-tauri/src/browser/bridge.rs:91)、工具结果入历史 [`platform_agent.rs`](../../src-tauri/src/commands/platform_agent.rs:2140)。

### 3.2 每一步的固定开销

| 动作 | CDP 往返 | 其他固定开销 | 代码 |
| --- | --- | --- | --- |
| `browser_snapshot` | 1× `Runtime.evaluate`（observe）＋1× `Accessibility.getFullAXTree` | DB 查会话、`notify` 事件 → 前端 `refresh` → 再 `list` 一次 IPC、500 节点 JSON 进上下文 | [`mod.rs:635`](../../src-tauri/src/browser/mod.rs:635)、[`mod.rs:468`](../../src-tauri/src/browser/mod.rs:468) |
| `browser_act` click | `DOM.scrollIntoViewIfNeeded`＋`DOM.getBoxModel`＋2× `Input.dispatchMouseEvent`＋observe＋getFullAXTree（共 6 次） | 动作后强制全量快照、invalidate generation、notify 前端 | [`mod.rs:752`](../../src-tauri/src/browser/mod.rs:752) |
| `browser_act` fill | `DOM.focus`＋keyDown/Up(Ctrl+A)＋`Input.insertText`＋observe＋getFullAXTree（共 6 次） | 同上；文本上限 16,000 字符 | [`mod.rs:722`](../../src-tauri/src/browser/mod.rs:722) |
| `browser_navigate` | `Page.navigate`＋最多 4 秒、每 60 ms 一次 `Runtime.evaluate(document.readyState)`（最坏约 67 次）＋observe | 每次轮询都是一次主线程 CDP；页面慢时先等满 4 秒 | [`mod.rs:394`](../../src-tauri/src/browser/mod.rs:394) |
| `browser_wait` | 每 100 ms 一次 `Runtime.evaluate(document.body.innerText)`，最多 4 秒（最坏 40 次） | 每次把整页 innerText 序列化回来 | [`mod.rs:433`](../../src-tauri/src/browser/mod.rs:433) |
| `browser_act` scroll | 1× `Input.dispatchMouseEvent` | 固定 `sleep(80ms)` 等合成帧 | [`mod.rs:693`](../../src-tauri/src/browser/mod.rs:693) |
| `browser_screenshot` | `Page.captureScreenshot`（PNG，base64） | 必须页面可见；写盘后再 base64 读回，作为图片内容块进入上下文（上限 8 MiB） | [`mod.rs:408`](../../src-tauri/src/browser/mod.rs:408)、[`images.rs`](../../src-tauri/src/browser/images.rs:8) |

### 3.3 权限与工具循环带来的额外一步

- 默认平台会话权限是 `platform:limited`（[`chat_cr130_tests.rs:30`](../../src-tauri/src/commands/chat_cr130_tests.rs:30) 断言 `default_permission(...) == "platform:limited"`）。
- `browser_*` 全部不在 `readonly_tool` 白名单（[`platform_permission.rs:64`](../../src-tauri/src/commands/platform_permission.rs:64)），因此 Limited 下每个调用都是 `Ask`：弹一次审批，用户点一次；Full 下则走 `run_platform_journaled_tool`，每个调用都要做 journal claim/settle（[`platform_agent.rs:2099`](../../src-tauri/src/commands/platform_agent.rs:2099)）。
- 同一套白名单还让 `browser_snapshot` 成为“副作用工具”：同一轮内第二次相同参数的快照会被判重复并拒绝（[`platform_agent.rs:2064`](../../src-tauri/src/commands/platform_agent.rs:2064)）。
- 工具循环上限 8 轮／单轮 8 次／累计 24 次（[`platform_agent.rs:661`](../../src-tauri/src/commands/platform_agent.rs:661)）。一次「打开—观察—点击—观察—填写—提交—观察」的正常流程至少 7 次调用，刚好卡在上限附近；再遇到重试就超限。

> 结论：即使 AX 树为零成本，**默认设置下用户也要为每一步点一次审批**；这本身就是“慢”的主要体感来源之一。这不只是性能问题，也是工具分类问题。

### 3.4 前端侧：布局观察器与浏览器命令抢主线程

[`BrowserPane.tsx`](../../src/modules/browser/BrowserPane.tsx:81) 用 `MutationObserver(document.body, {childList, subtree, attributes})` 监听整个文档，任何变化都触发 `layout()`；`layout()` 对**每个 tab** 各发一次 `browser_command(layout)` IPC。聊天流式输出、消息列表更新、任何属性切换都会触发它。这些命令最终要在宿主事件循环上执行 `set_bounds/show/hide`，而 CDP 也要在同一个循环里执行；两者互相排队，形成“越聊越卡、越操作越慢”的正反馈。WebView 里的 React 渲染虽然在独立进程，但主线程上的窗口/WebView 操作被占满时，浏览器命令和界面更新都会一起变慢。

此外：每个会话一个独立 WebView2 `data_directory`（[`mod.rs:513`](../../src-tauri/src/browser/mod.rs:513)），每个 tab 一个独立 WebView，上限 6 个（[`mod.rs:519`](../../src-tauri/src/browser/mod.rs:519)）；切换会话/新建 tab 的冷启动成本不可忽略。

## 4. 本地基准：全树 vs 紧凑快照

### 4.1 方法

- 合成页面：120 张卡片、每张含标题、段落、4 个链接、输入框、按钮、下拉框，共 **2,780 个 DOM 元素**（[`ax-bench-page.html`](../tmp/RESEARCH-023/ax-bench-page.html)）。
- 用本机 Edge（Chromium 内核，headless）直连 CDP，调用与生产同名的 `Accessibility.getFullAXTree`，记录返回 JSON 字节数与调用耗时；再按本项目 `snapshot()` 的字段形态组装 500 条载荷，并对比“去 properties/收窄 name”和“只保留可交互节点”的体积。
- 复现脚本：[`ax-bench.mjs`](../tmp/RESEARCH-023/ax-bench.mjs)（`DEPTH` 环境变量可测深度截断）。

### 4.2 结果

| 形态 | 节点/条目 | 载荷大小 | CDP 耗时 | 说明 |
| --- | --- | --- | --- | --- |
| AX 全树（`{}`） | 6,632（其中 ignored 6,132） | **2,772,542 B** | **405–419 ms** | 本项目当前调用方式；整树 JSON |
| AX 全树（`depth: 3`） | 977 | 556,211 B | 65 ms | 截断过浅，深层控件不可用 |
| AX 全树（`depth: 8/12`） | 6,632 | 2.77–2.78 MB | 405–643 ms | 该页面深度未因参数明显收敛，不能依赖 depth 控制 |
| 本项目 `snapshot()` 载荷（500 条，保留 `properties`，name≤500） | 500 | **61,072 B** | 不含再解析 | 约 1.5–3 万 token（估算） |
| 去 `properties`、name≤120 | 500 | 21,279 B | — | 仍有大量无意义节点 |
| 紧凑语义快照（可交互/有名字，去重，≤300） | 300 | **9,602 B** | **11–23 ms**（页面内生成） | 接近 Playwright aria snapshot 的量级 |

### 4.3 解读

- 405 ms 只是 **CDP 方法本身**的耗时；还没算 2.77 MB 字符串的跨线程传输、`serde_json` 解析、500 条重组、`notify` 前端 IPC，以及真实 WebView2 与 UI 主线程竞争后的排队。
- 一次 8 步流程就是 8 次全树读取，约 **3.2 秒纯 CDP**；再叠加每步一次模型生成（数秒），总时长远超用户能感知的“快”。
- 61 KB 的快照每步都进历史，8 步后历史里仅快照就约 0.5 MB；真实页面更大时，上下文与 prefill 时间线性上涨。这是“第一步还行、越用越慢”的直接原因。
- 把 61 KB 压到 9.6 KB，不只是省 token：模型要“读”的内容少了一个数量级，选错 ref、重复观察的概率也会下降。

### 4.4 基准的局限

- 用 Edge 而非 WebView2；同一 Chromium 家族，但 WebView2 版本、GPU、页面复杂度会改变绝对值，**趋势与数量级可比，绝对值不可直接搬到用户现场**。
- 合成页面没有真实站点的 iframe、Shadow DOM、虚拟列表；真实页面可能更大、更慢。
- 未接真实模型，token 数为区间估算；未测端到端时延。

## 5. 本项目慢因清单（按影响排序）

### P0：结构性、每一步都付费

| 编号 | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| P0-1 | 每步读整棵 AX 树，只取前 500 条 | [`mod.rs:640`](../../src-tauri/src/browser/mod.rs:640)；实测 2.77 MB / 405 ms | 单步固定数百毫秒；真实大页面更高 |
| P0-2 | 动作后强制全量快照，无“只回结果”选项 | [`mod.rs:781`](../../src-tauri/src/browser/mod.rs:781) | 每步上下文线性增长，prefill 越来越慢 |
| P0-3 | 所有 CDP 经 `with_webview` 回 UI 主线程，同步等待 | [`native.rs:26`](../../src-tauri/src/browser/native.rs:26)、Tauri 文档“executed on the main thread” | 与渲染/布局/IPC 互相阻塞，UI 越忙浏览器越慢 |
| P0-4 | 浏览器工具被当写工具：Limited 每次审批、Full 每次 journal；只读观察也去重 | [`platform_permission.rs:48`](../../src-tauri/src/commands/platform_permission.rs:48)、[`platform_policy.rs:17`](../../src-tauri/src/commands/platform_policy.rs:17)、[`platform_agent.rs:2064`](../../src-tauri/src/commands/platform_agent.rs:2064) | 默认设置下每步一次人工审批；同轮重复快照被误拒 |
| P0-5 | 每动作一次模型往返，8 轮上限 | [`platform_agent.rs:661`](../../src-tauri/src/commands/platform_agent.rs:661) | 10 步任务跨多轮，体感“卡住” |
| P0-6 | 固定轮询/睡眠代替事件等待 | [`mod.rs:394`](../../src-tauri/src/browser/mod.rs:394)、[`mod.rs:433`](../../src-tauri/src/browser/mod.rs:433)、[`mod.rs:693`](../../src-tauri/src/browser/mod.rs:693) | 导航慢时白等 4 秒；wait 每次序列化整页文本 |

### P1：显著但可局部修

| 编号 | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| P1-1 | 快照字段冗余：`properties` 全量、name 500 字、ignored 之外无优先级 | [`mod.rs:643`](../../src-tauri/src/browser/mod.rs:643) | 61 KB → 可压到 10 KB 量级 |
| P1-2 | 截图必须页面可见；PNG base64 直接进图片块 | [`mod.rs:409`](../../src-tauri/src/browser/mod.rs:409)、[`images.rs:72`](../../src-tauri/src/browser/images.rs:72) | 后台不能截图；大图拉高时延与上下文 |
| P1-3 | `layout()` 对每个 tab 发 IPC，MutationObserver 监听全文档 | [`BrowserPane.tsx:81`](../../src/modules/browser/BrowserPane.tsx:81) | 聊天流式输出时高频 IPC + `set_bounds`，与 CDP 抢主线程 |
| P1-4 | 每会话独立 WebView2 profile、每 tab 独立 WebView | [`mod.rs:513`](../../src-tauri/src/browser/mod.rs:513) | 冷启动与内存开销；tab 切换不廉价 |
| P1-5 | 工具结果原样入历史，无截断/落盘；预算只做总量拒绝 | [`platform_agent.rs:2140`](../../src-tauri/src/commands/platform_agent.rs:2140)、[`platform_context.rs:100`](../../src-tauri/src/commands/platform_context.rs:100) | 上下文膨胀只能靠用户新建会话 |
| P1-6 | CLI 路径的 bridge 单线程、每次新建 `ureq::Agent` | [`bridge.rs:14`](../../src-tauri/src/browser/bridge.rs:14)、[`bridge.rs:101`](../../src-tauri/src/browser/bridge.rs:101) | 多会话/高频调用时串行；连接不复用 |

### P2：叠加项

| 编号 | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| P2-1 | 每次 `observe()` 都 `notify` → 前端 `refresh` → 再 `list` | [`mod.rs:481`](../../src-tauri/src/browser/mod.rs:481)、[`BrowserPane.tsx:65`](../../src/modules/browser/BrowserPane.tsx:65) | 每步多一次 IPC 往返与重渲染 |
| P2-2 | 每个浏览器调用都查一次 DB 会话 | [`mod.rs:153`](../../src-tauri/src/browser/mod.rs:153) | 与全局单连接 DB 争用（RESEARCH-021 RS-01） |
| P2-3 | 每 tab 互斥 `try_lock`，并发动作直接失败 | [`mod.rs:298`](../../src-tauri/src/browser/mod.rs:298) | 模型无法批量并行，只能串行 |
| P2-4 | 动作结果 unknown 不自动重放 | LLD-FEAT-030 §7 | 超时后要人工重试，放大体感 |

## 6. MiMo 为什么快：分层拆解

### 6.1 模型层：先排除“模型本身快”的解释

MiMo 桌面官网明确写了 Smart 调度、按复杂度选模型、**同会话缓存命中率最高 99%、跨会话最高 95%**（[miMo Desktop 功能页](https://mimo.xiaomimimo.com/desktop/)）。MiMo V2.6 系列还提供 UltraSpeed 档位（第三方接入项目直接以 “UltraSpeed” 作为卖点）。这些都会直接缩短首 token 与每步生成时间。

**如果对比时本项目接的不是同一个模型，模型层就足以解释大部分差异，不应把结论全部归因于浏览器实现。** 公平对照方法见 §9.4。

### 6.2 工具层：Playwright CLI 的 daemon + 紧凑快照（可核验）

MiMoCode 的内置 `playwright` 技能（固定提交 `a2ad358a`，MIT）写明：用 `playwright-cli` 驱动真实浏览器，快照拿稳定 ref，用 ref 交互，导航/大改后重新快照。其 wrapper 通过 `npx --package @playwright/cli playwright-cli` 调用，并用 `--session` 复用同一浏览器会话。

Playwright CLI 官方 README（固定提交 `bca79d36`，Apache-2.0）给出的机制包括：

- **daemon 常驻**：命令通过本地连接与 daemon 通信，浏览器在两次命令之间保持打开；headless 会话默认 1 小时无命令才退出。
- **动作命令自带快照**：`goto`、`click`、`press` 等命令默认返回一次当前页面快照，模型不必额外再要一次。
- **紧凑快照**：`snapshot` 输出带 ref 的 YAML 语义树，而不是整棵 AX JSON。
- **按需缩小**：`snapshot --depth=N`（“limit snapshot depth for efficiency”）、`snapshot <ref>`（只截某个子树）、`snapshot --filename`（存文件，只在结果里回文件引用）、`find <text>`（直接在大快照里检索匹配节点，不整体回传）。
- **自动等待**：Playwright 的 actionability 检查（可见、稳定、可接收事件）在动作内部完成，不需要模型 sleep 或轮询。
- **批量可能**：CLI 命令是普通 shell 命令，模型可以在一次 shell 调用里串联多条（`playwright-cli click e3 && playwright-cli snapshot`），把多步压缩成一次模型往返。

这套机制正好逐条对应本项目的 P0-1、P0-2、P0-5、P0-6：**快照小、动作后只回一次小结果、等待由浏览器库负责、多步可合并**。

### 6.3 输出治理：不让大结果进上下文（可核验）

MiMoCode 有专门的工具输出截断层（`packages/cli/src/tool/truncate.ts`）：超过预览上限就把完整输出写到截断目录，只在工具结果里回“已截断 + 文件路径 + 用 grep/read 分段查看”的提示；另有 `bash_token_efficient_*` 管线对构建日志、堆栈、JSON 等做“只减不增”的清洗。

对比本项目：工具结果原样 `messages.push`，没有“大结果转文件引用”的通用机制。浏览器快照、截图、长页面文本都会长期占据上下文。

### 6.4 进程模型：浏览器不挤在 UI 主线程

- MiMo Desktop 安装包是 Electron（`LICENSE.electron.txt`、`chrome_100_percent.pak`、`chrome_200_percent.pak`、`icudtl.dat`、`resources/app.asar`），Chromium 渲染进程与主进程分离；其 `app.asar` 只有启动器（`launch.cjs`），真正的运行负载在 258 MB 的 runtime seed 中（本轮未能解包，格式非标准 zip）。
- 本项目把浏览器作为**主窗口的子 WebView2**，CDP 必须回创建它的 UI 线程执行。这是“所见即所得”的代价，也是 P0-3 的根因。
- Electron 不等于 Playwright；但“浏览器 IO 不与应用 UI 共用一条主线程”这一进程模型差异，是确定的。

### 6.5 产品层：闭源声明只能当声明

官网还写了“复杂任务拆解为子任务、多 Agent 并行推进”“Self-Evolve 持续优化自身代码”。这些是厂商声明，本轮没有可核验的实现证据，不作为归因依据。

## 7. GitHub 优秀项目的共同做法

| 项目 | 定位 | 快照/观察 | 等待与动作 | 上下文治理 | 对本项目的可借鉴点 |
| --- | --- | --- | --- | --- | --- |
| [browser-use](https://github.com/browser-use/browser-use) | 通用浏览器 Agent 框架 | 提取可交互元素并编号，只把编号元素与必要文本给模型；视觉可选 | CDP 直连浏览器；动作后重新提取 | 限制每步元素数量、历史消息裁剪 | 编号元素 + 上限 + 视觉按需 |
| [Stagehand](https://github.com/browserbase/stagehand) | 高层 `act/observe/extract` 原语 | `observe` 只回可操作候选 | 基于 Playwright，自动等待 | 动作缓存/复用，减少 LLM 调用 | 把“观察”做成独立的轻量原语 |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) | MCP 浏览器工具 | accessibility snapshot + ref，默认不传图 | Playwright 自动等待 | 快照可裁剪、可存文件 | 与本项目最接近的协议参照 |
| [Playwright CLI](https://github.com/microsoft/playwright-cli) | 终端驱动浏览器 | YAML aria snapshot、`--depth`/`--filename`/`find` | daemon + 自动等待；命令可串联 | 大快照落文件，只回引用 | MiMo 实际采用的那一层 |
| [Nanobrowser](https://github.com/nanobrowser/nanobrowser) | Chrome 扩展 Agent | 直接读当前标签页 DOM | 浏览器扩展 API，无跨进程桥 | 本地执行、无远程浏览器 | 减少“宿主↔浏览器”桥接层级 |
| [Skyvern](https://github.com/Skyvern-AI/skyvern) | 视觉 + DOM 的自动化 | 截图 + DOM 混合 | 视觉定位，适合自绘组件 | 任务级编排 | 视觉只在必要时用，不默认全量截图 |

**共性可以归纳为五条**：

1. 观察结果必须是**语义化、可编号、可裁剪**的，而不是原始整树。
2. 动作**自带等待**，不把“等页面”外包给模型或固定 sleep。
3. 大结果**落文件/给引用**，上下文只留摘要与索引。
4. 工具调用**允许合并**，减少模型往返次数。
5. 浏览器**独立进程/独立连接**，不与应用 UI 抢同一条线程。

## 8. 建议方案（分阶段，未授权实施）

### 阶段 A：不改架构的“止血”（建议优先）

| 编号 | 改动 | 预期收益 | 风险/约束 |
| --- | --- | --- | --- |
| A1 | 快照只保留 `ref/role/name(≤120)/状态`，去掉 `properties`；按可交互性排序，上限 200–300，超出给 `truncated` 与继续方式 | 61 KB → 10–20 KB；模型选点更快 | 需确认 `properties` 未被测试/技能依赖 |
| A2 | 快照缓存：同一文档版本内重复 `browser_snapshot` 直接复用；文档变化（`DOM.documentUpdated`/导航）失效 | 去掉重复 405 ms | 版本判定要可靠，避免读到旧树 |
| A3 | 动作后只回“动作结果 + 变化摘要”，全量快照由模型显式请求 | 每步上下文不再线性膨胀 | 需定义摘要格式与失败回退 |
| A4 | 导航/等待改事件驱动：`Page.loadEventFired`、`Page.frameNavigated`、`Runtime.addBinding`；删除 60/80/100 ms 轮询与 sleep | 导航慢时不再白等 4 秒；wait 不再序列化整页 | 事件丢失要有超时兜底 |
| A5 | 浏览器工具分级：`tabs/snapshot/wait/diagnostics/screenshot` 归只读，不审批、不 journal、不去重；`navigate/act` 保持写 | 默认设置下每步不再点审批；去掉 journal 事务 | 安全策略变更，需用户确认（截图、诊断是否算敏感） |
| A6 | `layout()` 用 rAF/100 ms 合并，只在 rect/可见性变化时发；按 tab 合并成一次命令 | 聊天流式时 IPC 降一个数量级 | 需保留多 tab 布局正确性 |
| A7 | 截图后台化（`CapturePreview` 或隐藏时允许截）、JPEG/质量参数、返回文件引用而非直接图片块 | 截图不再要求抢侧栏；图片按需入上下文 | 隐藏页截图的平台限制需实测 |

### 阶段 B：工具协议升级

| 编号 | 改动 | 预期收益 |
| --- | --- | --- |
| B1 | `browser_act` 支持 `actions[]` 序列（每步独立 generation 校验、可取消），一次往返完成多步 | 模型往返次数下降 3–5 倍 |
| B2 | 快照支持 `depth`、`rootRef` 子树、`find` 检索；返回 diff | 大页面只取局部，上下文再降 |
| B3 | 通用“大工具结果落盘”机制（阈值 + 文件引用 + 读取提示） | 快照/截图/长文本不再撑爆历史 |
| B4 | 浏览器工具结果纳入上下文预算与压缩策略 | 长会话不因浏览器变慢 |

### 阶段 C：架构级（需另立设计评审）

| 方案 | 收益 | 代价 |
| --- | --- | --- |
| 独立 Chromium/Playwright 进程 + 侧栏显示同一页面 | CDP 离开 UI 主线程；直接复用 aria snapshot、自动等待、daemon | 包体增大；“可见页面=受控页面”的显示/输入同步要重做；FEAT-030 的安全边界需重新论证 |
| 保留 WebView2，但把 CDP 调用合并/异步化、减少次数 | 改动小，仍受 UI 线程约束 | 只能缓解，不能消除 P0-3 |
| 用注入脚本在页面内生成 aria snapshot，替代 `getFullAXTree` | 快照 10 KB 量级、10 ms 量级 | 注入脚本属宿主代码，需安全评审与版本固定 |

## 9. 如何证明“变快了”

### 9.1 打点位置（建议）

| 层 | 指标 |
| --- | --- |
| 工具 | 每次调用的 `t0/t1`、动作类型、CDP 次数、快照字节数、是否审批、是否 journal |
| CDP | 每个方法的耗时（`with_webview` 入队到回调）、返回 JSON 字节数 |
| 模型 | 首 token 延迟、总生成时长、输入 token 数、工具轮次 |
| 前端 | `layout` 调用次数/合并次数、`browser:changed` 引发的 `list` 次数 |

### 9.2 基准场景

- 固定 3 个站点（本地合成页、静态文档站、一个真实电商/搜索页）＋ 固定 10 步任务（打开→搜索→点第一条→填表→提交→截图）。
- 每场景跑 5 次，取 P50/P95；记录总时长、每步 CDP 次数、快照字节、审批次数、模型轮次。
- 对照：同一模型、同一网络、同一页面、同一任务，与 MiMoCode/Playwright CLI 各跑一遍。

### 9.3 建议验收阈值（初始，可按实测调整）

- 单次 `snapshot` 的 CDP+组装 ≤ 100 ms（当前基准 405 ms＋）。
- 单次快照载荷 ≤ 15 KB（当前 61 KB）。
- 10 步任务总时长相对当前下降 ≥ 50%，工具轮次 ≤ 5。
- 只读浏览器工具在默认权限下审批次数 = 0。

### 9.4 与 MiMo 公平对比的前提

1. 同一模型（或至少同一档位/同一供应商）。
2. 同一站点、同一任务、同一网络。
3. 区分“模型生成时间”和“工具执行时间”，否则会把模型差异误判为浏览器实现差异。
4. MiMo Desktop 闭源，允许安装对照测试前，只能做机制层对照，不能声称“复现其实现”。

## 10. 需要用户决策的点

1. 是否授权把本报告转为 LLD／设计（阶段 A 的具体改动与验收）？
2. 是否同意修改权限分类：把 `browser_snapshot/tabs/wait/diagnostics/screenshot` 从“写工具”移出（这会改变现有安全策略与测试）？
3. 是否接受阶段 C 的架构代价（独立浏览器进程、包体与显示同步）？还是先只做 A/B？
4. 是否允许安装 MiMo Desktop 做同机对照（闭源，仅行为观测，不逆向）？

以上均属建议，**本轮不构成编码授权**。

## 11. 本轮执行记录

| 步骤 | 状态 | 证据/限制 |
| --- | --- | --- |
| 读取项目规则、现有调研与浏览器实现 | 已执行 | AGENTS.md、RESEARCH-017、LLD-FEAT-030、`src-tauri/src/browser/*`、`BrowserPane.tsx` |
| 核验 MiMo 开源实现 | 已执行 | MiMoCode 固定 `a2ad358a`，读 `playwright` 技能、wrapper、`truncate.ts`、bash token 效率管线 |
| 核验 Playwright CLI | 已执行 | 固定 `bca79d36`，读 README 与入口源码；未运行 |
| 核验 MiMo Desktop 形态 | 部分执行 | 下载官方安装包（356 MB，SHA-256 已记录），确认 Electron 结构；runtime seed 非标准 zip，未解包；闭源实现未核 |
| 本地性能基准 | 已执行 | Edge headless + 合成页面，脚本在 `docs/tmp/RESEARCH-023/`；非 WebView2、非真实模型 |
| 完整 GUI／真实模型端到端 | 未执行 | 本轮为只读调研，未启动应用、未消耗模型额度 |
| 源码/设计/配置修改 | 未执行 | 仅新增本报告与临时基准脚本 |

## 12. 参考来源

- [Xiaomi MiMo Desktop 功能页](https://mimo.xiaomimimo.com/desktop/)（浏览器操控、Smart 调度、缓存声明）
- [XiaomiMiMo/MiMo-Code](https://github.com/XiaomiMiMo/MiMo-Code)（MIT；固定 `a2ad358a`；`packages/cli/src/skill/builtin/.bundle/playwright/`）
- [microsoft/playwright-cli](https://github.com/microsoft/playwright-cli)（Apache-2.0；固定 `bca79d36`；README 的 session/snapshot 说明）
- [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp)（accessibility snapshot + ref 的 MCP 实现）
- [browser-use/browser-use](https://github.com/browser-use/browser-use)（可交互元素索引与 CDP）
- [browserbase/stagehand](https://github.com/browserbase/stagehand)（`act/observe/extract` 原语）
- [nanobrowser/nanobrowser](https://github.com/nanobrowser/nanobrowser)（扩展内直接操作标签页）
- [Skyvern-AI/skyvern](https://github.com/Skyvern-AI/skyvern)（视觉 + DOM）
- 本项目：[Tauri `Webview::with_webview` 文档](https://docs.rs/tauri/2.12.7/src/tauri/webview/mod.rs.html)（“executed on the main thread”）、[`RESEARCH-021`](RESEARCH-021-全项目性能审计与优化方案.md)（DB 单连接与同步命令基线）

## 13. 变更记录

| 日期 | 变更 | 依据 |
| --- | --- | --- |
| 2026-12-03 | 新建本报告；记录源码证据、合成基准、MiMo/Playwright CLI 机制对照与分阶段建议 | 用户本次调研诉求；本轮只读核查 |
