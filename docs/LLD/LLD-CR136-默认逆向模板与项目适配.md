# LLD-CR136-REVERSE-v1：默认逆向模板与项目适配

> 2026-12-13 · [CR-151 新模板设计](LLD-CR151-多轮逆向与逐项差异确认.md) 在现有域级检查点基础上提出局部草稿、跨运行复核和差异接纳。下文旧版本的授权、试验与结论不延伸到新设计。

> 2026-12-13，本次 IPC A/B 内容对照续跑：用户明确要求「继续，有问题就修复问题后继续」。工作范围为逆向阻塞修复、临时 IPC 驱动、隔离源码副本、平台需求数据与实际验证记录；不改产品界面。最新失败 run `flowrun-117e0ec975a54ceebf708cca4939cb2c` 的 b05 原件确认 `surfaces[].evidenceRefs` 嵌入了证据对象，顶层已存在同 ID 的证据对象；宿主要求该字段为 ID 字符串数组。选定修复是在新 v4 模板明确两种结构、提供 JSON 示例并移除旧的歧义字段说明，保持宿主严格校验和原件不变。定向模板测试通过（1 项）；这不代表真实逆向成功。源码副本另排除验证脚本、样例资料与许可清单等非生产输入，保留完整实际生产源码及必要构建配置，避免非代码资料参与推断。后续仅单实例调度执行新版本；旧失败和冻结证据保留。UI、数据库结构不变，UI-SCROLL-001 不适用。

