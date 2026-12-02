# FEAT-020：阶段证据主窗口接线

- 更新：2026-11-28（Asia/Shanghai）。身份 `NestCraft@D:/work/NestCraft + FEAT020`，本域执行上下文 `/root/evidence_host_close_v3`，唯一可写工作树 `D:/work/NestCraft-cr107-integration`。
- 授权：[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)，用户原话「可以，就这么干，授权你开发」。关联 [STORY-042](../Plan/Story/STORY-042-自动验证集成与有限返工.md) AC-01～03／08～10、[STORY-043](../Plan/Story/STORY-043-批次交付与验收依据.md) AC-02～04／07～10、[STORY-055](../Plan/Story/STORY-055-设计覆盖与视觉证据门禁.md) AC-01／03～08。
- 继承：[纯证据契约](LLD-CR107-FEAT020-纯证据计划契约.md)、[阶段证据数据](../DB/DB-CR107-FEAT020-阶段证据计划.md)。本包只修改宿主/API，不修改任务、worker、业务文件或验收状态。产品UI由[PHASE-v1](../UI/文档/UI-CR107-FEAT020-阶段证据计划.md)和独立界面执行包约束；本宿主/API没有用户可见布局或滚动区域，UI-SCROLL-001不适用。

## 1. 问题与边界

阶段证据服务必须进入真实桌面宿主，不能用内部函数测试代替用户可完成的操作。当前后端服务提供真实源快照、独立授权、阶段结论和原可信证明导入；主窗口封装负责受信窗口身份、数据库连接、严格任务归属以及稳定输入输出。原实施命令/独立验证命令仍走原服务，阶段证据接口不启动进程，不签原行为通过或Story验收。

正式文件：`commands/execution_evidence_host.rs`、`commands/mod.rs`本模块声明、`lib.rs`本模块启动及11条命令登记、`src/api/index.ts`本域类型与调用。其他未提交变更保留。

## 2. 连接、身份与恢复

所有操作进入`spawn_blocking`，使用现有数据库独立连接；普通查询设置SQLite `query_only`，不占用全局连接长锁。写操作只从真实main窗口构造`TrustedEvidenceActor`；客户端不能提供actor、根目录、输出文件或证据结果JSON以取得额外权限。其他真实应用窗口仅取得只读reader，返回`canOperate=false`。

证据根由当前进程实际应用数据根下`execution/evidence-only`派生，业务根由authority读取。确认才允许创建受管namespace；查询和现有运行操作使用后端`open_read_only`检查存在且独立的目录。普通get不创建schema或执行恢复，不把缺目录解释成可运行。

真实desktop setup在worker单宿主锁成功后一次执行schema追加与中断run恢复；同进程重复初始化不重复恢复，新宿主启动才将旧started保守置unknown。stdio和普通数据库打开不进入该setup。初始化失败不设置完成标记，允许有依据的重试；不得静默跳过迁移错误。

## 3. 接口与当前性

11条`execution_evidence_*`命令为get、prepare、confirm、start、append、import、settle、query_plan、query_run、revoke、read_source。prepare输入从真实scope/current package构造，confirm重新生成并比较plan/binding/fence及用户决定，start保留独立requestId。后续动作轻量校验project/task/plan/run/auth实际关联，再由后端复查源、授权、方法与runRevision CAS。

get采用后端有界task投影，保留完整来源、阶段check与原义务、当前授权、run/history及可导入原证明身份/结果。坏计划、缺schema/store、旧源和未知状态保留具体诊断；单条损坏不会伪造通过。原failed/not-run/unknown证据可追溯导入，完整性/绑定失效仍拒绝。集成提供者缺失明确`INTEGRATED_BASELINE_UNAVAILABLE`。

read_source只返回当前授权所绑定的精确封存字节，撤回、过期、换任务和源漂移后拒绝；历史metadata不开放历史raw正文绕过。revoke只轻量核对归属后幂等撤回，无需昂贵投影或当前源有效。原阶段服务不停止独立producer/verifier运行，也不将其停止状态伪签。

API类型准确区分design快照与sealed产物subject；project/task和request/plan/binding/authorization明确传递。响应丢失显示unknown并保留原key，由产品UI对账，不自动换key重放。阶段通过、原行为AC、技术交付、Story验收与发布分别返回。

## 4. 验证义务

