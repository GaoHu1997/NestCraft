# LLD-CR107-FEAT020：产物证据与待验收门禁

- 日期/工作层级：2026-11-27，正式后端开发及隔离验证；唯一执行上下文 `/root/execute_feat020`，项目 `NestCraft@D:/work/NestCraft`。
- 授权：[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)，用户原话「可以，就这么干，授权你开发」。本包不含远端、生产或付费服务调用。
- 关联：[FEAT-020](../Plan/Feature/FEAT-020-自动验证与结果交付.md)、[STORY-042](../Plan/Story/STORY-042-自动验证集成与有限返工.md)、[STORY-043](../Plan/Story/STORY-043-批次交付与验收依据.md)、[STORY-055](../Plan/Story/STORY-055-设计覆盖与视觉证据门禁.md)。基线 HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`；编码前工作区已有其他 Feature 未提交改动，均保留。
- 允许源码：新增 `src-tauri/src/commands/execution_delivery.rs`。`execution.rs` 的模块声明与 worker 接线由 FEAT-019 执行者串行集成，本包不并写。共享注册与导航由主协调者集成。

## 1. 当前问题与复用

现有 `run_task_with_adapter_checked` 在 `AdapterOutcome::Succeeded` 后直接从 verifying 到 succeeded，没有独立读取有效产物和证据。已有工作包、义务、映射、任务、attempt/fence、冻结计划与授权为唯一任务权威；交付服务不增加平行任务状态机，不改需求正文，也不接受 CLI 报告自称 passed。

## 2. 本包选定方案

1. 由受管 worker 指定已授权隔离根与实际产物相对路径，服务重新读取文件字节，检查路径、链接、大小，产生排序稳定的 SHA-256 产物清单。记录的制品 hash 变化后旧证据无效。
2. `DeliveryContext` 绑定 project/task/attempt/fence/package/revision/plan/source/ac/design/consumedBaseline/environment；证据身份还包含实际产物清单 hash。门禁从 DB 独立读取确认工作包、任务及本 Story 的完整义务，不能用调用方给出的 AC 子集缩小分母。
3. 自动命令验证必须对应确认义务中的 `methodRef=command:<规范化命令 SHA-256>`；命令配置包括程序、参数、相对 cwd、超时和预期退出码。服务执行实际进程、读取完整输出并计算日志 hash，只把实际退出匹配、捕获完整、未超时结果登记为 passed。命令能做的事由已冻结命令和 FEAT-019 执行授权限定，不以自然语言命令分类代授权。
4. 视觉/动态视觉义务只接受可信评审记录的成对设计/软件证据，并绑定同条件、设计/产物版本与无开放差异结论。构建、DOM/几何和生成器自评不能替代；本包不伪造视觉判读器。不具备可信评审记录时保持未验证。
5. 最终差异审查单列门槛。失败、未执行、未知副作用、缺必需义务、过时源/产物/环境、开放差异或缺审查均禁止 `technicalReady`。技术就绪只返回 `storyStatus=待验收`，不提供 AI 自签「已完成」路径。
6. 增量证据与报告沿用执行域的 append-only 表，完整日志为受管文件；DB 保存元信息、摘要、URI/hash及状态。幂等键包含绑定和证据 hash，旧证据保留但不匹配新绑定。产物/源变化后读报告实时复检，不把旧报告当当前验收依据。

## 3. 义务与验证清单

| 稳定义务 | 来源 | 实现/验证 |
| --- | --- | --- |
| CR107-DLV-01 | STORY-042 AC-01/02，STORY-055 AC-06/08 | exit0缺产物/漏义务/缺证据不放行；从DB枚举完整分母；隔离单测 |
| CR107-DLV-02 | STORY-042 AC-03，STORY-055 AC-05/07 | 产物/源/设计/AC/环境绑定；换源、旧制品、旧fence证据不可用；隔离单测 |
| CR107-DLV-03 | STORY-055 AC-03/04/07 | visual/dynamicVisual须成对可信记录；command/DOM不能代验；负向单测 |
| CR107-DLV-04 | STORY-043 AC-03/04 | 无业务验收授权不返回已完成；本包仅待验收，不改正文；单测 |
| CR107-DLV-05 | STORY-043 AC-07/09/10 | 日志完整性/文件hash、幂等与历史不覆盖；损坏证据失败关闭；隔离单测 |
| CR107-DLV-06 | STORY-042 AC-08 | 最终差异审查无记录/失败或unknown副作用阻断；负向单测 |

本包不把 STORY-042 的全部自动返工/串行 Git 集成、STORY-043 全部 outbox/自动验收及 STORY-055 全部 UI 准入记为已实现；它们仍按各自历史状态和实际接线证据记录。

## 4. UI/数据与兼容性

- 本包只增加后端服务，不改变界面、可见文案、控件、状态渲染、布局或滚动容器；UI-SCROLL-001 不适用。未来 UI 必须另走先设计与动态视觉验证，不以本后端门禁代替。
- 数据设计见 [DB-CR107-FEAT020](../DB/DB-CR107-FEAT020-产物证据绑定.md)。所有者 API/runner 内部写证据，AI 工具只允许查询，不能直接登记 passed 或确认业务验收。
- DB 增量幂等建表，不改变已有任务状态约束；旧任务无交付证据默认门禁未就绪，不自动补假通过。回退可停止使用新增服务并保留只读历史表，无破坏迁移。

## 5. 实施与结果

计划：固定接口 → 独立服务与定向隔离测试 → FEAT-019 worker 调用接入 → 集成测试。实际测试/接线状态在本节追加，不沿用旧测试数。

### 2026-11-27 受检恢复与当前结果

执行续接身份 `fresh_feat020`，仍唯一 FEAT-020，原文件全 NUL 后按本冻结方案及真实 worker 接口重建。只修改 `execution_delivery.rs` 与本 Feature 文档；UI-SCROLL-001 无受影响页面，不新增 UI。实现清单：

- 实际文件清单及预算、安全相对路径、链接/reparse/device/ADS 拒绝、稳定 hash；在受管 Git 工作树额外绑定 HEAD、修改与删除的追踪文件和未忽略新文件。源、文件、当前 attempt/fence、已确认包、实时授权、runtime/worker 目标和环境均重核。
- 独立编译完整权威源并比较每个 AC/场景 owner/kind/sourceHash/itemHash 与执行处置；当前 Story 完整 required 分母与映射不能由调用方缩小。缺证据/失败/未执行/未知/旧版本/开放差异均阻断；技术通过最多待验收。
- 内部受信评审记录与 main 窗口专属 IPC，手工 JSON 不能签 command；最终差异审查须包含当前已封存的 `changes.patch`。视觉需要同条件的成对资源，动态至少三组成对序列；`UI-SCROLL-001` 只接收动态视觉方法。服务验证记录和资源版本，不自称自动目视判断通过。真实用户的评审与 UI 流程尚未执行。
- 精确 `CommandSpec` hash 对应确认 methodRef，通过受管 executor 接口执行后封存完整 stdout/stderr；命令意图持久化防重复，started/unknown 不重放。生产 sandbox executor 由受管执行域接入；本包测试的本机 PowerShell 夹具不冒充生产隔离。
- 查询每次只读实时评估，不写报告，历史 report/receipt JSON 不能单独证明当前通过。已核对 worker 封存、实时任务查询和 Tauri 命令静态注册；真实 IPC 操作、正式隔离执行器未验证。

实际源码隔离测试 **22/22 通过**（本模块 10 项＋真实需求源/语义 12 项，0 失败）；中间整库回归包含本模块 **10/10 通过**，同时另两项非本模块回归失败。最新源码定向结果及源指纹见 [验证报告](../Test/REPORT-CR107-FEAT020-交付证据门禁验证.md)。正式受管验证命令未接执行器，未通过前仍“验证中”，不提升全部历史 AC 或宣称已交付。

### 产物与最终差异审查补修（CR107-DLV-01／06）

当前受管计划只定义 `cr107-managed-plan-v1` 的 `implement` 阶段；没有将下游 `requiredArtifactKey` 解析为具体产物修订的正式数据，也没有已授权且可独立识别的纯证据交付计划。对没有命名产物依赖的当前受管实现，使用固定 Git 基线上的实际变更集作为整体制品，可以是文档、其他文件、新增或删除。宿主证据和验证目录不算业务变更。旧快照、无实际变更、缺基线或未封存当前差异均有明确阻塞。有下游逻辑产物键时，须等待正式逻辑键和修订绑定；不把同名文件或无关文件认作已交付。

由现有 `snapshot_artifacts` 附带固定基线、跟踪/未跟踪路径、现存文件 hash、删除记录和跟踪补丁 hash。校验时独立重算并与当前 worker 回执比较；每个现存变更都须在实际封存清单中。最终评审必须引用当前封存的跟踪补丁（包括删除）以及其中没有的每个未跟踪产物，绑定完整变更集。这里验证的是引用及覆盖，仍由可信评审者判断内容。新规则只改 `execution_delivery.rs` 和本域文档，不改 worker、DB 表、界面或滚动区域。验证为真实临时 Git 仓库、隔离数据库和正式 crate 定向回归，覆盖纯元数据、缺逻辑绑定、漏封存、漏未跟踪审查与删除交付。

实际验证：`cargo +1.95 test --manifest-path src-tauri/Cargo.toml --lib commands::execution::delivery::tests -- --test-threads=1` **14 通过、0 失败**；`rustfmt --check` 通过。源码 SHA-256 `afa365a98e825c2d69760ee38c66f2255d5e5bb2f12f76d74a69e549a13a1db5`。详见[验证报告](../Test/REPORT-CR107-FEAT020-交付证据门禁验证.md)。仍缺正式逻辑产物绑定和生产沙箱验证，不改变 Story 的实际验收状态。

### 命令回执结算一致性补修（CR107-DLV-05／06）

工作包 `NestCraft@D:/work/NestCraft + FEAT-020`，执行上下文 `/root/feat020_remaining_contract`。沿用本包授权，关联 STORY-042 AC-01～03、STORY-043 AC-09/10、STORY-055 AC-08。仅修改 `src-tauri/src/commands/execution_delivery.rs` 与本特性方案、DB 说明及验证记录；无界面影响，无迁移，UI-SCROLL-001 不适用。

- 命令意图已在进程前持久化；当前结算先写证据再单独更新意图，后一步失败仍可在义务明细看到通过。改为进程结束、日志封存之后，在同一短事务中复检并保存证据、关联当前意图；更新必须命中一个 `started` 意图，失败全部回滚。启动认领先提交，不能持有事务执行命令。执行、封存或结算不确定则保留未结算的拒绝重放语义。
- 交付查询独立核对命令意图是否已结算，且状态、证据 ID、方法和当前绑定一致。对旧有单边证据失败关闭；无表结构变化，不自动重放或清理历史记录。注入 SQLite 结算写失败，验证无有效证据、重试不执行；对已通过记录移除回执关联，验证明细及交付均不再通过。
- 待接线条件不变：生产验证执行器必须证明冻结的程序身份与版本、工作区外文件及网络限制、超时整树停止、输出完整和授权撤回边界，接线时释放应用全局数据库锁再执行进程。当前运行时仅冻结实现阶段及引擎，不能用该组合或测试进程冒充验证执行器。逻辑产物键需可信计划声明并在结算绑定实际修订，消费方校验预期修订／基线；纯证据阶段需要单独已授权计划类型和必需证据契约，当前仅有工作树实现计划。

实际结果：正式 Rust crate 的带清单临时测试副本执行定向 **15 通过、0 失败**，源码隔离夹具 **29 通过、0 失败**，格式检查通过；源码 SHA-256 `80eb24982dd5e2fabb2d950c3defe929a9552c8ce5509d48c5d1789249438df8`。详见[验证记录](../Test/REPORT-CR107-FEAT020-交付证据门禁验证.md)。只完成本补修的技术验证，未触发生产命令、实际跨任务消费或用户验收。

### CR-107 逻辑产物键绑定接口起草（历史）

本次续接目标为将 `requiredArtifactKey` 绑定到一个可复核的实际制品修订。现行 `execution_worker_receipt.artifactJson` 只记录路径、字节数和 SHA-256 文件清单；`execution_dependency` 只保存 `requiredArtifactKey`，并无生产者对逻辑键的权威声明、键到路径映射或被消费修订快照。消费者侧结构化依赖正在由 FEAT-003/FEAT-019 独立工作包定义，尚未包含生产者输出声明。交付端不能从名称相似、自然语言、调用方输入或目录布局推断映射；因此当前 `DELIVERY_REQUIRED_ARTIFACT_UNRESOLVED:<key>` 是必要的失败关闭。

为避免隐式文件约定，建议 FEAT-003 在权威 Story 源加入单独的结构化输出声明（并由完整源编译器纳入 source/manifest hash）：

```json
{"artifactOutputs":[{"artifactKey":"report.final","relativeUri":"deliverables/report.md","allowEmpty":false}]}
```

`artifactKey` 为最长 128 字符的小写逻辑标识，格式 `^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$`，只在 `(projectId, producerStoryId)` 内唯一；不得是路径或大小写变体。`relativeUri` 是相对于 worker 隔离工作树根的单个普通文件精确路径，使用 `/` 分隔。声明缺失表示没有受支持的命名产物，不代表任意变更集自动符合所有依赖；重复键/路径、非法路径、声明文件缺失、禁止空文件但长度为零、同一路径多声明均阻断。需求源编译结果需暴露 `artifactOutputs` 的逐项 hash 与拥有者 Story，FEAT-019 只传递从该编译结果派生的依赖键，不接受 IPC 调用方补值。

交付验证仅可在当前 worker 回执的 `ArtifactManifest.files` 中按规范路径精确找到唯一项，并重新计算其 SHA-256 与字节数。逻辑修订身份需包含 project/task/producer Story/artifactKey、relativeUri、sha256/bytes、attemptId/fence、packageId/revision、sourceManifestHash、planHash 与 consumed baseline；同键重跑或任何绑定字段变化产生新修订并使旧验证失效。零项或多项匹配、旧 attempt/fence、回执/文件变化、未授权执行者、未知副作用均阻断。`expectedRevision` 若由消费者需求源声明，须按冻结的修订标识精确比较；未给出时记录实际消费的修订，不能把前置任务 `succeeded` 当成该键交付已验证。

现行表结构不足以保存上述跨任务身份与消费审计。建议由 FEAT-020 后续 DB 增量追加只读历史表 `execution_artifact_revision`（revisionId、projectId、producerTaskId、producerStoryId、artifactKey、relativeUri、sha256、byteLength、attemptId、taskFence、packageId、packageRevision、planHash、sourceManifestHash、consumedBaseline、deliveryBindingHash、createdAt），唯一键覆盖 producer task/attempt/fence/key/revisionId；追加 `execution_artifact_consumption`（projectId、consumerTaskId、predecessorTaskId/storyId、artifactKey、expectedRevision、actualRevisionId、actualSha256、consumerPlanHash、consumedAt），并以受检逻辑修订外键关联。两表仅追加，不回填旧文件名为逻辑产物，不覆写旧 revision。FEAT-019 的领取/派发事务应要求每条正式依赖都有已验证且当前的 revision，冻结其 revisionId 到消费快照；源/制品/基线变化时按现有证据失效机制重新校验。此提案不执行迁移，不改变当前表或 FEAT-019 门禁。

回退可停用这两张新增表与解析接线并保留只读历史；兼容旧任务时无逻辑 revision 的依赖维持阻塞，不猜补、不自动成功。接口归属与最小交接：FEAT-003 负责源声明与编译输出；FEAT-020 负责从可信 worker 回执验证文件并登记 verified revision；FEAT-019 负责派发消费前置 revision 并冻结实际消费快照。由于前两项独立工作包尚未交付，本次只记录该方案和既有失败关闭结论，未变更源码或数据库，也未宣称跨任务消费已实现。

### C107-ART-03 后端修订与消费服务（已通过本域定向验证，待跨域集成）

跨 Feature 补充协调采用了上述生产声明方向：通过 FEAT-003 正式编译器读取 `RequirementScenario.artifact_outputs` 和 `artifact_dependencies`，key 精确规范式，revision 为完整逻辑绑定 `sha256:<64 lower hex>`。本 Feature 在 `execution_delivery.rs` 自有建表入口新增只追加的逻辑修订及消费表，先更新 [DB 说明](../DB/DB-CR107-FEAT020-产物证据绑定.md)，不改共享 DB 初始化或任务状态机。无权威输出声明的命名依赖仍阻断；不能从同名文件或调用方 JSON 生成输出声明。

内部接口（无新 IPC/AI 写入口）：`resolve_verified_artifact(conn,project,producerTask,artifactKey,expectedRevision?)` 返回 `VerifiedArtifactRevision`；`freeze_artifact_consumption(conn,project,consumerTask,consumerPlanHash,producerTask,artifactKey,expectedRevision?)` 返回同一结构并冻结。返回含 revisionId、producerStoryId、artifactKey、源声明hash、封存文件元信息、完整 DeliveryContext 与交付 bindingHash。前者要求当前 producer succeeded、最新计划、完整受信回执与全部当前交付门禁通过，并按源声明精确重读文件；后者另核消费者最新计划/授权、正式依赖边、消费者当前完整需求源和 expectedRevision，固定 actualRevisionId，同消费主键换修订拒绝并要求新计划。历史登记只可追踪，不替代当前复检。

该服务不执行文件复制或后继运行，也不证明实际跨任务消费；FEAT-019 接线必须在领取及执行边界复检后使用确切修订。只有当前 succeeded 前置可登记，其状态本身不代替当前技术证据。所有声明输出都必须是当前业务变更，唯一封存且满足 allowEmpty，不能只检有下游要求的一个输出。纯证据计划仍不受支持，生产命令验证仍缺沙箱执行器；这两项不因修订服务存在而通过。

2026-11-27 实际检查：接入正式 FEAT-003 输出字段后，基于真实需求编译器、临时 Git 与 SQLite 的 crate 定向测试 **18 通过、0 失败（784 筛除）**；`cargo +1.95 check --all-targets --offline` 与 rustfmt 检查通过。Windows 定向测试通过嵌入 Common Controls v6 的一次性二进制副本运行，未编辑原测试产物或全局配置。较早版本曾因编译器尚无 `artifactOutputs` 拒绝三项新增测试；本次复测通过取代该前置阻塞。日志 `docs/tmp/CR107-FEAT020-artifact-final-tests.log`。实际 worker 跨任务消费、真实验证隔离与用户验收不在本域定向结论内。

### C107-VER-01：独立生产命令验证器（实现前冻结）

- 唯一身份：`NestCraft@D:/work/NestCraft + FEAT-020`，执行者 `/root/feat020_production_verifier`。仅在 `D:/work/NestCraft-cr107-integration` 修改 delivery、FEAT-020 私有验证模块/启动器及本域文档。原逻辑制品 writer 已停止；不改 FEAT-019、共享注册、Cargo、UI 或主工作树。
- 范围：STORY-042 AC-01/02/03、STORY-043 AC-09/10。独立验证计划不得复用 implementation 授权；可信主窗口宿主登记安装身份并确认精确计划。AI 无写入口。工作负载必须为受信系统目录或应用受管工具目录的普通绝对文件，冻结内容 hash；Codex CLI/MXC 固定安装注册、签名/版本/文件 hash，私有配置及清空后的环境同时冻结。
- 执行顺序：生成隔离只读副本与独立 scratch/profile；完整副本逐普通文件复制且复核 hash、文件数及总量，拒绝 reparse/link/device/ADS，跳过 Git/客户端配置及宿主证据目录。冻结 current context/制品/义务/methodRef、绝对程序/argv/cwd/退出预期/期限、helper/私有启动器/配置/副本 hash。独立授权后，在 SQLite 短事务认领并提交，释放连接，再启动 MXC。监控用独立短连接实时复核授权/源/attempt/fence/制品，不持应用全局锁。
- 进程边界：宿主以 CREATE_SUSPENDED 启动 CLI，加入 KILL_ON_JOB_CLOSE 后恢复。私有 `nestcraft-verifier-runner` 在沙箱内以 CREATE_SUSPENDED 创建真实工作负载；宿主枚举同 Job，核验其真实绝对映像、文件 hash 并保留进程句柄后才恢复。没有这一证明时，即使 launcher 返回 expectedExitCode 也拒绝 passed。Job 全树 active=0、实际工作负载退出码、双流完整排空、授权/源/安装/副本复检共同决定结算。超时、撤权、输出超限与未知统一整树停止；32MiB/stream，二进制输出原样封存。
- 数据：本域追加安装注册、冻结验证计划、独立授权及启动意图历史。复用原 command/evidence 绑定和原子结算；started/unknown 不自动重放。宿主重启遗留 started 转 unknown，授权撤回独立保存。执行器注入接口仅 cfg(test)；生产入口固定使用本模块 Windows/MXC 宿主。不支持平台、缺已登记可信安装/启动器或独立授权时给出明确失败。
- UI/DB：无界面或滚动区域，UI-SCROLL-001 不适用。后续 FEAT-020 需先设计再接主窗口安装/确认入口；当前实现内部真实生产服务与测试调用，不声称 UI、自动调度或其他域接线完成。数据为幂等新增附表，历史不回填通过，不迁移真实用户库。
- 验证义务：VER-01 身份/独立授权与换源拒绝；VER-02 真 MXC 读写/TCP/环境/argv/字节/实际非零；VER-03 挂起入 Job 与子孙超时/撤权；VER-04 短连接/结算失败/未知拒重放/日志篡改；VER-05 正式 crate、all-targets、限定格式检查。实际结果另记，不预先标通过。

### C107-VER-02：受检续接与当前事实投影（实现前追加）

- 2026-11-27，唯一执行者 `/root/feat020_verifier_finish_v3`，仅续接本 Feature 的 delivery/verifier/Windows 宿主/私有 runner 及本域文档；原 writer 已停止。沿用 CR-107 与 C107-VER-01 授权、AC 和工作目录，不修改 FEAT-019、UI、共享注册或构建配置。
- FIND-VERIFIER-01～03 逐项复验：相对 cwd 每段均为普通目录且在冻结、启动、结算重新检查；超时和取消由独立 Job 监督，撤回及源/安装失效由轻量检查监督，完整身份/原件/副本复核不能暂停停树；同一独立计划幂等，可信新计划可以重新验证已知终态，任务级 started/unknown 继续禁止重放。
- 真实监督证据补充 `CommandProof.supervision`：记录启动监督、实际负载恢复、观察到 Job 全树为零的时间和单调停树耗时。慢完整复核夹具阻塞 6500ms，预先要求超时停树不超过输入 timeout+750ms、取消停树不超过信号后 750ms，且子进程不得生成 5000ms 延迟标记；输出/停止观察失败不生成通过。普通文件以只读共享句柄防写和替换，目录以允许子项写但拒绝删除共享的句柄防改名；范围只限冻结输入，不锁用户系统根。
- 延迟证据、交付查询、技术结算和逻辑制品解析均经 `validate_current`，在调用 FEAT-019 `worker::validate_task_dependency_files` 前以有预算的迭代图检查拒绝跨项目、缺端点、环及超长依赖链；不产生无界递归。`.nestcraft-dependencies` 属于输入，排除业务变更及最终差异；其完整性仍由执行域独立复检。
- 提供只读 `query_task_verification(conn, project, task)`：先核任务归属，返回当前交付/错误、受检安装、最近 50 个原计划/独立授权/实际启动与 capture 元信息、最多 100 条实际历史。计划和安装须重新校验当前事实；旧 JSON、终态或 UI 计数不能生成 passed。明确 `valid`（冻结输入当前有效）、`canRun`（当前独立授权且未启动、无未知账）、`blockers` 及 `validatedAt`；失效保留历史，损坏记录只显示阻塞。查询不建表、不授权、不启动、不恢复 started，也不写任务状态。
- 同一查询可复用当次已经核验的安装/程序身份和当前任务快照，以避免为每条历史计划重复读取数百 MiB；不跨查询缓存成功。原启动的授权与 proof 保留原绑定，不能用后来新授权覆盖历史。实际主窗口命令和设计/视觉核验归 UI 工作包，后端投影不宣称产品界面完成。纯证据 phase 仍另包，保持未支持。
- 依赖复检会回调逻辑制品解析，因此 `resolve_verified_artifact` 仅重算当前可信修订并核已有登记是否冲突，不追加 DB 行；显式 `freeze_artifact_consumption` 在消费者源/计划/授权/依赖全部核对后登记该修订及消费快照。这样实时查询和延迟验证没有隐式登记副作用；历史注册语义以本条替代，不删除已登记记录。

### C107-VER-03：v4 定向复测及投影补足

- `/root/feat020_verifier_retest_v4` 独占本域后端，续接相同 Story/AC 和 CR-107 授权；仅 delivery/verifier/Windows verifier/private runner 与本域记录。无界面或滚动容器修改，UI-SCROLL-001 不适用；UI/FEAT-019/共享注册由原负责者维护。
- 冻结输入取得防替换句柄并完整重核后启动 helper；恢复真实负载前以轻量授权/源/文件身份复检封闭窗口，运行期间完整复核与独立 Job 超时/取消、快速撤权监督并行。完整复核不在尚未恢复负载时重复阻塞，不能靠放宽超时替代真实停树证据。
- 只读投影补充原业务计划 `planHash/phase/hashRuleVersion` 与当前支持判定，合法 implement 计划没有 command 义务仍可人工/视觉/最终审查；未支持 phase 保留明确阻塞。已核验 capture 的日志文件仅投影真实 root/相对路径/hash/bytes；损坏时不返回文件清单，不猜路径。
- 本轮复测结果后填正式报告与最终交接，历史 93 通过/2 失败及未验证范围保留，不把编译成功计为矩阵通过。结算数据库故障仍保留 durable started，由真实启动恢复转 unknown，不自动重放。
- 新子进程正向标记发现 MXC 会重写 TEMP/TMP 到未创建的私有 AppContainer 目录；旧“预定 scratch 无晚写文件”不能证明子进程在该落点可写。私有 runner v2 显式接收冻结 scratch/profile 绝对普通目录，创建挂起负载时恢复 TEMP/TMP 与私有配置环境；目录仍仅受原 MXC 读写权限约束，不新增任意外部写权。真实子进程先在冻结 scratch 写启动标记，再尝试 5000ms 晚写；只有正向落点已证实且全树停止才计动态验证通过。runner 指纹/私有计划版本变更使旧计划失效，需重新登记与独立授权，不静默升级旧许可。
- 主窗口同域接线补足：授权归属/停止只校验不可变计划的真实项目/任务/binding 与 auth→plan 关系，不重新扫描大文件或要求旧证据有效；独立授权撤回可在源、安装、日志或期限失效后幂等持久记录。只读投影的额外 `finalReview` 单列真实 `final-diff-review`／`review:final-diff` 证据门槛；业务 `context/artifacts` 只有当前快照复检通过才返回。完整评估仍按原全部 AC 加最终审查，不改变原义务分母。

#### 实际验证结果与结项边界（2026-11-27）

- 候选来源：`docs/tmp/CR107-FEAT020-verifier-v4-candidate.json`。按候选 `sources` 逐文件复算，四个 SHA-256 与本工作树当前内容一致：`execution_delivery.rs` `18283F1BF965152CF35E178087C514FE09D66D1EA1875D93265188A9C2B988F0`；`execution_verifier.rs` `C7DB7539112438D8FB267E4DAB28F6A2242320BC064F00D89A8EB63EE73A9A0B`；`execution_verifier_windows.rs` `82841B798D6F0618A64654D4D688EE463AF74D2A1A3D7B3EA735E593F4D94689`；私有 runner `nestcraft-verifier-runner.rs` `5AB3D6E4CFF5C3D2637E1892041FEAD533FDACD3A3A4EADC44D44A21BC4198DA`。该指纹仅代表本次定向候选。
- Windows 隔离本机正式 crate 定向命令 `commands::execution::delivery::`：**38 passed、0 failed、0 ignored、808 filtered out，150.02 秒**。日志：[定向 v4 矩阵](../tmp/CR107-FEAT020-verifier-v4-directed3.log)。覆盖交付门禁、当前投影/最终审查及独立 verifier；真实子进程在冻结 scratch 写入启动标记并正常完成 5000ms 晚写控制。慢完整重核期间，从取消信号到观察全树停止为 **8ms**，从授权撤回信号到观察停树为 **48ms**；对应监督记录中的 `tree_stop_elapsed_ms`（从独立监督启动计）分别为 370ms 与 358ms，结果保持 unknown/no-replay。2500ms 超时在 2505ms 停树。慢完整重核夹具与独立进程监督并行；这些耗时是本地测试观测，不代表主窗口 IPC 响应时间。
- 正式 crate `cargo +1.95 check --all-targets --offline` exit 0（16.15 秒），仅表示编译/检查成功，不是全库测试；见 [all-targets 检查日志](../tmp/CR107-FEAT020-verifier-v4-final-all-targets.log)。runner 编译 exit 0（1m32s），见 [runner 构建日志](../tmp/CR107-FEAT020-verifier-v4-runner-build.log)。对本域四个 Rust 文件执行 `rustfmt +1.95 --edition 2021 --check ...` exit 0。无格式化写回。
- 保留失败历史：首轮 33/36，第二轮 34/36；其中旧 sandbox TEMP/TMP 重写造成真实子进程无法在预定位置落标，说明“没发现晚写标记”并不能证明进程已停。此问题已用 runner v2 和真实正向启动/晚写标记控制复验关闭；旧结果不删除也不计为当前通过。具体日志保留在 `docs/tmp/CR107-FEAT020-verifier-v4-directed.log`、`...-directed2.log` 与本节引用的 `directed3.log`。
- 安装器和计划使用私有 runner 版本 `nestcraft-command-verifier-v2`。版本/安装身份变化会令旧冻结计划失效；须重新登记可信安装、生成冻结计划并独立授权，不延续旧计划许可。C107-VER-03 未新增表或迁移，不回填旧记录。生产入口仍固定受管安装身份及独立授权，cfg(test) 执行器只用于测试。
- 后端结项仅表示 v4 本域定向复测及格式/编译检查完成。纯证据阶段尚不支持；真实主窗口 UI 四项 P1、滚动动态视觉、原生 WebView2 全场景、最终整库测试与跨域消费仍由集成负责人继续验证。无真实业务命令、用户数据迁移、发布或用户验收，本记录不提升 FEAT-020／各 Story 的整体状态。
