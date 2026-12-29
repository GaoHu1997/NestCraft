# UI-CR143-v1：通用编排与节点会话

<a id="cr214"></a>
## UI-CR214-v1 重构前重大问题分析模板（2026-12-29，已授权编码并实现）

状态：设计验证 73/73、正式组件隔离验证 6 组（0 页面异常、8 图）、前端构建通过；真实编排运行、可运行环境的后端断言与用户验收待执行。需求与 AC 见 [CR-214](../../PRD/CR-214-重构前重大问题分析编排模板.md)／[STORY-170 AC-72～77](../../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr214)。唯一入口仍为 [仿真原型UI.html](../仿真原型UI.html?design=orchestration)，在「新建 → 流程模板」中选择内置「重构前重大问题分析」；不改默认「无模板」，不新增并列入口或任务类型。

设计资源：`orchestration-cr143/refactor-assessment.js`（模板数据、节点提示词与自主编辑区）、`app.js`（共用下拉、编辑器、运行画布的增量接入）、`styles.css`（报告正文长词换行）。验证时 SHA-256：模板 `2B400E2354F0CB63854A478EE0245D4EBD41A0F5AF2A8A3BD4CD2B0C5A07FDE3`、app `2628E187B01DC06538D4F9F24394B2381405C1C7FF79890A8A19EB59E7D4B10C`、共享执行器 `cr155.js` `E03F78A5D32D6AEAAD1CBF464A5D316B1E19BB9E4A98744F1A98712FA2CB6507`、index `9402859518D5DBA64DEC1528E22029AEA6A11D2C73E1F7148CBE0CCF92628099`、styles `3C82246343F085F751E54C46C05812368C34E44D794C4260CACBE765CD340ED1`。合成场景：`scene=refactor-edit`（可编辑草稿）、`scene=refactor`（完整报告）、`scene=refactor-zero`（零发现）、`scene=refactor-partial`（部分覆盖）、`scene=refactor-blocked`（无有效基线）；建议带 `fresh=1`，可加 `theme=dark`。所有演示代码路径、结论与运行状态均为合成夹具，不读取当前项目，不代表实际审查结果。

| 场景 | 设计行为 |
| --- | --- |
| 新建入口 | 模板下拉默认「无模板」；内置「重构前重大问题分析」与 CR-213 的项目／全局模板同列。选中后只显示说明，不展示需求关联或逆向目标。创建后为新任务草稿。 |
| 草稿与配置 | 9 个节点：开始 → 锁定当前代码与核心链路 → 并行〔重大设计问题分析／重大缺陷分析〕→ 按根因合并与补证 → 独立证据复核 → 判断 → 重构设计输入报告 → 结束。模板默认手动运行、定时关闭。业务节点名称、提示词、输入、参考和输出可编辑，可增删并改依赖；执行／评审节点沿用通用 CLI、模型、思考等级与评审角色配置，新增业务节点继承只读。开始／结束保留为结构节点。 |
| 只读边界 | 执行与评审权限固定为规划模式，不提供改为写入的控件；后端启动校验同时拒绝非规划模式、项目草稿、终端／构建配置与非冻结源码范围。演示不写源码、需求树或报告文件。 |
| 补证判断 | 仅关键证据缺口可沿一条退回边回到「按根因合并与补证」再复核；次数可调 0～2，默认 2；非法值内联提示且不保存。耗尽后隔离缺证项、保留已证实项继续，不以问题数量决定通过。 |
| 运行结果 | 完整／零发现／部分覆盖／阻塞分别由状态与文字区分；报告从「重构设计输入报告」节点查看。完整报告按设计决策、重大回归约束、未核范围分段；局部重缺陷只给防回归约束。阻塞时不生成报告，不以空报告冒充零发现。 |
| 修改与历史 | 运行使用启动快照；运行后修改草稿不改变历史快照。其他既有任务、草稿、运行记录和定时设置保留。 |
| 视口与主题 | 1280×720 浅／深、390×844 窄屏已检查；窄屏编辑器与报告可滚动，正文无横向溢出。 |
| UI-SCROLL-001 | 沿用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`，700ms）。受影响滚动区域：`.graph-scroll`、`.drawer-body`、`.modal-body`、任务／模板列表。已验证初始及悬停／聚焦不显示、实际滚动显示、连续滚动续时、停止后隐藏、相邻列表不被唤醒、滚动前后容器宽度不变；深色截图不替代行为验证。 |

正式实现（用户 2026-12-29「授权编码」）：[templates.ts](../../../src/modules/orchestration/templates.ts) 生成 9 节点模板并只选支持规划模式的执行器；[OrchestrationPanel.tsx](../../../src/modules/orchestration/OrchestrationPanel.tsx) 接入新建下拉且无只读执行器时阻止创建；[NodeInspector.tsx](../../../src/modules/orchestration/NodeInspector.tsx)／[ReviewInspector.tsx](../../../src/modules/orchestration/ReviewInspector.tsx) 锁定执行与评审只读界面；[flow.rs](../../../src-tauri/src/commands/orchestration/flow.rs) 增加 `REFACTOR_READ_ONLY` 启动校验；[runtime.rs](../../../src-tauri/src/commands/orchestration/runtime.rs) 让评审与分析共用冻结源码。模板结构脚本 9/9、组件隔离验证 6 组、`npm run build` 通过；后端在加入本功能时 `cargo check --lib --tests` 通过，测试二进制运行受本机既有 `0xC0000139` 限制，后续并行 CR-213 的测试文件暂缺导入也阻断当前全量 test target 编译，均不计为本功能通过。

差异与未验：真实编排运行、真实 CLI 连接、真实源码冻结复制、报告实际生成、正式软件完整桌面视觉、Rust 测试断言与用户验收均未执行。设计／软件已在 1280×720 深色下目视对照入口、只读提示和节点字段层级；合成执行器与任务名不同，未做像素 diff，不宣称完全一致。验证证据：[REPORT-CR214-设计验证](../../Test/REPORT-CR214-设计验证.md)／[REPORT-CR214-软件实现验证](../../Test/REPORT-CR214-软件实现验证.md)／截图 `docs/Test/screenshots/cr214-design/`、`docs/Test/screenshots/cr214-software/`。


<a id="cr151"></a>
## UI-CR151 多轮逆向与结果处理

2026-12-13 起草；2026-12-16 加入 UI-CR151-v3 · [CR-151](../../PRD/CR-151-多轮逆向与逐项差异确认.md) · v1/v2 描述已保存 `reverse@5` 的审核版与恢复流程；新增 v3 设计 `reverse@6` 自动完成、有限重试、部分失败和直接打开需求页。用户已授权本增量编码与效果验证；正式软件必须按当前 v3 逐状态对照，不将 v1/v2 的人工确认门应用到 v6。适用 FEAT-031 的 [STORY-170 AC-45～50](../../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr151)、FEAT-005 的 [STORY-142 AC-30～34](../../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr151) 和 [STORY-143 AC-09～14](../../Plan/Story/STORY-143-逆向候选逐项审核与安全接纳.md#cr151)。

[打开 reverse@6 自动处理](../仿真原型UI.html?design=orchestration&scene=reverse-v6&fresh=1)；[打开 reverse@5 创建与恢复（历史）](../仿真原型UI.html?design=orchestration&scene=reverse-v5&fresh=1)；[打开旧版逆向差异审核（历史）](../仿真原型UI.html?design=orchestration&scene=reverse-reconcile&fresh=1)。v3 是新建模板当前设计；已保存的 reverse@1～5 仍使用原版本，不静默升级。v6 开始前显示项目与冻结源码范围；运行中展示已完成范围、退避重试及失败隔离；宿主校验后自动写入可确定的需求，完成后给需求页入口。冲突和不完整范围记录到运行结果，不等待人工审核或接纳。v1～v3演示均使用合成样例，不读取真实项目或持久化运行。

### reverse@6 自动处理设计

设计资源：`orchestration-cr143/reverse-v6.js` 与 `reverse-v6.css`，通过 `orchestration-cr143/index.html` 加载；版本/UI 范围为 `UI-CR151-v3`，hash 与核验记录在本节末。所有运行统计、源码路径、项目名和写入计数均为固定合成夹具，不能当作软件实测或真实写入结果。

| 场景 | 演示与预期行为 |
| --- | --- |
| SC-151-V3-01 | 未开始。说明项目、冻结源码、本地树和自动对账规则；只显示开始运行，不展示运行后确认或接纳控件。 |
| SC-151-V3-02 | 运行中。逐业务范围展示状态；已核实范围可先登记，未核范围继续保留在完整清单。 |
| SC-151-V3-03 | HTTP 429。显示当前失败范围、Retry-After/退避时间、尝试次数和截止预算；成功范围不重跑。 |
| SC-151-V3-04 | 一个范围重试耗尽。该范围标记跳过/待核并列原因，其他独立范围继续；结束后结果显示部分完成。 |
| SC-151-V3-05 | 认证／权限错误。对该错误停止重试并留下未完成原因，其它范围继续；不把凭证类故障伪装为限流。 |
| SC-151-V3-06 | 所有范围已完成。展示真实宿主提供的新增、复用、安全更新、本地保护及回读状态；可直接打开需求页。 |
| SC-151-V3-07 | 源码变化、父链或本地字段冲突。受影响目标停止自动写入并留下待核差异，保留已确认成果；该记录不阻塞 run 终态。 |
| SC-151-V3-08 | 1280×720／390×844、浅／深主题。源码范围、业务范围、日志、左右内容面板与结果内容可独立滚动。 |

自动写入遵循宿主唯一映射、证据、父链和原件 CAS 校验。冲突、歧义、证据不足、人工修改或人工删除均保护本地内容；除非下一轮输入已变化，否则只更新对应的待核信息。UI 不要求用户逐项批准结果，需求页作为最终阅读入口。

#### UI-SCROLL-001 设计覆盖

设计基线采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` 和 [CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)，继续沿用工作台共享按需显示资源。受影响容器：`.reverse-v6` 主弹窗、`.v6-pane` 左右面板、`.v6-source-list`、`.v6-domain-list`、`.v6-log`。设计与软件验证需覆盖初始／静止 hover／focus 隐藏、实际滚动显示、连续滚动、末次滚动后 700ms 隐藏、嵌套隔离、滚动宽度与正文宽度保持；窄屏也应覆盖滚动区域动态切换。

目前只登记了可操作设计资源和适用容器；v3 全面视口截图、设计动态序列、正式软件同条件对照和原生编辑保持尚未执行，不能以 v1/v2 历史原型检查替代。

### reverse@6 当前操作

在开始前选择项目／源码范围并启动；随后查看自动处理进度及实际写入结果，最后可打开项目需求页。运行中的提示、计数与示例内容是本地合成状态。

### reverse@5 历史使用方法

1. 默认对照上次确认、本地和当前代码的取消时限，展开证据。选择保留本地，点继续补漏，再选新增改期故事。继续到第三轮，暂缓满额条件。预览中原父项显示复用，只有改期故事要新增。
2. 确认演示后点同版本复查，满额条件仍待处理。只追加这一条，再模拟同事把时限改为 2 小时。对照区明确保留上次本地 12 小时和上次代码 6 小时。手工合并不预选，空白或与原文相同不可提交。
3. 从零开始时预览显示新史诗、特性与故事。后续同父项的故事只增加该故事。切换场景会重置合成样例，关闭后重开同一场景保留当前草稿。切换场景不操作原工作台快照。

