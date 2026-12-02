# LLD-CR111-FEAT016：软件部署与持久对账

- 关联：[CR-111](../PRD/CR-111-Agent能力补全与真实链路验收.md)／[STORY-127](../Plan/Story/STORY-127-服务器软件部署与失败恢复.md) AC01～13；状态：设计基线及独立tmp源提案，正式软件未实现。2026-11-29，FEAT016单Feature上下文。
- 当前已有可信SSH、受管凭据、一次审批、冻结上传/下载及单文件静态发布；任意SSH命令可以逐次审批安装，但30秒命令、40秒managed和60秒审批claim不支撑持续安装/健康/重启恢复。新功能不改旧命令合同、不另建SSH/HTTP/权限平台。
- 采用不可变Linux部署配方＋有界审批启动交接＋远端持久runner/receipt＋本地CAS观察。批准/派发不等健康，未知副作用只对账不重放。

## 1. 配方类型与固定限制

所有DTO采用serde camelCase，未知字段拒绝；字符串保留原bytes，不在审批后规范化脚本。协作projectId不是运行ID；有效项目/会话绑定由宿主获取，模型不能自报扩权。

```typescript
type DeploymentSpecV2 = {
  schemaVersion: 2; kind: 'software-deployment'; name: string;
  remoteRoot: string; releaseId: string;
  targetRequirements: { os: 'linux'; architectures: string[];
    requiredTools: string[]; privilege: 'current-user' | 'sudo-noninteractive';
    minimumFreeBytes: number; supervisor: 'setsid' | 'systemd-transient' };
  artifacts: Array<{ sourcePath: string; relativePath: string; mode: '0600' | '0700' }>;
  steps: Array<{ stepId: string; phase: 'preflight' | 'install' | 'configure' | 'activate';
    script: string; cwd: 'release' | 'remote-root'; env: Record<string,string>;
    timeoutMs: number; expectedExitCodes: number[]; changes: string;
    reversibility: 'reversible' | 'compensating' | 'irreversible';
    cancelPolicy: 'after-current-step' | 'process-group' }>;
  service: { kind: 'systemd-user' | 'systemd-system' | 'custom'; identity: string;
    definition: string; startScript: string; statusScript: string; stopScript: string;
    ownership: { marker: 'release-manifest'; expectedReleaseId: string } };
  healthChecks: Array<{ checkId: string; kind: 'loopback-http' | 'script';
    url?: string; expectedStatus?: number; expectedBodySha256?: string;
    identityProof: 'service-identity-json-v1';
    expectedRelease: string; script?: string; attemptTimeoutMs: number;
    totalTimeoutMs: number; consecutiveSuccesses: number }>;
  rollback: { requireRollback: boolean; script: string; timeoutMs: number;
    residualChanges: string[]; verifyPreviousHealth: boolean };
  executionBudgetMs: number; retentionDays: number;
};
```

第一版限制：manifest≤512KiB、1～64制品且总payload≤32MiB（沿旧安全上限）、1～16steps、1～4health checks、单脚本≤32KiB、所有脚本合计≤128KiB、单事件输出≤8KiB、事件页1～100、每job本地/远端输出环限额4MiB；总时限1秒～30分钟、逐步1秒～15分钟且不超总时限、健康单次≤10秒/总≤120秒/连续1～5次、补偿≤5分钟。技术默认总30分钟、保留14天，不是业务耗时承诺；总时限包含等待锁/安装/健康，补偿另有明确预算。达到日志上限保留序号和截断标识，不重挂正文或无限缓存。未来扩大预算须显式新方案，不隐式放开。

releaseId为`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`且拒`..`；remoteRoot必须绝对canonical目录，拒`/`、NUL、控制字符、`..`和符号链接穿越，remoteRunId由宿主生成，不接受模型指定。sourcePath复用项目授权安全文件句柄，拒链接/非普通文件/越界；relativePath逐段安全且不可绝对。排他stage不覆盖已有release。限制、路径和脚本预算先检查，无需等外部Linux才能实现。

systemd-system及sudo必须明确显示审批，禁止交互密码、凭据env或任意隐式提升；custom必须提供start/status/stop和manifest归属证明，不能仅匹配PID/端口。statusScript、health脚本仍是获批程序，不伪称通用只读。远端网络下载必须在原脚本及changes中明确版本/URL/摘要/验证动作，无法核验资源不得标“冻结制品”。秘密保持远端已有受管引用，不入本地manifest/env/output；Known-secret masking只覆盖已知秘密，不承诺识别任意输出内容。

## 2. 宿主冻结、准备与跨域typed服务