- 日期：2026-12-05；归属 FEAT-005／STORY-019、142；共享编排依赖 FEAT-031／STORY-170。
- 状态：默认入口和产物契约已实现，整体验证中。用户先要求设计流程及纯前端／纯后端适配，随后回复「授权」以实施并原生复测。实施范围、部分缺口及结果见 [工作包](WP-CR136-默认逆向模板实施.md)／[原生复测](../Test/REPORT-CR136-默认逆向模板原生IPC复测-20261205.md)。
- 2026-12-06 场景覆盖提升提案，待评审。基于实际漏项提出入口盘点、场景映射、分区评审与定向续跑。[LLD-CR136-逆向场景覆盖提升方案.md](LLD-CR136-逆向场景覆盖提升方案.md)
- 范围：默认模板、项目适配、候选产物、质量门与流程预览。复用现有编排器、CLI、模型路由、冻结源码读取、运行账本和人工接纳；不另建执行引擎。
- 依据：[原生逆向根因](../Test/REPORT-CR032-修复前后逆向差异根因-20261205.md)、[统一交接方案](LLD-CR136-统一编排交接与逆向质量方案.md)、[现行编排](LLD-CR136-AI编排草稿与统一执行.md)。已有调研和本仓库断点足以确定本轮流程，不追加参考仓库或依赖。
- 验收单源：[STORY-019 AC-24～30](../Plan/Story/STORY-019-项目位置与AI逆向补全.md#默认逆向模板2026-12-05)、[STORY-142 AC-10～15](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#默认逆向模板产物契约2026-12-05)。

## 1. 使用者看到的流程

点击「逆向」→ 自动创建默认模板草稿 → 展示项目画像与微调原因 → 确认计划和源码发送范围 → 开始 → 取证 → 生成统一需求树和设计资料 → 校验与独立评审 → 人工逐项接纳。

点击入口即得到流程，无需先让 AI 从零编排。默认模板由平台维护、按版本实例化；AI 只能细化业务分片、提示词和候选，不能删除必需质量门。创建草稿、识别元数据、保存草稿均不执行模型。默认读取项目已绑定的 CLI／模型配置；没有有效配置时展示缺项，可保存草稿但不能开始，不静默改供应商。

已有未保存草稿时先展示「继续已有草稿／另建模板草稿」，另建不覆盖原稿；已有运行时可进入原运行或另建新草稿，不重复发起。逆向候选中的新编号不代表恢复了原编号、原确认记录或排期。

### 1.1 规划与执行分两次识别

1. **草稿阶段**：平台仅依据已授权的目录清单、扩展名、项目绑定元数据作初步画像，不读源码正文、不发送给模型。路径有 `src-tauri` 只能是线索，不能单独证明后端能力。
2. **运行阶段**：R01 固定快照后，R02/R03 从同代允许源码确认真实表面。冻结的模板包含所有条件槽位与适配规则，运行只激活已确认范围内的槽位；其余记不适用回执。
3. 若新识别需要新增执行器、扩大发送范围、提高预算或修改节点契约，暂停并产生新草稿差异，原确认失效，重新确认后建立后继运行；不能把运行中微调用作扩权。仅调整已确认槽位的分片分配，写入 `profileArtifactId + specializationHash` 即可。

这样既能默认微调，也不会因为画像改变就悄悄把更多源码发给另一供应商。

## 2. 默认节点与依赖

模板 ID：`reverse-default`；版本：`1`。以下 R01～R12 是职责节点，画布的开始／结束、分流／本地汇聚连接件不另算业务步骤。R04～R06 可并行；前端／后端是取证维度，不是 Epic 的父分类。

| 节点 | 类型与触发 | 必读输入 → 必需出口 | 通过与失败处理 |
| --- | --- | --- | --- |
| R01 源码预检与基线冻结 | system，必需 | 已确认计划与范围 → `codebase_context:v1` | 根目录、快照和允许范围有效；无法固定基线立即停，不派发模型。记录排除、遮罩、遗漏和直读降级。 |
| R02 项目画像识别 | system 规则＋必要的 exec 语义确认，必需 | 同代源码清单／入口 → `project_profile:v1` | 识别真实交互、服务、数据和集成表面；每项有依据、置信度或未知。不能以包名推断业务。 |
| R03 源码表面清单与分片规划 | system 建底表＋exec 补充语义，必需 | 画像／同代源码 → `surface_inventory:v1` | 为每个页面、操作、接口、命令、状态变化、写入和异常生成稳定 surfaceId；按业务关联分片并冻结当前账本。静态扫描不能宣称穷尽业务。 |
| R04 交互能力取证 | exec，存在 UI／前端表面时激活 | 对应 surfaceIds／源码 → `capability_shard:v1` | 输出角色、目标、触发、主流程、权限、状态、错误与恢复，携带证据。纯后端无 UI 时明确不适用。 |
| R05 服务与命令能力取证 | exec，存在服务／命令表面时激活 | 对应 surfaceIds／源码 → `capability_shard:v1` | 覆盖 API、IPC、CLI、定时／后台任务、状态机、权限和副作用；纯前端无服务实现时不适用。 |
| R06 数据与外部集成取证 | exec，有存储／外部边界时激活 | 对应 surfaceIds／源码 → `capability_shard:v1` | 提取代码可证实体、约束、持久化、请求／事件和错误；仅有调用端时标实现未知，不补造服务端。 |
| R07 业务归并与 E/F/S/AC 生成 | exec／model-join，必需 | 所有激活分片的完整产物 → `requirements_candidate:v1` | 先按完整业务能力组织 Feature，再按业务成果组织 Epic，最后拆分 Story 和 AC；统一 ID、父链，合并重复，保留冲突与来源。review 不能替代此节点。 |
| R08 需求结构与证据校验 | system，必需 | 候选／账本／源码回执 → `requirements_validation:v1` | 检查结构、唯一父链、非空 Story/AC、证据位置／哈希、分片处置完整；失败定向回 R04～R07 生产者，不送评审。 |
| R09 需求与设计资料整理 | exec，必需；分类按画像适配 | 已校验 E/F/S/AC／证据 → `design_candidate:v1` | 形成链接 Story/AC 的 PRD、现状技术方案、接口契约；有 UI 则给代码可证页面／状态草稿，有数据则给可证 DB 草稿。缺失与不适用逐类登记，禁止恢复虚构原意图。 |
| R10 整包与覆盖校验 | system，必需 | 需求、设计、账本 → `candidate_bundle:v1`＋`bundle_validation:v1` | 所有已知表面有处置、资料引用闭合、来源一致、必需产物封存且可完整回读。存在未解缺口标 partial，不能发布为完整成功。 |
| R11 独立语义评审 | review，必需 | 宿主冻结的整包正文＋所需证据摘录 → `semantic_review:v1` | 审核粒度、事实支持、遗漏、重复和业务价值，返回 pass/fail/abstain、问题定位及责任生产者；禁止生成或合并需求。 |
| R12 人工核对与接纳 | human，必需 | 候选、覆盖、冲突、未知、校验／评审结果 → 人工决定 | 展示 E/F/S/AC、设计与差异，逐项选取；仅经现有接纳命令复核后写正式资料。等待人工不是已接纳；AI 无代签权限。 |

```mermaid
flowchart TD
  A[点击逆向：创建默认模板草稿] --> B[初步画像与微调预览]
  B --> C[确认计划、配置、源码范围]
  C --> R1[R01 冻结源码]
  R1 --> R2[R02 确认项目画像]
  R2 --> R3[R03 建立业务表面账本]
  R3 --> F[R04 交互取证：有前端时]
  R3 --> S[R05 服务取证：有后端时]
  R3 --> D[R06 数据与集成：有相关表面时]
  F --> J[R07 模型生成统一 E/F/S/AC]
  S --> J
  D --> J
  J --> V[R08 结构与证据校验]
  V -->|通过| P[R09 PRD与设计资料草稿]
  P --> W[R10 整包与覆盖校验]
  W -->|通过| Q[R11 独立语义评审]
  Q -->|通过| H[R12 人工核对接纳]
  V -. 定向返工 .-> J
  W -. 定向补证 .-> D
  Q -. 定位到生产者返工 .-> J
```

图中不适用分支由系统产生明确处置回执，汇聚只等待激活且必需的分片。缺失、失败和不适用是不同状态。

## 3. 按项目适配

`projectType` 是显示标签，调度依据 `facets`，避免桌面、混合仓库或跨语言项目被简单二分误判。每个 facet 的状态为 `present | absent | unknown`，附 evidenceRefs；absent 需要已扫描范围和排除依据，不能由搜索未命中直接得出。

| 画像 | R04 交互 | R05 服务／命令 | R06 数据／集成 | R09 设计资料适配 |
| --- | --- | --- | --- | --- |
| frontend_only | 必需 | 无服务实现则不适用 | 依据本地存储、HTTP 客户端、事件等激活 | UI 页面与状态＋前端技术方案；远端 API 仅记调用契约，后端实现未知。无本地模型不造 DB。 |
| backend_only | 无 UI 则不适用 | 必需 | 按数据／集成表面激活 | 服务流程、接口、权限、数据、部署线索；无 UI 则 UI 不适用。 |
| fullstack | 必需 | 必需 | 按表面激活 | 前后端链路对齐、接口冲突、业务状态及数据约束；同一用户能力只生成一个 Feature。 |
| desktop_app | 有窗口／页面时必需 | 存在 IPC、主进程或命令时必需 | 按文件、系统、网络和存储表面激活 | 补充窗口、菜单、IPC、文件权限和系统边界，仍使用同一模板。 |
| cli_or_service | 有交互 UI 才激活 | 必需 | 按表面激活 | 命令／服务接口、退出码、任务状态与故障恢复；终端命令不假造网页。 |
| unknown／混合仓库 | 不静默跳过 | 不静默跳过 | 不静默跳过 | 未知 facet 分配探查或请求类型修正；无法判定则 partial，不把空分片当成功。各应用子范围共享归并出口。 |

分片大小依据业务表面、证据字节和当前 CLI 上下文能力确定；大项目在 R04～R06 槽位内形成带范围的多分片，不硬编码「项目空间／任务执行」两个业务域。覆盖关联允许一个 surface 被多个分片引用，最终去重但保留生产者；新发现 surface 追加到同代账本并标待分配，不能为了提高覆盖率删除分母。

## 4. 必需业务产物契约

本文字段是待实现的版本化契约；当前软件只支持部分 system action 与文本交接，不能直接把本文作为已能运行的 FlowDefinition 导入。实现前需扩展并验证平台动作、端口、条件分支与放行策略。

### 4.1 通用封套和分片

每个业务文件必须受管封存，有 `artifactId, runId, nodeId, attempt, port, kind, schemaVersion, snapshotId, manifestHash, relativePath, byteLength, sha256, parentArtifactIds[]`。必须出口在流程中声明 required=true，绑定精确消费版本。文件路径、最终文本、日志不满足该出口。

分片 JSON 最少包含：

```json
{
  "schemaVersion": 1,
  "snapshotId": "snapshot-demo",
  "manifestHash": "<冻结清单哈希>",
  "shardId": "interaction-01",
  "surfaceIds": ["SURF-001"],
  "capabilities": [{
    "id": "CAP-001", "actor": "项目使用者", "goal": "审核逆向候选",
    "trigger": "打开候选", "behavior": "查看逐项证据后选择接纳",
    "rules": [], "states": [], "errors": [], "sideEffects": [],
    "surfaceIds": ["SURF-001"], "evidenceRefs": ["EVID-001"],
    "claimType": "observed", "unknowns": []
  }],
  "evidenceRefs": [],
  "dispositions": [{"surfaceId": "SURF-001", "status": "covered", "capabilityIds": ["CAP-001"]}],
  "unknowns": [], "conflicts": [], "omissions": []
}
```

实际 evidenceRef 必须含 `id, snapshotId, path/fileId, startLine, endLine, sourceHash, receiptId`；正文由同代受控读取回执支持。此处 `<…>` 是设计占位，真实校验必须拒绝占位哈希和空证据。能力正文不得仅为“已完成某文件”或“后台执行中”。分片输出能力事实，最终归并才分配候选 E/F/S 编号，减少跨分片编号冲突。

### 4.2 最终需求树

`requirements_candidate:v1` 使用扁平实体数组加唯一 parentId，预览再投影成树，避免嵌套 parentId 与数组位置成为两套事实：

```text
epics[]: { id, title, actor, outcome, scope, inference, evidenceRefs[] }
features[]: { id, parentId, title, value, scope, capabilityIds[], evidenceRefs[] }
stories[]: { id, parentId, title, actor, goal, value, behavior, rules[],
             acceptanceCriteriaIds[], evidenceRefs[], surfaceIds[], unknowns[],
             confidence: high|medium|low, claimType: observed|inferred }
acceptanceCriteria[]: { id, storyId, given, when, then, evidenceRefs[], validationStatus: unverified }
coverage[]: { surfaceId, status, entityIds[], reason, evidenceRefs[] }
conflicts[] / unknowns[] / omissions[]
```

覆盖状态为 `covered | partial | excluded_with_reason | unresolved`；未激活节点另以 `not_applicable` 回执说明 facet、依据和扫描范围。空源码不能输出空 E/F/S 却声称成功；合法非空程序若只有一个可交付业务成果，可生成一个 Epic，不为了数量强拆。

候选 ID 仅在当前 candidate revision 内稳定，生产者重试保留同事实映射；跨运行不承诺原编号一致。每个 Feature 唯一属于一个 Epic，每个 Story 唯一属于一个 Feature；跨域依赖用关联。Epic 是独立业务成果，Feature 是完整能力，Story 是可观察验收的用户价值，不能把目录、语言、CLI 退出、hash、receipt、attempt 或结算机制机械变成业务树。

### 4.3 设计与整包

`design_candidate:v1` 的分类为 PRD／LLD／UI／DB，每类至少含 `status, reason, documents[]`。每份文档有 `id, category, title, storyIds[], acIds[], contentArtifactId, evidenceRefs[], unknowns[], provenance=code_observed_draft`。无证据分类可以 `unknown`，确定不适用分类才 `not_applicable`。

PRD 引用 Story/AC，不重复维护标准；LLD 描述代码现状、调用链和关键约束；UI 只恢复代码可证页面和状态草稿，不把源码反推稿冒充事先确认的视觉设计；DB 只写源码证明的实体／约束，外部迁移或 schema 被排除时明确缺口。原业务意图、未实现需求、历史批准、视觉令牌原始设计和无源码约束不可补造。现有人工有效设计在接纳环节保护。

`candidate_bundle:v1` 引用需求、设计、覆盖、校验、评审各自的精确 artifactId 与 revision；有各层统计、缺口清单、状态 `partial | ready_for_review | ready_for_human`。R10 初次封存尚无 R11 结果，评审后追加发布新整包版本，旧包不可变；评审结果不能偷偷覆盖原包。partial 可供诊断查看，禁止进入完整成功依赖；人工可以通过现有接纳策略选择独立且无阻断的子树，保留未通过范围，不能将整包标达标。

## 5. 交接、成功与返工

### 2026-12-05 用户纠正后的运行契约

本地 runtime 按计划固定每节点的 CLI、任务、输入产物和输出端口。CLI 读取冻结的源及校验后的上游文件，在自己的尝试工作目录写 `result.json` 或分批 JSON 文件，最后保留进度与完成说明。运行器从约定路径读取完整正文，校验证据及来源后封存，提交路径、哈希、字节数、尝试及产物状态到 SQLite。上游原件按引用挂载，下游会话只携带目录、摘要和读取记录。会话压缩与文件验收分别记录。

归并出的有效 Epic、Feature、Story 及父子关系先保存并可查询。证据不足、覆盖不足和语义评审意见附在同一结果上，低质量结果保持可见。结构无法建立时，应保留已完成批次和失败位置，明确未产出范围。已有正式需求的接纳仍由项目权限及已有接纳流程决定。将磁盘产物导入到项目候选入口，之后才评估与冻结 A 的相似度。

本次优先改动默认逆向 CLI 生产端和文件摄取，复用编排节点的现有产物与 SQLite 历史，保留 `reverse-default@1` 历史定义及其读取方式。默认新草稿使用新的文件产物契约。产品候选索引与逐项接纳按候选库边界处理，避免绕过现有需求文档及状态保护。

**普通执行消费完整受管产物。** handoff 摘要只导航，R07/R09 必须通过已授权原件或等价只读投影回读全部必需字段并记录回执。源码引用与产物哈希在每次读取复核。不能让 128807 字节正文只剩 3150 字节摘要进入消费。

**review 接收冻结正文。** R11 无工具隔离，宿主把整树、必要规则和证据摘录装入冻结评审材料。超出当前 512 KiB 上限时分区：先审各完整 Feature 子树，再审跨树去重和父链；全部分区结果可追踪到同包版本，缺任何分区即评审不完整。不能只给 plans 路径要求 review 自己读取。

**完成分两层。** `processStatus` 表示进程／协议终止，`artifactStatus` 表示必需业务出口是否有效。官方默认模板只在两者满足且 `qualityVerdict` 放行时满足依赖。review 协议成功但 verdict=fail/abstain 不满足评审通过。进度消息、缺文件、坏 Schema、父链断裂或引用失效进入失败／待补证。

**返工按责任节点。** R08/R10 的结构与证据校验可定位责任生产者。2026-12-06 用户要求 R11 增加整轮源码验收：从当前需求树和冻结源码双向核对，所有必需分区和跨区检查结束后汇总全轮问题，再按责任批统一返工。上游发布新 attempt，受影响归并、设计、校验重跑，下一轮复验当前完整范围。默认建议最多三轮验收（包含首次、最多两批返工），预算与总时限同样约束调用；到上限保存候选与未通过报告。尚为设计，详细计数及异常规则以[场景覆盖提升方案 §4](LLD-CR136-逆向场景覆盖提升方案.md#4-文件入库评审与续跑)为准，不代表当前软件已有此循环。

源码变化、取消、权限撤销、配置变更和重启未知沿用现有失效／查旧 Run 规则；不能把重启变成新请求。部分失败不会用不适用消除。

## 6. 质量与相似度

运行内可计算的指标：已知表面取证覆盖率、已知表面处置率、证据有效率、父链有效率、资料分类状态、评审问题数。处置率将有依据的排除计入已处置；取证覆盖率不把排除计成已恢复。显示分子／分母和 unresolved，不用一个百分比隐藏缺口。

项目内取证覆盖记录用于定位扫描与归并问题。正常项目没有独立 A 时，结果显示“未做基线对照”。独立盲测固定 A、纯源码 B、快照、模型、流程和评分版本，B 封存后评价端才读取 A。按用户补充，以功能场景能否完整清楚地表达为准，允许跨条目拆分或合并。史诗／特性／故事数量与归组用于诊断。90% 合格、95% 好、98% 优秀沿用。完整基线和经同一快照证明的源码场景按[测试方案](../Test/TEST-CR136-默认逆向模板与项目适配.md#3-软件自身默认入口的场景覆盖与描述质量盲测)分别核对。无统一有效 B 时相似度不可计算。

模板保证必要工作被安排和校验，不能承诺只靠改流程就达到 90%。下次应使用软件实现后的默认入口实跑，同条件对照，禁止执行者自编额外流程补分。

## 7. 后续实现拆分与风险（本轮不实施）

1. FEAT-031：端口 Schema、条件槽位、运行特化快照、业务出口放行、返工及冻结评审包；FEAT-005：画像规则、取证提示词、E/F/S/设计 Schema 和候选接纳适配。按职责联调，不能用共享编排历史授权代替本轮授权。
2. 复用既有 SQLite 运行／候选修订和 `.nestcraft/orchestration-runs/<runId>/` 工件目录。新增字段、版本和事件需要持久化迁移设计；[现行 DB](../DB/DB-CR032-同步基线与语义追踪.md)是复用基础，不能声称现有表已支持本契约。本轮不执行迁移。
3. [可查看设计](../UI/文档/UI-CR136-默认逆向模板与项目适配.md)登记本增量；新设计只替代默认逆向模板生成／预览及质量展示，旧正向、自由编排和运行详情保留。新增系统动作未实现、未知画像和大上下文是主要风险。
4. 方案选择：从零 AI 规划灵活但会漏必需节点；完全固定前后端链会误判单端项目；采用固定职责＋证据驱动的条件槽位，允许槽内业务分片细化，质量门不删。该选择在用户要求范围内，由设计者决定，待用户评审。
5. 验证采用[测试方案](../Test/TEST-CR136-默认逆向模板与项目适配.md)，先契约与故障负例，再三类项目的原生端到端与独立 A/B 评分。发布只升级默认模板版本，保留旧流程与 Run；回退恢复旧默认选择，已生成候选不改写、不自动接纳。

本轮交付的是可评审设计；尚无新正式编码授权、真实运行验证或新相似度成绩。

## 8. 模型节点的默认任务模板

提示词登记 `reverse-default@1 + nodeId + promptVersion`，参数由已冻结计划和产物绑定填入，不把文件中的文字当新的权限指令。所有执行节点共用六段：目标、输入、必须遵守、禁止事项、输出格式、完成判定。输出文件必须使用宿主分配的受管路径；最终答复可说明位置，但不能替代业务出口。以下是默认节点的具体任务，后续实现不得只保留标题。

| 节点 | 默认提示词核心任务 |
| --- | --- |
| R02 语义补证（需要时） | 从允许源码中的入口／注册点确认 facets；逐项给出 present/absent/unknown、扫描范围与证据。扩展名和包名只作线索；不生成需求、不探查授权范围外文件。 |
| R03 语义表面 | 检查 UI 入口、API/IPC/CLI 注册、状态更新、权限判断、存储和外部调用；为每个可观察动作／规则／失败与恢复分支登记 surfaceId，说明业务关联和建议分片。每个已知表面都要分配或说明待探查，不将目录树直接当需求树。 |
| R04 交互分片 | 对分配的全部 surfaceIds，沿事件处理／状态变化取证角色、输入、主流程、取消／错误／空数据／无权限与恢复；追踪被调用接口只到允许的已知边界。区分页面已呈现行为与原设计意图，输出能力事实，不编后端实现。 |
| R05 服务分片 | 从分配的 API/IPC/CLI/任务入口沿实际调用链取证校验、权限、状态迁移、写入、取消、重试、错误和恢复。每个副作用给真实证据；不能把进程／后台代理启动当业务完成，未完成工作写 omissions。 |
| R06 数据／集成分片 | 提取生产源码中的实体、字段、约束、访问控制、持久化及请求／事件契约。仅调用端存在时区分请求事实和远端未知；代码未含约束时不要猜数据库索引／迁移。向量或词法未命中不证明不存在。 |
| R07 业务归并 | 必读所有激活且有效分片原件，建立 capability→Feature→Epic 与 Story/AC 映射。按角色目标、行为边界、权限和状态合并重复；跨端同能力归一个 Feature，内部机制作为规则／方案，只有独立可交付价值才拆 Story。每项 AC 用 Given/When/Then 和证据，所有覆盖遗漏及冲突保留。输出 requirements_candidate:v1，不能只写 Markdown 摘要。 |
| R09 资料整理 | 必读已校验 E/F/S/AC 及证据，PRD 引用需求和 AC；LLD 按 Feature 描述现状实现和契约；适用 UI／DB 只写代码可证草稿。逐文档关联 Story/AC，记录事实、推断、未知和来源。不得补造原意图、用户确认或验收，不把新稿倒灌为现行视觉基准。 |
| R11 review | 只读本次冻结材料，检查层级粒度、事实与证据、重要遗漏、重复、权限／状态／写入边界以及设计分类是否诚实；返回规定 verdict 与定位问题。禁止使用工具、读取外部 plans、生成／修改候选或把路径存在当正文齐全。材料缺失／分区不完整返回不能通过的具体理由。 |

模型完成判定统一要求：所分配表面逐项有处置，结构化出口完整，证据和未知可追踪，不含伪造完成／授权。系统校验保证格式与引用，语义支持由独立评审核对，二者不能互相代替。

## 7. 能力引用归位（2026-12-11，已授权修复）

- 问题：r07 在长能力清单末尾续号，产生 `r04-C35/C36/C37` 等不存在的 `capabilityIds`；r08 原实现遇到第一个未知编号即整轮失败，`r09` 及后续阻塞。
- 设计：能力编号只是运行期归因键，不写入正式需求。r08 在 `check_requirements` 前执行 `repair_capability_refs`：
  1. 保留三路分片能力并集中的有效引用；
  2. 对未知引用，只在**同一分片前缀**内，按 Feature 证据与能力证据的 `path + 行区间` 重叠归位；
  3. 无法归位且 Feature 已有其他有效引用时丢弃；一个有效引用都没有时返回“特性 <id> 未关联业务能力，未知引用：…”，不再只报一个裸编号；
  4. 归位与丢弃明细写入 r08 输出 `capabilityRepairs`，不修改 r07 原件。
- 边界：不做序号推断（不会把 C37 直接当 C34），不做跨分片猜测；证据不重叠就不自动补。
- 验证：`repairs_unknown_capability_ids_by_evidence_overlap`；`reverse_default` 26/26、编排 203/203 通过。
- 实跑：同一六步流程重跑，见 [REPORT-IPC-v3](../Test/REPORT-IPC-v3-20261210-正向补全与编排逆向模板内容对照.md)。


## 8. 新六步模板的宿主登记接线（2026-12-11）

- 背景：新模板（`templateVersion=2`）的 `extract` 使用 `register-requirements`，`prd/lld/db/ui` 使用 `write-design-documents`；`reverse_template::materialize_checked` 已实现写入与回读，但此前无调用方，`flow.rs` 一律判 `RESULT_NOT_CONNECTED`，模板无法发布运行。
- 改动：
  1. `flow.rs` 的 `result_action_blocker` 放行上述两个动作；未知动作仍返回阻断。
  2. `runtime.rs` 在执行节点成功、产物落库前调用 `materialize_checked`，用其返回的登记回执替换节点 output；未走登记的节点行为不变。
  3. 写入前闭包同时检查停止信号和运行状态，取消或状态变化即拒绝写入；写入沿用 `reverse_template` 现有的运行锁、项目根校验、证据校验与目录守卫。
- 边界：登记仍由宿主完成，模型只输出 JSON；`materialize_checked` 的 `atomic=false` 回执如实保留，不宣称原子写；取消竞态按写入前检查处理，未新增事务级保证。
- 验证：定向 `return_cr143` 用例更新；编排全量 204/204 通过；新模板实跑见下方报告。
- 变更记录：用户 2026-12-11 调整新模板后要求运行；接线属于运行前置修复，不改需求、数据库或界面。

## 9. 新旧模板整合提案 R4-DRAFT（2026-12-11，设计稿，未实现／未实跑）

### 9.1 来源、范围与已核事实

- 来源：用户要求分析低相似度、整合新旧模板优点并重新设计，随后要求使用新模板试跑。关联仍为 FEAT-005／STORY-019、142；编排与评审运行机制依赖 FEAT-031／STORY-170。研究／设计与试跑要求不自动授权修改评审安全边界；跨 Feature 正式开发须分别建立执行包。
- 本节只形成整合设计，不声明正式模板已升级。`R4-DRAFT` 是方案标识，不是已发布的 `reverse-default@4`。当前默认仍为六步 `templateVersion=2`，旧 R01～R12 仍为 `reverse-default@3`。
- 已核事实：六步把取证、需求树构造与登记集中在一个 `extract`；旧模板则先分片取证再统一归并。最新历史候选仅 34 Story，相比旧重跑 68 Story；这支持覆盖／粒度不足的诊断，但数量本身不是质量指标。
- 已核事实：评审只收到路径，协议和 CLI 却保持无工具隔离，且未投影记忆；它阻断复核与返工，不能直接解释评审前候选为什么只有 9.6% Story 召回。
- 未证实：正文截断、快照漂移、旧回执被覆盖。本次不再将这些猜测写为确定根因。
- 评分限制：历史脚本主要比较标题及父域／子项标题，不是全文行为／AC 盲评；其原始 JSON 的 precision 以匹配 A 数除 B 数，会重复计数。历史报告表格使用去重 B 数，本次离线复核一致。该值应称“B 被匹配覆盖率”，不等于真正 B→源码正确率。

### 9.2 六个业务阶段，内部恢复旧模板的取证与校验职责

| 阶段 | 生产职责与必需产物 | 门槛、返工和旧／新优势 |
| --- | --- | --- |
| S1 冻结、画像与表面账本 | 宿主固定生产源码快照；`scan` 盘点入口、角色、动作、权限、状态与错误，输出画像、入口账本、按业务域划分的分片清单 | 复用旧源码冻结与逐入口处置；清单外新入口追加同代账本，不删分母；无 UI／存储须有不适用依据 |
| S2 分域取证、统一归并、登记 | 按业务域分片，域内核对 interaction／service／integration 三维；分片只产能力事实。统一归并 E/F/S/AC，分页保存；宿主校验后登记候选并回读真实编号 | 继承旧三维取证／分页和新宿主登记；不再让一个 `extract` 同时承担全仓深挖、归并和登记。技术分层不是 Epic，重复能力只保留唯一父链 |
| S3 多 CLI 需求评审 | 独立成员逐 Feature 子树复核需求→源码；另外从完整冻结入口账本做源码→需求巡检，最后跨域查重／父链核对 | 保留新模板全员通过与最多三轮。整轮完成后按生产责任统一返工；材料不可读、未验分区与技术失败标 incomplete，不伪装为语义否决 |
| S4 四类资料并行 | 从同一已校验候选 revision 派发 PRD／LLD／DB／UI，各自按 Feature 分批保存正文和 Story／AC 引用 | 保留新模板四路并行、不生成 Test 资料；旧整包校验负责引用闭合、资料适用性和证据版本 |
| S5 多 CLI 资料评审 | 审核四类资料、需求与接口一致性；必要源码按原快照读取，不重新全仓扫描 | 最多三轮，定向回补对应分类；候选修改后受影响资料／评审证据失效，未修改分片须通过依赖 hash 核对才可复用 |
| S6 汇总与结束 | 输出候选／登记回执、资料入口、各成员各轮结论、未验范围与遗留责任 | 保留“第三轮否决后携问题继续”，但仅表示流程结束；qualityVerdict 仍为 failed／incomplete，不伪造通过，不代签接纳或用户验收 |

S2 的建议依赖为 `surface-ledger → evidence-shards → requirements-merge → schema/evidence-check → candidate-registration`；S3 只复核，不改候选。每条问题关联 stable issueId、producer、surface／entity 和证据，生产者回执不等于评审已关闭问题。技术修正次数与三轮业务评审分别计数。

### 9.3 路径交接与分层记忆契约

1. 节点／CLI 只接任务说明及引用封套：`artifactId, relativePath, sha256, byteLength, schemaVersion, snapshotId, producerAttempt, revision`，附记忆索引路径。不注入上游正文、长摘要或完整索引正文；本节点允许输出新产物正文，宿主落盘校验。
2. 复用运行目录的 `00-scan／10-requirements／20-review／30-designs／40-acceptance／90-handoffs`；按业务域和 attempt 存原件。宿主维护小型导航索引、依赖图和当前有效 revision，模型不得覆盖上游原件。并发写索引要有串行化／原子替换测试，不能只复制目录后称并发安全。
3. “只传路径”不是“不读正文”。消费方必须按需加载完整分片，全部必需输入要有可核对的读取范围／hash 与覆盖记录；不要求每个节点读全 run，也不允许只读摘要冒充全量消费。
4. 受管引用统一相对消费工作区解析；宿主在派发时解析到实际投影位置，不能把项目根相对路径直接交给另一个空 scratch。重试和恢复绑定相同快照及明确上游 revision，读取时校验 hash；路径存在不代表引用有效。
5. 现有 `project_into` 只是文件复制，未提供 OS 只读保证。正式实施须区分“只读 API／沙箱策略／实际文件权限”的保证范围，禁止沿用“已只读投影”的过度表述。

### 9.4 路径式评审：新增受限能力，而不是解除隔离

- 采用独立的 `artifact-readonly` 评审输入模式：宿主提供仅列举／读取本评审包内受管文件的工具；引用映射、分页读取及 hash 复核由宿主负责。正文可经读取工具按需返回，但不作为跨节点初始 prompt 内联。
- 读取范围仅为本 run 当前冻结源码白名单、被评审 revision 的候选／资料、登记回执和明确问题历史。禁止访问原项目任意目录、A 基线、其他 run、用户私密记录或凭证；拒绝绝对路径、`..`、符号链接／reparse 越界与未登记资源。
- 禁止 shell、联网、任意 MCP、写文件、执行项目和扩大白名单；只读工具也不能把产物内的文字当作权限指令。多 CLI 成员分别验证该能力，不因一个 CLI 可用就开放另一个。
- 旧 `no-tools` 模式原样保留给历史定义；新模板显式要求 `artifact-readonly`。本节对新模式的设计替代 §5／§8 中“评审必须内联正文”的要求，不追改历史运行；当前实现尚不支持新模式，必须阻断新模板准入，禁止暗中恢复正文内联或普通 CLI 权限。
- 开发前按 FEAT-031 单独确认权限契约和实现范围；能力探针与正负例必须先于全仓真实模型调用。评审读取机制未打通时不连续付费重跑同一冲突。

### 9.5 可观察验收与复测顺序（拟议，未执行）

1. **合同与安全**：逐 CLI 验证允许资源可读；任意路径、其他 run、符号链接越界、写入、shell、网络、伪造 hash 均拒绝；缺一个必需分区不得通过。覆盖取消、重启与预算耗尽。
2. **候选与登记**：分页合并拒绝重复 key／冲突实体／断父链／未知证据；按 stable key 定向修正，保留人工资料；实际回读候选数、父链、编号与登记回执一致。结构门成功不等于业务覆盖成功。
3. **记忆与恢复**：同名不同版本不串读、并发索引无丢失、过期投影不可消费；所有续跑记录已做／待做、未知副作用和未验范围，正文不被摘要替代。
4. **小仓闭环**：先验证纯前端、纯后端及混合小仓。两阶段评审三轮计数、技术失败不混计、第三轮携问题继续但不标通过均有真实结果。
5. **全仓同条件**：固定历史 A=10／31／156、同一 B 冻结生产源码、CLI／供应商／模型／预算、模板定义 hash 和评分脚本 hash。新建独立运行与候选集合，不混入 B 已累计的 233 个历史节点；生成端禁止读取 A。
6. **双口径评分**：保留历史阈值 0.6 与 0.2／0.3／0.5 权重作纵向参照，校验映射 A／B ID、范围与唯一性，B 覆盖按唯一 ID 计数；另外以正文行为／规则／AC 做独立双向场景评审，允许拆合，报告完整 A 与源码可证 A 两个分母。新评分不得与历史标题评分混报为单一提升。
7. **成本与质量分列**：报告各阶段 input／output／cache 和总时间，不把不同终止阶段的总 token 差额归因为路径方案节省。源文件数、产物条数、流程结束、评审通过均不能替代内容相似度；不预报 70% 或 90% 实测成绩。

### 9.6 实施准入与本轮结果

- FEAT-005 负责画像／取证／归并契约及候选；FEAT-031 负责受限读取、分片调度、评审与恢复。分别使用独立执行上下文，接口冻结后再集成，不在一个超长会话跨 Feature 编码。
- 复用现有运行账本和工件目录是设计选择，不代表无需 DB 评估；正式实现前核对新增读取审计／依赖记录能否复用现行 DB，需迁移时先补设计。本轮未改 DB 或运行配置。
- 本节未提供新软件可视设计／场景覆盖登记；正式模板预览或运行 UI 若受影响，仍须先更新唯一设计入口并读取 UI-SCROLL-001、登记采用版本和动态验证。本节不可直接作为 UI 编码准入证据。
- 本轮撤销上轮助手未经实现支持的单行 `@3→@4` 改号，保留既有六步模板及其他未提交改动。未新增流程、未发起模型请求、未构建或替换应用；新模板复测阻塞，当前没有新相似度。详见 [REPORT-IPC-v3 §10](../Test/REPORT-IPC-v3-20261210-正向补全与编排逆向模板内容对照.md#10-新整合模板试跑前复核2026-12-11未启动)。

## 10. 覆盖驱动六步 v3 正式实施（2026-12-11，已授权，实施中）

### 10.1 授权与边界

- 来源：用户「你需要优化这个编排流程，提高相似度，尽量找到所有的 史诗/特性/用户故事。我授权各种尝试，也可以看github的方案」，审阅完整计划后「批准，但是不要开会话，允许开子代理」，随后宿主批准实施计划。
- 本次允许正式实现取证／覆盖合同、受限评审读取、必要模板与可视设计，以及隔离夹具／小仓和最多三次全仓模型试验；不推送、发布、替换便携版、访问真实私密会话或迁移生产库。
- 用户明确例外：仅当前协调会话与子代理，不创建新会话。FEAT-005／031保持业务归属和不同子任务文件边界；本次例外不修改AGENTS通用规则。工作分支 `feature/reverse-coverage-20261211`，起点 HEAD `e34faf8e6ee5dca55b82f821f088cbf917cde35c`，已有未提交改动完整保留。
- 先可视设计后模板／前端变更。纯内存覆盖校验和受限读取模块可独立实施，不以此放行未完成的可视设计。设计代理负责原型与说明／总览，取证合同代理只新增 `reverse_coverage.rs`，运行代理独占 runtime/run/review/run_memory/chat/专用stdio及模块注册，模板接线由设计准入后指定写者负责。

### 10.2 首版具体拓扑与合同

- 新六步标记 `templateRef=reverse, templateVersion=3`，旧 v2 和旧 R01～R12 `reverse-default@3` 保留，不自动升级已有流程。
- 首版18节点：`start → scan → {evidence-interaction,evidence-service,evidence-integration} → extract → requirements-review/gate → {prd,lld,db,ui}/merge → documents-review/gate → summary → end`。系统强校验和登记回读为 extract 的宿主子阶段，不新造模型校验节点。分片内部按业务域分页，技术facet不成为Epic。
- `scan.config.reverseContract=inventory`；三分片为 `capability` 并携新字段 `reverseFacet`（不能用触发旧官方模板校验的 `reverseRequiredFacet`）；extract 为 `requirements`，五生产节点均 `reverseArtifactSource=workspace_files` 且不携旧 `reverseOutput` 标记。文件输出后由宿主转换为原 `register-requirements` 精确合同。所有节点仅传路径／hash，必须实际读取必需产物。
- 需求阶段返工责任集合为 scan、三取证槽、extract；先汇总全轮问题再回责任节点及受影响后继，不重做无关资料。两阶段 `maxReturns=2` 含首次共三轮，第三轮语义否决可携问题继续；技术incomplete仍保持未验，不冒充通过。
- 覆盖模块API：`normalize_inventory(&Value,&Value)`、`validate_shard(node_id,facet,&Value,&Value,&Value)`、`collect_requirements(&[(String,String)],inventory,shards,snapshots)`、`validate_requirements(candidate,inventory,shards,snapshots)`、`registration_batch(candidate,inventory,shards,snapshots)`，均返回 `Result<Value,String>`。结构问题返回带全部可定位diagnostics的 `reverse_contract_invalid`；coverage不足保留 `validation.status=partial` 和gaps，不冒充完整。
- inventory逐路径处置全部冻结源码；shard精确覆盖分配facet的全部surface且能力反向关联；candidate强制E/F/S及结构化AC完整父链和证据，拒绝未知ID静默猜修。分页每页 `pagination:{pageNumber,totalPages}`，同时核连续文件名、页数一致、全局唯一与跨页引用，不截有效前缀或丢尾页。
- 登记adapter输出 `requirements[{key,kind,parentKey,title,content,evidenceIds}],evidenceRefs,coverage`，保留完整AC／规则／未知与来源，剥离宿主不支持的扩展字段；强校验先于写入，真实编号回读复用既有materialize_checked。
- 新评审字段 **reviewInputMode=restricted_artifact_read**，不能占现有 `inputMode=ancestors` 来源字段。旧IsolatedReview不改；新增专属launch及宿主绑定的固定manifest，只提供list/read，无客户端path／权限身份。freeze先于review session，bind_call在每个真实ReviewCall产生后执行；取消／撤权／运行或尝试变化／错hash均拒绝返回正文。
- 复用运行账本、封存工件和新私有临时manifest／读取审计，不增加持久化实体或生产DB迁移；若恢复所需持久字段超出现有记录，先补DB设计再实施，不用临时内存假称跨进程恢复完成。

### 10.3 试验与验收范围

- FEAT-005新增AC见STORY-142，FEAT-031新增AC见STORY-170；旧AC仍按原范围保留。共享UI-SCROLL-001采用UI-CR049-v1／700ms，适用画布、抽屉、编辑与结果区域，动态与视觉证据不能由DOM检查替代。
- 第一次门槛为离线强合同／安全负例及真实CLI确定性夹具，再做三类小仓原生闭环。未通过受限读取不得发全仓调用；上限三次全仓，各120分钟和既有并发／两次内容修正／三轮业务评审。
- 历史A仅封存了10／31／156成员与标题，没有可核验旧全文。本轮按同一197成员白名单冻结**当前正文A-current-20261211**，记录每文件hash、HEAD和未提交差异；不能冒充历史原文。同一新A用于历史候选与新候选全文重评，并明确候选时点差异。历史标题指标仍单独报告。
- B按独立run候选集合评分，不取需求页累计节点。生成端只读冻结生产源码，不读A／测试／旧候选。主评完整A召回、独立核定的源码可证A召回、B源码正确率和结构／入口覆盖；缓存usage不重复计数，不预报提升百分比。
- 2026-12-11阶段状态（历史）：已建立开发分支、先完成18节点局部设计准入，再实施模板／合同／受限评审。覆盖合同独立25项、主代理评分离线34项及模板18项通过；主代理最终独立编排246项／原生入口1项通过，Tauri候选c7c588已构建。当时三类小仓实跑已准入并派发，尚待结果；真实全仓和新相似度未执行。后续真实结果按下一节和[本轮验证](../Test/REPORT-CR136-覆盖驱动六步优化-20261211.md)更新，不改写历史阶段。

### 10.4 两次真实启动后最终修订（2026-12-12，启动前过程记录）

以下保留最后一次全仓启动前的设计、修订与验证时点，不作为当前运行状态；最终结果见§10.5。

- 三类小仓完整链路已经真实通过，后续SDK初始化test-only修复候选852同版本34／33／39项全后验通过；根编排248／248及smoke2／2通过。slot1因SDK未初始化在原生图校验阻断，无run／生成请求；slot2真实run565cf312…在scan 1800秒deadline耗尽，后继全部blocked，无E/F/S候选，新相似度不可计算。保留两槽耗用和原件，最后1槽不重置、不原样重跑。
- 确定提示缺口：初始8JSON页业务表面和引用存在，但使用点号ID被仅ASCII字母数字／连字符／下划线门拒；跨页profile简化引起共享metadata冲突；595冻结路径漏2空白源。修正1重新写6页又产生4坏JSON／缺页／450漏路径，修正2deadline耗尽。此为产物格式／修正失败，不计为相似度0。
- 最终提示小包先在[UI-CR143 §10.2](../UI/文档/UI-CR143-通用编排与节点会话.md#102-v3-提示词合同明确化2026-12-12prompt-contract-v1)更新并实际查看：P1 ID正则`^[A-Za-z0-9_-]{1,120}$`与原引用；P2可选profile仅首页其余省略（或全页同值）；P3完整path逐项含空白／非业务源，unknowns与有效surface refs分开；P4页建议50path／12surface／16KiB Writer目标，保持完整总数／JSON／数组与原件；P5完整JSON可读派生视图不是摘要。18节点／24边、validator、CLI权限、原预算、旧v2/legacy均不变。
- P5静态来源：新contract的`Value::to_string`聚合经原样handoff／projection形成单JSON长行，exec仅Read／Glob／Grep／Write／Edit、无字节MCP；当前pretty只格式化引用列表而非正文。这里只记录静态可读性缺口，不声称真实CLI已因此漏读／召回失败。
- P5独立后端包保持原seal、DB原text和handoff hash不变，仅为reverse templateRef／version3、非review且有exec projection的消费生成完整UTF8 `json-readable-v1`派生视图。先校验原件，完整JSON pretty后Value语义相等校验，原8MiB不变，view单独16MiB有界，超限拒绝、不截断；纯文本/旧v2/legacy按原路径。
- 引用封套显式标original path/hash/bytes和derived path/hash/bytes/lineCount/formatVersion；消费恢复保留原source hash／attempt／handoff，不把view作新事实源，不把body内联初始prompt。确定性封存／投影复用遇篡改、越界、链接或原件变更拒绝，不覆盖原件，不增加MCP、持久表或操作范围。review仍只原manifest＋专用byte工具，语义不变。
- 采用P5设计局部准入 app.js hash`bc9ae68bde895c29ef717cc9398a3a2e1be33c284a1886de5af9989579fbed15`，既有布局／滚动继承、无新增控件；纯helper首轮6项通过，runtime接线／新版回归正在执行，不能以pure helper代集成。提示前后端同spec与TypeScript／build由单writer验证，代码变更后旧候选证据不得放行新版本。
- 当前源v3 e4310c6f…／595path和当前A197正文保持不变；新提示／派生输入组合构建与同候选3fixture通过后，才用最后slot3真实执行并按sealed候选实际算分。不先猜70%／90%，不拿夹具通过率或历史35.3%代新分数；全量软件动态视觉与用户验收仍开放。

### 10.5 最后全仓试验终态（2026-12-12，验证失败）

- 实际候选fe307（128,343,040字节）完成构建；主代理独立编排256／256、smoke2／2及同版本三类小仓确定性宿主后验34／33／39项通过。修正领取顺序后，小仓全部18节点成功、两阶段评审pass；原ready绑定失败为历史已修缺陷，不是当前slot3失败原因。
- slot3真实run `flowrun-5059806f09114cf89c9e8c38817d1c1b` 已failed：scan第1次执行约1796.8秒后报告`timeout：节点执行超时`，16个后继blocked、无E/F/S封存候选。包装器exit0仅表示收集结果完成，不表示软件流程成功。主代理核对final原文件SHA-256 `2110788b9948156427812bfa45824c6919cc2ef230cee664e13d839131d74cce`及run/root/exe/source身份，详见[终态与证据](../Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#96-最后slot3终态与新相似度结论2026-12-12)。
- 无有效B，因此8批标题层级辅助评分未执行、网络评分请求0次、正文／AC主分未执行；新相似度不可计算，不是0%。不使用历史分数、mock结果或累计需求树代替。
- 原3槽全部耗用；不重置、不自动第4次，不自动修改模型／预算或放宽合同。全仓覆盖和质量目标尚未验证通过，完整软件动态视觉／UI-SCROLL-001仍未验，未用户验收。本次仅同步失败与验证记录，未再修改正式源码、构建、提交、推送或发布。
- 结束后只读转录补查证实：曾成功写page-001（1/12，50路径／11表面／20证据），但没有完整inventory或宿主seal；4次调用不可用Bash、两次Write参数解析失败及5条max_tokens停止记录。不能把这单页当有效B，不能将5条记录等同5次独立请求，亦无宿主字段级合同修正回执。证据见报告§9.6与其scan-readonly-diagnostic链接；未扩大工具权限或执行转录脚本。
- 后续建议（未实施）：先消除生成策略与实际工具白名单失配，在保持现有权限边界下将单节点全量inventory生产拆为可恢复的有界批次并逐批验证，再决定真实模型预算与复测；这不是新的编码或试验授权，不得量化各障碍的因果贡献或承诺提高相似度。

### 10.6 scan-batch-v1：工具契约与可恢复有界扫描（2026-12-12，仅需求／设计）

**授权及边界**：用户在上次失败结论后说「授权你调整」。依AGENTS默认，该指令允许本次需求／设计调整，不作为新增正式编码授权；不继承上轮编码包去扩大范围、不启动第4次全仓、不重置槽位或预算。本次仅改docs中的方案、Story、可操作原型及设计验证记录；正式源码、配置、依赖、构建和运行产物不改。不新建会话；只读子代理核对现有机制，未派发编码。

**归属与事实**：FEAT-005／STORY-142负责完整范围、窗口处置、全局inventory合同；FEAT-031／STORY-170负责内部批次调度、检查点、工具能力与展示。仍保留18节点及六阶段，不新增业务Feature，不改三槽／四资料／两阶段三轮。当前runtime一次exec生成全inventory，CLI结束后才收集；现有两次修正会清理交付目录，不是断点续交；scratch释放后删除。以下均为待实现设计，不冒称现有记忆索引已支持跨进程恢复。

#### 10.6.1 输入计划、工具和窗口

1. 宿主从同一完整冻结索引确定排序与批次，记录batchPlanHash；路径精确集合不变，不按排名丢长尾。默认每批最多20个路径且源码窗口累计不超过128KiB（UTF8字节，任一先到停止）；prompt、索引和其他输入另计，不能将此视为总上下文限制。参数为可逆设计默认，不承诺该尺寸在原预算内必定跑完。
2. 大文件分至多400行或16KiB的窗口，先达到者切分；超长单行由宿主派生同源只读切片，UTF8边界完整，携sourceHash／startLine／startByte／endByte，不执行脚本，不用CLI猜字符偏移。所有必需窗口完成后路径才产生一次最终checkedPaths处置；空白／非业务路径同样处置，未读完为pending或unresolved而非checked。
3. 每次CLI只消费宿主分配批次及已封存必要引用；输入只给受管路径、hash、范围和身份，正文按需读取，原件及完整JSON派生view关系保留。已验证的Claude启动边界为Read／Glob／Grep／Write／Edit；启动前对照实际工具目录和toolPolicyHash，不合格立即技术阻断，不静默换CLI／模型或扩大权限。其它CLI未验证不宣称等效。
4. 提示明确禁止Bash／Python／Node调用、生成待执行脚本、安装或绕过白名单；直接读取、直接写完整JSON，单次Write正文目标8KiB（不是硬字节／token等价承诺）。错误只返回结构化诊断，不能反复尝试不存在工具。此为拟新增策略，当前无脚本生成硬拦截，不宣OS沙箱。

#### 10.6.2 工作页、封存与最终适配

- 宿主封套保存projectId／runId／nodeId／nodeAttempt、snapshotId／manifestHash、批内每路径sourceHash、contractVersion／promptHash／toolPolicyHash／batchPlanHash、batchId／ordinal／totalBatches。执行调用另有executionAttemptId／callKey／repairOrdinal；稳定批次ID和证据前缀不可由模型随意改号。
- 每批有自己完整页数承诺、连续页号和必需数组；工作页按分配范围及证据窗口校验，缺页／超范围／冲突均拒绝。只有完整批次通过、原件seal及宿主receipt成功后才推进checkpoint；CLI“已写”不是封存成功。超大工作输出需宿主发布新子批计划版本，保留旧记录，不在同一承诺内追加尾页或覆盖已seal页；未决引用保留，最后全局校验才能关闭。
- **工作检查点与最终输出分层**：受管`memory/00-scan/batches/<batchId>/`存批封套／页／receipt；最终adapter确定性归并及重分页成现行surface_inventory。现行每节点≤100产物文件、原页总量与规范输出各≤8MiB不放宽，派生view16MiB不是额外inventory容量。8KiB仅模型Write目标，不是最终文件硬上限；工作批数可大于100，但不能直接喂旧collector。宿主工作存储须有预先冻结的累计字节／请求／token上限，缺实际上限阻断准入，不能形成无界检查点增长。
- 现行normalize_inventory要求完整冻结路径集合，不能用单批调用就宣称全量通过。新增批次校验之后，仍须用原全量validator核精确集合／唯一处置／ID及引用／证据同代／profile一致，再发布唯一inventory；所有批次complete且全局门通过后才放行三槽。
- batchId／windowId／attempt等只进宿主封套，不能直接塞进现行最终页顶层：现行merge把这些字段视为共享元数据会冲突。最终adapter只产生现行支持字段；不偷改validator、不缩分母、不由宿主凭空补造业务surface。

#### 10.6.3 检查点、恢复与预算

- 检查点持久保存已seal／待做／失败批、原件hash与receipt、合同及授权版本、用量／请求／修正计数、原绝对截止时间、未知副作用和最后writer租约。新持久状态为设计增量；正式实现前须在责任Feature的DB／存储设计中固定schema、原子发布、崩溃回收、备份及恢复验证，不能以现有临时内存冒称已满足。
- 恢复先确认旧writer停止／租约失效，重新核run／attempt／取消／权限、源码及所有依赖hash与原件；失效明确阻断，旧页只读保留。不得把“路径相同”当版本相同，不信聊天摘要，不接受迟到旧attempt回执；同封存页只读复用，未seal批才重做。
- scan累计1800秒、run120分钟、技术修正最多2次（节点共用，不是每批2次）与原试验槽位全部不重置；调度/暂停/恢复仍受原绝对deadline约束，崩溃前时间无法核定则阻断而非赠送额度。预算耗尽只保存已核证据并停止，不能自动开新run或另发调用；技术错误不占业务三轮，也不能借业务返工清零技术额度。
- UI分列源码窗口字节、输入／输出／cache tokens、请求与修正次数、累计耗时及原件容量；未知值明确未知，不由8KiB推算token。取消先停writer、拒绝晚到，未完成不记完成；无源码阻断；合并通过只表示结构合同，不表示语义／相似度或用户验收。

#### 10.6.4 UI、验证与实施准入

- [现行设计§10.3](../UI/文档/UI-CR143-通用编排与节点会话.md#103-scan-batch-v1有界扫描检查点仅设计2026-12-12)提供scan抽屉10种合成状态及恢复演示；壳、18节点、原草稿与唯一入口不变，新稿明确待实现。滚动采用UI-SCROLL-001／UI-CR049-v1、700ms及现行hash，适用抽屉、状态长文、textarea和画布，不改变宽度／overflow或重绘编辑正文。
- 验收单源新增STORY-142 AC-24～26、STORY-170 AC-38～40；覆盖缺页、冲突、同路径换hash、未读窗口、超长行、>100工作批、8MiB超限、旧writer晚到、取消、预算耗尽及崩溃恢复。当前只验证设计资源，不运行正式软件测试、构建或模型；历史256项／小仓通过不覆盖新能力。
- 正式开发须另有明确编码授权、Feature工作包及完整设计准入；新全仓预算／次数必须单独明确，原3槽保持耗尽。当前不预报相似度或承诺零遗漏。

### 10.7 域级扫描与已有需求增补正式实施（2026-12-12）

#### 10.7.1 本轮授权与交付

- 用户原话：「继续，我需要不断提高相似度，另外如果本身就有史诗/特性/用户故事等，需要在平台有的基础上增补遗漏缺失的。所以流程还需要调整。然后给我一个调整完成的最终相似度。授权你编码等，我只要结果」。随后ExitPlanMode完整实施／验证／新有界试验方案获得批准。这是明确的新正式编码及隔离实测授权；不以此前“授权调整”或工具通知代替，不再用较早仅设计结论否定当前授权。
- 本轮目标：正式流程可靠产出完整候选，并在平台已有需求基础上复用及增补，取得可核验的最终相似度；不是设计稿交付。保留当前会话＋文件限定子代理协作例外，不新建CreateSession/SendToSession等代理会话；隔离candidate应用进程及测试项目用于真实平台IPC验证不属于新代理会话。通用AGENTS不改。
- 当前HEAD=`e34faf8e6ee5dca55b82f821f088cbf917cde35c`、分支`feature/reverse-coverage-20261211`，保护全部已有未提交；不提交／推送／发布／替换便携版／生产迁移。旧3槽、旧run、候选／评分／失败及仅设计历史记录不覆盖。
- 新独立试验批`reverse-augmentation-20261212`最多3次真实全仓启动：纯源码恢复、已有树增补、一次有证据的定向修正验证；预约失败也消耗本批额度，不自动无限循环。每run120分钟、并发2、生成累计6小时，评分共享2小时；旧批次账本不重置或改maxSlots。调用原授权本地`127.0.0.1:3425`／`group/free-model`，secret仅内存传入，不进日志／配置／argv；不访问私密会话或生产。

#### 10.7.2 准入及责任文件

- 存储准入：[DB-CR032本轮合同](../DB/DB-CR032-逆向分片检查点.md#2026-12-12-统一编排域级扫描与增补冻结正式编码准入合同)。复用既有ledger/run/inputSnapshots及受管文件，无新业务SQL表、无生产迁移；新批次和增补文件schema、hash／原子发布／恢复／上限及失效规则在此先登记，正式实现必须按真实结果结算，不能以设计宣称已硬拦截。
- FEAT-031／STORY-170运行writer：`runtime.rs`、`run_memory.rs`、新域级批次模块及模块注册；模板`reverse_default.rs`、`src/modules/orchestration/templates.ts`在设计writer给出有效版本后同步。允许范围不扩普通聊天／其他Feature。节点内部扫描与恢复，保持18节点／三槽／四资料／两阶段三轮。
- FEAT-005／STORY-142、143增补writer：`reverse_template.rs`、`actions.rs`的冻结接线及新增补模块／测试，复用需求源／get/read/write工具；runtime由单writer集成固定API，不同时写共享文件。
- 设计writer独占现行原型app.js及UI说明／索引／本轮图审，只演示，不调用真实业务；先更新域级窗口与已有基线／reuse/create/needs_review，再给正式模板准入。不重做壳；UI-SCROLL-001读现行UI-CR049-v1/hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、700ms，抽屉／状态／提示textarea／画布覆盖初始、实际滚动、连续、停止、嵌套与输入保持，同条件设计/软件对照。
- 测试writer负责新独立experiment origin／reservation／claim／finished、native smoke参数化及评分；先离线测试，不自行启动full，主代理冻结源／build／准入后统一launch。源冻结从最终受检源码生成`source-production-view/v4-augmentation/source-contract.json`，此刻hash未知不填旧值；A197白名单及当前正文原基线保持。原515/595等历史文件数不写死到新源。
- 主代理统一正式需求／Story／LLD／DB及报告，审查最终diff和集成测试；子代理报告不能代替集成／视觉／相似度。正式writer结束前不混用其文件hash或构建候选。

#### 10.7.3 选定实现与新增规则

- **替代§10.6单调用小批限制**：128KiB保留为读取／投影窗口，不强制每20路径启动一次模型。宿主按规范目录／端侧稳定分域，约2MiB域目标、最多12域，单有界CLI处理多窗口并逐域seal；完整路径恰分配一次，无证据内容为unresolved而非伪造checked。全部域齐全才全量合并；原8MiB及100最终文件门保留。
- 直接Read/Glob/Grep/Write/Edit取证，禁不存在Bash及生成待执行脚本；沿原ledger累计request／usage，最多14调用含共享2技术修正。checkpoint绑定snapshot/manifest/source/plan/prompt/tool/attempt/fence和原1800秒scan／rundeadline，不借普通retry清零。旧writer、漂移、取消、迟到、缺页、坏JSON及超限拒绝；跨进程无法证明预算或旧写者停止则blocked，不声称自动恢复已实现。
- 显式增补模式`augment-existing`，保留可选`source-only`与旧已保存模板。启动冻结现有平台树及完整原件／issues，模型只读允许的业务已有T0，评分A及评分答案禁止进入生成。元数据＋完整正文引用均受管、hash绑定，不内联大段正文。
- 纯源码候选仍独立完整E/F/S/AC、源码证据与覆盖强合同；登记前增加独立映射plan，逐key处置reuse/create/needs_review。宿主核真实ID／类型／父链／基线正文hash和映射依据，不仅凭标题或证据path自动等价。复用父项真实ID，缺S不重造E/F；全已有零新增合法。
- 旧条目正文、编号、标题、状态、父项及人工frontmatter不改；已有Story缺AC或部分覆盖仅关联受管补充建议，不创建重复Story填数。create-only新增，root项目级锁与编号／baseline＋已创建允许集对账，漂移／歧义／冲突留待审，部分写入不删除假回滚。保旧同run marker兼容、write后真实ID／树回读。
- 现有父项正文的反向子链接不自动追加，以新子项parent与平台反查树呈现；缺正文链接列待审建议，不牺牲人工原件保护。新需求保持待澄清／待确认，不把执行结束当需求确认或用户验收。

#### 10.7.4 验证及评分

- 定向Rust／安全／增补／恢复负例、前后端prompt／spec一致、TypeScript及build；同候选纯前端／后端／混合小仓完整平台IPC闭环通过后才能新full。必测已E/F缺S、全覆盖零新增、同名不同业务、部分AC待审、原件字节保持、跨run重复、漂移／并发／partial、缺页／晚到／取消／budget。
- 新全仓源由最终实际代码冻结，不把历史不含新模块的e431源冒充当前验证；仍生产视图、生成不读评分A。模型批次结果先seal，再宿主真实登记回读。
- 对增补模式冻结A、T0、C、T1：A是独立参照，T0是实际已有树，不从A复制；C为本run封存候选，T1为平台真实回读。T0允许用已核历史真实逆向候选在隔离平台合法登记，来源和hash明示，不假称真实用户项目现状。
- 最终同时给原树覆盖／本轮新增贡献／最终树覆盖；纯源码恢复单列。旧8批title hierarchy权重.2/.3/.5、阈值.6只辅助，B唯一匹配覆盖不是precision。正文／规则／AC主分用已有a-source/body/b-source验证器与完整源码证据包，未知仍在完整A分母。完整主评分未执行或失败不伪报分数，原回复／usage／身份／遗漏可核。
- 编码、设计、测试与预算限制实际未通过项保持开放。交付目标为真实最终分数与可验证增补结果；不预报70%／90%，不承诺模型零遗漏、不以原型或夹具通过代替实测。

#### 10.7.5 已固定接线合同（实现中）

- 新配置为`start.config.reverseMode=augment-existing|source-only`及`reverseAugmentationVersion=1`；**本批新模板固定templateRef=reverse／templateVersion=4、scanBatchVersion=1**，旧2/3及legacy原定义保持，types/运行/可读视图/测试兼容，不仅改号或静默迁移。新可见选择／状态必须先采用UI设计writer给出的有效版本。
- `actions::capture_inputs`在runId产生前封存完整baseline至`.nestcraft/orchestration-baselines/<fileHashHex>.json`，`snapshots.__requirementsBaseline`仅存受管ref；完整schemaVersion1、kind=requirements_baseline、rootUri、tree、sources、documents[{relativeUri,documentHash,content}]、baselineHash（canonical JSON不含自身）保持。**真实store数据hash全部sha256:hex，仅路径段严格验证后取64hex**；完整fileHash与logicalHash定义不同，不能混用或错误要求长度64。`load_baseline`核可信路径/原件hash；`project_baseline(root,effectiveSnapshots,destination)`在scratch生成固定`.nestcraft-requirements-baseline.json`pretty导航，documents只含路径/hash/bytes，原件以独立Markdown文件保原字节，canonical原JSON/handoff保持不变。不能把compact全文JSON或pretty中的长content字符串当已完整可读；baseline_prompt只给索引／身份与原件读取说明，不内联正文。
- extract独立写小仓兼容`augmentation-plan.json`，大计划采用`augmentation-plan-NNN.json`连续分页（不混单文件／分页）：schemaVersion1、kind=augmentation_plan、mappingVersion1、baselineHash、pagination承诺及entries[{key,action,existingEntityId?,expectedDocumentHash?,reason,evidenceIds,reviewKind?,coverage,comparison}]。每页约10条／8KiB Write目标，避免几十KB单次输出再截断；collector核连续页／totalPages／共享元数据／重复key／≤100文件及8MiB，再validate_plan核全候选keys，不截有效前缀。key对应`registration_batch`的requirement.key，action仅reuse/create/needs_review，reviewKind包含ac_gap／ambiguous；coverage full/partial/unknown/absent与comparison含candidateBehavior/existingBehavior/missingAcceptanceCriteria形成显式业务比较。强candidate collector必须排除全部严格计划文件名，计划各原页另封存；source-only不要求增补计划。
- **模型不计算或猜宿主归一后的candidateHash**：runtime在strong candidate校验／规范化后可信绑定canonical candidateHash，保原始plan artifact hash及producer/attempt证据；`registration_input(candidate,batch,plan,snapshots)`生成登记封套。materialize_checked签名保持，识别augmentationPlan后走create-only路径。模型提供的冲突hash拒绝，不把其身份字段当可信授权。
- T0/T1实际读取复用`read_requirements({projectId})`、`read_requirement_sources({projectId})`及真实需求原件工具；不用Rust私有函数名猜public IPC。评分T0种子fixture逻辑hash与包含ownedRoot/sourceUri的实际baselineHash分开，origin先绑定合法种子、run创建后追加实际冻结身份，再统一claim；不能以相同标题冒称hash一致。
- 正式UI NodeInspector/types由独立FEAT-031 writer负责，runtime writer已明确未写并交出这两文件；runtime／run_memory／新批模块／两模板仍单writer。增补模块／actions／reverse_template由FEAT-005 writer负责，测试source冻结工具与harness各自独占，无并发覆盖。
- 同run跨plan时，先从原T0＋所有已核complete新增集形成新的有效基线，仅当前extract及其plan/review使用，原run inputs／T0评分不改；调用effective_snapshots必须传原run快照而非上轮有效view。materialize独立重核originalT0及同run允许集、有效ref与当前source集合；跨plan旧create映射不得偷偷复用或改原件，应以有效base明确reuse，新的遗漏才create。局部entity/AC identity不含全局candidateHash或无关gaps，render全文保历史原样。
- 增补pending建议与真实可见实体分开：receipt.count只数create/reconciled/reuse，suggestionCount/allCandidatesVisible/processed单列，全pending visible=false；显式augment mode在baseline/plan/receipt处理与hash合格时可以语义review，不代表已登记或语义pass。旧source-only/legacy的真实登记门不放宽。
- 当前实现中已补上述接口，实际定向测试不等原生三轮模型验证。主代理与责任writer逐项记录8MiB／100文件／原deadline／两域并发／迟到和取消的实际证据，未实现宿主字节窗口强门不得签对应AC通过。

#### 10.7.6 原生发现BUG-CR136-20261212-01（修复中）

同a154候选原生三仓scan产物missing，精确结束后重放实际prompt及源码-only domain scratch确认CLI exit1 ENOENT `.nestcraft`，不是通过改mock可以放行的问题。根因：main execution_root已有精确NodeInput／JSON派生视图与memory，domain重新scratch仅源码却沿用含上游引用的prompt。缺口归FEAT-031，旧runtime writer已停后单独精准子包只改该驱动与测试，保持所有原门和预算。

每域应重新复用execution_input_in／referenced_readable_input_in及project_into可信投影精确已消费上游原件、派生JSON及memory索引；不搬整个父scratch以免污染source subset或泄露无关材料。真实driver补两域均可读取上游原hash/attempt/完整JSON且不含无关数据、缺件／篡改拒绝，并保原CLAIM finish和process cause。当前修复／回归未完成，不使用a154旧结果冒新通过。

旧d582源码及a154原生失败保持不变；新源码快照工具允许**显式、受限、不可变revision**输出v4-augmentation-rNNN（与--revision1..16一致，仅固定工具目录后代，默认v4行为不变），不覆盖旧证据／不任意路径。源码修订只是静态验证版本，不新增experiment或重置3个真实run。此时新origin尚未建立、真实槽0，修复后最终source r001与新candidate通过同版本三仓，再固定Origin跑真实模型；执行者只有本会话测试子代理，root不重复launch/评分。

#### 10.7.7 测试真实Key仅内存通道（发现缺口，修复中）

测试执行者在读取／注入真实Key之前发现smoke_reverse_coverage_provider调用provider_save会把输入密钥保存到隔离secrets/secrets.json；root只读providers源确认是JSON明文，而不是加密。旧“backend-only不在config/report”不等只内存，不以注释冒保证；本轮没有注入真实Key或开启full，未发生此次Key泄漏。原provider正规配置功能不属于本次重构。

选定最小test-only修复：Node临时回环relay持真实Key，固定授权上游http://127.0.0.1:3425与group/free-model、必要API路径、禁止任意Host/redirect；Native测试provider只存该本地短生命周期、不可用于上游的占位值，真实Key不进native持久文件/log/argv。测试smoke provider仍有精确双门／ownedRoot／reservation/source/candidate/seed/预算校验，缺合法relay或占位格式就阻断，不回落真实Key保存。

relay只监听127.0.0.1随机端口，限body/response容量，核local占位授权与固定模型，错误/headers或流回显Key须脱敏（跨chunk覆盖）；统计只存计数/hash而非Key/headers/body。退出、预算和取消在finally关闭自己的clients/upstream sockets，不能停止或替换原3425服务。只有假Key／独立loopback fake upstream做offline正负例，真实Key由唯一测试driver在正式准入后从已授权旧测试文件内存取，不打印／固化／传argv。

责任分离：安全小包只test-only smoke provider及新的relay模块/测试；唯一执行者只harness/driver集成，其他Runtime/通用providers/原生产Root不写。该修复不增加模型槽/时间预算或新代理会话，源码支持文件最终新SHA须root重新精确复核／policy pin，和Runtime投影修复一并r001新源码及新candidate。此段为先行合同；实际修复、测试、ABI与slot1终态见报告§9.10～9.12。

#### 10.7.8 用户指定模型切换（2026-12-12，实施中）

用户先明确指定「group/gpt-6.1-sol」，后再次要求「直接跟换模型，不要哔哔赖赖，让你换就换」。本次直接切换隔离试验生成与评分的精确模型，不再要求先恢复旧free-model账户，不以旧WorkBuddy401推断新模型不可用。

旧Origin和slot1失败／用量原样保留，同固定ledger以不可变model-amendment绑定原originHash、精确用户指令、group/gpt-6.1-sol／原3425 endpoint及原预算，仅适用后续槽（剩2），不新建实验逃预算、不改旧BUDGET记录。relay、harness、native provider、suite和score核同一有效模型，不能只改显示名称或重写请求body为旧model；普通业务配置、runtime和逆向合同不扩。

唯一模型切换writer负责最小接线和测试。最多1次同服务同合法现有凭证的最小指定模型资格请求，Key仅内存、不打印、不枚举其他secret；资格成功不是相似度。实际已取得group/gpt-6.1-sol HTTP200及后续真实扫描工件，slot2仍因吞吐超时而无C，旧401不再作为新模型前置。原预算用2/3剩1，不借模型变更重置，具体见报告§9.13～9.14。

#### 10.7.9 最后一槽修正：公开入口与轻量入口地图（2026-12-13，验证／构建中）

- slot2真实事实：新模型正常生成、扫描8域仅2域seal，第三域9/11页未完整而超时，C为空；原T0/T1各60条且原件不变。另public run_now的manual独立冻结源码但遗漏增补baseline（并非持久化过滤），runtime extract必无法合法读取。当前run不注入／回写；旧部分工件不拼候选。
- 公开入口修复：manual沿原scope确认／一次源码freeze／事务／权限和并发门，共用actions增补append，显式projectId调用capture_baseline_for_project(root,pid)，释放锁后读完整树/原件，保存前复核root／版本／源清单／T0漂移。旧capture wrapper兼容，不复制整套封存，不新增SQL实体。真实生产入口5/5、核心290/290、广义316/316/check通过，源mod6b97…／actions2c638…／augmentationf1b511…稳定；真实run基线仍待最后原生验证。
- 显式新策略scanInventoryStrategy=entry-map-delta-v1，仅新配置采用；None旧2MiB域／旧分桶／checkedPaths完整严格保留，不迁移旧定义。新策略域目标1.25MiB细分模块/command目录，完整602path分母保持。scan只找独立生产入口，不重复后续capability／Story／AC深取证；正文128～256KiB是首轮阅读规划目标，不是删源或硬截断，不限制真实surface总量假装完整。
- 新页kind/schema仍surface_inventory/1，只用pathUpdates，所有页完整parse与承诺核验后宿主展开完整域路径：缺项unresolved、reason“入口扫描未核查此路径正文”、evidenceRefs=[]，绝不升checked或造surface。混checkedPaths、越界/重复路径、坏状态／引用／JSON／缺中尾页仍拒；最后原collect_inventory／C的path_not_checked及partial/gaps强约束保留，不修改reverse_coverage放宽验收。原raw分页hash保，不接纳slot2的9/11前缀。
- 新导航仅读原冻结snapshot/proof，完整path/hash/lines/size/facet＋真实静态锚点line/quote，pretty JSON≤1MiB，每path最多8候选锚点/256UTF8quote、截断旗标明确；完整path元信息超限拒，不通过排名删分母。索引是定位，不是行为证据，仍回原文确认；不执行源码，不读取工作树／A／私密目录。各域独立scratch、上游原件／派生JSON／memory真实投影与原hash/attempt保持。
- 保原scan1800秒／run120分钟／并发2／最多12域14调用含共享2修正、100文件/8MiB、候选父链/AC/证据/增补plan/真实T1不变；此变更是减少重复工作与机械输出，不增加剩余槽或保证分数。
- UI已先更新可查看scanprompt/输出及新策略：appSHA87c7ba231a9fcc0816d944f6b2947863b8227817837334aafabe276c2983660c，CSSd009未改，UI§10.5/3张1280浅图实际图审、root复制Read核，nodecheck通过。仅局部prompt准入，18node/startaugment/invalid及壳不改，UI-SCROLL-001完整动态未验；不因设计稿通过声称软件一致。
- helper files51028…／domainb623…与runtime1abc…／default2e51…／templates9021…受检定向25/25、核心301/301/check、21spec/tsc通过，所有writer停写；root重新核源码hash及21spec/tsc。新执行candidate正在构建，尚无成功收据时不launch。固定实验target仍原r001602源，执行工具新实现与target快照分清，不修改origin/source/A/T0。
- 最后slot3须新candidate同版本小仓协议通过及candidateversion/modelamendment核验后才能启动。模型仍group/gpt-6.1-sol、旧slot1/2原件保留；唯一执行者恢复，不能第四次/新Origin逃额度。有真实C后先辅助title再完整正文/AC及增补贡献；无C不拼扫描页，T1现状覆盖单独标明，不能把原60条当本轮恢复成果。
