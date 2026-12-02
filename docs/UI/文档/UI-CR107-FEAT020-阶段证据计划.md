# UI-CR107-FEAT020-PHASE-v1 / PHASE-EMBED-v2：阶段证据计划

## 当前嵌入准入（2026-11-27）

2026-11-28 根准入复核：已实际查看 v2.2 浅520与深1100新计划、浅1100与深520当前布局，核对父容器单列／宽栏264px侧栏及保留旧事实的独立准备提示；42项／12图原始结果与当前两资源hash吻合。唯一入口路径不变，总览已登记 `UI-CR107-FEAT020-PHASE-EMBED-v2.2` 与 JS／嵌入CSS新hash，阶段唯一writer可按此版本修改本域组件。仅沿已有CR107授权修复容器适用与已知终态续审，不修改父详情布局；软件仍需同条件四配置与实际滚动／恢复验证。

2026-11-28已知旧计划续审细化为 `UI-CR107-FEAT020-PHASE-EMBED-v2.2`，包含下方v2.1容器修正。阶段passed／failed、原授权撤回／到期、旧来源失效但已有当前有效包时，显示“准备新的独立计划”；它进入独立准备态，保留旧计划／授权／运行／proof只读历史，开放当前包和新期限，重新编译后独立确认。新计划必须真实产生不同身份，不能再授权同一已结束run。任何任务started／unknown、原pending请求、持久化损坏、任务writer／stop／未收敛副作用继续阻断。v2.2仅新增这一操作和提示，不更改原方法或验收标准。`phase.js` SHA-256 `6a796c27a047ff89acfd770c11cc519edb527217f3ee877cdb806466a928d49e`，embedded.css沿v2.1，其他资源不变。设计容器与五种已知状态专项42/42、12图、0异常；[结果](../../Test/cr107-feat020-embedded-container-v21-result.json)。根总览登记后软件才采用v2.2。

2026-11-28容器细化为 `UI-CR107-FEAT020-PHASE-EMBED-v2.1`：嵌入资源按实际父容器宽度（700px门槛）继承窄版，宽容器仍264px侧栏。真实任务详情520px宽、整个窗口1280px时也采用阶段横排菜单与单列详情；父任务布局不变。只调整 `embedded.css`，SHA-256 `4c630d2785bc749927e8afa11aa6dd3c79b9812df3b8c9a583baf1af603c5567`，其余v2资源不变。设计容器验证6/6、6图、0异常，实际查看浅520与深390同窗父容器图，字段不横溢；资源及证据见[容器结果](../../Test/cr107-feat020-embedded-container-v21-result.json)。原v2截图保留旧基线，软件采用v2.1前须总览登记该hash。

当前任务详情采用 [PHASE-EMBED-v2](../仿真原型UI.html?design=cr107-evidence-phase-embedded)，原整页 PHASE-v1 保留为继承设计。新版只替代任务内外壳与逐任务决定范围：整包义务全部可查看，本任务检查按真实 Story 归属确定，其他 Story 仅查看。合成演示分别为整包30项／当前STORY-042 12项，以及当前STORY-055 8项；这些数量不固化到产品。独立确认、逐项审查、原证明导入、完整来源、分层结果、历史和 SC-P01～14 继续适用。

根本轮实际查看 v2 浅色1280×720准备、浅色390×844确认和深色390×844冻结源截图，确认整包与当前任务的授权范围区分、原文按文本显示。设计动态/状态检查为132项、104张图、16组动态、0异常，完整原始结果应保留数组与图路径，不能只以汇总数字代替。资源 SHA-256：index.html `eec64484d9d1326ea5c90b5f8f6de0816b060d1b8c08f120133d52ac9d5826fc`；phase.js `70b3bcb4a26fa9874db4ba7525c81ddd5caa5fab81936036ae7885a5df91a4be`；embedded.css `b4e087ea82d5b0f91594a1abfef8278886d6069962c6e4578ddc70e99359b555`；phase.css及冻结tokens/scrollbar沿用本说明旧指纹。准入依据仍为CR-107开发授权。

实现位置为 `src/modules/projects/TaskEvidencePhase.tsx` 与本域CSS/适配器；按稿保持264px阶段侧栏和主详情、各受检/计划/义务/结果/历史区及模态，演示控制不进入产品。FEAT-019 仅将组件作为 TaskExecutionDetail 内旧独立验证的前置兄弟块，设计审查不受 worker.artifacts 条件限制；其余任务详情沿用有效设计。UI-SCROLL-001 沿用700ms及现行规范hash，适用阶段详情、侧栏（实际溢出时）、完整义务、来源/历史、弹窗和textarea。正式软件须以同视口/主题/数据/状态实测滚动与成对目视；目前软件尚未符合设计，不据本准入报告软件完成。