先复核项目/会话/主机访问、工具启用及写权限，再读安全文件bytes冻结摘要/模式；冻结trusted hostId/host/port/user/key fingerprint/trust revision/credentialRevision/operationEpoch、应用runner模板hash与canonical root。FrozenManifest含schemaVersion、spec、按文件bytes/hash/size、targetHash、runnerHash、createdAt、operationId、planRevision；canonical UTF8序列化后SHA256。审批preview完整来源与步骤、权限、健康/恢复/不可逆，不能只显示manifest hash。

```typescript
type BoundContext = { projectId: string; sessionId: string; hostId: string };
type PrepareDeployment = { operationId: string; deploymentSpec: DeploymentSpecV2 };
type PreparedDeployment = { planId: string; manifestHash: string; planRevision: 1;
  status: 'prepared'; needsApproval: true; approvalRequestId: string; preview: FrozenPreview };
// DispatchTicket仅为FEAT017 Rust宿主不透明类型，不是可由JSON构造的DTO；
// 没有Deserialize/Serialize/Clone/Debug；内部claimToken不进入API/UI/日志。
// 只读公开binding含plan/approval/hash/revision/project/session/host/target/epoch/deadline。
type DispatchTicket = OpaqueHostDeploymentDispatchTicket;
type DispatchReceipt = { planId: string; jobId: string; remoteRunId: string;
  status: 'dispatched' | 'unknown'; completed: false; manifestHash: string;
  deploymentStatus: 'starting' | 'unknown'; ackVerified: boolean };
type JobView = { planId: string; jobId: string; remoteRunId: string; manifestHash: string;
  revision: number; state: JobState; phase: string | null; observation: 'live' | 'lost' | 'terminal';
  completed: boolean; remoteReceiptRevision: number | null;
  installResult: StageResult | null; serviceResult: StageResult | null;
  healthResult: StageResult | null; compensationResult: StageResult | null;
  residualChanges: string[]; lastVerifiedAt: string | null };
type EventPage = { job: JobView; events: DeploymentEvent[]; nextSequence: number | null;
  truncatedBeforeSequence: number | null };
type JobState = 'starting' | 'waiting-lock' | 'preflight' | 'staging' | 'installing'
  | 'configuring' | 'activating' | 'checking' | 'succeeded' | 'compensating'
  | 'failed' | 'failed-restored' | 'failed-partial' | 'recovery-failed'
  | 'cancelling' | 'cancelled' | 'unknown';
type StageResult = { state: 'not-started' | 'running' | 'passed' | 'failed' | 'unknown';
  stepId: string | null; exitCode: number | null; receiptSequence: number;
  reasonCode: string | null; verifiedReleaseId: string | null };
type DeploymentEvent = { sequence: number; receiptRevision: number; stepId: string | null;
  phase: string; state: JobState; occurredAt: string; stream: 'stdout' | 'stderr' | 'system';
  exitCode: number | null; output: string; outputTruncated: boolean;
  receiptHash: string; source: 'remote' | 'local' };
type FrozenPreview = { planId: string; operationId: string; planRevision: number;
  manifestHash: string; runnerHash: string; spec: DeploymentSpecV2;
  target: { hostId: string; host: string; port: number; user: string;
    hostKeyFingerprint: string; trustRevision: number; credentialRevision: number;
    operationEpoch: number; canonicalRoot: string; targetHash: string };
  artifacts: Array<{ sourcePath: string; relativePath: string; sizeBytes: number;
    sha256: string; mode: '0600' | '0700' }>;
  createdAt: string; expiresAt: string };
```

FEAT016服务接口：

- `prepare_software_deployment(bound, request) -> PreparedDeployment`，不执行远端写入；同(bound.projectId,operationId)+hash幂等，内容变更`operation_conflict`。
- `dispatch_frozen_deployment(ticket, approved_connection) -> DispatchReceipt`仅FEAT017审批内部可调用；bound从私有ticket派生，外部模型/客户端无claimToken构造权限。FEAT017持原子claim、目标复检及原Arc；FEAT016二次核ticket→plan/approval/target一致，在短事务创建唯一job/run后有界启动。
- `deployment_status(bound, planId, afterSequence?, limit?) -> EventPage`只读本地已核事件；不为UI状态查询偷偷连远端或执行probe。
- `reconcile_deployment(bound, planId, expectedRevision) -> EventPage`核原可信目标并只读指定run receipt；读取远端日志限额分页；撤权/变更不连接新target。
- `cancel_deployment(bound, planId, expectedRevision) -> JobView`按原批准取消政策，当前仍需相应写权限；未启动可CAS取消，已启动只能发专属请求并观察ack。不得重新审批原未知plan。

