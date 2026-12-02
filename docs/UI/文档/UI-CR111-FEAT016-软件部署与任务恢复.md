# UI-CR111-FEAT016-v3：软件部署与任务恢复

- 关联：[STORY-144](../../Plan/Story/STORY-144-服务器软件部署与失败恢复.md) AC01～13，视觉AC12；[LLD](../../LLD/LLD-CR111-FEAT016-软件部署与持久对账.md)；2026-11-29，本域设计准备，软件未实现。
- 用户既有明确能力补全/开发授权，当前设计适用该范围。内部可操作资源：[index.html](../server-deployment-cr111/index.html)、[CSS](../server-deployment-cr111/deployment.css)、[JS](../server-deployment-cr111/deployment.js)。唯一公开入口仍[仿真原型UI.html](../仿真原型UI.html)；根尚未接入本页路由/总览前不准软件UI开发。
- 场景内内容合成，不读取生产/凭据/私密会话、无连接/Tauri/shell/业务执行；CSP connect-src none。文档IP192.0.2.17、无效示例fingerprint。工具“下一阶段”只切仿真，不能冒可信批准。复用当前tokens/base/scrollbar只读，未修改用户工作台/导航/表单；本稿为服务器中心部署视图，终端/文件/监控存量由既有效基线承接。
- 版本v2：保留旧未交v1三个资源，补完整配方编辑、版本点号校验、保存失败、安装失败/超时/SHA失败、残留配方一致性和窄屏历史入口。实际hash/图审登记在[设计报告](../../Test/REPORT-CR111-FEAT016-部署设计验证.md)，不声称软件视觉一致。

v3先行增量（CT-111-04）：健康摘要明确固定JSON协议及release/run/manifest/instanceNonce/PID/startTicks绑定，冻结健康步骤展示预期；新增旧进程占端口、run不符、清单不符三个可操作失败情景。仅HTTP200不能标健康。原v2布局/字段/导航保持，新增涉及健康处的旧证据失效；其余不变状态只作历史，最终以v3全四配置实际检查为准。

最终采用 attempt06 三资源 SHA（见设计报告），全四配置 164 状态／30 动态／302 原帧及 58 联系图已完成本域实际图审。资源内 title／调试 state 的 v2 字样为继承元数据，v3 含 CT-111-04 的准确身份以报告 SHA 为准；本次没有改稿或重跑已通过矩阵。根入口／总览与独立复核仍待，不等正式软件准入已放行。

## 场景覆盖与交互

| 稳定场景 | 可操作状态 / 要求 |
| --- | --- |
| SC-F016-DEP-01 | loading/empty/error/no-project/readonly/untrusted/offline；当前主机/项目范围明确，错误重读不执行；宽侧栏历史、390窄“部署记录”弹窗查看原记录，禁止窄屏删功能。 |
| SC-F016-DEP-02 | draft/invalid/save-error/prepared/unsupported；名称/版本/root/权限/安装脚本、架构/工具/磁盘/时限/制品路径/服务/健康/取消/恢复完整可编辑，折叠全脚本；保存失败保草稿，保存只冻结不执行。真实SHA由宿主决定，设计显示演示hash。 |
| SC-F016-DEP-03 | pending/rejected/expired/invalidated；冻结申请只读弹窗展示完整目标、制品、脚本与恢复，可信批准在FEAT017既有队列，该页不制造自批控件。变更需新计划。 |
| SC-F016-DEP-04 | starting/waiting-lock/preflight/staging/installing/configuring/activating/checking/install-failed/install-timeout/staging-failed/cancelling；阶段回执、stdout/stderr分开，派发不等健康；取消确认只本run且不等断开连接。 |
| SC-F016-DEP-05 | succeeded/health-old-port/health-wrong-run/health-wrong-manifest/compensating/failed-restored/failed-partial/recovery-failed/cancelled；安装/服务健康/恢复分别结果；残留情景使用另一份明确系统依赖配方，不与无系统变更样例混称；旧/新记录来源区分。 |
| SC-F016-DEP-06 | unknown/reconciling/missing-receipt/target-changed；只读核原run，缺回执不重放，换key不连接新目标；原失败不可重跑，只从此创建新草稿。 |
| SC-F016-DEP-07 | 浅/深1280×844与390×844、100%缩放；键盘焦点/Escape、完整长脚本/横向、列表/详情/log/dialog/editor独立滚动，内容动态追加不重挂正文/重置手动位置。 |