| 场景 | 演示与预期行为 |
| --- | --- |
| SC-151-01 | 已有需求、首次比对。缺记录显示无记录。双方修改的字段可保留、采用、手工合并或暂缓。展开查看证据。 |
| SC-151-02 | 从零开始。拟用编号与既有编号区分。预览树展示必要的新增父项及各项内容。 |
| SC-151-03 | 第二、三轮补扫。保留选择，新增故事、缺验收条件、本地独有分开，未见实现的本地条目没有删除操作。 |
| SC-151-04 | 没有变化、已处理、再次发生变化。可展开查看复用和已有决定。没有可应用的差异时禁用预览。 |
| SC-151-05 | 提交前被修改。预览后模拟原件变化，整包阻断，重新比对且旧选择失效，保留手工草稿。 |
| SC-151-06 | 归属不明确、仅可查看。多义匹配只展示核查方向，权限不足禁用写入。 |
| SC-151-07 | 取证中断、预算耗尽、补漏到达上限。已取证的部分可审阅，未核范围保留。达到上限后可演示经重新核实的下一批，批内提前结束不自动再扫。 |
| SC-151-08 | 正在扫描、没有源码。无结果时不提供应用操作，区分等待和缺少输入。 |
| SC-151-09 | 宽屏双栏、窄屏上下布局，浅深色。差异列表、详情、代码片段、手工编辑和长预览分别按需滚动。 |
| SC-151-10 | 仅有史诗。选择两个新故事并预览，复用该史诗，只补建一个共同特性。后续增补沿用已建的特性。 |
| SC-151-11 | 史诗和特性差异。服务对象、预约范围分别对照。手工稿彼此独立，预览只包含已选的字段和需要展示的父项，不替换下级故事。 |
| SC-151-12 | 仅本地修改。原先和代码都为 6 小时，本地改为 12 小时，保留人工稿。模拟代码改为 2 小时后再次展示三方值，等待决定。 |
| SC-151-13 | 本地已删除。已确认删除的改期故事仅供核实，复查与确认其他差异均不重建。原编号不分配给其他故事。 |
| SC-151-14 | 本地需求读取失败。给出检查路径和权限的提示，停止增补、禁用预览，不生成空树新增计划。 |

### UI-CR151-v1.1 验收条件逐条对照

此增量细化 SC-151-03／AC，沿用差异列表、字段详情、三方值、逐项选择、手工合并区及真实预览，不新增页面、导航或自动写入行为。字段路径使用 `acceptanceCriteria:<AC-ID>` 绑定候选条件；本地独有条件显示 `acceptanceCriteria:local:<AC-ID>`，仅供阅读，不提供覆盖或删除选择。条件编号和内容分别可见，避免将一组验收条件误当可整体替换字段。

| 场景 | 展示与操作 | 预期预览 |
| --- | --- | --- |
| SC-151-20 | 同一 Story 的一条 AC 本地与代码冲突，另一条仅代码新增，第三条仅本地存在；每条独立显示 ID、差异状态与本地／代码值。 | 手工合并冲突 AC，并单独采用新增 AC，只写入这两条；原 Story 其他字段、本地独有 AC、人工说明及历史均保留。 |
| SC-151-21 | 单条 AC 的手工合并草稿在重新比对后遇到新差异哈希。 | 旧选择失效但手工稿可找回；再次明确确认后只处理对应 AC。 |
| SC-151-22 | 同版本再次审核已写入的逐条 AC，或源码只改变其中一条。 | 已处理 AC 不重复提示；只有变化 AC 重新进入待决定，不替换整个 AC 列表。 |

采用既有 `UI-CR151-v1` 页面和 `UI-SCROLL-001` 规则，不改变布局与滚动容器。局部差异详情在 AC 数量增加时继续使用原详情区按需滚动；编辑单条 AC 时保留 textarea 的草稿、焦点与选区。正式软件验证须覆盖一条冲突、一条新增及一条本地独有 AC 同时存在的组合，再核对真实宿主预览中的局部更新正文。

### UI-CR151-v2 模板创建与续扫

| 场景 | 演示与预期行为 |
| --- | --- |
| SC-151-15 | 新建默认选 `reverse@5`。旧 `reverse@4` 显示为已保存的历史流程，不可从此入口把旧实例升级或重排。 |
| SC-151-16 | 开始前展示项目、分支、源码清单 hash 与权限；用户可选择产品源码范围。需求文档、测试、历史候选和凭证不进入输入。无源码或无权限时阻断开始。 |
| SC-151-17 | 展示最多三轮（含首次）的独立范围进度。每轮可提前结束；失败范围不丢分母，已完成且证据完整的范围可先交审核。 |
| SC-151-18 | 关闭运行后续扫，先复核项目、分支、权限、源码与依赖。只复用当前版本核实通过的事实；变化入口与受影响依赖重新取证。 |
| SC-151-19 | 预算耗尽、无进展或三轮用尽时显示停止原因和待核范围；不自动开启额外批次，不把未核范围标作完成。 |

此版新增「新建模板」弹层、源码目录列表、范围进度列表、运行记录和停止状态说明。实际滚动区为源码范围、取证范围和运行记录；均按 `UI-SCROLL-001` 进行动态核验。完整候选入口返回 UI-CR151-v1 的审核弹窗。上面文件数、路径、哈希和行为均为固定设计夹具，不代表实际项目执行结果。

### 版本与验证边界