FEAT023对外AI工具映射：兼容旧`server_prepare_deploy`静态请求，新增可判别`deploymentSpec` v2；`server_operation_status`可附事件页；新增`server_reconcile_deployment`和`server_cancel_deployment`，计划ID由宿主绑定范围核验。FEAT025只读允许status与reconcile（仅读且允许可信连接）；cancel/prepare写权限，不由工具名称字符串自扩权。FEAT017新增software-deployment kind和dispatched显示/账本，禁止通用“SSH退出0=成功”。FEAT016不修改这三域源码或审批UI，根按精确共享白名单串行集成。

错误结构：`{code,message,retryable,planId?,jobId?,currentRevision?,sideEffect:'none'|'possible'|'confirmed'}`。稳定codes：invalid_spec、source_scope_denied、budget_exceeded、operation_conflict、revision_conflict、permission_denied、tool_disabled、target_changed、trust_revoked、environment_blocked、manifest_mismatch、lock_busy、dispatch_unknown、receipt_missing、receipt_conflict、output_limit、cancel_pending、recovery_failed。`retryable`仅同任务安全读或未发生副作用的明确步骤，不能自动重放安装。

## 3. 远端runner、状态机及身份

plan：prepared→claimed→dispatched→terminal；审批pending→executing-dispatch→dispatched/failed/unknown。job：starting→waiting-lock→preflight→staging→installing→configuring→activating→checking→succeeded；失败→compensating→failed-restored/failed-partial/recovery-failed；取消→cancelling→cancelled或unknown。observation-lost是观察属性，不把远端运行强改“未执行”。install非零和制品错且确证停止为failed（结果明细）；超时未确证退出为unknown。

启动握手≤20秒且不延长原审批60秒claim到整个安装生命周期；远端run目录排他创建。同targetHash+canonical root本地CAS和远端排他owner锁（runId/manifestHash/PID+Linux启动时间/receipt）互斥，获锁后再探测。远端既存lock只按真实owner活性核验；mtime过期不等无副作用，无法确证不抢锁。不同host/root不共享全局阻塞锁。锁释放必须owner compare，释放错误单列不能抹去主失败。

runner模板内容/hash随计划冻结。preflight确认Linux/架构、工具、权限/磁盘、setsid或systemd transient实际可用，条件失配在业务写入前停止；只创建受管run/锁的必要元数据，不能安装包/自动换方案。manifest、制品和脚本SHA核验后执行，shell参数严格quote，脚本文本独立文件不拼成命令字符串。每step独立进程组与时限，记录PID和启动时间；取消仅匹配本run，不按端口杀其他服务。

远端每阶段receipt原子rename，含schema/runId/manifestHash/targetHash、单调revision/sequence、stepId/phase/state、PID+startTime、退出码、actualRelease、安装/健康/补偿结果、已执行changes/residuals。stdout/stderr独立bounded文件，不解析日志字符串为权威终态。可信SSH提供传输/目标边界，但主机上有写权限的用户仍可篡改文件；不虚称远端receipt具独立签名。宿主核schema、大小、hash/身份、合法有序转移、历史单调，矛盾→unknown。服务和HTTP必须核本release/run/manifest标记、HTTP状态/连续成功/内容，默认禁代理/重定向；health不等任意网络扫描。

### 3.1 固定健康身份提取合同（CT-111-04，2026-11-29）

第一版只支持`service-identity-json-v1`，不是可配置任意JSON路径的探测平台。`loopback-http`从响应body、`script`从独立stdout取得唯一完整UTF-8 JSON对象（≤8KiB；拒BOM、重复键、前后日志、未知字段、隐式类型转换）；stderr只能作有界诊断，不作身份。HTTP必须满足冻结状态码、禁止重定向/代理且Content-Type为application/json；`expectedBodySha256`若存在再对原body校验，不能替代身份。script须exit0，仍不能跳过字段与实际进程核验。

固定对象：`{schemaVersion:1, healthy:true, releaseId:string, remoteRunId:string, manifestHash:string, instanceNonce:string, servicePid:positiveInteger, serviceStartTicks:decimalString, bootId:canonicalUuid}`，全部必填、无附加字段。`manifestHash`沿既有服务器域为64位小写hex，不能套用发布资源域前缀。`instanceNonce`为宿主生成32随机bytes的小写hex；它只作本次关联，不是远端加密证明。`serviceStartTicks`是Linux `/proc/<pid>/stat`字段22原十进制正数字符串，`bootId`读`/proc/sys/kernel/random/boot_id`。

