# WP-BUG052：CLI 会话保序与最终交付修复

- 日期：2026-12-08；来源：[REPORT-024](../Test/REPORT-024-CLI会话总结与事件顺序严格审查.md)，BUG-052-01～04及R01。
- 用户正式授权：「授权编码修复这些问题」；随后批准实施计划，并明确「不要创建新的会话，只允许创建子智能体」。本次以当前协调会话下的隔离子智能体执行作为AGENTS §7.2.1独立产品会话规则的明确例外，不改规则正文、不创建或分叉产品会话。
- projectId：`0df143b3-04ac-4bcb-8e11-dbbaaf106253`；工作区main、HEAD `2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`＋既有未提交改动。各writer编辑前复核差异和指纹，不重置、不覆盖他人成果。
- 交付范围：设计、正式源码和隔离验证；不替换便携exe、不读写真实会话／凭据、不调用付费供应商或真实SSH、不提交／推送Git。

## 1. 责任及顺序

| 责任 | 独占文件／片段 | 当前阶段 |
| --- | --- | --- |
| 设计子智能体 | UI/chat-review-cr122/index.html、prototype.js及必要局部样式；UI-CR122中的BUG052增量 | 补可查看场景和版本，未放行正式UI修改 |
| FEAT-011子智能体 | chat.rs、chat_codex_dispatch.rs、codex_child_dispatch.rs、ChatPanel.tsx相关消息片段、api/index.ts ChatEvent片段及本域测试 | 固定契约／准备测试，等设计ready |
| FEAT-012子智能体 | subagent.rs仅Sink/Grok解析片段、sessionRuntime.ts、SubagentPanel.tsx及本域测试 | 准备方案／测试，等设计和合同 |
| FEAT-010子智能体 | MessageList.tsx消息模型、轮次隔离配对及final展示、本域测试 | 待合同和设计ready后派发 |
| 主协调 | 本工作包、共享导航／入口／总览、受检集成和结果登记 | 不跨Feature直接改软件 |

CR144-FEAT025正在修改subagent.rs及ChatPanel对账片段。BUG052 writer须先核查其最新差异、有效范围及停写交接；活跃文件不得并发整文件覆盖。可先完成不相交文件及独立补丁，正式集成保留CR144权限快照、续接重验、撤回对账入口等新成果。原文件行号只作定位，最终以实际版本及hash为准。

## 2. 工作包义务

| 稳定项 | 源／目标 | 实现与验证义务 |
| --- | --- | --- |
| BUG-052-01 | STORY-062 CR068-04、CR076-03/05/06；STORY-032 | 回执确认原位；不在final后制造新调用；多目标保持真实派发顺序；冷重开一致 |
| BUG-052-02 | STORY-032、STORY-062 | Claude native parent调用锚点／轮次持久恢复；live→snapshot不靠timestamp插到尾部 |
| BUG-052-03 | STORY-080 CR122-02/03 | Grok子CLI正文／思考块边界，text→tool→text不吞并，增量和snapshot只确认同块 |
| BUG-052-04 | STORY-032、STORY-080 | Codex thread跨轮恢复、新执行代次、清旧输出与旧代迟到隔离；保持防重复／同代终态保护 |
| BUG-052-R01 | STORY-062、STORY-080 | 配对限本轮／调用／代次；双轮复用toolId反例，不跨轮匹配第一条结果 |
| FINAL-052 | UI-CR034消息v2、UI-CR141 | 模型最终正文独立身份并持久化；折叠外唯一，不提升任意中间正文；host摘要来源与错误停止事实保留 |
| ID-052 | CR124检查点幂等 | 不重排已归档segments使msg-{turn}-{index}身份错位；父轮顺序与子事件局部sequence分离；时间用于时间含义 |
| UI-SCROLL-001 | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) | 主消息／长工具输出／子详情：初始隐藏、实际滚动显示、连续重置、停止700ms隐藏、嵌套隔离、悬停不唤醒、保宽及草稿焦点选区；需动态设计／软件证据 |
| COMPAT-052 | 现有平台runtime／旧历史 | 平台作为保留基准；旧历史缺字段有限兼容、不猜final、不批量回填真实数据；不改业务权限 |

