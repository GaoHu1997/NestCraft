# WP-CR144-FEAT025：权限与会话入口

- projectId：`0df143b3-04ac-4bcb-8e11-dbbaaf106253`；唯一 Feature：FEAT-025；执行会话：`sess_6af782ef-b13c-41eb-88e6-4df51ac2b9cf`。
- 日期／授权：2026-12-08 用户明确“CR-144正式执行”，批准本域正式设计／源码／定向验证，直接执行不重复计划审批。最终替换由主协调负责，本会话不提交、不发布、不替换exe、不进行全库或桌面构建。
- 工作区基线：main，HEAD `2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`；混合未提交改动保护于 `docs/tmp/cr144-feat025-baseline-20261208-160732/`，包含授权原文件副本、全已跟踪差异与状态，差异 SHA-256 `0f620688b52012d9ecc077629b4fab8e6cb4e5d1076cb8ad8abd0cbe776e8046`。不重置、不stash、不覆盖其他writer。
- 文件范围：`subagent.rs`、`platform_agent.rs`、`platform_permission.rs`、`platform_policy.rs`及本Feature测试；ChatPanel仅对账按钮／专属state、load、Modal及无用专属导入；`platform_turn_lifecycle.rs`仅先补稿后的失效恢复文案与其回归；`docs/UI/platform-runtime/`、UI-CR107-025、本域Story／LLD／报告。
- 禁写：dispatch、ai_tools、image_artifacts、cli_ssh_approval、DB传递由FEAT-023；AgentStatsMenu由FEAT-012；共享README／需求汇总／设计索引／唯一入口由主协调。真实data／凭证／SSH不读不跑，不访问付费外部服务。

## 1. 源与完整义务清单

验收单源为[STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md)、[STORY-089](../Plan/Story/STORY-089-平台主代理会话与模型调用.md)、[STORY-090](../Plan/Story/STORY-090-平台工具调用循环与自干边界.md)的CR144条款；需求为[CR-144](../PRD/CR-144-启动项目显示与AI子智能体反馈.md)。继承[CR-141方案](LLD-CR141-AI会话审批与子智能体反馈诊断方案.md)、[CR-130方案](LLD-CR130-AI新会话默认值.md)、[CR-115方案](LLD-CR115-平台主代理派发CLI子智能体.md)。本表列执行义务，不替代Story验收单源。

| 稳定义务 | 本次实现／验证 |
| --- | --- |
| AC-CR144-025-01 | 三CLI首发／续接采用保存策略，省略不固定agent；显式限制与父上限继续有效，裸full和platform:full同义；schema一致。定向覆盖模式解析、保存策略、原生参数与续接收窄。Grok无原生续接引用时不得静默新建，真实续接矩阵保持未验。 |
| AC-CR144-025-02 | 配置→initialize→tools/list→tools/call→父轮消费逐段证据；与023集成，含外部MCP／内置工具和停用、身份缺失、初始化失败、撤权负例。合成Grok进程夹具未调用MCP不能算真实工具验证。 |
| AC-CR144-025-03 | 父平台full普通已授权调用Allow；快照不被DB旧值覆盖；记录实际模式与来源，不一律批准。主平台及子CLI回原轮。 |
| AC-CR144-025-04 | browser_batch、SSH与业务授权保留；审批绑定session／turn／tool／request及子agent／generation，允许一次、拒绝／停止结束等待，取消／撤权／迟到隔离。 |
| AC-CR144-025-05 | 撤回常驻对账按钮与不可达专属UI，不增加替代按钮、菜单或面板。正常打开／发送／完成／切换／重开核对；unknown／started、可信核验及防重放保留，准确恢复原因无失效入口。 |
| INHERIT-141 | 指定CLI不可替换，创建身份与实际进程分开；父轮收集产物及最终答复／失败事实，通知按代次一次；输入指纹排除宿主统计但保留真实正文附件变化；终态事务失败保持可恢复。 |
| INHERIT-130 | 已保存设置与草稿分开，已有会话快照不被新设置覆盖；本轮快照冻结、撤权仍重验；目录与执行同一策略。 |
| INHERIT-115 | 宿主固定cwd／模型路由，禁止模型环境／路径／额外参数；并发、排队、取消及恢复引用保持；BUG035无固定执行时限、wait超时不杀进程，timeoutSec仅兼容解析。 |
| JOURNAL | 复用[DB检查点](../DB/DB-CR111-FEAT025-工具回执恢复检查点.md)及[权限默认值](../DB/DB-CR130-新会话默认值.md)。不新增DB迁移；不改unknown原事实，不自动核验／重试／解锁；可信核验另存。scope／DB拆分由023处理。 |
| UI-SCROLL-001 | 采用UI-CR049-v1，见下文hash。会话消息、输入及审批参数嵌套区：初始隐藏／真实滚动显示／连续续期／最后滚动700ms隐藏／hover及focus不唤醒；保宽、草稿／光标／选区、嵌套隔离。同条件设计／软件动态证据必需。被删除的对账弹窗不再作为现行验证界面。 |