审批前manifest只冻结`identityProof`和`run-context-v1`绑定规则，绝不让manifest包含自己的hash。宿主在短事务创建唯一job时生成remoteRunId/instanceNonce，持久化与plan/manifest/target绑定；runner仅将可信绑定写入排他run目录的不可替换instance文件和保留`NESTCRAFT_DEPLOYMENT_*`环境，再启动本实例。调用者env拒保留前缀；配方/模型不可提供运行期预期值。兼容服务须在启动时读取本次不可变instance文件，报告自己的PID/启动时间，而不是每次health读取可变`current`标记。不能输出此协议的服务须使用明确获批的script适配，仍需核真实服务和HTTP业务健康；不默认为通过。

激活成功后先独立读取服务管理器实际MainPID（systemd-user/system）及`/proc`启动ticks/bootId，再核其与本次instance记录和不可变release归属；custom的获批statusScript返回同结构状态，但runner仍独立复读`/proc`确认PID存活/ticks/bootId及受管instance归属。健康请求前后都复核相同进程身份；期间切PID/重启应清零连续次数并重新核绑定，不能把两实例的成功累加。HTTP/script观察的全部身份必须逐字节等于宿主绑定及独立进程观察，`healthy=true`，然后才计一次成功；达到冻结连续次数才能succeeded。

HTTP200但旧PID占端口、同release错run、错manifest/nonce/PID/ticks/boot、字段缺失/重复/未知、字符串冒充数字、进程已退出及健康后换PID均不计成功。可确定不匹配为health identity failed并走冻结补偿；无法核真实身份为unknown，不能补造成功或盲重放。结果持久保留预期/实际安全身份及失败code；任意有权限改远端文件/获批script的主体仍在信任边界内，此合同不冒远端恶意管理员的独立可信证明。

本次UI受影响：健康摘要、冻结健康步骤和三种身份不符状态，先在可操作设计中补齐并重验；不修改正式软件。节点/工具/审批导航不变。CT-111-04的合同具体化不新增用户业务选择。

### 3.2 审批派发接线所有权

`commands::servers::approvals::deployment::DeploymentDispatchTicket`由017的原子claim私有构造，字段私有、无serde/Debug/Clone，016只能读取`binding()`并消费值；不能从前端参数或序列化claim token重建。017在原Arc上recheck→mark dispatch→交票，016对DB的批准decision/epoch/deadline及plan/project/session/host/target/hash/revision再次核对后CAS创建唯一job，同事务调用`bind_job_in_transaction`绑定017账本；提交后在每次SFTP/启动I/O前调用`check_current_for_io(conn,&originalArc,now)`，连接必须是017交付原Arc。票据一次性Rust值不代DB防重，唯一approval/job及状态CAS才负责并发/重启防重。2026-11-29 FEAT016已按FEAT017 v2实际源核对这些真实接口，不直接修改017源码；组合挂载和编译仍由根验证。

20秒内只交付已核远端ack的`DispatchReceipt{status:dispatched,completed:false,jobId,remoteRunId,...}`；确认发出但ack未核为`unknown`并保原job。017审批账本显示“已派发，查看部署任务”，本次许可已消耗、无再次执行按钮；job后续健康/补偿结果由016独立演进。不能调用旧finish(succeeded)把派发当部署成功，也不将原60秒claim持有到长任务结束；断线/重启只查原job，不新claim原审批。

## 4. 恢复、取消与兼容

应用启动对dispatched/nonterminal标lost，先读本地job，再在用户发起对账或已有授权观察任务中核原信任/key/凭据/权限，查询原run；ack丢失亦只查该run。record缺失不能证明未启动；不创建第二run/重发安装。目标/key改变、删host或撤信任保留“远端可能继续，当前无法核查”，禁止接到新host。

cancel-request文件含run/manifest/nonce/revision及已批政策，runner检查后ack，包事务默认等当前step；关闭SSH不等停止。仅child确证退出且适用补偿/旧健康通过才cancelled；无法确证unknown。activate后恢复旧current与unit/旧服务身份健康；不可逆包/迁移changes不假装卸载，完整记录failed-partial。用户修复须新operation/manifest/审批，原失败链保留。

[DB设计](../DB/DB-CR111-FEAT016-部署任务与阶段回执.md)提供迁移、CAS和回退。旧static-site-release v1/上传下载/SSH原合同保留，旧客户端遇新kind拒绝执行；执行中run不得盲回退runner/删目录。不会读取/迁移用户真实秘密。

## 5. 工作包义务账与实现边界