- 日期：2026-11-27（Asia/Shanghai）；状态：可操作设计已制作并完成本域设计验证，待主协调审阅和统一登记；正式软件未接线、用户未验收。
- 唯一 Feature／责任上下文：`FEAT-020`／`/root/feat020_evidence_phase_design`。唯一可写工作树 `D:/work/NestCraft-cr107-integration`，主树只读。
- 授权：[CR-107](../../PRD/CR-107-Agent能力闭环开发授权与范围.md) 用户原话「可以，就这么干，授权你开发」；本受检设计包限定只写本域设计资源、说明、设计 QA 和交接，不写正式源码、task-verification、共享入口与总览。
- 需求单源：[STORY-042](../../Plan/Story/STORY-042-自动验证集成与有限返工.md) AC-01～03／08～10、[STORY-043](../../Plan/Story/STORY-043-批次交付与验收依据.md) AC-02～04／07～10、[STORY-055](../../Plan/Story/STORY-055-设计覆盖与视觉证据门禁.md) AC-01／03～08。契约：[纯证据 LLD-v1](../../LLD/LLD-CR107-FEAT020-纯证据计划契约.md)／[验收矩阵](../../Test/TEST-CR107-FEAT020-纯证据计划契约.md)。本说明不修改 AC 或宣布原行为通过。
- 当前内部资源：[evidence-phase/index.html](../evidence-phase/index.html)。唯一公开入口仍为 [仿真原型UI.html](../仿真原型UI.html)；根协调需注册 `design=cr107-evidence-phase` 并维护总览，本包不新增并列公开入口，未注册前不得软件接线。
- 视觉继承：现行 [独立验证 UI-v2](UI-CR107-FEAT020-独立验证与交付评审.md) 的任务详情／卡片／32px控件／浅深主题。tokens 和滚动脚本复制到本域冻结，避免运行中的共享修改导致设计漂移；逐文件 hash 以最终 [设计结果](../../Test/cr107-feat020-phase-design-result.json) 为准。

## 1. 页面与操作

任务详情提供设计就绪审查、产物验证、集成审查三个阶段。设计就绪审查的受检对象只有真实需求／设计／AC快照，`artifactRevision / parentWorkerReceipt / consumedBaseline` 为空，不出现虚构实施进程、代码产物或成功回执。产物验证绑定原 producer 的当前已结束 worker 回执、已封存候选、原实施计划和消费基线，候选不必先 succeeded 才能进入验证。集成审查需要真实受信集成记录、实际验证基线和消费快照；当前提供者缺失时明确阻断，不使用任意 HEAD、虚拟修订或合并演示伪装就绪。

准备计划只编译只读输入。确认弹窗展示 exact scope / plan、来源、完整义务与方法、无业务写权限、当前 Task guard、独立截止时间；明确勾选且期限有效才确认，确认后另行开始。确认与运行分开；CR107 开发授权不自动替代本计划的独立确认。撤回要求填写原因，未运行的设计审查撤回后不可继续提交，活动命令撤回后等待真实停树证明；unknown 不提供重放或新请求绕过。

每行同时展示阶段方法／决定与原行为方法／结果。designGate 的 `human:readiness` 检查规格是否可观察、边界与方法是否完整；原 command / visual / manual 方法保留，原行为没有证据就标未运行。逐项真实主窗口决定需要实际观察与结论，留 decisionRef / reviewer / 来源 / 方法 / run修订；缺项和阻断 Finding 不放行。命令证明只读，由原受信 verifier 结算，人工窗口没有上传 JSON 或签 command passed 的入口。视觉表单展示双方版本、视口、主题、缩放、夹具、环境及三组成对动态资源，缺侧图、条件不符、开放差异或能力缺失不可通过。

结果分别列 `stageConclusion`、原行为 AC、技术交付、Story 验收与发布。设计阶段 30 项就绪审查通过时，原行为仍为 0/30 未运行、Task 不技术结算、Story 未验收、未发布。产物阶段只给原交付服务提供 assessment，不绕过原完整义务、最终差异与集成回归门槛。

## 2. 场景与状态覆盖