实际完整读取：[UI-CR049](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`；[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66`。旧UI文档所列历史hash不代替本次采用版本。

## 2. 方案与跨Feature接口合同（初稿，待023回执）

父轮持久原值与有效权限必须分开，不能让DB的NULL／旧值覆盖宿主本轮已校验模式。拟在platform_policy.rs定义内部类型，无serde入口：

```rust
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ParentPermissionSnapshot {
    pub(crate) runner: String,
    pub(crate) stored_permission: Option<String>,
    pub(crate) effective_permission: String,
}
```

- stored_permission保留接纳时DB原值含NULL，供撤权一致性检查；effective_permission保存可信父轮有效模式，供父上限／执行策略。未知值关闭；不从模型参数接受snapshot。
- 025：spawn_cli_subagent_for_turn、send_subagent_message_for_turn、require_current_cli_permission末尾增加`parent: &ParentPermissionSnapshot`；RunIdentity／AgentEntry／QueuedMessage保留所属父轮snapshot；首发与续接原生权限始终使用解析后的子权限。
- 023：resolve_cli_subagent_provider_config在child_permission之后接相同parent参数；CliApprovalBridge::start替换原permission参数；Authority／scope区分stored与effective；原轮身份由宿主绑定，禁止工具调用者伪造来源或approved。
- 普通CLI既有宿主入口需兼容原签名，可在025内部适配；跨域调用签名改变必须通知责任方，不直接修改其他Feature文件。
- stdio一般工具Ask接真实宿主桥；full普通工具Allow，browser_batch及SSH独立审批和业务校验保留。通用桥由023实施，不以一律批准代替。
- 共享合同已通过SendToSession发往FEAT023，已受理排队，尚未收到执行结果；不能把受理记成集成完成。

## 3. UI准入与设计顺序

采用UI-CR107-025-v4：撤回旧reconcile.js按钮／dialog，保留权限合成演示，增加正常／unknown／中断状态选择（仅设计夹具）。unknown提示拟为：“上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；为避免重复操作，相关操作仍被阻止，核实前不能重试。”仅在既有来源消息投影显示，不增加常驻说明或替代入口。

界面场景：SC-CR144-025-01正常无入口；02受限审批；03full普通授权；04unknown恢复原因；05中断恢复；06浅深宽窄／长参数滚动及原生草稿。加载／空列表对账弹窗已撤回，非现行场景。保留readonly拒绝、审批拒绝／停止、错误事实；此合成稿不执行工具或更改账本。

设计实际检查／hash登记尚待执行；在这项完成前不得修改ChatPanel或生命周期文案。共享总览由主协调依据本域实际结果更新，不擅写共享文件。若工具／模型无法判读图像，明确阻塞视觉验收，不以DOM／几何代签。

## 4. 当前检查点

已完成：规则与源码范围核对、混合改动保护、需求只读核查、父快照接口初稿；设计资源v4已调整，待实际查看与准入。未完成：正式源码修复、Rust定向、本轮真实CLI工具往返、设计／软件动态成对视觉、用户验收。有效上下文预算未知；恢复时重读源版本和工作区差异，旧writer未停不新启writer。

## 5. Codex 续接检查点（2026-12-08）

本域由独立执行上下文 `/root/feat025_permission` 续接，同一 projectId／FEAT-025；原明确授权仍适用。开始时已核对适用规则、Git未提交状态及当前实际源码，保护前工具已写入的默认权限解析、schema、快照与续接代次，不用旧工作包“未修改”覆盖这些在盘事实。当前工具目录未提供 `update_plan`，执行步骤记入本节。

1. 已核对：`subagent.rs` 已省略继承 CLI 保存策略、按父快照约束，`platform_permission.rs` 已统一裸 `full` 和 `platform:full`，`platform_agent.rs` 工具说明已撤销固定 agent 默认值。
2. 已实现：平台轮在受理时冻结权限，实际轮目录、工具审批选择、账本认领与子派发使用同一快照。识别并重新核对初始权限及运行时，持久未知值拒绝。缺省子策略取 CLI 默认档，模型显式限制不得超出 CLI 偏好和父轮上限。子工具通用审批事件带父会话、父轮、工具、请求和子代次。已与 FEAT-023 对齐参数。子代理续接保留原进程档位，配置收窄或原生续接引用缺失时明确拒绝。
3. 已实现：按已查看并登记的 UI-CR107-025-v4 撤回 `ChatPanel.tsx` 对账按钮、专用状态、查询、弹窗及样式导入；同步既有恢复消息。保留后台账本、原未知事实及核验 IPC。`sessionDefaults.ts` 对平台会话的裸档位与带 `platform:` 前缀的档位统一显示。普通会话现行保存采用带前缀值；复用 CR-125 允许显式平台调用保存的合法裸值，无数据回填。
4. 已检查：2026-12-08 Windows 上 [原型 80/80](../Test/cr144-f025/设计验证.md)，前端权限映射 16/16，正式 `ChatPanel` 旧审批夹具在浅深及 1440×900、390×844 共 [40/40、零页面异常](../Test/cr144-f025/software-inherited-approval/results.json)。同条件查看继承 CR-141 的深色审批参数滚动截图，草稿与选区定向检查通过。此组件夹具使用合成 CLI 会话，平台会话打开、切换及重开的原生结果由协调者继续。完整结果见 [本域交付与验证](../Test/REPORT-CR144-FEAT025-权限与会话入口.md)。

UI-SCROLL-001采用上文已完整读取的UI-CR049-v1及本次hash；本域消息、输入、审批长参数区的动态证据与草稿／光标／选区均仍为必需验收，删除的对账弹窗不再作为现行场景。