| 义务 | 需求 / 设计 / 实现责任 / 验证 |
| --- | --- |
| DEP-01 冻结/工具调用 | AC01；§1～2；FEAT016 spec/bytes，FEAT023接线；真实工具+计数 |
| DEP-02 批准/目标/CAS | AC02；§2～3；FEAT017claim+本域dispatch；双目标/并发 |
| DEP-03 软件安装健康 | AC03；§3；本域runner/service；隔离真实Linux |
| DEP-04 长时与重启 | AC04；§3～4；job/event观察；>60秒+重启计数 |
| DEP-05 异常边界 | AC05；§1/3；验证器/runner；故障注入 |
| DEP-06 补偿残留 | AC06；§4；runner/receipt；旧新版本健康 |
| DEP-07 根互斥 | AC07；§3；双CAS/ownerlock；双进程 |
| DEP-08 不重放对账 | AC08；§2/4；job+reconcile；断线/ack/崩溃 |
| DEP-09 取消归属 | AC09；§4；cancel+PID identity；两个真实进程 |
| DEP-10 权限隔离 | AC10；§2/4；本域+023/025窄接线；负向矩阵 |
| DEP-11 日志可信 | AC11；§1/3；event受控输出；大输出/伪造标记 |
| DEP-12 UI完整 | AC12；[UI](../UI/文档/UI-CR111-FEAT016-软件部署与任务恢复.md)SC01～07；DeploymentPane；四配置逐图 |
| DEP-13 兼容迁移 | AC13；[DB](../DB/DB-CR111-FEAT016-部署任务与阶段回执.md)；旧回归/迁移恢复 |
| UI-SCROLL-001 | AC12，UI-CR049-v1：UI SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E、CR SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2；列表/详情/脚本/editor/log/dialog分别初始、hover/focus隐藏，滚动/连续raw首≥700/末<700、停止700隐藏、保宽<1px/焦点草稿选区/嵌套，实际图审。 |

源码准入后本域建议新`src-tauri/src/commands/server_deployment.rs`、`src-tauri/src/ssh/deployment.rs`、新`DeploymentPane.tsx`/独立CSS；`servers.rs`facade、`ssh/mod.rs`模块/stream、`commands/mod.rs`、DB迁移、`lib.rs`命令注册、`src/api/index.ts`服务器段和Workbench部署入口分时精确GO。不改server_approvals/OperationApproval/App/ai_tools/capabilities/platform源，根不得把共享文件算跨域编码豁免。无需新依赖。

## 6. 实际状态与验证路线

本轮完成规格/设计及独立tmp源提案，不改正式源码、不build/native/真实主机。测试方法见[TEST](../Test/TEST-CR111-FEAT016-软件部署与故障恢复.md)；设计证据见[REPORT](../Test/REPORT-CR111-FEAT016-部署设计验证.md)。当前没有已确认可用Linux：既存探测WSL未安装、Docker/Podman常见位置/PATH未找到；未安装系统组件。协议/状态单测不冒真实Linux安装、进程取消/健康恢复。缺环境限制AC03/04/06/08/09真实证据，仍须完成本地可实现和可复跑测试。根集成应运行新全库Rust、build、desktop/MCP及完整UI；旧Rust精确继承不能覆盖新源。

### 6.1 本批源提案与真实边界（2026-11-29）

本次合同收尾限定 FEAT016／Story127，允许修改本域 tmp 提案及 Story/Feature/LLD/DB/UI/Test；正式 src/src-tauri、依赖／配置、共享 README／总览／workbench-v4 冻结。旧源提案已先完整复制到提案内 `history-source-handoff-v1/`，原根交接证据不覆盖。方案先于本次提案修复：只用现有 deploymentSelection（不另建导航模块／job 表），Workbench 是唯一选择消费方；本地选择查询联合原 tool_approval、017 dispatch 账本、现有 job 与 session，核六字段、完整 hash 关联后才发布 scope/page。请求成功消费后持久保留只读位置，刷新重核原 job；失配及存储异常一律关闭远端分支。只读选择不继承 context.writeAllowed，所有连接入口及隐藏子组件 mount I/O 同时受限；Pane 只读本地轮询，显式远端 reconcile 在只读入口也禁用。普通无选择工作台继续既有自动连接。只修有效设计要求的权限行为，不改变设计资源或可见排版。

验证增量：提案真实 TS 模块和 Workbench/Pane hooks 离线执行，覆盖初始只读入口无 SSH、已有连接隐藏 mount 无 I/O、scope/请求/job 失配不消费、迟到请求、刷新同任务与普通工作台连接；另直接执行从 Rust 源提取的原选择SQL。查询按原审批、FEAT017 dispatch账本、现有 job、session、plan及完整target/manifest hash绑定。仅当本地范围查询和返回六字段全部相符后才消费。只读入口使用持久选择状态，在Workbench自动连接/探测及隐藏子组件远端mount之前阻断；Pane只读本地status轮询，不触发reconcile。该测试仅证明离线源行为，不代真实IPC／Rust编译／整产品或Linux。017同事务job绑定发生在本域事务将plan CAS至`dispatched`之后，绝不追加prepared要求；原ticket/Arc、完整含credentialRevision的targetHash、安全target逐对象比较、20秒、逐I/O fence、健康和partial义务全部保留。