| 编号 | 本域必须验证的结果 | 方法 |
| --- | --- | --- |
| H01 | 非main没有操作权，只读reader不构造写actor | 类型/入口检查及最终真实窗口IPC |
| H02 | 交叉project/task/plan/run/auth拒绝 | 临时SQLite实际scope与服务流程 |
| H03 | 查询不建schema/目录/恢复或改变业务记录 | query_only连接、目录和数据指纹前后对照 |
| H04 | startup恢复一次，失败可重试，重复初始化不干扰新started | 独立初始化状态与真实SQLite恢复 |
| H05 | confirm/start准确hash/fence、独立授权、CAS及request幂等 | 真实源fixture服务流程 |
| H06 | revoke重复幂等、源失效仍可撤回、错误归属拒绝 | 原授权/事件/run真实数据 |
| H07 | current raw源读取绑定原授权及精确字节 | 实际文件、撤回/过期/漂移负例 |
| H08 | 全义务和阶段/原AC分层 | task/plan projection与已审proof |
| H09 | 原证明精确导入，客户端不签command/visual | 后端候选正反回归与宿主输入边界 |
| H10 | 重启unknown不重放、迟到proof拒绝 | 真实恢复/CAS/run操作 |
| H11 | 11条command与setup仅真实desktop登记 | 注册检查及最终原生IPC |
| H12 | serde/API字段、subject判别、unknown嵌套字段拒绝 | 精确类型/解析及前端静态检查 |

本域测试不能替代产品UI、真实Tauri IPC、最终桌面整库或用户验收。报告逐项列实际结果，未执行项保持未验证。没有生产部署/外部服务调用。

## 5. 阶段组件受检续接 v8（2026-11-28）

本域阶段组件 writer 为 `/root/phase_complete_v8`，仅 `TaskEvidencePhase.tsx`、`evidencePhaseRecovery.ts`、`evidence-phase.css` 与对应设计／验证资源；不改宿主/API/父详情/原独立验证组件。DB复用[阶段证据计划](../DB/DB-CR107-FEAT020-阶段证据计划.md)，本包不新增业务表。

首次启动在同任务 Web Locks 独占段中重新读取journal、验证无pending/同计划原授权请求，create-only保存并回读精确六元组后才发IPC；收到合法run再按原pending身份条件更新。跨视图存储事件同步锁定，另一视图不能覆盖原请求。环境不支持锁、存储失败、坏记录、旧身份变化或回执缺可信字段时失败关闭。丢ACK仅按精确五元组读原run，null或异身份保留pending，unknown不放行；记录解析拒绝额外字段和不合法状态，resolved原run保留。

独审FIND-EVIDENCE-UI-01归本域修复：旧终态或旧源失效不能再授权同一run；先在有效UI增加独立新计划态，再选择当前有效包/新期限并编译。旧plan/auth/run只读历史保留，任务级started/unknown、pending、writer/stop/副作用继续阻断。新准备返回与任一既有hash相同则拒绝，不能借重复授权伪装新尝试。

UI采用[阶段证据设计](../UI/文档/UI-CR107-FEAT020-阶段证据计划.md) EMBED-v2.2，含容器v2.1。根登记总览后才软件按稿修复：宽容器264px侧栏，实际容器≤700px继承横排阶段与单列详情，真实父520px不改父布局。动态覆盖主详情、溢出侧栏、完整义务、来源/历史、模态与textarea，使用原 `installScrollbarReveal`；规范/CR049 hash与 UI-SCROLL-001记录在本域检查点，最后scroll700ms隐藏、focus/hover不唤醒、保宽与编辑保持。真实组件功能/恢复用合成IPC明确标识；设计/软件同条件截图、动态序列及实际目视另留结果，不冒称Tauri或用户验收。

### v11 视觉核对修复依据

本域实际成对目视发现继承的全局base标题/p行高与冻结稿不同。组件显式隔离自己的标题字重及p/标题行高，恢复有效UI的1.6行高与标题700，不改共享主题。动作label和结果枚举中文沿原正确稿；valid unstarted计划不显示无关新准备入口，已知终态/失效/撤权/到期独立新计划按v2.2保留。新增v2.3-CONTRACT只解决真实ID/expectedRef/fixed方法与示例旧合同差异，设计先QA/目视/hash/根登记，软件再采用；本域不改API/DB/后台。

### v12最后成对目视修复

同稳定源码36功能/78动态/72模态对自动检查通过后，实际查看父520原证明对发现：容器查询将页面单列facts规则继承进脱离父页布局的690px原生模态，使正式模态变成单列而有效设计仍为双列。只收窄@container选择器到.ep-detail内facts/resource-pair/panel/h1，模态仍按真实视口的既有@media规则处理；390窄视口保持单列，1280视口中的520父页面单列但独立690模态双列。此处修软件符合已有效设计，不改可视设计/业务/共享CSS。修后重跑所有受影响同源码动态和模态成对验证，原v12首轮结果保留诊断，不能作为修后证据。

