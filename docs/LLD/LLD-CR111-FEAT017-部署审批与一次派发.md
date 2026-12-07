# LLD-CR111-FEAT017：部署审批与一次派发

- 唯一归属[FEAT-017](../Plan/Feature/FEAT-017-运维授权与操作审批.md)／[STORY-007 CR111增量](../Plan/Story/STORY-007-运维审批与设置闭环.md#cr-125软件部署的一次审批与派发)。来源[CR-125](../PRD/CR-125-Agent能力补全与真实链路验收.md)，用户「可以，就这么干，授权你开发」「把需要补全的能力补全」。2026-11-29，执行上下文`/root/feat017_deployment_prepare`。
- 当前层级：本域规格、可操作设计、设计检查及临时源码提案；正式软件冻结等待根精确准入，未构建、未运行新软件。原CR107审批技术及原生证据保持其原范围和待用户验收状态。

## 1. 问题、边界与复用

现有`server_approvals.rs`用`pending→executing→succeeded/failed/unknown`维护一次SSH命令和有界目录操作；`servers.rs`对受管操作等待结果后依据退出码结算。长部署不能延长原60秒claim到整个安装，也不能把派发ack或SSH退出0显示为安装及健康成功。

本域保留原审批TTL、逐项决定、冻结目标、工具/会话授权、认领CAS和连接后复检。新增软件部署分支只完成一次有界dispatch；[部署领域](LLD-CR111-FEAT016-软件部署与持久对账.md)拥有计划/唯一job/remoteRun、远端runner、阶段健康和恢复。本域不实现runner、不注册AI工具、不读取凭据正文；拒绝/过期/失效不连接。发布物权限与模型上下文均非本包职责。

## 2. 不透明票据与领域合同

单一模块建议为`crate::commands::servers::approvals::deployment`，文件`server_approval_deployment.rs`，并在实际父模块`servers::approvals`重导出同一个`DeploymentDispatchTicket`与`ApprovedDeploymentBinding`。两类型字段均私有，不实现`Serialize/Deserialize/Debug/Clone`，构造函数私有。仅本域宿主`issue_deployment_ticket(conn,requestId,executorEpoch,frozen,originalConnection,now)`能从已认领审批构造；它核验decision=approved、status=executing、未发送、项目/会话/主机归属、当前工具/信任/凭据/epoch、完整operation引用与manifestHash，再原子登记发送门禁。客户端没有approved/claimToken参数或票据API。

票据携带私有executor epoch、原连接`Arc`与借用只读getter：approvalRequestId、projectId、sessionId、hostId、planId、planRevision、manifestHash、targetHash、dispatchDeadlineMs。`check_current_for_io(conn,originalConnection,now)`在每次远端I/O前核原claim、原绑定及截止，要求job事务已提交并且`Arc::ptr_eq`一致，不导出可序列化token。失败同时关闭票据内的AtomicBool门禁；事务外持久收敛unknown，恢复权限/连接也不恢复同一票据。deadline为`min(claimDeadline,issuedAt+20_000)`，不能晚于原60秒claim。

根于本轮固定领域唯一模块为 `crate::commands::servers::deployment`；下列为已核016实际源签名（不是兼容facade）：

```rust
// FEAT016拥有这两个实现，017不复制。
fn approval_snapshot(conn: &rusqlite::Connection, host_id: &str,
    plan_id: &str, manifest_hash: &str, frozen_target: &serde_json::Value)
    -> Result<serde_json::Value, String>;
fn dispatch_frozen_deployment(ticket: DeploymentDispatchTicket,
    approved_connection: std::sync::Arc<crate::ssh::SshConnection>)
    -> Result<DeploymentDispatchReceipt, String>;
```

`approval_snapshot`按prepared plan核原字节、完整target及scope，只读本地，不连远端。返回兼容envelope`{planId,manifestHash,planRevision,manifest}`。016原冻结manifest根有`projectId/sessionId/hostId`、整数`planRevision`、安全`target`（仅去credentialRevision，operationEpoch保留）与完整`targetHash`。017逐对象比较安全target，独立核manifest.targetHash及审批targetHash均等于完整冻结target的canonical hash；不在snapshot补字段、不可对安全对象计算完整hash。软件部署读取`manifest.spec.kind='software-deployment'`，旧分支仍读`manifest.kind`；不能为UI向原manifest插kind再改变哈希。显示完整业务配方、制品/权限/脚本/预算/健康/恢复，GUI投影移除内部credentialRevision/operationEpoch。内部marker建议`nestcraft-software:<planId>:<64位小写hex>`，只作为本地引用，绝不传shell。服务器清单hash沿既有服务器域，与发布域`sha256:`身份分开，最终格式变更须两域一起显式修订。上述已对齐016实际源；编译与联调仍未执行。

`DeploymentDispatchReceipt`由016唯一定义，camelCase且拒未知字段：`{planId,jobId,remoteRunId,status:'dispatched'|'unknown',completed:false,manifestHash,deploymentStatus:'starting'|'unknown',ackVerified:boolean}`。不得接受status=succeeded或completed=true，未知ack不能ackVerified=true。job/run必须在远端副作用前以唯一approval/plan绑定本地持久化；ticket的`bind_job`在同一数据库短事务核其唯一绑定，不允许迟到结果换job/run。

## 3. 结算、恢复与撤权

1. GUI批准→原CAS认领→按冻结目标连接且pin原`Arc<SshConnection>`→连接后复检→发行ticket→016预建唯一job/run并登记绑定→有界dispatch。
2. 确认ack、plan/hash/job/run完全匹配，审批结算`dispatched`、记录`handoffCompletedAt`及收据；该状态只表示审批交接完成，`completed`业务值仍false，绝不调用旧finish(...,'succeeded')。
3. 超时/ack丢失/进程退出：保留原job/run或未知无绑定事实，审批unknown，禁止原申请重试；后台迟到结果不得覆盖unknown或进行新的I/O。只从016查询原job和原run，不第二次创建/派发。
4. 派发前明确失败记录failed且executed=false；mark-dispatch后错误不能仅据本地异常声称未发生副作用。
5. 终态观察由016 JobView独立显示；审批已派发不随后改成succeeded。读审批记录不能自动reconcile或远端probe。dispatched不受原60秒过期程序改成失败；unknown也不复位pending。
6. 派发前撤权/断开/停用工具使原审批失效；派发后保留“已派发”事实，远端可能继续，限制后续查询并由016停止/对账政策处理，不能谎称已取消或未执行。恢复权限也不恢复原申请执行权。

提案在本域迁移中给session增加UPDATE/DELETE触发器：readonly/plan、项目/主机重新绑定或删除会话的同一事务内，部署pending失效、已发行票据的执行中审批unknown、关联账本unknown。先撤权后恢复且期间未轮询也不复活；不改025的权限宿主源码，不改已dispatched或普通命令历史。触发器依赖真实session表已建；提案同步修订原审批隔离测试fixture的session表，未执行Rust验证。工具停用/主机断开的既有失效入口继续复用。

## 4. UI与任务定位

有效新稿[UI-CR111-FEAT017-v1](../UI/文档/UI-CR111-FEAT017-部署审批与结果分离.md)在原560px逐项队列上增加完整只读配方、明确权限/不可逆与恢复边界、已派发及其唯一job/run。保留命令及静态发布旧分支；单项正在派发时全部决定按钮禁用。加载/空/失败/无权限/缺指纹/失效/拒绝/过期及关闭恢复分别覆盖。

“查看部署任务”携带requestId/projectId/sessionId/hostId/planId/jobId，经016拥有的`src/modules/servers/deploymentSelection.ts::requestDeploymentSelection`持久一次消费接口先存后打开对应server对象，不依赖尚未挂载时丢失的瞬时事件。016工作台消费选择时进入本地只读任务视图：现有Workbench会自动连接，故本入口必须在mount前识别readonly intent并跳过自动连接；不能因点链接发送SSH/健康探测或重放部署。已挂载视图也按完整身份定位；无权/不存在显示真实原因，不能换新任务。App从017账本view取得原审批已持久scope，完整存意图后才openObject；缺scope明确失败，不猜当前项目。消费与跳过自动连接属于016；当前016实际Workbench仍有无条件自动连接effect，本域不跨写，交根阻断该入口的端到端验收。不得修改全局Route类型。

## 5. 数据、迁移与回退

新增审批派发关联表见[DB](../DB/DB-CR111-FEAT017-部署派发账本.md)，复用`tool_approval`决定与status，不复制016 job表。唯一approval/plan/job/run与target/manifest核对、CAS、恢复及只读索引均在本域实现。幂等只加表/索引，不更改旧记录语义；升级前备份，不读取真实用户DB。旧写入器不理解dispatched，新部署运行期间禁止回退写入；向前修复保留原unknown与journal。

## 6. 工作包义务与精确实施边界

| 义务 | Story AC | 实现／验证责任 |
| --- | --- | --- |
| APD-01 完整冻结只读审批 | CR111-01 | 本域UI/operation投影；脚本/制品/权限/健康/恢复及目标变更 |
| APD-02 一次CAS与opaque ticket | CR111-02 | 本域ledger；并发、伪票据、跨项目/会话/目标、工具停用 |
| APD-03 20秒交接与独立job | CR111-03 | 本域router/016 facade；超60秒job仍只有一次dispatch |
| APD-04 持久绑定与未知不重放 | CR111-04 | 本域账本；ack丢失/重启/迟到/篡改/同ID不同job |
| APD-05 已派发与业务结果分离 | CR111-05 | 本域组件；approval dispatched＋job全终态分别显示 |
| APD-06 撤权与兼容 | CR111-06 | 原scope/invalidation；旧命令/静态发布不变 |
| APD-07 UI完整与任务定位 | CR111-07 | 本域设计/组件/App，016选择接口；四配置成对／关闭恢复／零远端自动调用 |
| UI-SCROLL-001 | CR111-07 | 模态正文单滚动容器：初始/hover/focus隐藏，真实scroll显示，continuous raw距首≥700ms/距末<700ms，末次700ms隐藏，宽差<1px，保焦点/文本选区；实际逐图；本域无编辑草稿/独立嵌套滚动区，不伪造不适用证据 |

规范UI SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`，CR049 SHA `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。

拟正式白名单：新增`server_approval_deployment.rs`及测试、`DeploymentApprovalContent.tsx/css`；最小改`server_approvals.rs`的software kind/snapshot/status分支、`servers.rs`唯一审批router、`OperationApproval.tsx/css`、`src/App.tsx`审批结果映射与定位回调、`src/api/index.ts`审批DTO，共10个完整目标。不修改016 runner/Workbench/navigation实现、023目录/025scope；共享文件必须根分时唯一writer。源码提案只放临时目录、带base/target SHA和精确差异；没有根设计总览及sourceGO不应用。

## 7. 当前结果和后续验收

可操作设计只使用合成业务夹具与文档IP/无效fingerprint，不读取主机/凭据/真实会话，不接远端。实际检查另见[设计报告](../Test/REPORT-CR111-FEAT017-部署审批设计验证.md)，软件测试见[方案](../Test/TEST-CR111-FEAT017-部署审批与一次派发.md)。尚未运行新ledger/router、Rust全库、真实IPC/native/远端Linux或用户验收，不能继承旧v15结果替新范围签通过。

2026-11-29 v1历史产物（v2见§8）：10目标、保留原换行的最小完整patch及base/target SHA已备；提案原始SQL内存检查、4个TS/TSX语法解析、patch只核不应用及冻结/设计图pin共38项通过，15个真实Rust定向用例已写未执行。具体边界见[提案核查报告](../Test/REPORT-CR111-FEAT017-部署审批源提案核查.md)。016实际facade/job/只读navigation与根设计登记/sourceGO仍是应用前门槛，不能据这些检查声称软件可编译或真实派发通过。

## 8. v2实际接口修订与本轮执行边界（2026-11-29）

执行者为独立FEAT017／Story007；projectId=NestCraft@D:/work/NestCraft（协作标识，非运行DB身份）。本轮用户明确要求直接接线但正式源等待根sourceGO。唯一写树D:/work/NestCraft-cr107-integration；只写本域LLD/DB/Test/Story/Feature和CR111-feat017自身tmp及10完整目标；不委派、不写016/025/023、共享入口/索引/README/UI。v1完整产物先复制到source-proposal/history-v1，保原15测试与design84/200raw/滚动证据。

| 新增核对义务 | 真实实施位置与验证 |
| --- | --- |
| APD-08 安全target＋完整hash | server_approval_deployment::validate_manifest；安全对象逐字段/额外字段及credentialRevision/targetHash独立篡改测试 |
| APD-09 plan/readonly无副作用 | create/claim/recheck/issue及同事务session失效触发器；不能创建/批准，恢复不复活 |
| APD-10 pending原子幂等 | create_with_scope使用BEGIN IMMEDIATE；partial unique index＋INSERT ON CONFLICT DO NOTHING＋精确原行读取；拒绝/过期可新申请，executing/已dispatch/unknown不可重放。真实SQLite跨连接竞争与Rust线程源 |
| APD-11 scope只读定位 | 账本view三表完整身份核对，scope从原approval记录提供；DTO/App调用016实际持久接口；只读读库不调用远端。缺scope抛已有错误通道，不新增可见设计 |

016创建job与bind_job_in_transaction在同一IMMEDIATE事务，先将plan改dispatched再bind；017验证manifest不得误要求prepared，否则实际调用必失败。提交后每次I/O核原Arc与当前票据，deadline不延长；DeploymentDispatchReceipt含deploymentStatus。对齐不等于首次组合编译通过。当前只rustfmt +1.95、SQLite、TS；Cargo/build/native lane归025及根。根组合首次编译后把本域失败回派，后续视觉/动态软件证据独立补齐。

### v2依赖末核更新（2026-11-29 17:53）

执行中016实际源由本域之外更新，非017跨写。重新读取server_deployment.rs的DeploymentSelection/SELECTION_SQL/selection_scope/deployment_selection、GUI/API、持久selection与Workbench/DeploymentPane完整受影响段：六字段经原approval/ledger/job/session/plan关联后才返回scope/page；updated Workbench已同步readonlyEntry/localOnly/remoteAllowed，阻断自动连接/探测/关闭断开并保持消费后只读。Node VM使用该新实际selection模块复核消费后刷新仍blocked、存储错误仍blocked，连原App五组共7行为通过；017四TS目标仍0错误。

GAP-017-016-01当前为“016完整源已有修复，integration/targets/Workbench仍为旧自动连接版本（首次观察）／最终封包及软件动态未验”，不能把旧完整目标应用；须由根取016最终manifest核同。GAP-017-016-02仍有DeploymentPane的Array.at TS2550三项（最新行13/33/47），组合TS未通过；不跨写016或调整全局配置。上述早期缺口文字保留其观察时点，不再声称016最新完整源毫无保护。本域代码保持唯一实际六字段接口，不新增可见内容／设计。最终采用依赖SHA及工作区外部漂移名单见v2-integrity/handoff。

## 2026-11-30 正式typed审批来源与GUI范围补强

软件部署审批仅可信类型入口可创建：AI传宿主ToolContext并在持久事务内重检AI开关/Feature/会话；GUI传与同一BoundDeployment关联的不可反序列化LeaseFence，在事务内`check_lease_scope`核project/session/host及有效期。旧字符串`nestcraft-software:`不得自造typed审批，普通shell和静态站点原流程保持。读取原记录只对账、不刷新TTL或分配任务。

独立v26修正了旧隔离v13 GUI只校lease token而未在该入口绑定项目/会话/主机的窗口；016v27桥与023calls-v6同步契约。受检合入后审批50／0／0、部署65／0／0、平台53／0／0，根新正式编译/sourceDrift=[]；这不代签所有GUI lease负例和原生视觉。证据与当前未验项见[现行集成报告§20](../Test/REPORT-CR111-正式集成与剩余能力-v3.md#20-当前剩余能力与完成门槛2026-11-30)。
## 2026-11-30 认领前 Feature 复检

旧 pending 申请的原 session 必须仍是普通会话且 featureId 为 NULL；同原认领事务重读，拒绝先于 executing CAS、连接和派发。会话 Feature 改变采用持久撤权触发器，后续解除绑定不复活旧申请；既有 pending 变 invalidated，已派发继续按原 unknown/对账事实保留，不制造新 run。无新表或字段，沿现有 additive migrate 安装幂等 trigger；历史无 featureId 夹具跳过安装但软件认领缺字段仍拒绝。v27 两目标已受检集成，新增三 Rust 回归在审批52/1中通过；唯一失败是另域 stdio 专用拒绝被新通用门禁抢先，不是该绑定门禁失败，已转 FEAT023 修。UI 不变、UI-SCROLL-001 不适用；正式后续组合再验。