| 场景 | 资源情景／操作 | AC／验收矩阵关联 |
| --- | --- | --- |
| SC-107-E20-P01 | 设计快照准备、真实来源与空业务字段 | 042-10，055-01／06；EOC-01／02，N05 |
| SC-107-E20-P02 | 原候选产物绑定与验证前未 succeeded | 042-01／02／03，043-02；EOC-03，N06 |
| SC-107-E20-P03 | 集成基线／消费快照缺失明确阻断 | 042-06／07／10；N07 |
| SC-107-E20-P04 | missingSource / sourceDrift / missingSpec，全集保留 | 042-03，055-05／06；N02／03／12 |
| SC-107-E20-P05 | 准备／未确认／确认弹窗／有效期限／无写权限 | 043-03／04，055-01；N04／13 |
| SC-107-E20-P06 | pending 与逐项观察／待决定／失败／阻断 Finding | 042-08／10，055-08；EOC-02，N08 |
| SC-107-E20-P07 | commandPassed 的精确方法、绑定、完整性与只读主体 | 042-02，043-09／10；N08／10 |
| SC-107-E20-P08 | visual 三组动态成对资源／visualIncomplete 缺侧图 | 055-03／04／07；N09 |
| SC-107-E20-P09 | failed / blocked / unknown，失败关闭且禁止重放 | 042-08，055-07／08；N10／11 |
| SC-107-E20-P10 | revoke / revoking / revoked / expired，不回退旧记录 | 043-07，055-05；N04／10／12 |
| SC-107-E20-P11 | stagePassed 原行为未运行、Story 未验收、未发布 | 043-03／04／08，055-08；EOC-02／07 |
| SC-107-E20-P12 | history 旧 passed 失效且保留原因，不计当前 | 042-03，043-07，055-05；EOC-06 |
| SC-107-E20-P13 | noPermission / loading / empty / error，只读重试 | 043-09，055-08；N13／14 |
| SC-107-E20-P14 | 浅深 1280×720 / 390×844，列表／弹窗／输入滚动 | UI-SCROLL-001；055-03／04／07；N09 |

选择阶段、当前选中、未选择／禁用、展开来源、确认取消／关闭／Escape、空输入、缺决定、失败与终态均包含在可操作稿。当前不设计新返工内核、写回验收、生产合并或发布动作；这些仍由现行原交付域处理。

## 3. 完整分母与情景来源

本页固定合成工作包：STORY-042 的12项、STORY-043的10项、STORY-055的8项共30项义务，全部必需；STORY-045 在演示 Feature 处置清单中标延期，不静默移除。原标准标题为仓库文档摘录／简述；方法、版本、hash、Task、回执、授权、日志和决定为不可执行合成 DEMO，不能用于真实义务编译或行为验收。真实服务必须读取全部当前来源，按主体范围重建完整分母，不能把此演示数组当生产 manifest。

视觉表单的 `preview-*.svg` 是明确标识的合成资源结构样例，设计／软件列都标仿真。它们不是设计与正式软件的成对证据，也不标识真实视觉通过。仅用于让设计评审者查看成对资源、条件、缺侧图与决定表单的状态。

## 4. UI-SCROLL-001工作包义务

必读 [UI-CR049-v1](UI-CR049-滚动条按需显示.md) 与 [CR049](../../PRD/CR-049-滚动条仅在滚动时显示.md)。读取 hash 及本域 script hash 登记在最终结果。沿用实际滚动着色、最后滚动700ms隐藏、hover/focus不唤醒、固定原生宽度，禁止 overflow:hidden 禁用正文或重绘输入。

适用区域：主详情、完整义务列表、展开来源列表、历史列表、确认／评审弹窗正文、确认全集子列表和 textarea；超长命令证明有独立原生滚动，视觉图是同文档 img，当前无 iframe／原生插件。1280和390分别检查嵌套隔离、连续滚动、初始与停止、编辑文本／焦点／选区／宽度。侧栏宽屏目前无溢出，窄屏仅阶段菜单无滚动；不制造横向溢出。测试使用隔离 Edge profile 和真实原生键盘／滚轮输入，不使用隐藏滚动条参数、测试隐藏 CSS 或以几何代替目视。软件动态对照需后续实施包另做，不由本设计通过数替代。

## 5. 实际验证与准入