本批仅在本域tmp形成runner／host／SFTP／SQL／GUI／React实施源码，正式src与src-tauri冻结。采用架构匹配的可信发布ELF及审批冻结SHA；不在远端临时安装工具链／编译。没有登记制品时prepare返回runner_release_unavailable，不能用测试fixture冒可用runner。

runner-v1选择setsid监督并显式拒绝systemd-transient，不自动换方案；systemd-user/system与custom服务仍按完整获批脚本及真实MainPID／proc观察。systemd-system写unit要求runner实际euid0；非root即便sudo可用也在业务写入前阻断。这是当前提案适配限制，尚未完成所有环境组合；根需在集成前固定或补实现，不改变已确认需求来伪装通过。

健康审计存于typed receipt：最近最多5次观察＋累计次数＋最多4项检查各自最终证据，包含安全expected binding、actual身份、前后独立进程观察、状态／exit／失败code／连续次数／body摘要；总receipt≤64KiB。健康stdout仅进身份解析及审计，不复制body到普通日志。宿主复验每项冻结检查与连续次数，阶段passed字符串不能替代。原健康parser复用未改。恢复旧服务后始终核旧身份健康；失败主因与锁释放错误分别保留。

SFTP排他run及文件创建、禁止链接路径、制品回读核验；启动channel只执行固定quoted launcher，退出0不是ack；ack以绑定receipt＋独立proc为准。原run日志按receipt序号从固定512槽读≤100帧，槽已复用则冲突重读原run，不重启runner。取消请求临时文件完整回读后rename发布，沿原nonce重试，未见ack／未确证退出不能标取消完成。宿主目标复检使用同DB连接复建017完整targetHash，网络不持全局DB锁，迟到结果在CAS事务再次核目标与scope。

本地离线SQL／前端／Rust解析结果见[源提案验证记录](../Test/REPORT-CR111-FEAT016-源提案离线验证.md)。FEAT017 v2的完整targetHash/安全target、私有票据、持久scope、readonly/plan写限制及pending幂等已与本提案实际源码逐字段核对；精确target、行段、字段和SHA见[FEAT016本域合同差异清单](../tmp/CR111-feat016-source-proposal/integration/contract-findings-v2.md)。跨域提案尚未组合编译，因此不能称双方已联调或可直接进入软件验收。正式软件AC01～13、Rust测试执行、Linux、软件UI成对／动态滚动、用户验收均未执行。只读本地选择现在同时接受`dispatched`和`terminal`的持久计划状态，且job/run必须仍满足原审批与账本六字段绑定。

### 6.2 首次真实组合编译9错误修复方案（compile-repair-v3）

本节覆盖上文“尚未组合编译”的当前事实：根在只读固定副本 `docs/tmp/CR111-deployment-validation-v2` 对016＋017 v2进行了首次真实检查，前端tsc exit0，Rust lib测试编译exit101。直接解析 `CR111-root-deployment-compile-v1.jsonl` 的compiler-message及rendered：8条E0425/E0433位于GUI第75～101行，1条E0308位于host第406行；没有Rust测试执行通过结论。输入声明的owner016Terminal=false为当时的provisional状态；本次先核v2进程exited/exit0及18:43 final pins，再从终态包修复，逐目标核输入一致性，不改旧证据。

用户本次明确授权本人修FEAT016真实源码提案，禁止委派／另启CLI／子代理；仅写本域tmp及LLD/DB/Test/Story127/Feature016，不写正式软件、017/025/023/005、共享导航或根lab，不使用Cargo/build/native lane。任何变动前已将完整85文件v2包（含原history）和文档/pins复制至 `history-contract-v2/`，不覆盖旧history。

最小修复：GUI继续以`super as domain`访问deployment，8个服务器助手／HostAuth引用改为显式`crate::commands::servers::*`，复用真实私有祖先实现，不建门面、不复制认证类型、不新增SSH连接。host的`job()`保留原查询、scope条件、解析与四个稳定错误码，仅在返回链末以`map_err(String::from)`将`&str`转为签名要求的String。其余模块逐条核查：host的super是servers，contract的super是deployment（独立runner中为crate root，均含health），health测试super是health，ssh transport的super是ssh；对应路径不改。