### v12隔离只读样例载入设计

根明确授权补设计loadSnapshot纯数据入口，供最终原生同数据视觉验证；白名单设计资源snapshot.js/index.html与本域QA，保留原contract.js现行798185和load(mode)完整情景。独立脚本只接受cr107-native-design-fixture-v1及隔离合成Git/DB来源声明、真实API JSON投影/阶段/精确选择/独立draft/expiry/模态草稿；不导入产品代码或CSS、不fetch/IPC/存储/业务写。校验scope、计划request归属、数组/预算、方法与义务归属；坏schema或scope不渲染、不吞为零项成功。所有文本esc/textContent，原文只来自显式sourceText，不读磁盘或网络。显示完整包/Task分母、原方法/预期/来源hash/原历史/原阶段和验收事实；演示按钮只操作本地草稿。载入前后保存输入不可变、样式/结构基准独立；先QA与实际看图、根登记新index/snapshot.js hash后，最终原生driver才采用。此设计能力不自动表示软件/真实原生已通过。

同轮成对目视PV12-02：独立确认模态的任务小标题错误继承页面.ep-scope-title灰色/边框/内边距，冻结稿模态是普通h3。将该页内标题规则限定.ep-detail，不影响页面清单标题；模态恢复有效稿，不改设计。

## PV14-01：提示与刷新布局修正（2026-11-28）

授权：CR107正式开发授权与根12:16持久分派；唯一FEAT020阶段writer v14，仅本域TaskEvidencePhase.tsx及本域验证文档。现行有效UI-CR107-FEAT020-PHASE-EMBED-v2.3-CONTRACT保持不变，设计snapshot SHA256 FDC03F23BECA8F529FEAFCA59404EBEEEBC1ED642D8920CD97F76A3E58FAF12A、embedded.css 4C630D2785BC749927E8AFA11AA6DD3C79B9812DF3B8C9A583BAF1AF603C5567已登记。目视证据及根因见本域PV14-01记录：有提示时软件把notice与refresh作为flex兄弟，额外12px间距不符合设计同wrapper。

方案：所有当前读取/错误/阻断/新准备/原请求提示与刷新动作保留原内容、role及回调，置于单一`.ep-notices`容器；不新增样式或改变业务权限。无提示时只有动作，布局保持一致。数据库复用既有阶段证据设计，无结构变更或迁移。

受影响场景为浅深1280、390及520父容器的history/missingSource/noPermission及连续多提示状态；设计链接[阶段设计](../UI/文档/UI-CR107-FEAT020-阶段证据计划.md)，本轮仅修软件偏离。修后完整功能36、snapshot同数据96对、模态72对、动态78/60滚动/18对与tsc复验；实际view_image检查新图，不用旧hash代签。UI-SCROLL-001沿UI-CR049-v1，规范b614ae94.../CR049fa02ffc6...：主详情、义务、来源、历史、确认模态与textarea保持700ms、hover/focus不唤醒、嵌套/保宽/编辑保持；禁止测试隐藏样式。新候选由根统一构建，本writer不Cargo/build。

## 6. 阶段界面最终验证交接（2026-11-28）

本节为现行验证结论，以上各版本设计和修复过程保留其时间范围。源码、设计与数据库沿用既有冻结版本，没有本次新增迁移。组件功能、snapshot、模态、滚动与textarea最终图证均已交接；正式原生v11为66检查／44动态／52图对／198软件captures，346唯一原图全部实际查看，真实PID18544→35376恢复unknown并禁止重放。

v12相对v11仅服务器成功变更通知与专属监听四行，340其他应用源、阶段域源/样式和有效设计逐SHA一致。未触发服务器事件的原生主矩阵精确继承；v12根仍实际重跑阶段7项、PID7776→13396。窄390父右缘另实际补2检查／2动态／8原图，真实先关闭AI侧栏并按自然横向scroll露右缘，0→110→220、末次700ms隐藏、保宽/焦点，全部图已实际查看；独审私有根亦2／2／8通过且全部查看。

详见[阶段原生最终报告v5](../Test/REPORT-CR107-FEAT020-原生阶段最终-v5.md)，其中明确原候选继承和新候选实跑、完整SHA及受控os32诊断边界。本报告所列阶段界面技术与视觉通过，待用户验收，不使历史Story全部AC、全应用视觉、用户验收或发布自动完成。
