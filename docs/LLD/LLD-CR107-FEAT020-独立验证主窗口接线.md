# FEAT020：独立验证与交付评审的主窗口接线

- 日期2026-11-27。唯一执行身份 FEAT020；用户CR107授权正式开发/本地测试，工作树仅 `D:/work/NestCraft-cr107-integration`。关联 STORY042 AC01/02/03/08、STORY043 AC03/09/10、STORY055成对证据及当前门禁。
- UI采用 [UI-CR107-FEAT020-v1](../UI/文档/UI-CR107-FEAT020-独立验证与交付评审.md)，资源已实际查看并登记唯一入口/总览：HTML `6ADF90938540DDAD3B1F11089731D50103E92C8949B9B642D4B361915AF2C359`、CSS `F01E2705AEC85A1F38203226AE15636FAEA1504949299E03176D324A07B75745`、JS `CAAE3BF917B24E3A23CA64FD56EFD84A538A0C795C0804FDBACEFDF925D0E2C7`。设计场景/动态检查已通过，软件接线与成对对照尚待，不以设计通过代软件。
- 本包仅主窗口入口/独立验证组件及契约，不重做实施运行时/计划、派发、主任务导航或业务验收，不新增AI审批/证据写工具。主窗口可信身份来自宿主窗口label，前端不可自报actor/source；已授权实施不替代独立验证授权。

2026-11-28 现行界面为 UI-CR107-FEAT020-v2；上方 v1 指纹和“接线尚待”是初始准入历史。当前 TaskVerification / CSS 指纹与最新127项动态、26项交互及34项视觉检查结果一致；140张原始图完成限定弹窗范围实际目视，真实Task／方法／候选文件差别沿软件修改前的UI说明保留。详见[本域最终报告](../Test/REPORT-CR107-FEAT020-独立验证界面收尾-v8.md)。原生Tauri IPC、最终两bin、整库与全应用视觉仍由根完成，不因组件夹具提升Story已完成。本域writer停止，不再修改原验证产品源码。

## 接线方案

2026-11-28 v8独审修补计划：读取任务级 `view.blockers` 的 `VERIFIER_TASK_STARTED_OR_UNKNOWN_NO_REPLAY`，与plans内未知及本地uncertain同等进入noReplay；没有plan时显示unknown，所有写动作关闭。当前真正active计划仍显示running/stopping以保留撤回入口，但noReplay防新准备与评审。输出截断只有launch已failed、proof.treeStopped严格true、unknownSideEffects严格false、无captureError且原输出确为不完整才允许独立下一计划；原截断证据继续failed，不升级passed。捕获失败或缺完整证明维持关闭。复用既有只读投影和DB，无数据迁移/API变化。界面先行稿/适用记录见UI-v8准入；实现仅TaskVerification，CSS不改，定向组件+负边界及受影响动态/成对截图后重新固定hash。旧v8报告只覆盖修补前源，后续另记新报告，不用旧结果关闭新发现。

2026-11-27 v2 设计先行增量：先采用 [UI-CR107-FEAT020-v2](../UI/文档/UI-CR107-FEAT020-独立验证与交付评审.md#v2-当前增量2026-11-27收尾上下文)，补已知终态后的下一命令、逐条普通人工/多视觉评审及合法 implement 无命令评审，均不改变完整分母或开放纯证据 phase。当前性、context、sealed artifacts 必须从受信只读投影获取；无独立 command plan 也不以软件推测填充来源或产物。轮询使用独立数据库连接；撤回不先做完整历史/hash投影，匹配原 active 身份时先发取消，再轻量核对真实 authorization→plan→task/project 并持久撤权。停止中保持锁直到原次实际结算，读取异常不能使停止意图静默丢失。

任务详情在封存产物之后呈现独立验证/交付评审面板，沿有效稿展示完整义务分母、受管安装、计划/授权/原启动、当前可用性及阻断。加载/错误/无权/未安装/缺方法/过期/运行/撤回停止中/失败/超时/未知/日志异常/旧证据/成对评审/最终差异/待验收全部按设计，不造与后端不符的完成状态。

主窗口命令分别登记安装、准备精确CommandSpec、读取当前状态/计划、独立授权/撤回、启动/停止、提交可信评审、触发当前完整技术结算。复用verifier私有TrustedMain与VerificationStore::application、delivery评审/current assessment及FEAT019可信结算API，不能注入executor、连接路径、任意状态。readonly投影必须经后端当前性复核，不直接由UI读表或JSON自判通过。

启动在短事务持久认领后运行，不持应用全局连接跨await/进程。UI关闭不取消已发生操作；换任务/旧异步响应不覆盖当前任务，运行状态从持久原启动读回。撤回实时停止受管树，停止中保持活动锁；未知禁止重放，关闭/刷新不改键。正式宿主启动只一次恢复旧started为unknown，普通辅助MCP进程不得触发恢复；与现有app setup明确区分。

证据提交精确绑定当前task/attempt/fence/source/package/plan/产物，动态视觉至少三组成对资源/相同条件；最终差异覆盖补丁和所有新增业务产物，开放差异/缺项不放行。技术结算最多进入succeeded技术状态与Story待验收，不写用户已完成。纯证据计划现未支持时按设计明确不可用，后续契约完成须先更新该场景再软件，不临时借实现授权放行。

DB复用FEAT020已有新增表及FEAT019账本，不自行新造parallel状态表；需要readonly投影/恢复/非阻塞claim接口时由后端writer提供，不在UI模块绕过其私有校验。无生产迁移/发布。

## 义务和验证

UI-SCROLL-001必读 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) 与CR049，hash采用设计说明；本范围长计划正文、参数/义务/历史嵌套列表、原生评审输入及动态挂载。实际滚动才显、停止700ms、连续/嵌套隔离、无hover唤醒、保宽、草稿/焦点/选区，浅深宽窄动态成对验证不能省略。