原Arc、信任、完整targetHash（含credentialRevision）及safe target分别核验、同事务job绑定、每I/O fence、六字段scope/readOnly无自动SSH、pending/plan权限合同均保留。DB无结构、迁移或数据语义变化；UI无可见／交互变化、无新增滚动区域，UI-SCROLL-001原两规范hash及history/detail/editor/script/log/dialog、700ms、保宽／编辑／焦点／选区／嵌套义务全部继承，软件证据仍未验。

验证只运行原离线脚本、Rustfmt解析、精确diff/包pins和补丁check；明确不是Rust测试。修后保21完整目标及5共享精确delta，更新integration final pins/manifest/handoff后停写，交根在新精确组合复验。当前正式src的005/025十四源及001两源来自根applied证据，既有023 CSS等变化以本轮1609文件保护基线保留，不回滚、不列作本域改动。可信ELF未构建／登记、Linux runner未构建／实测，以及原AC缺证与适配限制均不因本次修编译错误而通过。

### 6.3 binding-v4 普通入口续修方案（先于候选代码）

授权：用户明确要求开发入口续修；唯一写树 integration，只写016域文档、设计、tmp，不改正式源、不跑Cargo/build/native，不委派。旧compile-repair-v3 writer已exited/exit0，旧包保留。正式App仅hostId/visible；根固定v3组合Rust编译与46项定向已通过，仅证明该固定后端组合，不证明普通GUI入口。正式树尚缺部署模块的实测差异如baseline记录，不能整文件覆盖其他域变化。

最小链路：普通部署页显式选择项目AI会话，`server_deployment_scope_candidates(hostId)`从本机session JOIN project列候选（同host优先，再未关联host；ordinary，不读取正文，最多100）。`server_deployment_scope_begin(hostId)`使该窗口/host原绑定失效并产生后端随机selectionId；`server_deployment_scope_bind(hostId,selectionId,sessionId)`从session行推导projectId，不接收projectId，核主机、项目存在、ordinary角色、权限白名单/工具开关和保存主机/显式trust，再签发随机bindingId及精确triple、标题。候选triple不是授权；模型/前端/路由/缓存不能构造bindingId。仓库没有ownerId列，不虚构主机owner：沿本地DB保存主机＋用户确认的精确SSH目标trust边界。未关联host项目聊天仅显式绑定本部署，不UPDATE会话、不自动连接或探测。

绑定存在本进程窗口/host槽，不持久化；刷新/卸载/更换/审批回跳以begin撤销，后一次begin覆盖旧selectionId，迟到bind不能签发。普通API必须携带当前window所属bindingId；后端每次解析再核triple、窗口/host槽、30分钟有效期、session项目/主机/角色/权限/runner及项目根、保存主机身份/显式trust revision与operation epoch快照。任何变化保持拒绝，不能context自动换scope或解只读。BoundDeployment携带租约fence，长操作既有本地提交/远端I/O前复核继续检查租约。mode未知拒绝。begin/bind无SSH或凭据读取；prepare沿既有冻结/安全制品/可信runner约束；runner未登记仍拒绝，不能冒部署可用。

审批六字段选择继续只读，经原selection_scope账本核验；无bindingId不可写或远端对账，plan/status只允许原selection.planId。前端响应必须通过host/visible/selectionAllowed/单调序列fence，审批到达同步锁死，迟到context不得解除。切换先保存旧范围草稿、清旧任务再换key。普通终端/文件/监控mount I/O沿v3基线，选择只增本地API，不触发SSH/probe/metrics。

AI合同：023从宿主ToolContext.project_id/session_id/data_dir取得绑定，host只作selector，经`BoundDeployment::from_host_binding`及每操作DB/工具/权限/主机信任复核；模型不提供project/session/bindingId/approved。GUI选择不写入或替代AI ToolContext。AI可信项目会话仍可经同一domain准备；023实际接线/真实工具计数仍由023与根验证，016不越域修改。

设计依据SC-F016-DEP-08 v4及design-pins，单候选列表、14状态、浅深宽窄实际渲染图审。根尚未登记路由/总览，sourceGO=false，仅tmp候选。UI-SCROLL-001两规范SHA沿§5：候选列表/弹窗＋原history/detail/editor/script/log/dialog，700ms、嵌套隔离、宽度/草稿/焦点/选区保持；本域设计检查不替代根同条件设计/软件动态和完整图审。

## 2026-11-30 正式来源校验与普通stdio执行器增量

本节替代旧AI写经`from_host_binding`的过窄描述：读绑定为LocalRead；AI准备／对账／取消使用可信ToolContext构造Ai来源，逐写复检总开关及Feature/只读边界；GUI使用Desktop(LeaseFence)，批准派发用ApprovedDispatch。GUI每次核lease与真实project/session/host绑定，不能只核token。普通product stdio初始化固定内嵌runner，managed/smoke必须在读资源前返回；无外部下载或sidecar回退。

