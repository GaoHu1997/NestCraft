# LLD-CR107-FEAT017：一次审批与冻结目标

- 日期：2026-11-27；执行上下文 `/root/execute_feat017`，唯一Feature FEAT-017；工作层级正式开发与隔离验证。
- 需求：[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)；[STORY-007](../Plan/Story/STORY-007-运维审批与设置闭环.md#cr-107正式审批正确性增量)。授权原话：用户2026-11-27「可以，就这么干，授权你开发」。当前HEAD `232b000`，保留已有servers.rs/ssh改动。
- 状态：方案就绪、实施中。旧仿真验收及其他Feature不能由本增量覆盖。

## 1. 工作包与义务

| 义务 | 实现范围 | 验证 |
| --- | --- | --- |
| AC-STORY-007-CR107-01 | 原子 pending→executing CAS，命令/冻结目标hash固定，旧申请不重复执行 | 临时SQLite并发批准、旧状态重放测试 |
| AC-STORY-007-CR107-02 | 冻结目标、信任指纹和凭据修订，批准前及连接后复检；CLI申请由GUI同目标连接执行 | 目标/密钥/凭据变更拒绝，fake连接宿主测试 |
| AC-STORY-007-CR107-03 | decision与execution status分离；非零退出failed，执行中异常unknown，未知不重跑 | 零/非零/异常/超时夹具 |
| AC-STORY-007-CR107-04 | TTL、拒绝、取消、撤销/断开/工具关闭不得执行原申请，恢复需新申请 | 临时DB边界与终态测试 |
| AC-STORY-007-CR107-05 | AI任意shell需可信审批，风险关键词仅提示，AI不可批准/改变目标 | 工具包装由FEAT023集成，源码调用链及定向测试 |
| UI-SCROLL-001 | 审批弹窗沿用共享Modal/滚动行为；新增目标行不重绘正文/不切宽度 | 适用UI-CR049-v1，滚动/700ms停止/窄屏/主题成对证据；未做不得记通过 |

白名单：`src-tauri/src/commands/server_approvals.rs`、`servers.rs`审批区与path模块声明、`src/App.tsx`全局审批卡、`src/api/index.ts`PendingApproval/serverDecideApproval区、本Feature Story/LLD/DB/UI/验证资源。其余服务器连接/传输属FEAT016；AI包装属FEAT023；公共db初始化注册由协调者安排，不全仓格式化。

## 2. 当前断点与选择

旧跨进程审批先读pending，释放锁后await执行，执行后才写approved，允许两个批准并发执行；异常仍写approved。GUI使用本进程连接，CLI已有连接不能替代。进程内PENDING也先get后remove且没有冻结主机配置。两条审批路径统一复用持久表和CAS。所有AI远程shell需审批，关键词命中只作风险提示；普通用户显式终端命令保留现有可执行语义。

## 3. 数据与状态

复用 `tool_approval`；幂等迁移新增targetJson/targetHash/commandHash/decision/executorEpoch/startedAt/deadlineAt/completedAt等内部字段。快照只存主机tuple、信任指纹、凭据修订hash；不存密码/私钥。审批列表只返回非敏感冻结身份。

`pending→executing→succeeded|failed|unknown`；`pending→rejected|expired|cancelled|invalidated`。decision记录approved/rejected/cancelled，approved不表示远程成功。pending旧记录缺冻结快照失败关闭，要求重发。CAS认领后才允许执行者连接/执行；执行开始后失联/超时视unknown，不能自动重试。进程死亡留下executing，在硬期限之后转unknown；不能仅因另一个进程epoch不同就误判活跃执行已死。

迁移只加列/索引不改历史结果；旧approved保留历史事实，历史note有error时查询明确不作为成功。回退软件版本前需停写并备份DB；旧版本会误读新状态，故仅允许向前修复，不回退正在执行申请。

## 4. 执行流程与安全边界

申请时从可信宿主读取主机及信任快照、命令hash、凭据修订，保存pending；AI不能提交自己的快照。GUI批准时读取冻结值和当前值，主机/信任/凭据变动则invalidated；否则原子认领。使用受管凭据在GUI宿主连接冻结tuple，连接后再次检查并执行唯一命令。拒绝/撤权/过期不连接。执行后保存真实exitCode/output；未知保留保守状态。输出不含秘密和凭据hash。

SSH身份实际握手与撤销由FEAT016实现；本Feature调用其快照/可信连接服务，不自行接受新key。操作审批不是OS沙箱，也不保证所有远程副作用可撤回。取消执行中的远程命令最多能断开/中止等待，若无远程停止证明仍为unknown。

## 5. UI准入与验证

审批卡沿用现有标题、命令预览和批准/拒绝按钮；增加冻结username@host:port与SHA256指纹行，长值自动换行，目标变更失败沿用已有错误反馈路径。可操作设计、版本/hash和覆盖见 `UI-CR107-FEAT017-运维审批.md`（实施前建立）；唯一公开入口仍固定。新状态用真实服务结果，不用模拟成功覆盖失败。

隔离验证只用临时目录/SQLite与fake executor，不访问用户主机、凭据、生产数据。真实SSH/跨进程GUI端到端和WebView2视觉若未执行，明确保留未验证，不以单元测试代替。

## 6. 续接修正（2026-11-27）

独立审查 PER-02/04/05：受管 marker 必须在已认领审批后内部路由，不能作为 shell；可信审批正文展示冻结 manifest；断开须使认领后、发出前的请求失效。新增审批所有的持久主机操作 epoch，冻结到目标并由断开钩子递增；认领与发出前各复检。`dispatchedAt` 区分尚未发出和可能已发出的执行，断开分别收敛 invalidated/unknown，不把已开始远端操作承诺为已撤回。低层连接迟到注册与连接 epoch 属 FEAT-016，按接口配合，未测试前保持未验证。

受管计划从同一数据库连接读取并核对 manifest SHA256/host/状态，审批保存只读 manifest 快照。审批列表去掉内部 credentialRevision；批准时必须与保存快照一致，执行调用 `managed::execute_approved(requestId,hostId,marker)`，后台阻塞适配放入 blocking 任务，不在 async runtime 线程调用嵌套 block_on。未知结果保留，不重复批准。UI 在先更新 v2 可查看稿、覆盖及版本后显示这些字段，动态对照另记实际证据。

UI 实施文件补充：`src/modules/servers/OperationApproval.tsx` 为本Feature审批卡组件（新文件、与FEAT016无重叠）；App只引用。v2设计已在Edge1440×900实际打开、无JS异常并查看截图 `Test/screenshots/cr107-feat017/design-v2-light.png`，此记录先于组件实现。采用UI-SCROLL-001 v1，继承共享Modal正文滚动，不新增滚动区域；实际动态成对验证仍待执行。

首次组件截图发现旧共享approval-card黄底与v2白卡/字段框偏离；按有效设计修复本组件作用域样式，新增`OperationApproval.css`，不改FEAT016共享服务器CSS、Modal或全局令牌。布局、长字段、按钮与状态文字服从v2，补同条件动态截图。

工具入口新增可信回话令牌绑定：由FEAT023提供已验证的 `sessionId + projectId`，审批服务直接复核数据库的当前绑定并持久化，查询必须同域；批准及发出前再次检查会话仍绑定该项目，已删除或重绑时旧申请失效。受管计划的 `projectId` 必须等于调用域。GUI可信列表与手动命令不继承模型读取权限；兼容的旧无scope内部入口不能作为模型工具。

实际验证见[报告](../Test/REPORT-CR107-FEAT017-服务器审批验证.md)：真实crate定向9/9，隔离组件与有效设计保存8组动态截图；未宣称完整UI或真实SSH／部署通过。FEAT-023 集成需使用已落地scope与同事务停用失效钩子。

## 7. 窄屏审批弹窗对照修正（2026-11-27）

- `NestCraft@D:/work/NestCraft`／FEAT-017／STORY-007（CR-107）；采用已登记且实际查看的 UI-CR107-FEAT017-v2，不反向改稿。设计资源 HTML `78d1f69f…c497f057be2b`，样式 `ed6141ab…e7881c0138b48ff`。本次正式开发沿用 CR-107 授权，源码白名单仅 `src/modules/servers/OperationApproval.css`；同步本 Feature 设计说明和实际验证，毋需数据库变更。
- 390px 宽的成对截图表明审批弹窗正文宽度在稿／软件分别为 356px／364px，软件全局弹窗正文 `62vh` 上限也压缩了设计给长清单的空间。只修审批弹窗在 v2 定义的 ≤640px 视口里的外框宽高约束与正文高度，保留原生 `<dialog>`、决定动作和宽屏布局。设计已覆盖浅深、长清单和多申请；卡内动作与设计固定页脚的差异另记。
- UI-SCROLL-001 采用 UI-CR049-v1（设计 `base.css` `e712b690…47dbd8149e9a`／`scrollbar.js` `5ae610f7…408f70f0e71`），在仅有的 Modal 正文滚动区复测静止、悬停／聚焦不唤醒、真实滚动、连续重置和 700ms 隐藏，并以 390px 浅深同条件成对截图核对宽度、裁切和可见滑块，回归 1280px；此处无独立嵌套滚动区或业务编辑区，记录背景草稿与文本选区保持。边界仍为隔离组件，不能由此判定 WebView2 或完整审批视觉通过。

## 8. v3 逐项审批界面工作包（2026-11-27）

- 沿用 CR-107 的正式开发授权，采用已先行登记、从唯一入口实际验证的 [UI-CR107-FEAT017-v3](../UI/文档/UI-CR107-FEAT017-运维审批.md#v3逐项决策与多申请队列2026-11-27设计先行) 和 SC-CR107-07～12；覆盖单项、多项、处理中、冻结信息缺失及实际审批终态。源码范围：`OperationApproval.tsx`、`OperationApproval.css` 及 `App.tsx` 的审批接线；复用现行 SQLite 与 Tauri 审批命令，不改数据结构。
- 专用样式保持共享原生 Modal、同一正文滚动区、固定页头／页脚。逐卡明确目标、操作、申请号和动作；关闭只收起当前队列，不调用审批。收到新请求时重新提示；已有通知入口也可重开当前待审批队列。决策串行；收到宿主结果才显示对应状态，通信错误显示未能确认，不伪造终态或自动重试。会话内显示刚决策的结果，数据库仍是执行事实来源。未在当前界面发起决策的申请终态不作猜测。
- UI-SCROLL-001 采用 UI-CR049-v1，设计 `base.css` `e712b690…47dbd8149e9a`／`scrollbar.js` `5ae610f7…408f70f0e71`。沿用 `src/components/scrollbar.ts` 与审批 `OperationApproval.css`。只影响审批正文；无需新增滚动区。按稿／软件的 1280×720 和 390×844 浅深两主题分别检查多项真实滚轮、连续重置、停止隐、无横向溢出、焦点和文本选区保持，记录背景草稿和独立嵌套区不适用边界；同时对照单项、处理中、缺失冻结信息及各终态。隔离软件组件与原生 WebView2 证据分开记录。

## 9. v3 完整资源包样式优先级修复

恢复位置 `D:/work/NestCraft-cr107-integration`；仅 FEAT-017 `OperationApproval.css`。有效设计仍为 v3，不修改预期布局。完整资源包先加载审批 CSS、后加载共享样式时，旧 `.nc-dialog-auto .modal-body` 等特异性覆盖正文高度，共享危险按钮 hover 也替代设计的危险淡底与描边。提高审批正文选择器特异性，为批准按钮的 hover 指定 v3 原型实际使用的色值；不调整共享 Modal、计时或其他 Feature。采用 UI-SCROLL-001 v1（源及 hash 同 §8），唯一正文区以完整资源包、真实滚轮和两主题宽窄动态截图复测；禁止仅隔离组件通过放行原生。重新构建包保存于专用临时目录，并核对可信本机 SSH 夹具数据根，实际结果另记。

## 10. 最终原生图审差异与修复准入（2026-11-29，尚未实施）

执行上下文 `/root/feat017_repair_v7`，唯一 Feature 为 FEAT-017，继续归属 STORY-007 的 CR-107 AC-01～05 和 SC-CR107-07～12。用户原话「可以，就这么干，授权你开发」覆盖已授权审批能力的缺陷修复；本节不新增业务权限、审批动作或需求范围。本轮当前仅完成只读根因分析、原字节备份、最小差异提案和本域 LLD 准入，正式源与设计仍冻结在集成 v14，待协调层释放源写入后实施。源白名单仅 `src/modules/servers/OperationApproval.css`，无需修改 TSX、共享样式、计时器、后端、运行配置或依赖。

当前有效视觉基准仍为 [UI-CR107-FEAT017-v3](../UI/文档/UI-CR107-FEAT017-运维审批.md#v3逐项决策与多申请队列2026-11-27设计先行)，资源维护版本 v3-maint1 仅去除失效 link。HTML SHA-256 `CE73A7B724E47B03B1A996D5560AAEE4D233AD943038ED545E5E47A9BC04E517`，本域样式 `6B7B5B2AB4709ED99C90990A47D0D066DC7D9619079EF33BA960A3E69F51D554`，脚本 `50D9C00BB8AFEA95833A2F9A0848978C38D827482514098810BB6ECC495D6878`；它们均已具备可查看的浅深、宽窄、多项及终态场景，本轮保持原字节，不把软件差异倒灌入设计。根已查看最终组合证据的16张联系图、覆盖56原图；本执行上下文另实际打开 `light-390-01.jpg` 与 `light-1280-02.jpg` 核对差异。来源见[最终原生组合结果](../Test/cr107-feat017-final-v14-composite-result.json)，该组合保留来源失败 run 的失败事实，不伪装单次完整运行。

| 差异与状态 | 根因及最小方案 | 对照准入与完成门槛 |
| --- | --- | --- |
| F017-FINAL-VISUAL-01，开放 | 软件 `.srv-approval-heading i` 的 `white-space:nowrap` 禁止窄屏徽标自然换行，有效设计 `.approval-title i` 无此约束。仅删除该声明，保留标题其余保护规则及卡片布局。 | 390×844 浅深的待审批、执行成功及其余已覆盖状态须按同一数据重新成对查看；1280×720 回归。仅删除声明不能计差异已关闭。 |
| F017-FINAL-VISUAL-02，开放 | 已确认软件正文 `outline-offset:-2px` 与有效设计全局聚焦规则 `2px` 不同，软件全局缺设计的 `var(--r-xs)` 圆角。删除正文基础偏移，在审批正文 `:focus-visible` 作用域复用有效设计的 `outline:2px solid var(--primary)`、`outline-offset:2px`、`border-radius:var(--r-xs)`。 | 初始聚焦及宽窄主题须按真实键盘模态对照，不移除焦点指示、不改变 React 聚焦逻辑。结果图虽均记录 activeElement 为“待审批操作列表”，旧驱动未记录 `:focus-visible`／页面焦点，故结果图软件无轮廓不能直接推断需业务修复；新驱动先确保同一键盘输入模态并记录 `matches(':focus-visible')`、`document.hasFocus()`，再决定是否另有产品缺陷。禁止强制样式／class 来制造相同状态。 |

UI-SCROLL-001 义务采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)／[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，规范 SHA-256 分别为 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`／`FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。适用区域为审批 Modal 唯一正文，聚焦轮廓与窄徽标高度都可能影响可见内容，须重新验证初始隐藏、hover／focus 不唤醒、真实滚轮位移、连续滚动及末次实际滚动700ms后隐藏。连续帧自身必须距首事件至少700ms且距末事件不足700ms，raw 前后均处于真实活动；保留小于1px的宽度差、焦点、文本选区、静止父 document。没有独立嵌套编辑器或业务草稿，不能声称覆盖独立嵌套场景；共享计时和正文状态不因本 CSS 修复修改。

数据结论：继续复用[审批执行事实](../DB/DB-CR107-FEAT017-审批执行事实.md)，CSS 修复无需表结构、数据迁移或权限变更。源写入释放后仅应用三处精确转换，先核对备份 SHA-256（当前 CSS `1E8C6EB604217B2F19DB11F4BEFD2D2B578344ED894E44EB741FE50FC42A5361`）并保留既有未提交内容；随后类型检查、局部差异／样式映射核验，停止本域写入，交协调层构建新候选和串行原生验证。新候选不得沿用 v14 名称冒充修后证据；旧候选下后端结果是否继承以精确未变源／构建输入另核，不机械重跑全部后端测试。最终原生四配置须保留 raw、SHA、缩放与像素裁切核对、实际全图审查和真实拒绝／批准／关闭重开结果。当前两项均未关闭，不签本 Story 或整批技术完成，亦无用户验收和发布结论。

### 10.1 源修复实施记录（2026-11-29）

协调层在2026-11-29 11:32（Asia/Shanghai）确认上一候选FEAT023完整原生执行结束并释放源写入，磁盘source GO精确限定本节CSS提案。执行上下文核对GO、ready、设计及342源／12输入后应用提案，CSS新SHA-256为`F68A2A042E9C6FFE449A7F051677FA0921A7324DCC96D7DBCEFE517E27C7E13D`，与事先提案全字节相等。最小差异仅删除`nowrap`、删除正文`-2px`偏移并添加审批正文作用域的设计聚焦规则；341份其他源、113份Rust、12项构建输入、TSX与设计均未变。

`node node_modules/typescript/bin/tsc --noEmit`实际exit0。首次写后检查因manifest反斜杠与白名单正斜杠比较失败，保留为检查器失败；随后只读规范路径核查确认唯一CSS差异，未回滚或重复写源。机器记录为`docs/tmp/CR107-feat017-final-visual-repair-v5-source-handoff.json`，含备份／提案／源SHA、最小行差异和类型检查日志。本执行上下文停止正式源码写入，未启动构建或native；待协调层统一v15候选与原生lane后，才用新驱动重新验证。此处只证明源修复与类型检查，不关闭F017-FINAL-VISUAL-01／02或声明视觉通过。

### 10.2 v15 最终原生与完整图审（2026-11-29）

§10及§10.1保留当时开放状态；本节记录修后实际结果。集成候选v15的构建时间为2026-11-29 11:38:15 +08:00，应用SHA-256 `FEF669AE6F225829299D61666D36ABE8CFD724BD2615A42191AD4268947E8740`，runner `59D788156A97C14CC9675649688EA8681088443543883D38D4976D754A91AE19`。本域仍采用v3-maint1有效设计；没有为收敛差异修改设计、后端、业务权限或700ms计时。

attempt02 `run-1795924334239`在11:52:14～11:53:55 +08:00实际采集8个同数据图对、8组动态、56张原图，0个JS异常。恢复执行上下文`/root/feat017_review_v11`逐一使用`view_image`打开16张联系图，覆盖全部56张原图，另放大查看浅色1280的设计／软件single-active两原图。**F017-FINAL-VISUAL-01／02在本次规定范围关闭**：390窄屏徽标按稿自然换行；pending及真实决策后结果的正文在相同键盘focus-visible条件下具有与设计一致的外偏移及圆角轮廓。旧v14组合及attempt01未通过叶保留，不改写历史。

UI-SCROLL-001采用§10原版本及指纹。浅／深×1280×720、390×844×设计／软件8组均已实际看见初始／hover-focus／停止隐藏、单次／连续活动显示。离线核验再次exit0：56 raw及裁切SHA一致，解码裁切像素精确、x/y缩放比例相同；活动raw帧前后active，连续帧自身距首实际事件≥700ms、距末实际事件<700ms，停止后隐藏。全部8组client与rect宽度差均为0，按钮焦点和只读字段选区保留，父document未滚动／唤醒。本域无独立嵌套滚动区或业务编辑器，不扩称编辑草稿全覆盖。

真实正式按钮与SQLite结果再次证明：关闭不决定、通知可重开；指定拒绝无派发、指定批准经本机SSH协议夹具得到succeeded，另一项仍pending。其余busy／缺失／failed／unknown映射仅沿用已明确分开的既有同源组件证据，本次不把它们说成原生重跑。数据继续复用现有审批表，无DB变更。证据及限制见[最终专项记录](../Test/REPORT-CR107-FEAT017-服务器审批验证.md#v15最终原生补采与完整图审2026-11-29)、[结果](../Test/cr107-feat017-native-v4-final-result.json)、[全图实审](../Test/cr107-feat017-native-v4-final-actual-review.json)。本批规定技术／视觉范围通过待用户验收；外部SSH、部署、全软件视觉及整批CR-107完成不在结论内。