- UI-CR151-v1/v2 共用 `orchestration-cr143/index.html`，当前 SHA-256 `779612F55873370D905F466A388720A1F8F75913BB1F7F5148D0A27F5D09994E`。差异审核脚本 `reverse-reconcile.js` SHA `BB4375EC547C0A9370D098F137422E68A3CFEDFEF949A2C35914B761D37DB450`，样式沿用 v1 的 `reverse-reconcile.css` SHA `61BCBEC212E82314224AD44543AC80A74BC348B9C9649BF9D00EBE3005E9A626`。v2 新增 `reverse-v5.js` SHA `2FD28EA8630DEE6EA7B55A742A8AAE77FDAEDE521DE5DF1180BE06BEA7C4F107`、`reverse-v5.css` SHA `CCB834727BA2B080F5325395DC51ACDA988D735C61EC5A5BC4BE9680F23E1C44`。原 `app.js`、`styles.css` 和共享主题沿用 §10.5。
- UI-SCROLL-001 采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` 和 [CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)，复用 `workbench-v4/scrollbar.js`。只由滚动唤醒目标区域，连续滚动续时，停止 700 毫秒后隐藏。静止、悬停和聚焦保持隐藏，原生输入的草稿、光标、选区、宽度不变。
- [设计核验和原图](../../Test/REPORT-CR151-多轮逆向设计核验.md) 记录 1280×720 与 390×844、100% 缩放浅深色合成样例。v2 于 2026-12-13 用现有 Node 24.8.0、Playwright 1.64.1、Chrome 158.0.8127.108 执行 `verify-reverse-v5-design.mjs`，73 项断言通过，10 张图，页面错误与外部请求均为 0；包含创建入口、部分结果接续、三轮上限、源码变化复核、读取失败阻断、审核入口及三处滚动区域的停止显隐。验证脚本 SHA `048DF64E88F47B52F5112D0353050E31A4DA865DE6542379C30D12CD1A83A21C`，原图在 `evidence-reverse-v5-20261213/`。新流程设计范围已补齐；这些结果仅核验离线合成原型，不证明正式软件、真实源码或逆向质量。软件须以同主题、视口、样例和操作成对核验，运行记录接入、真实跨进程重开、异常写入对账、超长预览及多种历史版本仍待软件对照。
- **UI-CR151-v3 当前设计资源**：`reverse-v6.js` SHA-256 `2DD38A14DF3FEB90E7ACC2911D61847150BDDD37BAD42E3459F568DACA93655C`；`reverse-v6.css` SHA-256 `4E187D75F93CABE67C9DB0D52F6C4C8AE1495EDF7087D994983E5B61D67BB64F`；`index.html` SHA-256 `902EE9FF19130C51F19EB338C172A43041AFA469E1A6E83899ABA8B45539AF26`。上述 hash 登记于 2026-12-16；资源可从唯一原型入口打开。v3 视觉静态核对、动态滚动与软件对照状态待实际验证，不能沿用旧73项结果声明通过。

## 既有编排设计与历史记录

- 日期：2026-12-07～08；状态：用户在设计交付后追加「授权编码」，当前UI-CR143-v1.3包含v1.1来源／阻断、v1.2存量运行策略，并补齐已授权节点恢复操作；其余布局继承v1。正式源已集入、最后原生及本次视觉验证通过，待用户验收。编码授权与对照义务见[工作包](../../LLD/WP-CR143-正式实现与集成.md)。
- 关联：[CR-143](../../PRD/CR-143-通用任务编排与流程模板精简.md)、[方案](../../LLD/LLD-CR143-通用编排与需求入口方案.md)；FEAT-031／STORY-170、133，需求入口关联 FEAT-018／STORY-038。
- 唯一入口：[仿真原型UI.html](../仿真原型UI.html?design=orchestration)。当前 `orchestration`、`task-navigation`、`orchestration-cr136`、`reverse-template-cr136`、`task-workflow-cr133` 场景统一进入 CR-143；旧资源只保留作历史证据。
- 原型资源：`orchestration-cr143/index.html`、`styles.css`、`app.js`、`workbench-entry.js`。复用现行 `workbench-v4/tokens.css`、`scrollbar.js` 与品牌图；其他页面的有效设计不被覆盖。
- 授权依据：本轮用户14项反馈，允许需求／可操作设计调整。设计稿先行，不接真实运行；样例全部合成，浏览器草稿使用独立键，不读取生产或私密数据。

## 1. 版式与交互

项目顶部保留项目名、需求／任务导航及主题。任务页左栏宽230px，每任务一行，仅名称、状态点与必要的定时图标；新建按钮仅一处。右侧任务名称是首要信息，编码仅复制图标；第二行放简短说明／触发信息，下面「流程／运行记录」切换；主操作只有运行或定时启停。

编辑图纵向可滚动、支持缩放。开始／结束有文字和符号，执行与评审有名称、CLI及模型。点击节点打开右侧440px抽屉；抽屉包含真实可编辑的提示词正文、CLI、模型、思考等级和资料。选模板复制实例，编辑不会反向污染模板。评审之后是独立判断，通过线继续，不通过线明确返回配置目标；默认无人工节点。

运行图继续使用相同结构，用色彩、文字和图标显示状态；移除时间线、进度重复区、候选与质量。点击节点打开浮层，内容来自本次运行快照；有会话时可进入整页只读会话并返回图上位置。结果使用输入资料／参考信息／输出结果等名称，不暴露内部契约字段。

窄屏时任务列表位于上方限高区域，主画布保留原生双向滚动，节点不被挤压；抽屉占满可用宽度，浮层宽度适应视口。定时编辑使用表单和复选项，cron只读可核对。

## 2. 场景覆盖

| 场景 | 页面／操作 | 适用状态 | 验收 |
| --- | --- | --- | --- |
| SC-143-01 | 统一任务列表与顶部 | 单行、搜索、空态、加载、读取失败 | 170-15／17／24 |
| SC-143-02 | 唯一创建入口 | 正向／逆向／空白、可选需求、名称缺失、规划失败／不可用 | 170-16／20，038-09～11 |
| SC-143-03 | 执行／评审节点配置 | CLI／模型、思考等级、可编辑提示词、输入／参考／输出、资料滚动 | 170-19／23 |
| SC-143-04 | 图编辑 | 插入／删除、依赖、并行汇聚、循环错误、开始／结束标签 | 170-20／25 |
| SC-143-05 | 开始节点定时 | 手动、每天／每周／每月／间隔／组合、时区、未来五次、无效选择 | 133-09～11 |
| SC-143-06 | 自动保存与启动 | 保存中／成功／失败、重试、单操作、能力不可用、未完整配置 | 170-18／26 |
| SC-143-07 | 运行图 | 待执行／运行中／成功／失败／跳过／取消／返工 | 170-21／25 |
| SC-143-08 | 节点配置浮层 | 运行快照、尝试、结果、无会话、未记录过程 | 170-22／23 |
| SC-143-09 | 整页 CLI 会话 | 只读、显式返回、浏览器返回、图与节点定位保持 | 170-22 |
| SC-143-10 | 需求派发 | 史诗／特性／用户故事、当前范围生成、直接打开编辑图 | 038-09～11 |
| SC-143-11 | 共享滚动行为 | 初始／hover／滚动／连续／停止／嵌套／编辑保持 | 170-26、UI-SCROLL-001 |

入口参数 `scene` 提供 `empty/loading/error/unavailable/save-error/generation-error/no-planner/run/rework/failed/success/cancelled/missing-session/requirements/schedule` 合成状态；`fresh=1` 只忽略本原型已有草稿，不清除其他原型数据；`theme=dark` 切换深色。真实 runtime／CLI、真实定时、权限失败与跨源插件不在纯原型验证范围，不能标软件通过。

## 3. 版本继承与总览

本稿替代任务入口、创建、编辑、运行观测的 UI-CR121／126、UI-CR136-v2.1／v3 与逆向模板壳；旧模板业务提示词及结果要求仍可作为模板内容继承，但不再固化节点、不在编排顶部出现候选与质量、不默认包含人工节点。历史验收记录保留。

当前资料入口与任务跳转已经接入固定原型；设计资源总览登记本稿为「正式实现／验证中」。受检实现位于 `src/modules/orchestration/`、项目需求入口及编排调度服务，v1.1仅补关联来源状态，其它视觉仍继承v1。其他已授权存量功能保持各自有效设计，不能用本稿代替未核查的页面。

UI-SCROLL-001采用 UI-CR049-v1／700ms，规范hash见方案。图、列表、抽屉、浮层、弹窗、textarea、会话全部保持固定滚动条宽度，实际滚动才显示。截图和验证不得使用 `--hide-scrollbars` 或测试隐藏样式。

## 4. 实际检查与证据

设计执行结果、资源SHA-256及历史截图见 [设计REPORT](../../Test/REPORT-CR143-通用编排设计验证.md)。正式编码授权已登记；软件组件成对检查、根回归与原生未验证范围分别见[正式集成REPORT](../../Test/REPORT-CR143-正式实现与集成验证.md)，用户验收尚未发生。

2026-12-07设计阶段实际检查：104项通过、0页面异常、54张截图；19个主文档链接存在、AC无重复。已检查浅深、1440／1280／390、节点浮层、整页会话返回和动态滚动截图。当时尚未正式编码的事实保留；后续软件实现与验证按上述正式集成报告登记，不以设计检查代替软件通过。


## 5. UI-CR143-v1.1 来源与执行阻断增量（2026-12-07）

- 适用范围仅开始节点的关联需求详情与已知执行阻断；其他SC01～09/10布局、会话及已有动态行为继承UI-CR143-v1，原基线与历史证据保留，不反向更改原稿标准。
- 可操作场景：唯一入口 `?design=orchestration&scene=requirement-ready&fresh=1`／`scene=requirement-blocked`。开始节点“关联需求范围”默认展开：层级、选择的名称/ID、规划成员；逐项显示执行阻断，排除项单列。没有来源的静态模板保持原表单。所有样例仍合成、不访问真实数据。
- 已知阻断时主操作禁用，图顶行提示“关联需求暂未满足执行条件，草稿可继续修改。”并可“查看开始节点”。没有已知阻断仍在启动由服务端重新核查，不能宣称可视信息替代启动验权。
- 准入：SC-143-05新增来源及阻断状态、SC-143-06执行缺口、SC-143-10规划/执行分层；关联170-17/18/26、038-09～11。实现文件为FEAT031 OrchestrationPanel/NodeConfigDrawer/CronEditor及本域CSS，FEAT018仍只负责真实范围数据。
- 版本/资源hash：[v1.1基线](../../Test/cr143-design-v1_1-baseline.json)；实际8种桌面/390、浅/深、ready/blocked检查通过、0页面异常。已实际查看1440浅色和390深色阻断稿，来源/原因/方式/完成入口可见。软件对应状态、动态滚动与成对证据仍待责任包执行。
- UI-SCROLL-001沿用UI-CR049-v1/700ms，源规范hash不变，来源长清单与抽屉分别实际滚动时唤醒，不能禁用滚动或丢失输入。8项展示检查不代替动态软件证据。

## 6. UI-CR143-v1.2 已授权存量运行策略补齐（2026-12-08）

- 正式图审发现当前稿遗漏存量「项目并发槽」及「排队上限」。先核对[STORY-133 AC-04](../../Plan/Story/STORY-133-开始节点cron与运行策略.md)、[STORY-134 AC-04](../../Plan/Story/STORY-134-画布编排与串并行分支汇聚.md)、[UI-CR121 属性准入增量](UI-CR121-任务编排入口与画布.md)以及CR143保留的并发语义，再补可操作稿。该回填沿用已授权历史设计，不新增范围、不用软件现状代替需求。
- 仅SC-143-05「运行策略」补项目并发槽（1～8、默认2）及既有说明；运行重叠改「跳过本次／排队」，选排队后显示上限（1～100、默认1），切回跳过隐藏且保留草稿值。时长、调度、权限、执行器均沿现行语义。来源及阻断完整继承v1.1，其余场景保留v1。
- 主资源版本与hash见[v1.2基线](../../Test/cr143-design-v1_2-baseline.json)，旧v1.1基线与旧截图保留。6组1440／1280／390浅深实际展示和条件切换检查通过、12图、0页面异常，根已实看390深色排队稿。[实际设计检查](../../Test/cr143-design-v1_2/results.json)
- UI-SCROLL-001沿用700ms和规范hash；展开策略后的抽屉仍原生独立滚动，不改计时或正文宽度。上述检查只证明补稿可操作，软件新候选同条件策略、窄屏头部及动态滚动仍需复验。

## 7. UI-CR143-v1.3 存量节点恢复操作覆盖（2026-12-08）

- [STORY-136 AC-04](../../Plan/Story/STORY-136-流程运行观测与失败处理.md)已经授权重跑当前节点、从该节点继续及整体重跑；CR143保留错误处理语义。旧UI-CR121节点明细已有这两入口，但新版运行观测位置已替代旧明细，因此在当前浮层补齐可操作状态，旧位置截图不代签新浮层。
- 当前失败、阻断及取消尝试的浮层正文末放「重跑当前节点」「从该节点继续」。当前运行仍活动时按钮禁用；历史尝试、只读历史不提供这两操作，保留配置和会话读取。演示点击只提示新增尝试／运行及保留原记录，不执行任务或伪造真实结果。整体重跑仍在既有失败横幅。
- 唯一入口的 `scene=retry-failed/retry-blocked/retry-cancelled/retry-disabled/retry-history/retry-readonly` 覆盖上述状态。采用[v1.3基线](../../Test/cr143-design-v1_3-baseline.json)，完整继承v1.2／v1.1，其余布局父为v1。1440／390浅深六类状态共24项设计展示检查通过、24图、0页面异常，根已实看390浅色取消稿。[实际结果](../../Test/cr143-design-v1_3/results.json)
- UI-SCROLL-001按原规范不变，按钮随浮层正文原生滚动；原始业务授权及当前状态条件独立于设计演示。该补稿不更改后台重跑语义，新软件候选按对应真实终态和同条件浮层验证；用户验收仍待完成。


## 9. 六步逆向模板（2026-12-08，reverse-six-step-v2）

- 确认及执行范围：[STORY-170 AC-27～32](../../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#2026-12-08-六步逆向模板增量)。用户本次明确要求「把逆向生成测试资料节点删除，测试不需要逆向」，仅需求／设计变更；继承 UI-CR143-v1.3 的壳、配置抽屉、字体、颜色与滚动规则，只替代新建逆向模板，沿用 CR-143，不创建新会话。
- v2 可操作资源已由主代理调整，Node VM结构检查10项通过；浏览器实际刷新及视觉检查待回填。2026-12-08时点尚未签视觉准入、正式模板未切换；2026-12-09已按用户授权切换，视觉与动态滚动后置见下条。设计入口：[六步编辑图](../仿真原型UI.html?design=orchestration&scene=reverse&fresh=1)、[双阶段三轮不通过](../仿真原型UI.html?design=orchestration&scene=reverse-both-round-3&fresh=1)。均为合成演示，不调用真实CLI、不写业务需求。
- 当前设计为四类资料并行汇聚：画像索引→取证登记→需求评审／判断→PRD／LLD／DB／UI→资料评审／判断→汇总／结束。删除 Test 生成节点、提示词、相关连线及回补目标，汇聚和评审同步仅覆盖四类；主代理 Node VM实测15节点／22连线，10项结构检查通过，普通DAG无环、forward／blank保留。两阶段默认全员通过、多个CLI可相同；各最多三轮含首轮，第三轮否决保留问题并继续。资料回补按责任节点，未知目标回统一补充入口；旧草稿不迁移，模板自身测试继续保留。
- v2 资源hash（主代理实测）：`orchestration-cr143/app.js` SHA-256 `3895e8f96e5394ebeea1984e4918b3122bd3beb284a0d54b54e3d710b1947390`；`styles.css` 未改，仍为 `3385d41812813f5f3edc198a2b4463ce8bd1b1f88f0c6bea61422cea09436651`。历史v1（2026-12-08）：`orchestration-cr143/app.js` SHA-256 `94473b997f5b61fde1246da247bef00f8078048f991cf99d302adf9dff6a3f4c`；`styles.css` `3385d41812813f5f3edc198a2b4463ce8bd1b1f88f0c6bea61422cea09436651`；这些hash不作为v2采用凭据。
- 新增场景 SC-143-R01：六步纵向长图与四路并行，含浅深／1440／390；R02：各节点真实提示词及多个同CLI席位编辑／保存；R03：需求三轮未通过继续；R04：四类资料三轮未通过与定向回补，不含Test目标；R05：双阶段遗留问题汇总。UI-SCROLL-001沿用 UI-CR049-v1/hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、700ms，适用画布、抽屉、textarea与结果，不变滚动宽度或编辑状态。
- 历史v1实际检查（2026-12-08）：子智能体执行JS语法、VM拓扑／抽屉生成／三种失败态及旧草稿保护检查，后续修正内部讨论与阶段轮次解耦并同步宿主JSON契约；主代理通过浏览器实际加载固定入口、读取16节点及两阶段连线，取得修订前1440×900截图。工具先出现guest未挂接和截图surface超时，显示面板后采集恢复；当前主模型声明不支持image input，截图内容被省略；只读视觉子智能体15分钟无进展后停止，没有视觉结论。用户仅展开面板，未确认设计或授权跳过图审。DOM／VM检查不代替图审；动态滚动、浅深窄屏和正式软件对照尚未执行／未通过，不能签整个模板已实现或视觉一致。v2拓扑及残留Test职责的Node VM检查由主代理反馈通过；浏览器实际展示、视觉判读与动态滚动仍待回填，不以v1证据代验。[实际结果、失败及恢复检查点](../../Test/REPORT-CR143-六步逆向模板调整.md)。

- 2026-12-09 正式实现：新建逆向实例已切换 v2；15节点、四路资料并行，数据连线19条，界面按 `reworkTargets` 投影四条定向资料退回线（共享阶段预算）。两阶段各最多三次评审含首轮、耗尽携问题继续；`NodeInspector` 可选择定向资料并清理失效目标，`FlowCanvas` 显示阶段标签与耗尽提示。登记未接通时草稿可保存，运行／启用定时在启动前明确阻断。前端构建、模板结构及编辑检查12／12、隔离回补与登记阻断21／21通过；完整Rust编译、真实CLI、视觉与动态滚动未验证。视觉对照按用户本次例外后置，不能据此签视觉一致。

## 10. UI-CR143-R4-v1：18节点整合逆向设计（2026-12-11）

- 工作层级：可操作设计及设计验证；正式软件由责任代理另行实现。本轮用户已批准完整计划和正式实现／隔离验证，明确不新建会话、允许子代理；当前设计子包不调用真实模型、IPC或生产库，不修改`src/`、`src-tauri/`。采用[现行R4方案§9](../../LLD/LLD-CR136-默认逆向模板与项目适配.md#9-新旧模板整合提案-r4-draft2026-12-11设计稿未实现未实跑)，关联FEAT-005／STORY-019、142及依赖FEAT-031／STORY-170；需求AC与软件验收由主代理关联现行工作包，不把设计合成状态当软件结果。
- 最终契约：宏观六阶段不变，18节点；`start.templateVersion=3`。`scan → evidence-interaction/service/integration（并行）→ extract → requirements-review → requirements-gate → documents-fork → PRD/LLD/DB/UI → documents-merge → documents-review → documents-gate → summary/end`。冻结先由宿主完成；三槽内按业务域分页，不是三个Epic。`extract`仅模型统一归并；`requirements-check`与`register-readback`是宿主强校验／登记回读子阶段，不伪造两个独立模型节点。三取证槽使用`reverseFacet`、`reverseContract`、`ArtifactSource`标识；不用历史`reverseRequiredFacet`。
- 需求门禁`reworkTargets=[scan,evidence-interaction,evidence-service,evidence-integration,extract]`；资料门禁仅四资料责任节点。两阶段各全员通过、最多三轮含首轮、`maxReturns=2`。第三轮语义否决携问题继续，结果仍failed而非pass；材料不可读、未验分页、hash／revision失效和技术错误为incomplete技术阻断，不混入业务轮次。默认无human、不生成Test资料；模板自身测试保留。
- 交接仅路径＋hash引用封套：artifactId／relativePath／sha256／byteLength／schemaVersion／snapshotId／producerAttempt／revision；消费方按页读正文。`artifact-readonly`是仅list/read本run白名单原件的受限工具，不是普通文件只读权限；不提供shell、写入、联网、任意MCP。旧no-tools／旧模板不自动迁移，用户旧草稿、提示词和运行快照保留。恢复绑定同snapshot及revision，依赖hash一致才复用，已做／待做／未知副作用分别登记。
- 视觉继承：壳、230px左栏、440px配置抽屉、节点浮层、整页会话及四资料场景继承v1.3／v2；只补三槽节点与节点内分页／宿主／受限读取状态，不恢复历史常驻右栏，不改唯一公开入口。`scene`只定位合成状态，无真实业务副作用。

| 场景 | 固定入口参数 `design=orchestration&fresh=1` 后追加 | 当前检查 |
| --- | --- | --- |
| SC-143-R4-01 | `scene=reverse`／`reverse-extract-config`／`reverse-review-config` | 18节点及宿主子阶段结构通过；1280浅色图与1440浅色归并抽屉已实际图审 |
| SC-143-R4-02 | `scene=reverse-shards-progress`／`reverse-shards-partial`／`reverse-shards-failed` | 三状态VM通过；390浅色partial浮层实际图审 |
| SC-143-R4-03 | `scene=reverse-material-unreadable&theme=dark` | incomplete状态VM通过；390深色浮层及读工具限制／0业务轮提示实际图审 |
| SC-143-R4-04 | `scene=reverse-stale-revision&theme=dark`／`reverse-old-version` | 失效VM通过、1440深色失效图实际图审；旧草稿不迁移VM通过，旧版本全量视觉未验 |
| SC-143-R4-05 | `scene=reverse-resume` | 同基线恢复VM通过；实际恢复软件与本场景完整图审未验 |
| SC-143-R4-06 | `scene=reverse-both-round-3` | 两阶段continued且均未通过VM通过；1440浅色两阶段问题与汇总浮层实际图审 |

### 10.1 版本、证据与准入边界

- app.js SHA-256：`4a8132617967925c6d53d5f5a269a7200a270f82506b1ecd6ccc06e5abc5b42c`；styles.css：`d009e1c1e9321024e3458516110d8d894df211781b8a2a6d06092945d7798677`。资源版本`UI-CR143-v1.3+reverse-six-step-v3-r4`，旧v2指纹保留历史。
- 2026-12-11实际执行：`node --check docs/UI/orchestration-cr143/app.js`通过；Node VM验证18节点、三并行槽依赖、start v3、两门禁三轮／2退回、四资料无Test无human、7种合成运行状态、旧草稿无写入迁移均通过。它们只是结构／状态证据，不替代视觉。
- Windows／ZCode内置浏览器，浏览器100%缩放；1280×720浅色、1440×900浅深、390×844浅深已按上述有限范围实际查看。实际截图集中于[本次设计证据目录](../orchestration-cr143/evidence-r4-20261211/)：`wide-light-top.png`、`wide-light-extract.png`、`narrow-light-partial.png`、`narrow-dark-unreadable.png`、`wide-dark-stale.png`、`wide-light-third-round.png`；宽浅top为同布局早期图，宿主抽屉及第三轮图为最终资源检查，受影响状态修订已复看。未拿设计截图冒充软件证据。
- UI-SCROLL-001采用UI-CR049-v1／700ms，规范SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`。适用画布、抽屉、分页浮层、原生textarea与既有会话／弹窗。390深色材料浮层实际滚动后滑块可见、等待850ms后隐藏，正文／布局保持，截图`narrow-dark-scroll-active.png`／`narrow-dark-scroll-stopped.png`。未使用hide-scrollbars或测试隐藏样式。连续滚动、hover不唤醒、全部嵌套隔离、textarea光标／选区、本轮各容器及软件侧同条件动态证据仍未完整执行，不能记UI-SCROLL-001整项通过。
- 最终冻结补验：app.js最后一行选择规则由`tasks.find(isSixStep)`改为`tasks.find(isR4)`，只保护旧v2草稿、不改变拓扑或布局；采用指纹为上列`4a813261…`。已从固定入口实际重新导航并图审1440×900浅色，证据`final-entry-light.png`，三槽／extract／受限评审／18节点显示正常；其他状态继承同布局证据，不外推软件通过。最终VM首次因新增定位时测试桩缺`getBoundingClientRect`失败，补桩后18节点／7状态及旧草稿edit、reverse、old-version三个入口无写入保护复跑通过。
- 工具限制真实保留：高层locator click多次超时，重新快照后用官方dom_cua点击成功；390首次截图30秒超时，重新导航后截图恢复。该失败不作为产品通过或视觉豁免。
- **可供正式模板责任包采用本版18节点／文案／状态设计，已核场景的设计局部准入成立；不签全量视觉或滚动验收。** 软件模板结构实现可按已授权范围派发；若改变新增UI呈现或恢复交互，先核对本表缺项并补设计验证。正式软件成对对照、运行恢复、真实CLI、权限正负例、完整动态滚动及用户验收全部由后续责任包保留开放，不能据本设计声称已通过。