原型场景选择器是显式设计控制，不是产品状态数据；每个场景呈现预期，并以用户操作测试freeze→pending/read申请、取消确认、历史查看、编辑草稿和日志追加保持。窄侧栏收起时用历史弹窗同源列表；主机表单、全局审批、MCP等无关界面不在本域改。

2026-11-29源提案说明：独立tmp中已准备DeploymentPane／完整typed配方编辑与冻结预览／本地任务历史日志／unknown原run核查／取消ack分支，以及Workbench最小接线差异。CSS为本设计版本独立快照，不直接引用可变设计CSS；继承软件现有700ms共享滚动机制，跟随最新默认关闭。TS类型和CSS解析通过只能证明静态源，软件成对截图、四配置及所有动态／编辑保持均未执行；本设计资源与attempt06 SHA未改，当前仍新设计待实现。017跳转scope与可信会话绑定待根接线，不以导航请求代权限。

## UI-SCROLL-001义务

必读[UI-CR049-v1](UI-CR049-滚动条按需显示.md) SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E，及[CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md) SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2。

适用：history-scroll、detail-scroll、textarea脚本editor、各script-block横纵、log-scroll、dialog-body。初始/hover/focus透明，实际位置变化显示目标容器，连续滚动raw距首次≥700ms且距最后<700ms，最后scroll后700ms隐藏；不切宽、保宽差<1px，不禁overflow，草稿/焦点/选区保持，子scroll不唤醒静止父，动态追加不强推手动位置。跟随最新只由用户开启时推进日志，默认关闭。无溢出不制造条。

软件对应DeploymentPane/CSS及共享scrollbar，不在本轮修改。设计证据与软件证据分开；不使用--hide-scrollbars/测试隐藏CSS或DOM代视觉。当前浏览器使用实际原生滚动条；跨文档/原生插件无本页场景，不伪称已验。

## 准入与验证状态

### 2026-11-29 只读任务入口修复采用记录

本次为既有效基线的权限／导航缺陷修复，复用 SC-F016-DEP-01 的 readonly、offline、no-project 与 SC-F016-DEP-06 原任务状态，不改布局、CSS、可见文案和设计资源。已实际打开 attempt06 的 `light-1280-readonly.png`；只读记录仍能查看，任务入口不能暗中建立连接。持久 request/project/session/host/plan/job 只是选择器，必须先在本地以原审批、当前会话及原 job 核对，再消费一次请求；成功后的只读位置持久保留，刷新再次本地核验同一任务。失配保持未绑定／只读，禁止猜当前项目、自动 SSH／指纹探测／远端对账，隐藏终端、文件和监控不得有 mount I/O。该限制也适用于已有连接的只读入口，不因 context 返回写权限而解除。

采用三资源和两规范 SHA 仍为本页及设计报告原值；UI-SCROLL-001 的 history/detail/editor/script/log/dialog、700ms、连续滚动、保宽、焦点／草稿／选区／嵌套义务不变。修改仅在 tmp 源提案；共享入口／总览由根登记，软件四配置成对视觉和严格动态仍未执行，不以本次查看设计图代软件通过。

2026-11-29合同收尾复核：FEAT017 v2的任务回跳由既有App写入持久六字段选择，本域Workbench识别它后优先打开部署只读视图；local-only限制覆盖自动主机指纹探测、自动连接、已连接内容子区的隐藏mount，以及关闭时断开命令。只读状态不因context可写响应清除。scope必须由本地原审批/账本/job查询返回，失败不消费且不改成普通连接工作台。此为已有SC01只读与SC06原任务状态的行为约束，未改变外观、文案或交互设计资源；实际软件IPC和动态视觉仍待根组合验证。