受检应用独立v25三目标、v27两目标，和017v26及023calls-v6同批生效；GUI桥只走017 typed GUI入口，不走字符串marker通道；adapter同步ctx签名。DB复用既有持久任务/事件/审批表，无新增迁移。取消请求提交但远端未确认时返回unknown及原任务身份，不把传输成功当取消完成，不因授权变化泄露正文或重放。

正式组合编译成功，部署65／0／0、审批50／0／0、平台53／0／0，含stdio八子模式及unknown回执。原始运行身份和结果见[现行报告§20](../Test/REPORT-CR111-正式集成与剩余能力-v3.md#20-当前剩余能力与完成门槛2026-11-30)。新正式EXE的真实SSH/原生重验与完整动态仍待，旧v13实证只覆盖其固定版本。

### 2026-12-01 重启后 AI 显式重连只读对账增量

CR111-P1-01：原连接 pin 在进程重启后失效，AI 原对账入口也因此拒绝读取。采用 `reconcile_bound_ai_readonly`：仅 AI origin，复用完整项目／Feature／会话／主机／权限／工具与总闸复核，只允许已显式连接的同冻结目标读取原 remoteRunId。本地更新原任务观察；不隐式连接，不替换 dispatch pin，不开放取消／重派发／重放。无当前连接返回 `reconcile_connection_unavailable`；cancel 保留 `original_connection_unavailable`。DB 不变，无新增 UI 或滚动区域。FEAT023 仅路由接此 helper。独立单域候选经根审查后在 v20 隔离组合编译通过，重启显式重连正例及原拒绝语义两项真实 Rust 定向通过（各1/0），远端只读夹具检查写入与 exec 不增加；正式应用与整体验证另记。


## v5-r2 绑定空历史与离线本地冻结组合态（2026-12-01）

采用可操作资源内部标识 `UI-CR111-FEAT016-v5-candidate-r2`，作为 SC-F016-DEP-09/10 本轮设计基准；当前公开入口保持不变。授权依据为 CR-111 用户“可以，就这么干，授权你开发”“把需要补全的能力补全”。原 v4 其它场景继承。离线已信任且已绑定时可本地冻结并申请审批；提交不执行远程命令，真正派发/核查/取消保持原连接与权限合同。新建草稿及申请审批不清离线上下文。已绑定空历史明确范围，无历史行，新建不改变绑定。

根实际运行 Edge 四配置12图，28项检查（准确计数以设计结果为准），逐状态截图及真实冻结/申请/新建交互通过；查看12图联系图及5张原图。最初断言把“本机冻结”误读成“本地冻结”和窄屏隐藏树innerText错误的失败保留r1～r3。已在验收脚本修正，不改设计迁就断言。结果 `docs/tmp/CR111-feat016-review-fix-v64/evidence/design-runtime-v64.json`，根集成记录及三资源SHA见同包 `root-integration.json`。

UI-SCROLL-001沿用UI-CR049-v1（B614AE94…F7B67E）及CR049（FA02FFC6…6FBEE2），detail/editor/history/dialog/script适用；本次初步真实滚轮显隐与宽度/草稿检查通过，但尚无完整连续700ms/同条件动态成对证据，不签该义务或AC12完成。当前只放行组合态八图的软件补验，软件实现与差异另记录。


## 2026-12-01 v22 受检集成准入

授权使用真实用户原话“可以，就这么干，授权你开发”“把需要补全的能力补全”。各候选由独立单 Feature 上下文形成，根仅核对并精确集成。 采用 UI-CR111-FEAT016-v4-s2 终态补充页 SHA 66D34F535CE06A33D3EFD5FBE36DD04B2A0BB2DA872E1A3FA62F77810B0D605A。真实补偿 passed/approved_compensation_completed 的原因小字为“详见阶段记录”，避免误称未发生业务变更；四组终态只读语义补充，不改变主部署设计或软件。v72设计4配置20图通过；软件同run实测4配置24图，根已看联系图及宽浅/窄深恢复卡。computed与设计ink一致，条件颜色软件补丁不采用。原终态v4-s1证据保留历史。v76未信任握手四配置及scope合计10项通过，未接受信任/认证/命令；v67空历史/离线实际23项通过，旧未信任驱动绑定顺序失败由v76正确路径补验。UI-SCROLL-001 采用 UI-CR049-v1，规范 SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E，CR-049 SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2；实际滚动、连续滚动、末次700ms隐藏、保宽、草稿/焦点/选区与嵌套隔离仍须新 App 定向补验。