### 10.2 v3 提示词合同明确化（2026-12-12，prompt-contract-v1）

- 执行身份：`AI_Delelovelop / FEAT-031 / STORY-170`，沿用CR-143／R4既有AC；用户原话「你需要优化这个编排流程，提高相似度，尽量找到所有的 史诗/特性/用户故事。我授权各种尝试，也可以看github的方案」及「批准，但是不要开会话，允许开子代理」为优化与执行授权；主代理在该范围派发本提示词明确化小包，不把派发描述当用户原话。单writer按先设计后正式prompt执行。仅修改原型v3节点提示词、前端模板、后端`six_step_template`及相关prompt合同测试，不改runtime、coverage validators、拓扑、input paths、权限、DB、时间或输出预算；旧v2／legacy与运行原件保留。现有实现与分页合并足够，无新依赖或架构调研。
- 义务 P1：surface/evidence/capability/E/F/S/AC/domain ID仅1～120 ASCII字母数字`_/-`，给出生产节点前缀样例，引用逐字复用、未知不猜修；真实refs与unknowns明确区分。P2：profile只首页声明其余省略，或所有页完全一致；业务域归`surfaces.domainId`，必需数组／kind／schemaVersion及一致pagination不省。已只读核对`merge_fact_pages`按声明页比较profile，未改验证器。
- 义务 P3：从完整frozen source index逐字复制每路径一次，空白／测试支撑／无业务路径不得丢；无surface合法，非checked须显式reason，不伪造checked。P4：建议每页≤50 checkedPaths／≤12 surfaces、每次Write正文目标≤16KiB以适应既有8192输出预算；先校验完整页再继续，超限加页、不截尾或缩分母，最终核key／refs／filePaths／page总数。这是提示建议，不降验收或改预算。
- 义务 P5：若宿主提供JSON完整只读派生视图，按其path/hash分页读全；输入仍是路径、原件hash及派生视图hash，原件绑定不变，视图不是摘要；不新增UI控件，不授权扩大MCP或文件范围。派生视图实现／接线由独立责任包验证，本包不宣称已经可用。
- 先行设计版本：`app.js` SHA-256 `bc9ae68bde895c29ef717cc9398a3a2e1be33c284a1886de5af9989579fbed15`；`styles.css`仍为`d009e1c1e9321024e3458516110d8d894df211781b8a2a6d06092945d7798677`。仅提示文案及其输出说明改变，18节点结构、230px左栏／440px抽屉、布局、字体、width／overflow均继承10.1；不通过样式或重绘隐藏长文本。入口不变，旧草稿无迁移。
- 实际设计检查：Windows／ZCode内置浏览器1440×900、100%／浅色，从唯一入口打开v3；实看scan提示首尾、完整路径与ASCII／派生视图段、extract共用分页／小页合同，长文可滚动到尾、未截断、原布局无结构变化。[本轮截图](../orchestration-cr143/evidence-prompt-20261212/)：`scan-start.png`、`scan-end.png`、`scan-contract.png`、`extract-contract.png`。`node --check docs/UI/orchestration-cr143/app.js`通过。设计已实际查看并登记，可供同文案正式prompt小包采用；不签整个软件视觉一致。
- UI-SCROLL-001继承UI-CR049-v1／700ms／hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`，适用画布、抽屉与原生textarea；本包不改滚动实现、宽度、overflow、草稿或选区。长提示可达已有实图，但连续滚动／停止700ms／全部嵌套与输入保持、深色／窄屏及软件同条件对照仍未执行，不记动态滚动验收通过。
- 工具失败真实保留：初次原8765预览连接拒绝后启动只读本地服务恢复；高层关闭／归并点击超时后读取当前状态，以坐标关闭和已登记`reverse-extract-config`入口恢复；一次截图30秒超时后重新定位并成功采集。DOM只用于定位，不代替上述实际图审。
- 正式源实际验证（2026-12-12）：`node --check docs/UI/orchestration-cr143/app.js`、`node --check scripts/verify-cr143-flow-edit.mjs`、`node scripts/verify-cr143-flow-edit.mjs` **20/20通过**（含新增两项提示合同、前后端全spec／角色／24边一致、18节点与旧v2保护）；`npx tsc --noEmit`通过；`npm run build`通过（Vite 1427模块，49.95s）。Vite保留混合静态／动态导入及大chunk警告，不在本包改分包。指定文件`git diff --check`通过，仅LF/CRLF提示。第一次同步辅助命令因Windows绝对路径ESM import无file URL失败、未写文件，改file URL后仅五个后端prompt值同步成功；实际测试为最终源结果。
- 正式源SHA-256：`templates.ts`=`68ff6c072f166df3aef191ee21243b9e1a0bc9885d202dea6916a0ece9bc590f`；`six_step_template`所在`reverse_default.rs`=`1648d1caaf35dc8ef7ccf213c2fda0d13a826f89abfeb170b3d9c5dcea9fa057`；合同测试=`de97e41fec5fc08aedc52707512be0b08dda1cd3510269c426324248687ad273`。本次构建`src-tauri/dist/index.html`=`0f517b2b0777d9f9a28e8752dfceab5969aa21586efa7539c1cb49ade21b59f9`，不是Tauri/发布候选指纹。
- Rust／Tauri候选、三fixture、最后slot3、新相似度及软件视觉对照未执行，由主代理另行验证；本包没有cargo、发送模型、运行full或修改封存原件，不以此次提示小改宣称新相似度或用户验收。

### 10.3 scan-batch-v1：有界扫描检查点（仅设计，2026-12-12）

- 授权：用户在slot3失败分析后「授权你调整」。本轮仅需求／设计及设计验证，**未授权本增量正式编码、构建或第4次全仓**，不新建会话。仍关联FEAT-005／STORY-142 AC-24～26与FEAT-031／STORY-170 AC-38～40；旧3槽耗尽及真实失败保留。[方案§10.6](../../LLD/LLD-CR136-默认逆向模板与项目适配.md#106-scan-batch-v1工具契约与可恢复有界扫描2026-12-12仅需求设计)为拟议技术合同，不是软件现状。
- 唯一公开入口仍[仿真原型UI.html](../仿真原型UI.html?design=orchestration&scene=reverse-scan-batches&fresh=1)，内部资源仍orchestration-cr143。新设计只改scan提示、输出说明及抽屉合成检查点区，保留18节点／壳／230px左栏／440px抽屉／既有四资料与评审，不迁移已有草稿或旧运行；`fresh=1`只用新合成实例。旧稿§10.2为此前软件采用基线，本§为**新设计待实现**，不能拿旧软件截图反向覆盖。
- 原型样例为合成60路径／3批；无源码为0路径／0批。DEMO-S1、receipt路径和用量全为不可执行演示，不借末轮真实记录填数；不调用网络、IPC、真实CLI或文件工具。恢复按钮只切换合成状态，不替真实run操作；只有中断态可演示恢复，其他状态禁用。

| 场景编号 | 检查点状态／覆盖 | 演示预期 |
| --- | --- | --- |
| SC-143-BATCH-01 | ready／running | 未启动0/3、进行1/3；不预记已读，不提前发布inventory |
| SC-143-BATCH-02 | interrupted／resumed | 保留已核1/3，停止旧writer并重验后续未完成批；预算不重置 |
| SC-143-BATCH-03 | stale／tools | 源／prompt／工具hash失效拒复用；工具缺失不扩权限、不生成待执行脚本 |
| SC-143-BATCH-04 | budget／cancelled | 耗尽1800/1800秒停止，无重置；取消拒晚到回执，原件保留 |
| SC-143-BATCH-05 | complete／empty | 3/3只代表合并合同；空0/0阻断，无E/F/S或相似度 |
| SC-143-BATCH-06 | 长抽屉／原生textarea／画布，浅深宽窄 | 按UI-SCROLL-001实际滚动显示、停止700ms隐藏；输入与嵌套保持另验 |

- 提示明确Read/Glob/Grep/Write/Edit，禁止Bash／Python／Node和生成待执行脚本；默认20路径或128KiB源码UTF8窗口先到结束，单文件400行或16KiB先到切窗、超长行同源切片。8KiB只是单次Write目标，不等同token预算，scan工作批新约束显式覆盖旧50路径／16KiB提示建议，其他producer保留。实际工具目录／权限验证为待实现，原型文案不是硬拦截。
- 工作批检查点与最终inventory页分离：batch/window/attempt只在宿主封套，避免现行分页共享元数据冲突；最终宿主全量归并、重分页后仍≤100文件、原页／规范输出各≤8MiB。单批不冒称全量validator通过，原1800秒／120分钟／共用两次技术修正不重置。检查点持久化／跨进程恢复尚未实现，正式存储设计准入另验。
- 新资源app.js SHA-256 **`570a81c12a93bd2f04b5d1552509f95ccffda9e06d3babd67f1882e235af76ef`**，version=`UI-CR143-v1.3+reverse-six-step-v3-r4+scan-batch-design-v1`；CSS未改，SHA-256仍`d009e1c1e9321024e3458516110d8d894df211781b8a2a6d06092945d7798677`。§10.1／10.2原hash、截图及历史软件结果保留。
- 实际设计验证：`node --check docs/UI/orchestration-cr143/app.js`通过；ZCode浏览器实际加载唯一入口／新抽屉，10种状态逐项select及读取结果、恢复按钮仅interrupted启用已检查；点击恢复后resumed且原1/3、600/1800演示预算保持。初次新状态检查发现空态0/3与0预算不一致，已修为空0/0／ready-tools-empty为0/1800；最终reload确认新版本，最终浅宽1440×900与深窄390×844中断态实图可读、路径折行、footer保留，见[截图目录](../orchestration-cr143/evidence-scan-batch-20261212/)和`validation.json`。其余10状态仅功能／文本检查，不外推逐状态视觉通过。
- UI-SCROLL-001采用UI-CR049-v1/hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、700ms；本包未改CSS、滚动宽度、overflow或输入事件，长检查点区使用原drawer-body而非新滚动容器。**完整动态显隐／连续／嵌套／输入选区未执行**，静态图不能代验；完整浅深交叉矩阵与软件成对证据未取得。本版仅部分设计验证，未放行正式实现，不声称软件视觉一致。
- 工具失败保留：初次8765服务未运行导致连接拒绝，启动仅loopback只读设计预览后恢复；第一次截图30秒超时，显示预览并后续重新采集成功；高层恢复按钮click超时，重新读取实际dom_cua后点击成功。未通过DOM代签视觉，也未改变权限或用外部浏览器绕过。

### 10.4 reverse-v4：域级扫描与已有需求增补（正式编码设计基线，2026-12-12）

- 用户最新明确“平台有的基础上增补遗漏缺失”“授权你编码等，我只要结果”，并批准正式实现及新独立有界试验计划；[LLD10.7](../../LLD/LLD-CR136-默认逆向模板与项目适配.md#107-域级扫描与已有需求增补正式实施2026-12-12)与[存储合同](../../DB/DB-CR032-逆向分片检查点.md#2026-12-12-统一编排域级扫描与增补冻结正式编码准入合同)记录真实新授权。原仅设计§10.3／旧3槽失败保留为历史，不用旧结论否定本次明确授权；不新建代理会话，不接生产数据。
- 可视资源仍唯一公开入口[仿真原型UI.html](../仿真原型UI.html?design=orchestration&scene=reverse-augment&fresh=1)，内部app.js最终SHA-256 **`812d8f8f2fdbaadec8dd98efc9881ebd5208cb914e7639be4f8011f982fcbc03`**；CSS未改，仍`d009e1c1e9321024e3458516110d8d894df211781b8a2a6d06092945d7798677`。新templateRef=reverse／templateVersion=4、reverseMode／reverseAugmentationVersion=1，保18节点／原壳／230px左栏／440px抽屉／四资料／两阶段三轮，旧2/3及legacy实例不自动迁移。
- 设计writer已停止写资源；主代理接手说明／索引／验证记录收尾，重新核最终hash并Read已保存create、invalid、mapping及start实图。版本734229…为早期开始选择局部准入，5677…为受控中间修改，不再签作最终资源；新默认开始区域沿同布局，当前最终文案已由主代理实际加载读取。没有用正式软件截图倒灌设计。

| 场景编号 | 唯一入口design=orchestration&fresh=1后的参数 | 预期／实际设计检查 |
| --- | --- | --- |
| SC-143-V4-01 | scene=reverse-create／reverse-augment | 新建／开始默认“增补已有需求（默认）”，另选“仅源码逆向”；说明业务基线只匹配、原件保留，旧实例不迁移。1280浅色实图已保存，root Read图核布局、选择／说明及footer；最终开始文案root浏览器已实际读取，末尾新说明不以旧图代证全文像素 |
| SC-143-V4-02 | scene=reverse-mode-invalid | 空占位“请选择有效逆向目标”；红色错误“当前逆向目标缺失或不受支持；请选择后再运行。”；不能展示假的默认增补。1280浅色实图已保存、root Read实际判读，允许同文案／区域正式选择器实现 |
| SC-143-V4-03 | scene=reverse-augment-plan，augmentState=mixed/zero/ac/ambiguous/drift | 展示T0／受管引用及reuse/create/needs_review，已有E/F仅缺S只新增S、AC缺失仅待审建议、零新增合法、漂移阻断；不将建议计覆盖。mixed 1280浅色实际图审并root Read，其他状态已有可操作稿但本轮未逐态视觉验收 |
| SC-143-V4-04 | scene=reverse-scan-batches | 128KiB为同一次域级调用中的读取窗口，约2MiB域目标／最多12域、14调用含共用2修正；原件seal／检查点／原deadline及工具边界。布局继承§10.3，新增域级文案与全部动态未完整实测 |
| SC-143-V4-05 | scene=reverse-review-config／reverse-extract-config | 分页增补计划与strong candidate独立，candidateHash由宿主可信绑定；review读冻结T0、计划、登记回执及源码，缺材料incomplete。prompt资源已更新，软件与完整视觉未验 |

- 所有样例均为合成，T0 revision7、2复用／1新增及booking/cancel.ts证据只说明演示，不是新full run结果。source-only不读取基线／不生成增补计划；new mode仅匹配业务已有树，不能将评分A或答案传给生成。待审不等成功、不自动确认或验收。
- 新增固定提示采用域级调用处理多窗口，明确禁不存在的Bash和待执行脚本；完整路径分母及100最终文件／8MiB门保持。增补计划augmentation-plan-NNN.json约10条／8KiB小页，单文件兼容但不混用，宿主核页数／全量keys，模型不得猜规范化candidateHash。实际强制合同与存储实现由LLD／代码及测试证明，设计文案不是已实现的硬门。
- 证据：[evidence-augment-v4-20261212](../orchestration-cr143/evidence-augment-v4-20261212/)中的create-augment-default-1280-light.png、mode-invalid-1280-light.png、augment-map-1280-light.png、start-mode-1280-light.png及两张停止850ms图；验证记录validation.json由主代理登记。`node --check app.js`通过；root独立核SHA及3张本版关键图，原型入口未新增并列入口。UI软件NodeInspector/types已初步实施，正式像素／动态对照未完成。
- **局部设计准入**：开始／新建模式选择、无效模式错误及相关固定prompt，可按本版本在已授权FEAT-031包实施；mapping混合态为布局参考，其他异常／浅深宽窄及新统计展示尚未全部核查，不能据此放行整个UI或宣称一致。新需求文本／计划数据不在编排常驻质量面板展示，已有结果正文区可保真实JSON引用回读。
- UI-SCROLL-001采用UI-CR049-v1/hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、700ms，适用画布／抽屉／提示textarea／结果弹窗；CSS／width／overflow未改。只有停止850ms的局部图，实际滚动调用超时，连续／hover／嵌套／编辑保持及软件成对动态图未验；图中底部横条可见不能单凭静态判通过，也不据此断言一定常显。**整项保持未验证**，不以源码class／DOM／构建替代。
- 浏览器失败保留：设计writer截屏多次30秒超时，后取得上述真实图；root官方工具读取create／最终start DOM成功，但root截图先遇到旧capture仍pending、随后30秒超时，因此最终start全文新说明仅内容读取与旧布局继承，未伪造新的root截图。未用其他浏览器后端或测试隐藏样式绕过。

### 10.5 entry-map-delta-v1：末轮入口地图吞吐提示（2026-12-12，已授权范围细化）

- 本次身份仍为`AI_Delelovelop / FEAT-031 / STORY-170`的scan提示设计小包。用户明确授权本任务内最后扫描吞吐prompt细化；只改`orchestration-cr143/app.js`中的scan提示／输出／策略、此节、索引本范围及新的证据目录。正式两模板由后端writer采用；本writer不改正式软件、共享LLD／Story，不发模型、不启动full或评分，不预报吞吐、C候选或相似度效果。此前design08013已由任务来源声明停止，本writer不覆盖其他用户修改。
- 当前采用版本`UI-CR143-v4+entry-map-delta-v1`，app.js唯一最终SHA-256 **`87c7ba231a9fcc0816d944f6b2947863b8227817837334aafabe276c2983660c`**；root已在自身已授权设计验证范围实际执行`node --check docs/UI/orchestration-cr143/app.js`通过并回传hash，本资源保持停写，不反复微调；§10.4原hash保留为历史。唯一公开入口仍[仿真原型UI.html](../仿真原型UI.html?design=orchestration&scene=reverse&fresh=1)，点击“① 画像与入口账本”查看固定prompt；开始新配置`scanInventoryStrategy='entry-map-delta-v1'`，`scanBatchVersion:1`仍保留兼容标识，未选择新策略的旧实例仍严格要求完整checkedPaths，不自动迁移。
- **本次唯一策略变化**：scan只建立项目画像与入口地图，不在此阶段完整复做capability／Story／AC；静态导航锚点只定位和排序、不是业务证据，按实际注册／符号源码窗口确认入口。128–256KiB正文阅读是首轮规划目标而非硬限，必要时继续；不硬裁surface、不删除低排名path，不以导航排序缩减分母。新域目标约1.25MiB、目录划分更细，但完整sourcePath账本和冻结源码全部保留。
- 输出仍为`kind:"surface_inventory" / schemaVersion:1`、原surfaces／evidenceRefs／unknowns／omissions数组及profile共享元数据合同；提示要求每页保留issueReceipts数组，但旧validator的issueReceipts optional行为不变，不借提示加严兼容验证器。新增`pathUpdates:[{path,status,reason,evidenceRefs}]`，每页即使为空也保留数组；**新策略不写checkedPaths**。仅有实际核查依据才更新；未读完整file不得因一个窗口标checked。宿主先核完整分页、所有引用和页总数，再按完整域path展开未更新项：`status=unresolved`、显式`reason=入口扫描未核查此路径正文`、`evidenceRefs:[]`，绝不默认checked；pathUpdates及缺省字段统一为evidenceRefs，不新增evidence字段。冻结app中“宿主evidence:[]”仅为空证据语义的旧说明，不是可采用API，runtime以本节及root统一字段合同为准，不为纠正文档重改app或重算hash。该宿主设计由runtime/helper责任包实际实现及验证，不能把提示存在当门禁已生效。
- 原门不变：原件raw hash不改；缺第9／11页继续拒；100最终文件／原文与规范输出各8MiB，12域／14调用含共用2次技术修正／并发2，scan1800秒／run120分钟全部保持。128KiB源码窗口、400行或16KiB分窗、Read／Glob／Grep／Write／Edit白名单及禁止脚本边界继承。后继三槽capability、extract自包含强候选、完整引用与覆盖、C候选、augmentation baseline／plan／review／默认增补模式均不降级；`partial+gaps`不是语义pass，不得借入口地图合同通过代签后继完整语义。
- 保护范围：18节点／边／原壳、230px左栏／440px抽屉、start增补选择器、invalid模式错误、newmodel与现有用户改动、augmentation映射及其他producer提示不改；无新增统计面板、组件、CSS、宽度或overflow修改。新prompt仅复用旧textarea，scan专用分页提示将50 checkedPaths文案换为50 pathUpdates，其他节点仍用原共用合同。

| 场景编号 | 参数／操作 | 本轮实际结果与边界 |
| --- | --- | --- |
| SC-143-ENTRY-01 | `scene=reverse&fresh=1`，1280×720浅色100% | 从唯一公开入口实际导航，graph实图已判读：原壳、scan到三取证槽、连线及18节点footer保持。未外推画布下半页逐点视觉 |
| SC-143-ENTRY-02 | 点击scan，提示词首段 | 实际图审首段明确只入口地图、不完整推导capability／Story／AC；旧440px抽屉／footer保持，长提示原textarea可滚 |
| SC-143-ENTRY-03 | 原textarea滚到输出合同 | 实际图审pathUpdates／原必需数组／新策略不写checkedPaths文案；完整prompt及output field已实际加载读取。全部合同全文像素未逐屏验收，DOM读取不代图审 |
| SC-143-ENTRY-04 | startaugment／invalid／newmodel／其他异常 | 本包不修改相应实现与布局，沿§10.4／原有效设计；本轮不重新签这些状态视觉通过 |
| SC-143-ENTRY-05 | 深／窄／动态滚动／嵌套／编辑保持／软件对照 | 未执行，保留后续责任包；不以静态图、DOM或nodecheck替代，也不为等待全量动态阻塞无UI变更的已授权pure后端工作 |

- 真实证据：[evidence-entry-map-20261212](../orchestration-cr143/evidence-entry-map-20261212/)保存本轮validation.json；官方browser已输出并实际判读`graph-1280-light.png`、`scanprompt-start-1280-light.png`、`scanprompt-delta-1280-light.png`对应原始工具图片，复制由root执行，原始路径见validation.json。环境Windows／ZCode官方内置浏览器／1280×720／100%／浅色，仅合成样例，不读取生产数据。局部graph／提示设计准入成立，正式软件对照、真实C／分数及用户验收未执行。
- UI-SCROLL-001仍采用UI-CR049-v1／700ms，规范hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`，scrollbar.js原hash `78c43b2fc7badcfb1ad7fd7dc5436879f9f14a357a7f39ca0b32aa511f233fc3`，styles.css沿`d009e1c1e9321024e3458516110d8d894df211781b8a2a6d06092945d7798677`。适用画布／抽屉／原生textarea，本包不改滚动、正文宽度、overflow、草稿／光标／选区；完整停止700ms／连续／嵌套／悬停及深窄新动态未验，整项不标通过。
- 工具失败如实保留：高层关闭start与点击scan各一次3秒timeout，刷新快照后改官方实图坐标打开scan成功；三个截图均实际成功，无循环盲试。root已按自身授权实际执行nodecheck并核定上述唯一app／CSS hash；本writer只据真实回执登记，未执行Bash／脚本，未发生工具denial，不将root自身验证描述为绕过denial或代执行受阻命令。Git状态／diff无本次新增结果，不伪造通过。三图复制及独立Read核由root收尾；本writer保留已完成的局部实际图审，未外推完整布局／动态或软件验证。