最终本域检查 **338/338通过、140张截图、0页面异常**，Edge headless `158.0.4370.33`，浅深1280×720／390×844、100%缩放；实际执行 `node docs/Test/verify-cr107-feat020-phase-design.mjs`。逐项核对26情景、30项分母、独立确认／期限、30项实际演示决定闭环、命令只读、视觉缺侧图拒绝、撤回／unknown；动态检查正文、义务、来源、历史、弹窗、确认全集子列表和textarea，固定宽度与编辑保持。代表性动态序列及浅深窄屏弹窗已目视，发现品牌路径、窄屏视觉弹窗摘要压缩后修复并复跑。

正式功能、完整真实来源编译、独立权限／命令／恢复／数据库、真实 Tauri/WebView2、软件成对视觉与用户验收均未验证。2026-11-27主协调已查看浅宽实际滚动、浅窄确认、深窄成对资源和浅窄阶段通过代表图，并核对当前资源指纹；已在唯一入口登记 `design=cr107-evidence-phase` 和共享总览。本次采用 `UI-CR107-FEAT020-PHASE-v1`，SC-P01～14与UI-SCROLL-001按本节覆盖作为后续软件准入基线；实现文件和同条件对照计划须由正式UI执行包逐项登记，不能据本登记声称软件通过。详见 [正式设计验证报告](../../Test/REPORT-CR107-FEAT020-阶段证据设计验证.md) 与[原始结果、源／资源hash和图路径](../../Test/cr107-feat020-phase-design-result.json)。

本域冻结资源：HTML `0389aa53d7b88bf8a803a88e6f9f398db7ef5dee6269d46804c0bbdb4f59dfb7`；CSS `69f83498ff169bd57f5d99b21cd0080eb85511462b9d1ea1ac3f08ca103def39`；JS `22950a82b562ab77c7a011dc63c8fbab239b094547443bae7bb4e32fb3ff8195`；其余资源以原始结果为准。UI-SCROLL源hash：规范 `b614ae94cde47545fc7240145b942d64567331d7f74aa59fd4982051f0f7b67e`，CR049 `fa02ffc64e7a51e024e8b4e2122aff70d82d7615ff3fdbfac640fa4e6a6fbee2`，本域冻结scrollbar.js `5ae610f77e22b6a16a355ccdfe3dda18e5dd0b4a19ffac4ae857ff08f70f0e71`。

## 2026-11-28 真实投影合同场景 v2.3-CONTRACT（待根总览登记）

现行EMBED-v2.2完整离线情景继续保留，不被本新增variant覆盖。新增可操作场景为同一内部资源 `embedded/index.html?projection=contract&fixture=pending`，唯一公开入口仍不变；它依据已经确认的evidence-only-v1 API／LLD合同表达产品可取得的精确字段，避免把演示title、虚拟方法或延期样例硬编码进软件。

- SourceObligation只带真实ID、owner、适用性、源/item hash、basis及原行为方法；本任务行显示ID与原方法、阶段固定 `manual:specification-readiness-v1`，逐项弹窗显示实际StageCheck.expectedRef与inputBinding。没有title时不猜测，用户仍可在原授权下读完整冻结源。其他Story行保留精确ID/owner/方法及只读范围。
- 计划、scope、sourceHash、原proof和历史采用完整可信身份；长值自然换行，不折成伪造短ID。版本/截止时刻可随业务数据变化，成对验证必须固定同一夹具值。历史保留原plan/auth/run，已知终态独立新计划不能抹去原记录；unknown及pending仍禁止新请求。
- 演示顶栏、情景notice、虚拟延期Story和合成Feature标题不进入产品；产品详情在标题后的actions区提供“刷新只读状态”，不触发运行或重放。来源缺失、错误、无权或新准备的实际提示仍在详情中独立展示。
- 操作文案按原有效稿：准备阶段计划、核对并确认计划、开始逐项审查／开始复核原证明、撤回独立授权。原行为/阶段结论/技术交付/Story验收/发布分别显示，枚举中文可读；started人工阶段标待决定，原AC未运行不被描述成已完成。
- 确认与逐项弹窗采用真实受检字段、完整Task/包分母、无默认通过、独立决定依据、开放Finding。人工不能签命令或视觉；产物仍只导入精确原受信证明，不使用本variant创造原证明。

本variant先设计后实际检查：独立Edge离线QA24项／30张图／0异常，四主题/宽窄及520父容器的双分母/fixed方法/无横溢、人工未预选与Finding、Escape、确认分母及独立同意、已知failed新准备。已实际查看浅390人工表单、深520顶部、浅1280确认图。UI-SCROLL-001沿原冻结资源700ms，此QA未代签动态软件；正式组件完整动态及同数据成对目视继续。