先完成本稿实际检查→根view_image复核/唯一入口路由及总览hash登记→本域精确sourceGO→同条件软件四配置逐状态与动态证据→用户验收。本阶段[设计报告](../../Test/REPORT-CR111-FEAT016-部署设计验证.md)只说明设计实际结果；Linux任务和正式软件全部未验。


## v4 普通入口可信部署会话（SC-F016-DEP-08）

2026-11-29 用户明确授权本次入口续修（CR-125／STORY-144 AC01、10、12）。状态：**新设计待正式集成**。沿用[原型内部资源](../server-deployment-cr111/index.html)，唯一公开入口不动；总览版本更新由根完成。本域只准备精确提案，`sourceGO=false`。

普通入口的部署页在工作台页签下显示作用域条。首次进入或整页刷新无默认会话；点击「选择部署会话」，在模态列表中选中一行，点击「使用此会话」。同主机的普通项目聊天优先；未关联主机的项目聊天可显式仅用于本次部署，不改聊天归属。已关联其他主机的会话不显示。项目、会话标题和权限来自本机；只读/计划会话行禁用。没有候选时先在项目聊天创建会话再返回；不自动创建或猜选。待核验时禁用提交；失败保持未绑定，归属变更、主机撤权及过期重新选择。后一次操作、离开页签和审批回跳均丢弃前一次迟到结果。已绑定显示项目和会话标题；更换立即收回原写能力，原草稿按原范围保存。断开的已信任主机可以本地冻结计划，核查/取消仍按原连接与权限限制。审批回跳只显示原任务，选择动作禁用，不能转普通写入口。

覆盖：未选择／加载／空／错误／候选与禁用／提交核验／已绑定／只读／异主机／项目会话失配／撤权／刷新／迟到／原审批只读；四配置同 v3。终端、文件与监控沿用现有基线；不新增自动连接、副作用或指纹探测。SC01～07 保留业务状态；因共享视口高度变化，受影响成对证据须按 v4 重采。