## 11. UI-CR155-v2.1：编排节点沿用普通会话选择（2026-12-17）

- 关联：[CR-155](../../PRD/CR-155-编排复用会话执行能力与选择一致.md)、[STORY-170 AC-51～56](../../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr155)、[CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)。唯一入口仍为[仿真原型UI.html](../仿真原型UI.html?design=orchestration&scene=cr155&fresh=1)，没有新增公开入口。
- 状态：新设计待正式实现；仅补现有 SC-143-03 节点抽屉内的选择与错误状态，不重做布局，不修改正式软件。`cr155.js`、`cr155.css` 经 `orchestration-cr143/index.html` 加载，所有数据为合成演示，不调用真实 CLI、IPC、模型或业务数据。
- 设计保持现有 CLI、模型、思考等级和权限字段的布局，仅让其候选与普通会话同源：Claude、Codex、Grok、Kimi、MiMo；DSH 不在候选中。节点抽屉只保留一行「沿用 AI 会话中的执行器和模型配置」提示。评审继续使用现有「参与评审的 CLI」折叠区，多个席位可重复使用同一 CLI；每席追加同源模型、思考等级和权限候选。用户可见文案不展示内部分组或实现策略。
- 失效实例、模型配置错误和材料权限不足均在对应原生选择字段内联说明，保留用户原选择，不静默切换。权限仍位于现有“执行范围与重试”折叠区，不为展示重排字段；验证时展开并滚动到该字段。错误分别指向具体 CLI、实例、模型或材料权限；不承诺所有 CLI 的工具面相同。加载、空目录和 External 未开放均保持当前抽屉布局与可读状态。