正式组件合成IPC用于状态/交互/视觉，真实Tauri主窗口隔离DB用于可信安装/计划/授权/启动/撤回/证据/技术结算正负流程；禁止用合成IPC通过替代实际宿主。付费模型/真实外部服务不执行。根统一当前候选打包及全库回归，受影响旧hash证据失效。

## v10 实施前准入与方案核对（2026-11-28）

单Feature身份/文件白名单见本域检查点。本次05/06沿audit-v8已登记稿实施：顶层task blocker与计划blocker/started/unknown共用taskNoReplay，状态保留真实active运行/停止入口但所有新写动作关闭；可信截断严格failed、outputComplete=false、treeStopped=true、unknownSideEffects=false、无captureError才允许另一个独立计划。准备仍用新期限和原精确方法；原launch历史不改。

设计资源发现captureFailed按钮与既有文字不一致，已先补可操作稿三评审禁用并实看，12/12设计检查通过，向根请求采用audit-gate-v10新JS hash。对应产品canWrite禁用暂未保留，待根登记后再实施。其余05/06无需等待此独立细化。DB/API复用现行投影，无迁移；CSS不变。

UI-SCROLL-001采用UI-CR049-v1（规范SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E；CR049 SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2）。本次新准备弹窗、结果记录/详情及原义务/历史/textarea复用生产scroll机制，最终重跑实际滚动和同条件图；不使用hide-scrollbars。当前中途127动态/26交互和40定向已通过，但源仍待最终禁用细化，不将其当最终候选证据。

## v12 最终原验证门禁交接（2026-11-28）

v10准入等待与旧v8源码结论均是历史。当前采用UI-CR107-FEAT020-v2+audit-gate-v10，先行设计/根共享登记后已实现捕获失败三评审禁用、可信失败截断的独立新计划和空plans顶层unknown失败关闭。最终TaskVerification SHA C214A4B99CC426989BE7CEA0C7699495B0342B7BA41C1FA8C5A8225F4FF2B17B，CSS37E45DEE6FD855C69E810FEB0EA11DC5708BF7B0E4C74A529EF00C3B3AC9E832。

五组同最终源：60门禁、127动态、26交互、24对照检查/48对图/8单侧动态、34视觉检查/140原图均通过；v12实看全部受影响状态/弹窗拼图和动态序列后固定[最终报告](../Test/REPORT-CR107-FEAT020-原验证门禁-v12.md)与[目视清单](../Test/cr107-feat020-verification-gate-v12-visual-review.json)。数据/授权/合成历史及当前阻断折叠差别有精确说明，结论限定受影响状态/动作/注册弹窗，不宣称全背景或全应用视觉一致。UI-SCROLL-001实际scroll/连续/700ms/hover-focus/嵌套/编辑保持继承，原生父详情及最终候选仍由根继续。

本轮不改产品/设计/DB/API、不Cargo/build；本域writer已停止，允许根新候选构建。Story完整AC、真实原生/生产runner/用户验收不因局部报告提升完成。
