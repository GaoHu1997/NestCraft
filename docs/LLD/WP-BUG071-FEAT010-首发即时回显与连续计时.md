# WP-BUG071-FEAT010：首发即时回显与连续计时

## 1. 准入与工作区检查点（2026-12-29，编码前）

- `projectId=NestCraft`，唯一 `featureId=FEAT-010`（[特性](../Plan/Feature/FEAT-010-AI上下文与能力引用.md)）；P1 [BUG-071](../PRD/BUG-071-首发即时回显与连续计时.md)，验收单源 [STORY-062 AC-STORY-062-BUG071-01～05](../Plan/Story/STORY-062-会话答复呈现与文件定位.md#bug-071首发即时回显与连续计时)。负责人：本轮 FEAT-010 主执行代理；工作包登记代理仅写本文。
- 用户要求「用户发送的消息是可以直接展示出来，然后开始工作计时，连接 api 也是等待。」已有可操作设计与验证后，2026-12-29 用户明确「授权编码」。本次按下列版本实施首发增量，早期材料的“未授权”指前一设计阶段；本授权不是软件验收、发布授权或其他需求授权。
- `main` / HEAD `55fce7dd00c93f02d3e553fd1f8dedf2b057305c`，相对本地 `origin/main` +0/-0。初查无暂存或未合并项，`src/modules/chat/` 无差异，拟新增 BUG071 验证脚本与夹具未见占用。未跟踪 BUG-071 PRD SHA-256 `315B7E1E5F4A78C14637BD2DEC3133B63136AC6E3D05EFE35AF818B8352A5A93`；已修改 STORY-062 SHA-256 `0ECD94F0F21A896FF42A5626EABCAD0C817E65BE3B2133C8DF2604C53E59193F`。
- 本包写入前的相关已跟踪差异指纹（PowerShell，未含未跟踪文件）`fe7bf818a43892aaf3c061d30da75e350015b399`：`git diff --no-ext-diff --no-textconv --binary HEAD -- docs/Plan/Story/STORY-062* docs/Plan/Feature/FEAT-010* docs/UI/chat-new-cr210 docs/UI/仿真原型UI.html docs/UI/文档/UI-CR210* docs/UI/文档/设计资源索引.html docs/README.md docs/需求汇总.md scripts/verify-cr210-design.mjs src/modules/chat | git hash-object --stdin`。这是范围指纹，不是全仓备份。上述既有设计、脚本与共享索引不得覆盖；CR-212 文档、原型、脚本及 `WorkspaceHome.tsx`、项目模块、API、编排、Rust、临时文件等并行工作均保留。写入前及恢复时重读源和 Git 差异，发现交叉先协调；不重置、不批量暂存。

## 2. UI 基线与继承

采用 [UI-CR210-v1.2 SC-071-01～04](../UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md#bug-071首发反馈增量2026-12-29仅设计)，[唯一入口：预填草稿](../UI/仿真原型UI.html?design=chat-new-cr210&scene=restored-draft)／[设计总览](../UI/文档/设计资源索引.html)。工作区与项目 AI 工作台普通新会话（默认／办公／编码），仅替换首发反馈，不移植模拟控制、固定延迟或假回复。保留欢迎态、输入卡片、已有历史、模型／权限校验与 [CR-127 最终失败详情](../PRD/CR-127-会话最终失败提示样式.md)，不引入新权限页或配置页。新视觉状态缺稿先补设计、登记后再实现。

已实算 SHA-256，与[设计记录](../Test/bug071-design-results.json)一致：

| `docs/UI/` 下资源 | SHA-256 |
| --- | --- |
| `chat-new-cr210/index.html` | `EC3CC4E8E92D15D4B07B6E6CD10861E081806C7961E4E91F2604B509AF0AC7F8` |
| `chat-new-cr210/cr210.css` | `6F1BDFB41E3EE1A06021BD440324E7BE16C519BDEA16968E2F5E16002B1CB700` |
| `chat-new-cr210/cr210.js` | `50D873FF2D9097E783806951ED81E121EF5CD8596BF9327CBF769C9258467EAD` |
| `仿真原型UI.html` | `3F28632BA0FFD993A60CEDE40A9C1D5832B243F874CBD110187F8C61D9D0EAA9` |

既有 2026-12-29T04:58:35.181Z Windows／无头 Edge 设计验证 41/41、0 页面异常，仅合成设计与回归；并非本次复跑、真实首帧延迟、完整动态视觉或软件验收。现有设计可作为已覆盖场景的编码基线。

## 3. 实现边界、依赖与义务账

[发送入口](../../src/modules/chat/ChatPanel.tsx#L2328)先等草稿持久化才建快照；[组装](../../src/modules/chat/ChatPanel.tsx#L2233)等引用补全、提升及状态，[派发](../../src/modules/chat/ChatPanel.tsx#L1880)等结算与统计后才发布；宿主启动事件可能覆盖计时。仅证明阻塞顺序，未量化延迟。[回退](../../src/modules/chat/ChatPanel.tsx#L2182)把查询异常当空列表后可能删会话，不能作为可信未写入判据。

按下表顺序实施；源码白名单仅 `src/modules/chat/` 下所列六文件，按需改动。测试由隔离验证任务负责 `scripts/verify-bug071-software.mjs`、`scripts/bug071-harness/`；主执行代理合并本缺陷相关文档及证据，不覆盖他人变更。各行 AC 前缀 `AC-STORY-062-BUG071-`，软件验证初始均为**未执行**。

| AC／场景 | 责任文件与行为 | 计划验证 |
| --- | --- | --- |
| 01／SC-071-01、04 | `ChatPanel.tsx`、`sendDraftState.ts`、`Composer.tsx`：同步校验、加锁并在首个 await 前冻结项目、目标、尝试 ID、提交时刻、原文、引用／附件、配置与草稿版本；只移走该稿并预显，不等待 IPC，不展示扩写。 | 点击及 Enter，首个可绘制帧以原文和选中内容替换欢迎态，流尾唯一 14px 品牌标、工作中 0 秒／准备发送，停止键原位出现，无成功提醒。逐项挂起保存、补引用、建会话、状态、统计、响应；覆盖仅图、空、IME、同步拒绝。 |
| 02／SC-071-02 | `ChatPanel.tsx`、`MessageList.tsx`、`types.ts`：同一显示时钟贯穿准备、连接、首段、输出与结算；宿主受理、模型／思考耗时、统计与持久化历史不变。 | 注入本地 2 秒＋上游 4 秒，首段约 6 秒；启动事件、首段、切回不重置，不伪造内容；首段在工作行上方，结束后结算至答复上方。 |
| 03／SC-071-01、02 | `ChatPanel.tsx`、`sendDraftState.ts`：按项目和尝试绑定会话、持久消息及事件，不靠文本去重；预显不计数，确认首条写入后才原位转正式、计数一次。 | 重复 Enter、同文、刷新、切项目／会话再返回、并发与多窗口；只一条消息与工作行，进度连续，不串话、不抢焦点。 |
| 04／SC-071-03 | `ChatPanel.tsx`、`sendDraftState.ts`、`Composer.tsx`：确认拒绝或取消且未写入才撤回、无空会话、恢复原稿；版本变化保留新输入与原稿取回途径。已写入保留用户消息与终态；未知先核对，不删、不重发、不假报停止。 | 分阶段拒绝、停止、连接失败、查询异常、继续编辑后失败、迟到回执；仅确认未派发或停止回执后标停止，完成／失败／停止均停表且不重启。 |
| 05／SC-071-04、UI-SCROLL-001 | `MessageList.tsx`、`Composer.tsx`、`ChatPanel.tsx`、`chat.css`：保留原生滚动，计时仅更新数字，不抢位置、焦点、草稿、光标或选区。 | 浅／深、窄屏、长文及失败态按下节逐区动态比对。 |

依赖 [CR-200](../PRD/CR-200-未发送新会话草稿生命周期与列表排序.md) 与 [DB-CR200](../DB/DB-CR200-项目新会话草稿数据设计.md) 既有草稿、并发及计数契约；不改表、不迁移。草稿保存、引用校验、提升、派发保留必要顺序；提升不是首条已写入。先核实宿主回执与消息身份能否可靠区分已写、未写、未知；不足时阻塞相应分支并回报主代理，不擅改宿主、DB 或跨 Feature。续聊、排队、排序、模型路由、审批、权限、卡片布局、CR-212、依赖与发布均不在本包。

## 4. 动态验证与交接

- 已复核 [UI-SCROLL-001／UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 `16C9F4297FF0332051F4F754001C73E2FD90AE86AED98701725CC484E7C60C66`。消息流、历史、工作区树、多行输入及嵌套动态内容逐区核对：静止隐藏，悬停／聚焦／无位移不唤醒，实滚仅目标显示，连续重置，末次滚动 700ms 后隐藏。保持占位、原生输入与滚动、撤销及选区，永久隐藏横条不唤醒；不禁滚、不用隐藏参数或测试样式。
- 计划在 100% 缩放、1440×900／1100×700／390×844、浅深色、同夹具与操作状态下记录设计／软件成对截图和滚动动态序列，核对首帧、等待、首段、结算、拒绝、停止、失败与切回，登记环境、版本、时间、差异与未覆盖项。DOM、构建或单张截图不可替代；真实桌面 IPC 时间线及多窗口另验，不触碰真实私密数据。
- 后续入口：`node --test src/modules/chat/sendDraftState.test.mjs`，新增 `node scripts/verify-bug071-software.mjs`，回归 `node scripts/verify-cr210-software.mjs`、`node scripts/verify-cr200-software.mjs`，类型检查 `npx tsc --noEmit`。本节以上为编码前检查点，非当前状态；实施与验证见下节。

## 5. 实施与验证结果（2026-12-29）

- **状态：已实现，限定范围隔离验证通过，待用户验收；未提交/打包/发布/替换便携版。** 正式改动限 `src/modules/chat/{ChatPanel.tsx,sendDraftState.ts,MessageList.tsx,Composer.tsx,chat.css}`；`chat.css` 中并行 CR-212 的既存修改保留，不纳入本缺陷。DB 无修改。完整证据与未验项见 [REPORT-BUG071](../Test/REPORT-BUG071-软件实现验证.md)。
- **实现摘要**：`ChatPanel.submitFirst` 在首个 `await` 前校验、冻结快照、移走输入并发布预显；`acceptFirst` 以 `turnAccepted.userMessageId` 接管；`checkRejectedFirst` 先查消息/状态：确认空且未运行才删除并撤回，查询到持久化用户消息则接管并终结（含回执丢失场景），查询失败保留并标待核对；`abortFirst`/`stopSend` 区分派发前撤回与派发后等待宿主终态；`finalize` 冻结端到端耗时；`MessageList.FirstWorkingRow` 显示唯一流尾工作行与阶段，结束后由既有过程折叠显示「已工作」；`Composer.firstPending` 保证准备期停止可用并防双击误停；`sendDraftState` 增加尝试 ID 与提交时刻，保留既有草稿版本保护。
- **实际执行**：`node scripts/verify-bug071-software.mjs` **30/30、0 页面异常、0 控制台错误**（`2026-12-29T08:39:49.490Z`，[结果](../Test/bug071-software-results.json) 与 `docs/Test/screenshots/bug071-software/`）；`verify-cr210-software.mjs` **25/25**；`verify-cr200-software.mjs` **44/44**；`node --test src/modules/chat/sendDraftState.test.mjs` **19/19**；`tsc --noEmit` 与 `npm run build` 通过（`built in 29.39s`，既有导入/分块警告）。设计基线保持 UI-CR210-v1.2，此前设计验证 41/41 未失效。
- **逐 AC 结论**：BUG071-01/02/03/04 在合成 IPC 延迟、拒绝、停止、模型失败、回执丢失、查询异常、双击、后台切换与草稿迁移场景通过；BUG071-05 的视口/滚动/选区隔离检查通过，但整体视觉对照未通过（见 D-071-01）。所有通过仅限隔离组件与真实 CSS，不等于真实 Tauri/WebView2、SQLite、模型或用户验收。
- **D-071-01（未解决，阻塞完整视觉验收）**：首帧至后端确认写入前，左侧工作区树/会话历史仍按 `draftActive` 渲染临时「草稿 · 未发送」行，而 UI-CR210-v1.2 SC-071-01 示意该阶段为选中「新会话」运行中行（计数不变）。主会话区、计时、停止键与正式计数语义已通过。该行由 `WorkspaceHome`／`SessionHistoryList` 的既有控制器消费决定，不在本工作包 FEAT-010 六文件范围，未跨 Feature 修改；需在对应工作区树/历史 Feature 另立执行包处理并补成对视觉证据。其他既有壳/消息时间/操作图标/失败详情与原型简化差异按设计说明保留；隔离截图顶部「变更读取失败 · 重试」为并行工作区变更链路/夹具现象，不属本增量，不据此声称完整视觉通过。
- **未验证/下一步**：真实 Tauri/WebView2 与真实模型/SQLite 时间线、IME 组词、仅图片/多附件、多窗口并发提升、真实停止回执超时、退出重开未由本轮自动化覆盖；用户验收未执行。下一步由用户验收首发主流程与计时，并决定是否为 D-071-01 另开工作区树/历史预显态增量；上线另走构建与真实桌面验收流程。