| 场景编号 | 页面／操作 | 设计预期 |
| --- | --- | --- |
| SC-155-01 | 执行节点字段 | CLI 下拉显示 Claude、Codex、Grok、Kimi、MiMo；模型、思考等级和权限在原字段位置变化；DSH 不出现。 |
| SC-155-02 | 评审节点「参与评审的 CLI」 | 沿用现有折叠区；席位可添加、移除和重复选择同一 CLI，各席独立模型、思考等级、权限和角色提示词。 |
| SC-155-03 | 加载／空／External 未开放 | 原抽屉顶部以一行状态说明加载中、暂无可发送组合或 External 未开放；不另建卡片或分组。 |
| SC-155-04 | 实例失效／模型错误／材料权限不足 | 在原选择附近显示具体错误，选择保留；用户可改选其它可发送组合。 |
| SC-155-05 | 1440×900、390×844 × 浅／深 | 原节点抽屉与画布布局保持；主要字段可达、无横向溢出。 |
| SC-155-06 | UI-SCROLL-001 | 抽屉正文实际滚动时显示目标滚动条，停止700ms隐藏；悬停／聚焦不唤醒，宽度与正文、输入草稿保持。 |

### 11.1 版本与设计验证

- 采用版本：`UI-CR155-v2.1`。资源 SHA-256：`orchestration-cr143/index.html`=`1382CD0BD890C068F6A2DEE88DFD9F4D973A1FDCE7159A80BCD9F8FA1E934D80`；`cr155.js`=`7A873D6FD2D7BC7C5FD3C459849AADF40F20BEE03FA677C304B28A9F8741FD6D`；`cr155.css`=`CCF9CF38825FF48C3D385141B4D4071702B2DE2192195BC6E7CD37F8C3664745`。v2.1 仅将三类状态错误定位到原选择控件附近并核实权限位于原折叠区；不改 `app.js`、字段顺序或主界面布局。验证脚本 `verify.mjs` SHA-256=`0E298A63EE2CF491689DEA67CA086128511F9A9BC8B2913361E9EFEFB081280F`。
- 2026-12-17 使用本机 Chrome `159.0.8154.60`、Playwright 1.64.1、100%／deviceScaleFactor=1，在合成原型执行 46 项设计检查，0 页面脚本错误、0 外部请求；证据目录为 [`docs/Test/cr155-design/evidence-v3/`](../../Test/cr155-design/evidence-v3/)，包含浅深 1440／390 选中图、评审重复席、滚动至权限下拉、三类错误及主容器滚动状态截图与 `checks.json`。检查覆盖候选资格、DSH 排除、一行提示、字段、评审席、保留错误选择、加载／空／External 未开放、无横溢；UI-SCROLL-001 测试静止hover、实际滚动、连续计时、停止700ms、textarea 内层隔离与提示词文本／焦点／选区保持。
- UI-SCROLL-001 采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；验证脚本未使用 `--hide-scrollbars`，仅通过现有共享 `scrollbar.js` 验证目标容器状态。正式软件视觉对照、真实安装实例、真实权限隔离、真实 CLI 审批／取消／撤权和用户验收仍未执行；本设计证据不代签软件通过。

### 11.2 UI-CR155-v2.2：节点工具逐次审批

- 来源：CR-155 用户「授权编码，彻底修复此类问题」；FEAT-031／STORY-170 AC-52／54／56。审批必须绑定真实任务、运行、节点、尝试及本次工具参数，不能借用其它聊天会话或将 default 静默解释为自动批准。
- 唯一入口：[节点会话待审批](../仿真原型UI.html?design=orchestration&scene=cr155-approval&fresh=1)；[运行详情待审批](../仿真原型UI.html?design=orchestration&scene=cr155-approval-pending-run&fresh=1)。复用已有运行详情与节点会话，在正文顶部显示工具审批卡；历史消息继续只读，当前有效审批卡是明确可操作例外。不新增页面或导航。
- 卡片显示任务名／节点名／第N次尝试、工具名、相对文件路径、当前状态、可展开的完整工具参数和写入全文。参数区可选择复制、原生滚动，无截断冒充完整。主操作为「允许一次」「拒绝」；提交中禁用重复操作；已允许／拒绝／过期／取消／历史尝试均不可重复批准。`consumed` 显示「批准已使用／本次批准已用于调用；实际执行结果请查看工具结果」，不冒充工具已成功。读取完整参数失败时禁止批准，仅提供重试。
- 场景 SC-155-A01～A09：pending、submitting、allowed、consumed、denied、expired、cancelled、stale、error；SC-155-A10 为运行详情当前节点待审批卡＋「查看节点会话」入口。入口 `scene=cr155-approval-<state>-session` 或 `-run` 显式选择合成状态；其它独立节点继续运行，单次工具等待审批不等于整运行暂停。样例全部为不可执行的固定合成文本，不连接IPC、不读真实DB。
- 采用 `cr155-approval.js`／`cr155-approval.css`，经现有内部 `index.html` 加载，原 `cr155.js/css` 与 `app.js` 未改。UI-SCROLL-001 继承 UI-CR049-v1／700ms：节点会话、运行内容区和完整参数内层分别覆盖静止／hover不唤醒、实际滚动显现、连续续时、停止隐藏及宽度／选区保持，不使用测试专用隐藏样式。
- 初始最小展示核验：1440×900浅色、390×844深色待审批会话实际截图与图审已完成；工具名、文件路径、身份、完整参数折叠入口和两项决定均可读。最初深色文字错误已在设计侧修正，失败截图不作准入基线。完整状态／动态矩阵及最终hash见 [审批设计验证](../../Test/cr155-approval-design/REPORT.md)；正式软件功能、真实审批身份及同条件设计／软件对照由实现包另验。
- 当前采用基线 SHA-256：`cr155-approval.js`=`8D95B2972BEB8D8C7E78B7A05B94F46702C702A941CCAE0B69D78474C9939C69`，`cr155-approval.css`=`559E699A364F4112525255F1A6A7305A5B0E7FCE2371462B71232BF2908F18C5`，`index.html`=`AAD5FCEE0D230ECF31FA50AEA041BF49152BBBBEE7844774A90D09867787C89F`。最后仅关闭运行示例中原节点popover以免遮挡审批footer，并使run头尝试次数与审批卡一致；原session布局未变。
- 实测设计矩阵25项通过、8图、0页面错误、0外部请求（Playwright1.64.1／Chrome159，1440浅／390深）；覆盖上述状态、run原画布保留／入口、完整参数、两项决定、参数实际滚动／连续续时／停止700ms。主代理已实看run待审批布局并批准对应软件实现，正式软件对照仍由实现包核验。运行详情只显示所属run/当前有效attempt的请求；每请求一张独立卡，绑定其节点和尝试，「查看节点会话」必须定位此卡所属nodeRun／attempt。历史/stale请求禁用且不随当前选择复活；不同节点、多请求纵向并列各自身份，不合并为一次全局批准。多请求视觉布局沿同卡纵向重复，本轮合成示例为单卡，多卡压力／完整嵌套隔离仍未单独实测。