资源SHA-256：index.html `05e76783ebb1e5d78ad04ccfff82281e825e1c1681042701a7654c452a3f67bd`；新增contract.js `869c31dd9b74317c39c07cc2e5c655a850c87756387166feac1cb315230c66d5`；phase.js与embedded.css仍为v2.2已登记hash。正式准入须根先总览登记本variant/hash；不要把本QA当软件视觉通过。

v2.3-CONTRACT最终设计扩充核对：产物原证明只读和无集成基线已补齐，QA最终42项／42图／0异常，实际查看深390缺原证明。contract.js最终hash B54112E83A75405BBACA90FCD1542F07949C97EEF2E6DFA7A7EA603D17269DBC，替代本节869C31中间hash。其它hash不变；源此刻冻结待根登记，软件成对/动态未代签。

v2.3-CONTRACT最终目视小修再核：状态badge不叠套、适用性显示“必需”；完整设计QA42/42图/0异常再次通过，contract.js最终79818509C2015B3113005AF106701AA0E3EFE995546080E4103A5289C84BF3C6替代B54112中间值。资源停止写入，根按此最新指纹登记。未放行软件视觉。

### v2.3-CONTRACT 根准入登记（2026-11-28）

根已核定最终HTML 05E76783...、contract.js 79818509...、phase.js6A796C27...、embedded.css4C630D27...；设计42检查/42图/0异常。已实际view_image查看浅390 manual、深parent520 top、浅1280 confirm、深390 visualIncomplete-proof，完整分母、精确方法、未预选及Finding、独立确认、缺原证明禁导符合合同。唯一公开入口新增projection=contract及本域fixture透传，共享索引登记新合同版本；原完整v2.2保留。软件允许采用data-ui-version UI-CR107-FEAT020-PHASE-EMBED-v2.3-CONTRACT并继续同数据动态/目视；不据设计通过签软件通过。

### v2.3-CONTRACT 独立同数据样例载入准入（2026-11-28）

为原生同数据成对验证，新增独立离线snapshot.js安全纯JSON加载器，保留原contract/phase情景；不导入软件资源，不调用网络/IPC/业务写。依据CR107-native-phase-ui-v3-design-contract.md传入明确合成隔离投影，字段全部安全文本，坏schema拒绝；样例数据载入不改变已确认布局/交互。设计侧150检查/96同数据成对图/0异常；根实际view_image查看浅1280-ready、深390-pending设计。根核真实HTML ACE0C571D1BFA6F7C6A1E1F82A13DB42E7B6DF6C45B8821CD0844C89CE91D5AB、snapshot.js F1ABE94FE482095BB3E85C0C909CF820BF3D7466C1B9BDFD0F83553DD4CB4C74；contract.js79818509...、embedded/phase.js6A796C27...、CSS资源保持。共享索引同步后准入解除，原生v3可使用冻结loadSnapshot；软件/原生动态成对与逐图目视仍需实际验证，不把设计QA冒称原生通过。尚未准备计划时source/obligation零是投影真实状态，不以合成30补数。

## v12只读精确样例载入增量（待根登记采用）

新增独立离线snapshot.js的loadSnapshot纯JSON入口，仅显式隔离合成数据，不读生产、不fetch/IPC/存储/业务写、不导入产品代码或CSS。scope/计划/check归属/预算/模态严格核验，正文安全文本，原方法/完整分母/原历史保留；原contract.js798185和CSS冻结不变，load(mode)全情景保留。完整QA162检查/96同数据成对图/0异常，实际查看浅390人工、深520父、浅1280确认、深390安全正文；夹具明确合成，不代签main宿主原生。准确采用指纹与源见[本域验证结果](../../Test/cr107-phase-snapshot-v12-result.json)；根共享总览登记后供原生同数据设计使用，软件与原生最终验收仍独立记录。

### 2026-11-28 11:23 根最终加载器指纹复核

snapshot.js 的 F1ABE94...为中间设计，最新严格校验增量采用 FDC03F23BECA8F529FEAFCA59404EBEEEBC1ED642D8920CD97F76A3E58FAF12A；HTML ACE0C571...、contract79818509...及样式保持。最终设计QA162检查/96同数据成对图/0异常，根实际查看浅390人工模态与深520确认模态，人工未预选与独立确认门禁均可见。根共享总览同步登记，最终冻结loadSnapshot准入解除；本段替代上方150检查/F1ABE94中间指纹，原生同候选尚待实际执行。