滚动源沿UI-CR049-v1 SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`及CR049 SHA-256 `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66`，实施者须复读原文及核对实际源；源变则更新采用版本，不以摘要放行。

## 3. 选定方案与数据结论

复用现有turnId、metaJson、parentToolCallId、generation、sequence、eventId、Sink::text_event、pushAgentEvent、subagentMessages、buildBlocks和检查点upsert。主流补稳定块身份及final语义；子卡按可信调用锚点保序，末次回执只确认原调用。Grok工具前后独立文本块；Codex每次续接明确推进子运行代次，与本地主流generation区分。

优先扩充既有JSON元数据，不新增DDL；原生线程跨轮最小身份恢复的最终位置由FEAT011回报后登记。本次不授权迁移／修写真实历史。错误／停止／未收齐不伪造总结或完成，保留现有宿主回报与审批原因。

具体跨包字段合同收到后在本节追加，未固定部分不得靠各自猜测接线。

## 4. 验证与状态

复用CR124幂等和原生collaboration测试、CR122子消息归一化、CR131隔离CLI宿主和CR141正式组件夹具，补每项失败反例。前端TypeScript／Vite、Rust检查及相关回归，真实安装CLI配本地确定性服务和隔离数据验证；浅深／宽窄／展开折叠／切换重开／新进程回读与草稿选区、实际滚动动态验证。当前模型不支持图像输入，不能用DOM代签视觉；需合格图审或保持该项未验。

初始状态：设计和合同准备中，正式代码未由本包修改，测试／构建／界面验证未执行。各阶段实际结果追加，不将计划写成通过。

## 5. UI-BUG052-v1实施准入与合同冻结

2026-12-08：采用[UI-CR122 BUG052局部版本](../UI/文档/UI-CR122-子智能体与会话展示调整.md#bug-052cli-保序与最终正文2026-12-08局部-ui-bug052-v1)，五类场景SC-BUG052-01～05及异常收尾已具有可操作资源。index SHA-256 `5c4e9032edcc2ea9b9e6d406e0d133f146c25091f5d3513e42310785746f1087`，prototype `563b85eb92c7cbc5066d68dbef66b5cc39bfbc52daf9fe4a1df514cce4437a75`；CSS及scrollbar继承有效版本，样式未变。主代理使用官方IAB实际DOM快照独立核对五场景选择、操作控件和SC01折叠外唯一模型final。唯一入口已透传scenario/theme，设计总览已登记。

本次受影响行为范围和状态覆盖足以指导按稿实现，**放行三个Feature子智能体在各自文件所有权内实施**。此为实现准入，不是视觉验收；图像输入不支持、其余交互和动态滚动仍未验，必须在软件交付列明，不能以DOM代签视觉。用户已批准修复且明确维持原外观，无需等待新的风格决定。

合同采用[FEAT011事件与归档契约](LLD-BUG052-FEAT011-事件与归档契约.md)：父位置messageSequence与子sequence区分；turnId严格隔离；isFinal/finalSource与done.finalMessageId；system/nativeSubagent投影同live稳定ID；Codex本代parentToolCallId与origin*分开。原生receiver不落前端可见raw引用，按现有sha2和绑定指纹生成不透明恢复键；fresh不恢复旧绑定。

共享文件实证：既有CR144-FEAT025执行会话查询返回idle、archived=true，updatedAt=2026-12-08T09:42:04.140Z，当前无执行writer。BUG052据此串行承接subagent.rs仅Sink/Grok片段和ChatPanel消息片段，编辑前复读最新源，保留全部CR144权限及撤回入口改动，不全文件恢复或格式化。

修前实际红例已得到：FEAT011核心7项2通过5失败；FEAT012运行态9项4通过5失败、Grok真实切片5项2通过3失败；FEAT010组件红例正在收敛。隔离Grok提案5/5只证明提案切片，不代表正式软件已修。

## 6. 实施与集成检查点

- FEAT010已实施并停写：显式final、native持久投影、同轮调用配对、卡片原位、旧runtime只读入口隔离；最终17/17定向通过。FEAT012首轮24/24及正式Grok切片5/5、TypeScript通过，现按独审补结算事件代身份和重复hydrate去重／水位，修后需新证据。
- 主代理阶段组合49/49定向通过、TypeScript退出0，日志`docs/tmp/bug052-front-tests.log`／`bug052-tsc.log`。该证据为当时源码；后续writer变更需受影响复验，不代签最终整包。
- 原FEAT011 writer已停止于中间源交接，正式代码不可冻结；唯一恢复子智能体承接同Feature文件（无新产品会话）。后端结构候选已有append-only子卡、绑定摘要恢复、final及桥确认，API／ChatPanel消息接线与独审旧wait代次冻结仍在收尾。
- 官方IAB可确认设计初始DOM和唯一入口；组件页面绑定／URL已确认，DOM与节点／点击操作多次超时或Internal error。后经单独官方evaluate读取readyState/title成功，只能进行明确标注的数据管线检查，真实点击、动态滚动和图审仍未通过。未切换非官方浏览器绕开。
- 第一次统一cargo check在共享锁等待期间因源尚编辑由主代理停止，未计通过；后端结构ready后重启`cargo check --locked --offline --manifest-path src-tauri/Cargo.toml --lib`，结果待实际完成。没有停止其他会话的编译进程。
- 隔离CLI采样子智能体仅可访问127.0.0.1确定性上游、全新home/profile/temp并拒绝外部代理，不读用户配置／凭据；真实样本与生产parser回放分别记录，不将合成上游冒充真实供应商质量。

## 7. 本次最终交付检查点

本次源码writer均已停，指定BUG052修复已实施，状态验证中。[正式验证报告](../Test/REPORT-BUG052-CLI会话保序与最终正文修复验证.md)为实际结果入口，不用初次审查或本工作包阶段计划代替。

- 通过：前端模块／runtime／详情和选择保护53项、FEAT011实际函数15项、ChatPanel函数9项；正式组件纯投影13项；官方IAB真实startSend/mockIPC/publish新合同9项及旧platform含host／保存拒绝／快照拒绝9项。TypeScript及最终Vite构建通过。真实Claude工具stdout在冻结父／子生产parser回放通过。
- 当前Sink/Grok源码切片5/5；最后subagent.rs发生并行权限漂移，9个其他源未变，独审核实Sink/Grok文本未变并由主代理复跑当前源。原／新hash及限制见报告，保留权限改动，不称全部源码未变。
- 失败／未完成：最终cargo check缺外域platform_agent::request_cli_builtin_approval，不能构建统一桌面候选；Codex／Grok真实工具闭环采样失败，时限／被拒外联尝试保留；原生冷进程、真实输入／展开、动态滚动、完整视觉及用户验收未验。浏览器管线null最终态未执行，已有纯函数覆盖不能代签。
- 无新增产品会话；没有替换便携exe、提交／推送或修改真实数据。CLI采样进程已清理，无残留。仅本地设计／组件预览服务可继续查看，不执行真实业务。
- 下一步：外域审批接口闭合后新统一候选复验，再由具备图像能力的验证者补同条件设计／软件与UI-SCROLL-001动态证据，确认三种CLI实际闭环及原生重开；未齐不标Story已完成。