- 2026-12-20 早期 v2.3 资源曾在同一 `cr155-approval.js` 加入 `toolType=file|platform|mcp|terminal` 和状态名称，历史 SHA-256 为 `A2AEF5C30D717B55B3EE937F20180808BA37894EB3E1E15AA6492A5DA514074F`。该版遗漏 blocked/unknown 等原因及完整调用身份，不能据其状态名/hash声称已完成展示或放行软件；当前实际增补与验证见下方 §11.3.1，v2.2 的有效文件卡约束继续继承。

### 11.3 UI-CR155-v2.3：统一节点工具目标与受控执行回执（设计增量，2026-12-20）

- 来源：`WP-RELEASE-F031-20261220`、STORY-170 AC-52／54／56；沿用 UI-CR155-v2.2 的运行详情／节点会话审批卡与唯一入口，不新建页面或导航。
- 目标类型：审批卡标题按目标类型显示「文件工具」「平台工具」「用户 MCP 工具」「受控终端／构建」。用户 MCP 显示宿主稳定别名、原始工具名、所属节点和第N次尝试；平台工具显示工具名与项目作用域；终端显示受管程序名、参数摘要、固定工作目录相对标识及网络策略（`Disabled`／宿主冻结的`Allowed`）。不显示凭据、MCP命令原文、绝对路径或可执行安装根。
- 统一身份：卡片必须显示项目／任务、运行、节点、`executionAttemptId`、本次工具调用ID与参数hash；完整参数区允许复制并按原生滚动显示，不能截断后允许。审批只提供「允许一次」「拒绝」，`agent/full`跳过人审时仍显示宿主策略状态，不冒称已成功。
- 终态与回执：等待、提交中、已允许一次、已使用、已拒绝、已过期、已取消、历史尝试、配置改变、受管底座不可用、已完成、真实失败、结果未知分别显示原因；`blocked/executed=false`（缺MXC／安装信任／network策略不支持）不能显示成功；只有真实`exitCode`和完整输出回执才显示终端完成。副作用已发出但取消无法判定时显示「结果未知，禁止自动重放」。
- 失败与恢复：目录损坏、配置指纹改变、跨run／旧attempt、权限撤回和deadline失效均停在当前卡并可重试读取；不得回退旧CLI启动路径或恢复历史审批。卡片外的其它节点继续运行，单次工具等待不等于全运行暂停。
- `UI-SCROLL-001`：采用 UI-CR049-v1，hash `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；新增适用区域是完整参数、平台/MCP目标详情和终端输出回执。初始/静止透明，实际滚动显现，连续滚动重置700ms，停止隐藏；悬停/聚焦不唤醒，嵌套区域独立计时并保持复制、焦点、选区。软件成对动态证据由实现包和主代理执行，本设计增量不代签软件验收。

#### 11.3.1 v2.3 实际补全：普通 exec 受控终端配置与逐调用身份（2026-12-20）

- 执行身份：`AI_Delelovelop / FEAT-031 / STORY-170 AC-52～56 / approval031-design`。本小包**仅设计资源与设计验证**，不改正式 TSX/Rust、全局 `app.js/styles.css`、公开入口或主设计索引；现行用户编码授权由后续软件包另行消费，不能以本稿代替软件验证。
- 来源与确认：主代理转达用户「优化到可发布／有问题直接编码处理」，并确认最小方案：沿原 440px 节点抽屉的「执行范围与重试」权限字段后加入适度「受控终端／构建」段；不重做画布、不新增权限产品。2026-12-20 与 `broker031-finish` 按真实只读源码及消息核对下表。只需新本域 partial/CSS，经既有审批脚本加载，唯一公开入口不变。
- 当前状态：**本设计小包验证与图审完成，可供主代理总览登记**；新设计待正式实现，**总览登记完成前不放行对应软件 UI 编码**。最终记录统一见 [独立设计验证报告](../../Test/cr155-v2.3-design/REPORT.md)。按 [Node配置真实源](../../../src-tauri/src/commands/orchestration/node_command_config.rs)／[broker](../../../src-tauri/src/commands/orchestration/node_tool_broker.rs) 和责任代理消息同步 `programAlias` 最新合同、`identityHash=id` 安全标识；相关后端函数已写，最终核对 `lib.rs` 尚无这两个Tauri handler注册，界面未接线。本设计没有真实安装、IPC、软件配置回读、供应商或软件成对视觉证据，不声称 AC-52／56 或正式产品闭环通过。
- 内部资源：[审批脚本](../orchestration-cr143/cr155-approval.js)、[终端配置 partial](../orchestration-cr143/cr155-terminal-config.js)、[本域增量 CSS](../orchestration-cr143/cr155-terminal-config.css)；原 [审批 CSS](../orchestration-cr143/cr155-approval.css)、[选择器](../orchestration-cr143/cr155.js) 与原字段排列保持。样例身份、项目资料、版本、hash、安装列表、程序列表和执行回执都是固定合成设计；没有仓库源码正文／真实用户数据伪装为执行夹具。

##### A. 真实字段、宿主边界与待接线 API

| 项目 | 已核事实／当前设计约定 | 不可误解为已实现 |
| --- | --- | --- |
| 普通 exec 的 Node config | `selectedInstallationId:string`、`trustedPrograms:string[]` 原样保存；broker从这两项读取 | 现 NodeInspector 没有选择／登记界面，本包不补正式软件 |
| 安装来源 | 已登记 verifier installation 列表：版本、可用／失效及原因，无默认信任；选择保留 | FEAT-020 列表目前在已有 TaskVerification task 查询内，不能拿它冒充未创建 task 的 Node 能力 API |
| 可信登记 | 正式软件由可信 `main` 用户打开原生目录选择器，选已安装 helper 根；复用 `TrustedMain → register_installation` 固定版本 Codex 0.166、签名/版本 hash 与应用旁置 runner 核验 | 不接收模型／工具 JSON 指定安装根，不下载安装；本稿只演示确认／取消／校验中／登记完成，不打开或读取真实目录 |
| Node 查询／登记 | 真实后端函数 `orchestration_node_command_capabilities(window,project_id)` 返回 `installations[{id,identityHash,version,createdAt,valid,blockers}], programs[{alias,label,program,identity{path,sha256,bytes},valid,blockers}], canRegister,registryBlockers,workDirectory=node.root,shellAllowed=false,automaticTrust=false`；可信 `orchestration_node_command_register(window,project_id,root)` 返回登记ID | 后端函数已写，**尚未注册Tauri handler／未接界面**。program/identity.path仅宿主内部，界面只展示alias/label/hash/valid/blockers；installation identityHash=id为固定identity JSON摘要，invalid时只是旧标识，不能当有效安装。cap的selectedInstallationId=null/trustedPrograms=[]为未选择占位，不能覆盖当前Node.config或读取失败后的原选择 |
| 程序 | 从宿主发现并校验的常规构建／测试绝对 `program` 候选中选择（Node.js/Git/dotnet等），保存值映射到 `trustedPrograms`；界面只展示名称、文件名、版本、稳定标识、完整 hash、可用态与失效原因 | PowerShell/cmd 本轮不可选并说明shell受限；没有自由路径输入，不由模型自填，不显示原始本机绝对敏感配置；候选校验不等于后续命令成功 |
| 工作目录 | 固定 `node.root`，宿主从项目 `rootUri` 解析；只读显示项目根相对标识，审批参数带 `cwdHash` | 不接收工具提交 cwd，不提供编辑控件，不外显绝对 cwd |
| 网络与权限 | 只有现有权限 `full` 继承 `Allowed`，default/auto/agent 等为 `Disabled`；plan/readOnly/readonly、reverse／受限材料不开放终端 | 不新增网络开关／权限档位。宿主不能证明 MXC 网络策略生效就 blocked，不用 Job 成功替代能力校验 |
| 工具入参 | 最新仅 `{programAlias:string,args:string[]}`，programAlias enum仅含宿主发现／校验且当前Node已选择的可用alias；每次重读候选并核membership/identity；审批由宿主加 `programHash/installationId/cwdHash` | 拒绝program绝对路径及其它字段；工具 JSON 不能传 permission、network、cwd、installation 以升级权限。无已选候选不伪造空enum或能力，执行返回标准blocked |
| 审批实际字段 | `id/projectId/runId/nodeRunId/attempt/executionAttemptId/toolCallId/toolName/arguments/finalArgsHash/decision/createdAt/expiresAt`；TTL=min(原 deadline,300000ms) | 模型不提交 authority；本稿身份/hash/TTL为合成，不是可执行 authorizer |
| 实际目标名 | 文件 `fs_write/fs_edit`；平台 `platform:<original>`；用户 MCP `mcp:<serverId>:<original>`；终端 `terminal:managed_command` | MCP只展示宿主稳定别名／原始工具及安全参数，不显示 command/env/URL凭据或安装根 |

##### B. 可操作场景与交互合同

统一打开 [唯一原型入口](../仿真原型UI.html?design=orchestration&scene=cr155-terminal-selected&fresh=1)。下列均在相同入口使用 `scene` 后缀，不新增产品页／菜单。**公开入口现有白名单不转发 toolType/permission 等新参数**；首轮真实烟测已发现只写 query 会全部退回文件卡，本包不越界改入口，改用 `scene` 携带四类目标、权限、脱敏／不完整回执和多请求，旧 v2.2 场景仍兼容。内部运行资源直接接收 query 只是兼容，不作为第二公开入口。

| 场景编号 | 入口／操作 | 可观察设计预期 |
| --- | --- | --- |
| SC-155-T01 | `scene=cr155-terminal-unconfigured` | 无默认环境／程序；手动选择已登记环境，再勾宿主程序；配置仅在本次内存草稿，不写软件/用户配置 |
| SC-155-T02 | `cr155-terminal-selected` | 原抽屉中显示已选版本／可核标识、程序勾选、固定cwd及继承网络；仍说明每次启动需要重新校验 |
| SC-155-T03 | `cr155-terminal-loading/empty/error` | 明确加载／暂无登记／读取失败，保留已有选择；失败仅重试读取，不静默取第一项或执行安装 |
| SC-155-T04 | `cr155-terminal-invalid/no-program` | 失效环境原值保留，有具体原因和重新读取／登记入口；缺程序不宣称已具备终端能力 |
| SC-155-T05 | `cr155-terminal-readonly/plan/reverse` | 原权限和业务边界清楚；环境／程序／登记禁用，不扩大评审或逆向冻结材料权限 |
| SC-155-T06 | 「登记环境…」→取消／确认 | 内联可信目录选择说明（合成）→校验中禁重复→登记完成仍须用户手动选择；取消不改当前选择，不自动信任 |
| SC-155-T07 | 原权限 default/auto/agent/full 改选 | 终端网络只读随原权限变 Disabled/Allowed，无独立开关；旧调用／审批不复活 |
| SC-155-T08 | `cr155-terminal-no-register` | 非主窗口仍可选择已有登记环境，但canRegister=false，登记禁用并说明必须回可信主窗口；不伪造可信main动作 |
| SC-155-A11 | `scene=cr155-approval-pending-session-file/platform/mcp/terminal`（分别取后缀） | 四类标题／稳定目标，项目、任务、运行、节点运行、执行尝试、本次调用ID、完整参数hash和期限逐调用显示；允许一次／拒绝独立 |
| SC-155-A12 | 完整参数展开／复制 | 普通安全业务参数逐字段、全文可选／复制，无省略截断；终端完整审批参数显示programAlias/args及宿主programHash/installationId/cwdHash，原绝对program仅在宿主。复制的是完整**审批参数（含宿主字段），不是工具可提交的执行JSON**；hash绑定宿主参数，不由UI改写生成批准 |
| SC-155-A13 | `scene=cr155-approval-pending-session-mcp-sensitive` | 凭据／项目外绝对路径不进 DOM/剪贴板，显示已脱敏／已隐藏；参数不可完整核对时**禁止批准**，不提供一键恢复旧请求；复制明确为脱敏显示值 |
| SC-155-A14 | pending/submitting/allowed/consumed/denied/expired/cancelled/stale/error/config_changed | 全部有原因且无 undefined；提交中禁重复，已允许／消费不冒称成功；历史／跨尝试／配置改变不重放；读取失败只读同一身份/hash |
| SC-155-A15 | blocked/unknown/completed/failed；`scene=cr155-approval-completed-session-terminal-incomplete` | blocked明确未启动/executed=false、非success非unknown；unknown明确可能已发副作用、禁止自动重放；只有 exitCode=0、完整输出、进程树停止、清理完成才完成；不完整回执转失败 |
| SC-155-A16 | `scene=cr155-approval-pending-session-terminal-agent/full`（分别取后缀）、readonly、loading/empty | 宿主策略免人审仍展示约束，不当成执行成功；只读不能决定；读取中／无请求不伪造批准卡 |
| SC-155-A17 | `scene=cr155-approval-pending-run-requests4` | 原运行图保留，四个同节点工具调用独立卡／hash／决定，在本域原生滚动栈内可达；批准一张不批准其它，「查看节点会话」定位所属节点。多节点真实流与软件列表过滤由后续软件包另验 |

取消登记是取消**本地未提交选择流程**；取消审批是停止**该请求**；结果未知不承诺撤回远端副作用。审批记录／配置来源／显示投影由宿主权威持有；本稿只存内存，不承诺离开／关闭后持久保存。

##### C. 完整回执、滚动与软件准入

- 终端回执逐字段展示 `status/phase/exitCode/stdout/stderr/outputComplete/outputTruncated/treeStopped/executed/unknownReason/cleanupComplete/cleanupError`；非 succeeded、非0退出或输出／清理不完整均不能作为成功。只展示合成回执，不执行真实程序；没有「只要 Job 成功就终端可用」文案或门禁。
- `UI-SCROLL-001` 采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)／[CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)，规范SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`。本包适用：原 drawer-body、内层宿主程序列表、原生提示词textarea、session-body、运行审批栈、完整参数pre、终端回执pre。沿原 `scrollbar.js` 700ms，不改正文宽度、原overflow/轨道宽度，不悬停唤醒，不重绘草稿／光标／选区。
- 独立 [验证脚本](../../Test/cr155-v2.3-design/verify.mjs) 使用隔离无头 Chrome / 100% / deviceScaleFactor=1，浅深 1440×900、900×900、390×844；截图每次新唯一 run。动态使用**真实 mouse.wheel** 的 initial/active/continuous/末次滚动后800ms四帧，验证内外层隔离、正文宽度与草稿／焦点／选区；显式移除无头浏览器默认隐藏滚动条参数，不注入测试隐藏CSS，不用class/DOM断言代替实图审阅。
- 后续软件落点仅为准入映射：[NodeInspector](../../../src/modules/orchestration/NodeInspector.tsx)、[NodeToolApprovals](../../../src/modules/orchestration/NodeToolApprovals.tsx) 及本域 Node 能力／可信登记 API 接线。主代理先核对本次最终 sourcehash/scenesroot 并登记设计总览；之后同主题、视口、合成数据、步骤取得设计／软件成对截图与动态序列。真实 Tauri main 原生目录选择／可信登记、安装列表和程序候选安全投影、实际配置保存回读、真实执行/取消/撤权/配置漂移、所有已开放CLI组合、软件多节点请求均仍须正式实现和逐项验证，本稿不代签。
- 「合成设计／合成回执」是本原型的数据来源说明，不是正式软件对真实调用的业务文案；正式软件不得把真实请求标为合成。软件对照采用同一合成数据，开始验证前仅允许这类来源水印差异，不允许删减身份/hash/参数/状态、改变控件/布局或以水印差异掩盖视觉偏离。