UI-SCROLL-001：新增候选列表和弹窗内容，既有 history/detail/editor/script/log/dialog 仍适用。两规范 SHA 见上文；沿用共享监听与 700ms 停止窗口。初始/悬停/聚焦隐藏，连续位置变化延时、轴宽稳定、嵌套隔离，不通过重挂正文清空草稿/焦点/选区；无溢出无滑块。设计初检见[记录](../../Test/REPORT-CR111-FEAT016-部署设计验证.md#v4-普通入口设计增量)，软件动态与成对完整证据待根。

| v4 内部资源 | SHA256 |
| --- | --- |
| `index.html` | `B9BE9BF5E6073A2CE4F0C58B268F5F0857CD6E3E072506094FB0BED0FBE56F8D` |
| `deployment.css` | `9397161BC4567E623D9EE6025848B0966969845A3D76A3A23E06995452EEAD9F` |
| `deployment.js` | `4ECDB5353FA3F12BF734F936B3A4A0AAFE6950BFD08135F3A8845BCC43257FD7` |
| `scope-binding.css` | `7FE487B29BFC5AE4BBE1E2A96A550D86EE583B151DBC047960FEF6168F685595` |
| `scope-binding.js` | `C9DF1E7991BF0058F578DBE3F689E76CB3BCB3176CA8EE75602682725C70BEFA` |

## v4-s1 终态分项结果补充（UI-CR111-FEAT016-v4-s1）

- 2026-11-30：修复补充稿在深色主题中使用未定义 `--text`、正文回落黑色的问题；正文和标题/结果主文案改用 `--ink`。四组结果卡文案和状态语义沿用已评审的分项规则。
- 资源：[终态结果补充页](../server-deployment-cr111/terminal-results.html)，SHA256 `C9E6D16B344F48F58A12322A856D92D544FDA29712A07CDA434BC6E6467DB755`。唯一公开入口显式路由 `?design=cr111-deployment&scene=terminal-results`；不建立第二公开入口。
- 终态中历史 `running` 显示“取消后未确认”或“阶段待核验”；`cancelled + failed/cancel_requested` 显示“随任务取消”。`succeeded` 只有安装、服务与健康三项全为 `passed` 才标本版本健康；未知仍保持未知，原始回执只读保留。
- 页面明确说明全为合成回执，合同边界历史 `running` 并非当前 runner 输出，不连接或执行。
- **设计验证通过，待软件接入**：Edge 158，light/dark ×1280×844/390×844，81/81、16图。真实滚轮显示，连续滚动保持，末次滚动后720–743ms隐藏，滚动前后内容宽度不变。页面只有单一body滚动容器；编辑与嵌套滚动不适用，部署主视图的列表、详情、脚本、日志和弹窗仍需单独验证。本结论不代表软件、WebView2、AC12成对视觉或用户验收通过。


## v5-r2 绑定空历史与离线本地冻结组合态（2026-12-01）

采用可操作资源内部标识 `UI-CR111-FEAT016-v5-candidate-r2`，作为 SC-F016-DEP-09/10 本轮设计基准；当前公开入口保持不变。授权依据为 CR-125 用户“可以，就这么干，授权你开发”“把需要补全的能力补全”。原 v4 其它场景继承。离线已信任且已绑定时可本地冻结并申请审批；提交不执行远程命令，真正派发/核查/取消保持原连接与权限合同。新建草稿及申请审批不清离线上下文。已绑定空历史明确范围，无历史行，新建不改变绑定。

根实际运行 Edge 四配置12图，28项检查（准确计数以设计结果为准），逐状态截图及真实冻结/申请/新建交互通过；查看12图联系图及5张原图。最初断言把“本机冻结”误读成“本地冻结”和窄屏隐藏树innerText错误的失败保留r1～r3。已在验收脚本修正，不改设计迁就断言。结果 `docs/tmp/CR111-feat016-review-fix-v64/evidence/design-runtime-v64.json`，根集成记录及三资源SHA见同包 `root-integration.json`。

UI-SCROLL-001沿用UI-CR049-v1（B614AE94…F7B67E）及CR049（FA02FFC6…6FBEE2），detail/editor/history/dialog/script适用；本次初步真实滚轮显隐与宽度/草稿检查通过，但尚无完整连续700ms/同条件动态成对证据，不签该义务或AC12完成。当前只放行组合态八图的软件补验，软件实现与差异另记录。


## 2026-12-01 v22 受检集成准入

授权使用真实用户原话“可以，就这么干，授权你开发”“把需要补全的能力补全”。各候选由独立单 Feature 上下文形成，根仅核对并精确集成。 采用 UI-CR111-FEAT016-v4-s2 终态补充页 SHA 66D34F535CE06A33D3EFD5FBE36DD04B2A0BB2DA872E1A3FA62F77810B0D605A。真实补偿 passed/approved_compensation_completed 的原因小字为“详见阶段记录”，避免误称未发生业务变更；四组终态只读语义补充，不改变主部署设计或软件。v72设计4配置20图通过；软件同run实测4配置24图，根已看联系图及宽浅/窄深恢复卡。computed与设计ink一致，条件颜色软件补丁不采用。原终态v4-s1证据保留历史。v76未信任握手四配置及scope合计10项通过，未接受信任/认证/命令；v67空历史/离线实际23项通过，旧未信任驱动绑定顺序失败由v76正确路径补验。UI-SCROLL-001 采用 UI-CR049-v1，规范 SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E，CR-049 SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2；实际滚动、连续滚动、末次700ms隐藏、保宽、草稿/焦点/选区与嵌套隔离仍须新 App 定向补验。