#### 11.3.2 v2.3 最终资源与总览登记材料

- 当前唯一有效run：`run-2026-12-20T02-12-22-245Z-c075190c`；主矩阵 **475通过/0失败**、同源历史/底部字段补充 **22通过/0失败**、会话外层真实wheel补充 **11通过/0失败**，0页面异常/0外部请求。**157张实际截图均已逐张读取图审**；14组（56帧）实际wheel初始/活动/连续/700ms停止窗口后隐藏，嵌套隔离及草稿/焦点/选区保持在本设计范围通过。不是软件一致性或Story验收。
- 主sourceHash（15项资源/继承规范/主验证源指纹）=`320c0f42a93514a4d2cc052f633eb833b318aa859803fb53b08e08c904c6aa40`；scenesRoot=`docs/Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c`。主 [checks](../../Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c/checks.json)／[scenes](../../Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c/scenes.json)，同源 [历史状态/底部字段](../../Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c/scenes.extra.json)／[会话外层滚动](../../Test/cr155-v2.3-design/run-2026-12-20T02-12-22-245Z-c075190c/scroll.session.json)；补充只追加同一run的新文件，未覆盖主131图/旧图/旧结果。

| 当前资源 | SHA-256 |
| --- | --- |
| `cr155-approval.js` | `11816A7F852FB0E5834E5F726966661E40C026CF2A69563EFDB23284B36F059E` |
| `cr155-terminal-config.js` | `E2E67834E4998867E0E531F4083B8341C3E964F02D098F4C37E012D42FDB88A6` |
| `cr155-terminal-config.css` | `3FE95E85211A2DF729E757DC3D7293D5C271C68DC767068D36EAAF75D7E9D1D0` |
| `verify.mjs` | `43B3C120143F5BE93955A78AC792D56A295B88E2D7687D08CA0B426BA35239A9` |

总览仍由主代理登记，本包未改root设计索引或公开入口；软件包需从本节与REPORT接续，不能使用早期“只有类型字段”的v2.3 hash或旧失败图放行。历史6/1、465/7和被新alias合同替代的473/0均保留在REPORT。当前图审重点链接与未验证边界也见REPORT。

## 8. 2026-12-08 软件对照结论

最后组合UI37／37、状态14／14、历史10／10通过；六组表单/结果弹窗及同源状态有实际图审，浅深七类滚动、输出弹窗和历史轨道有动态证据。原390返回4.8px、结果卡内部路径/卡内展开、窄头部、端点标识及同文横幅缺陷已按稿关闭。[最后组合验证](../../Test/REPORT-CR143-最后组合验证.md)记录源版本、普通/隔离候选、实际范围和限制；不将本范围结果外推为全软件或用户验收。

<a id="cr-192-reverse6-补全设计资料2026-12-24ui-cr151-v4"></a>
## CR-192 reverse@6 补全设计资料（2026-12-24，UI-CR151-v4）

- 关联：[CR-192](../../PRD/CR-192-逆向模板补全设计资料与去除源码证据.md)、[STORY-170 AC-57～59](../../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr192)、[STORY-142 AC-35](../../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr192)。用户明确要求「没有生成模型数据，设计中的 PRD、UI、方案也没有，没有前端的可以没有 UI」，澄清为补齐生成 PRD、方案（LLD）、数据模型（DB）与适用的 UI 资料，缺失视为未完成；只调整编排面板逆向模板 v6。用户已授权直接修改正式代码并同步需求、设计及验证。
- 设计增量（仅 `docs/UI/orchestration-cr143/reverse-v6.js`，沿用 `reverse-v6.css`、`orchestration-cr143/index.html` 及其它既有资源）：在自动处理弹窗左栏「自动对账规则」下方新增「同时生成的追踪资料」卡，展示 PRD、方案（LLD）、数据模型（DB）、UI 四类输出，并在 DB 行标明无持久化可说明不适用、UI 行标明无前端项目可省略 UI；创建态说明与完成态提示、页脚补充设计资料生成／查看文案；标题副标增加「设计资料补齐」。不新增节点图或视觉样式，仅表达与现行 v6 自动处理一致的资料产出预期。
- 覆盖场景：`scene=reverse-v6&state=create`、`running`、`retrying`、`partial`、`completed`、`authError`、`sourceChanged` 七态均复用新增卡片；不读取真实项目或持久化运行，全部为合成演示。无前端可没有 UI 仅为设计说明，正式行为由宿主 UI 适用性校验结算。
- 资源 SHA-256（2026-12-24）：`reverse-v6.js` `7517685AD3F450E518E8FC0CACE0737BD60BDC73B694A23321F03E7D0CE53FA7`；`reverse-v6.css` `4E187D75F93CABE67C9DB0D52F6C4C8AE1495EDF7087D994983E5B61D67BB64F`；`index.html` `AAD5FCEE0D230ECF31FA50AEA041BF49152BBBBEE7844774A90D09867787C89F`。旧 UI-CR151-v3 的 hash 与证据保留为历史，不再作为当前 reverse@6 设计资源。
- 验证边界：本次仅执行 `node --check docs/UI/orchestration-cr143/reverse-v6.js` 语法通过并登记设计说明；浏览器实际展示、视觉判读、UI-SCROLL-001 动态滚动与软件成对对照未执行，不能签视觉一致或用户验收。

<a id="cr-202-continue"></a>
## CR-204 从失败节点续跑（2026-12-25，UI-CR143-v1.4）

- 关联：[CR-204](../../PRD/CR-204-从失败节点续跑与节点工具网关环境修复.md)、[STORY-136 AC-04](../../Plan/Story/STORY-136-流程运行观测与失败处理.md)。用户要求「流程需要可以续跑，从失败的节点继续即可，不需要每次都把成功的节点再跑一次」。
- 设计增量：仅 `docs/UI/orchestration-cr143/app.js`。运行失败横幅在既有「重新运行」左侧新增主按钮「从失败节点续跑」（`data-action="continue-run"`），沿用既有 `.alert`、`button`、`.primary` 样式，`styles.css`、`index.html` 与其它资源未改。点击只提示设计演示说明，不执行真实任务、不伪造运行结果。节点浮层既有「重跑当前节点」「从该节点继续」与失败横幅「重新运行」保持原样。
- 覆盖场景：`scene=run&runFixture=failed`（演示运行状态「失败」）显示失败横幅与两个按钮；其它运行状态不显示续跑按钮；窄屏沿用既有横幅换行与按钮规则。UI-SCROLL-001 不适用：横幅不是滚动容器，本次未新增或改变滚动区域。
- 资源 SHA-256（2026-12-25）：`orchestration-cr143/app.js` `d0033ff4cbaa0e045074b9711e9001a94fedd4efa933d551d1a98af9a700a18a`。
- 验证边界：仅执行 `node --check docs/UI/orchestration-cr143/app.js` 语法通过并登记本说明；浏览器实际展示、浅深／宽窄图审、UI-SCROLL-001 动态证据与正式软件成对对照未执行，不签视觉一致或用户验收。
