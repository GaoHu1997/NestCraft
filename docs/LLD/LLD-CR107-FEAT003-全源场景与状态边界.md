# LLD-CR107-FEAT003：全源场景与状态边界

- 唯一执行身份：`NestCraft@D:/work/NestCraft + FEAT-003`；工作层级：正式后端开发与隔离验证。
- 授权：2026-11-27 用户「可以，就这么干，授权你开发」，范围见 [CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)。
- 关联：[STORY-017](../Plan/Story/STORY-017-需求实体手动维护与提交调整.md) 的 CR-107 增量；复用 [FEAT-003](../Plan/Feature/FEAT-003-需求维护与交付验收.md)。
- 基线：HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`；保留此前 Story017 与需求工具 CR-106 未提交修复。
- 本包允许修改：`commands/requirement_sources.rs`、新增 `commands/requirement_*.rs`、`commands/projects.rs` 的需求服务导出与测试，以及本 Feature 文档。`ai_tools.rs` 接线由 FEAT-023；`execution.rs` 运行门禁由 FEAT-019。不修改共享 DB/命令注册、UI 或运行配置。

## 1. 当前事实与选择

现有完整源清单可保留无 front matter 和错误文件，但没有源 hash、完整性结论、结构化场景和权威 AC 全集。旧 `read_requirements` 仍为索引投影，不可作为完整性证明。扩展完整源服务并复用原有 UI 命令返回结构（只增加字段），不批量补写旧文档的父项/状态，不把文件名编号推断当作已声明父子关系。

状态与内容分开：AI 新建只允许「待澄清」「待确认」（英文 `draft`、`pending_confirmation` 同义输入保留）；既有文档普通编辑必须保留既有状态。任何状态流转，包括退回或标完成，均不由内容写工具完成。可信用户决定路径沿用现有业务命令；本包不新增可被 AI 调用的批准入口。

## 2. 全源清单与安全读取

- 遍历项目 `docs/Plan`，保留每份 Markdown，按相对路径排序；不跟随符号链接，不越项目根；上限 5000 文件、单文档 1MiB、12 层。遇到跳过/截断/读取失败时 `complete=false`，不得包装完整。
- 每源返回 `relativeUri`、SHA-256 `documentHash`、元信息来源、识别节点、AC 定义、场景和结构化 issues；重复 ID、成环、错误父类型、缺父均显式暴露。无编号文档仍列出，不静默省略。
- `manifestHash` 由排序后的相对路径、原件 hash/失败状态及结构化版本确定，不能依赖临时绝对目录或扫描次序。安全全文读取必须仍在 `docs/Plan`，可带 `expectedDocumentHash`；换源拒绝，不回退索引缓存。

## 3. Story 场景语法（版本 1）

Story 正文使用独立围栏 `requirement-scenarios`，内容是 JSON 数组；不把普通示例/说明中的 ID 或 AC 引用当作定义。场景字段为 `id`、`title`、`kind`（normal/error/permission/boundary）、`given`、`when`、`then`、`acceptanceCriteria`、`design`（ui/lld/db，各为 refs 或 notApplicable）、`implementationRefs`、`verification`（method/status/evidenceRefs）、`provenance`（explicit/observed/inferred/unknown）。

ID 严格归属 `SC-STORY-<当前 Story 数字>-<两位序号>`，不另建需求父节点；重复、跨 Story ID、空给定/触发/结果、未知 AC 或漏设计适用说明均报错。未实现允许 implementationRefs 为空、verification.status=not-run，但不能由此宣称完成。场景为需求子结构，不自动成为用户批准或验收依据。

## 4. 权威义务编译服务

`compile_feature_manifest(root, featureId)` 从磁盘源独立枚举 Feature、显式归属 Story、每条 AC 与场景义务，并返回自身 manifest/hash 与阻塞原因，供受管执行校验传入清单。重复/缺失/未知父项、错误关系、目标 Story 无 AC/场景、场景未覆盖 AC、原件读取失败均失败关闭；不为让当前仓库通过而猜测旧父项。存在归属未知的 Story 时不能证明全集完整，必须先显式修复源元信息或保持阻塞。

义务含稳定 ID、ownerStoryId、kind、原件 URI/hash/行号、文本与 itemHash；编译结果还冻结引用设计源和项目规则原件 hash，引用越界/缺失均阻塞。源变更重新编译必然使 manifestHash 变化。FEAT-019 负责将此全集与工作包、检查点及证据门禁对照；本服务本身不授权执行、不改状态。

## 5. AC/义务清单与验证计划

| 义务 | 来源 | 实现 | 验证 |
| --- | --- | --- | --- |
| CR107-REQ-01 | AC-STORY-017-11 | 全源枚举/完整性/hash | 无元信息、失败、稳定排序/换源测试 |
| CR107-REQ-02 | AC-STORY-017-12 | 安全原件读取 | 越界/符号链接/过期hash拒绝 |
| CR107-REQ-03 | AC-STORY-017-13 | 结构化场景解析 | 正常/跨Story/重复/未知AC/缺Given测试 |
| CR107-REQ-04 | AC-STORY-017-14 | AI状态校验 | 新建自批准、既有状态流转拒绝；内容编辑保状态 |
| CR107-REQ-05 | AC-STORY-017-15 | 权威义务全集 | 漏AC/未知归属/缺场景/设计源换hash失败关闭 |
| CR107-REQ-06 | AC-STORY-017-16 | 继承保护 | 不写老源、重复ID/cycle/错误父类型均保留报错 |
| CR107-REQ-07 | AGENTS §8 | 隔离验证 | 临时目录与内存DB；不读取用户项目业务数据 |
| UI-SCROLL-001 | AGENTS §6.3.3 | 不适用 | 本包不新增/修改页面、控件、样式、滚动容器或UI状态；保留原UI，前端仅收到可忽略的新增数据字段 |

DB：复用原文件权威与现有 project/requirement_index，不新增表或迁移；完整源服务不写索引。无发布/回退步骤，回退仅本包局部代码，不能覆盖先前未提交修复。当前状态：方案就绪，待实现及实际验证；不记录 AC 通过。

## 6. 实际实施记录

2026-11-27：已实现完整源/hash/完整性、安全读取、结构化场景/状态校验及权威Feature义务编译；函数从 `projects` 导出，其他Feature接线另验。隔离service harness 8/8通过，完整crate测试受并发实施的其他模块编译错误阻塞，未取得集成通过。结果见 [REPORT-CR107-FEAT003](../Test/REPORT-CR107-FEAT003-全源场景与状态验证.md)。本次没有UI、DB迁移或真实模型操作；Story状态保持本增量开发/验证中，不以独立服务测试替代整体AC验收。

## 7. 场景验证事实保护修复（2026-11-27，先于本次编码）

独立审查定位 BUG-CR107-REQ-01：AI 正文编辑虽不能改业务状态，却可在结构化场景中自填 `passed` 和任意 `evidenceRefs`。本次唯一执行身份 `auditfix_feat003 + FEAT-003`，沿用同一编码授权，修复范围仅 `requirement_semantics.rs` 及本 Feature 证据/契约。

选定方案：AI 新建的每个场景只能 `not-run` 且证据数组为空；既有场景的验证状态与证据数组不可由 AI 新增、替换或清空。已有 `passed/failed/blocked` 或证据引用的场景是历史验证事实，其完整结构和关联 AC 定义不能由内容写工具改写/删除/改编号，以免把旧结果附到新的行为或标准。没有验证事实的场景可调整需求和计划验证方法，也可移除；一旦需要更新已有结果，须走可信评审路径，不增设 AI 结果签署工具。旧正文或场景无效时拒绝该次 AI 编辑，不能通过删块清除验证记录。

验证使用真实语义模块，覆盖自签四种状态/虚构证据、已验证场景删除/改编号/结果降级/证据替换、保留验证事实的正文编辑、未执行场景正常调整及 AC 换义负向回归。没有界面或数据库变化，UI-SCROLL-001 不适用；整库结果仍由主协调统一验证。

## 8. 验收标准解析防漏修复（2026-11-27）

复审 FIND-SRC-01 对应 [AC-STORY-017-15](../Plan/Story/STORY-017-需求实体手动维护与提交调整.md)：仓库使用 `**AC-STORY-022-CR068-01**（J10）：…`，现有解析不认编号紧接括号的写法，其他有场景的冒号标准仍能编进清单，可能漏掉正式义务。执行包 `finish_feat003_ac_parser + FEAT-003` 依据 §5 的持久工作包继续既有 CR-107 授权；只修改 `requirement_semantics.rs`、`requirement_sources.rs`，同步本方案和验证报告。

同一个解析口径识别带全角／半角括号注记的前置 AC 编号，保留编号、原行和原文；原有冒号、空白、表格及粗体前缀保持兼容。对符合定义位置却遇到无法解释的编号边界，保留行号诊断，经完整源 `issues` 使目标特性义务清单不可就绪，不把它猜成某条有效义务。跳过 Markdown 代码围栏和行内代码引用；不转写任何旧 Story，也不把列示多条已有标准的引用表格当作独立定义。验证以隔离 Story 混写括号与冒号，依次覆盖漏项阻断、补齐后可就绪和未知格式阻断；保留已验证场景及其 AC 的编辑防护回归。没有界面、滚动容器或数据库变化，UI-SCROLL-001 不适用。

完整源清单的结构化哈希版本从 1 升至 2，旧清单和依赖它的权威义务哈希须重新编译；单份源文档 hash 仍只反映原件字节。实际隔离结果见 [验证报告](../Test/REPORT-CR107-FEAT003-全源场景与状态验证.md#find-src-01验收标准解析防漏修复)，整库和实际执行链由主协调集成验证。

## 9. 场景权威依赖声明（2026-11-27，先于本次编码）

执行身份 `/root/cr107_feat003_dependencies + FEAT-003`，持久工作包 `CR107-FEAT003-scenario-dependencies-work-package.md`，沿用本方案 CR-107 授权与 STORY-017 AC-13／15。源文件白名单为 `requirement_semantics.rs` 及其私有测试，并复用本方案既有白名单在 `projects.rs` 的导出列表增加一项 `ScenarioArtifactDependency`，供 FEAT-019 使用已确认的类型；该行不涉及项目行为。现有 `requirement_sources.rs` 不必改写编译行为：它已经将解析后的场景返回于 `stories[].scenarios`，并把场景 JSON 纳入义务及 Feature 清单 hash。无 DB、lib、UI、运行配置或其他 Feature 修改。

版本 1 场景对象新增可选 `artifactDependencies: [{ predecessorStoryId, artifactKey, expectedRevision? }]`，Rust 字段 `RequirementScenario.artifact_dependencies` 为默认空的向量。单项类型为 `ScenarioArtifactDependency`，拒绝未知字段。字段只能放在现行场景数组的每个对象里；不接收新的包装对象／版本或从自然语言猜依赖。没有字段或显式 `[]` 的有效场景以同样的空数组序列化；`null`、错误类型和损坏场景均报错，不能当空声明。

- `predecessorStoryId` 是 `STORY-` 加至少三位十进制数字，编号不能全零；不允许空白、路径、符号、当前 Story 自依赖（同数字加零别名也拒绝）。格式约束只说明稳定编号写法，不推断前置是否实际存在。
- `artifactKey` 是 1～128 字节的稳定 ASCII 逻辑名称，写法为 `[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*`。不许路径分隔符、盘符、空白、前后／连续分隔符、`..`、Unicode 或大小写替代；不做自动 trim／小写转换。它不是文件路径，不能由名称相似映射到产物。
- 同场景不得重复声明同一 `predecessorStoryId + artifactKey`，即使 `expectedRevision` 不同也拒绝。同一 Story 不同场景的相同依赖保留各自声明，由 FEAT-019 归并并核对图；不同场景冲突、前置缺失、跨 Feature／批次和循环须由宿主完整图明确阻断。
- `expectedRevision` 上一小包在尚无逻辑修订格式时暂以 `SCENARIO_DEPENDENCY_REVISION_UNRESOLVED` 阻断；该规则已由第10节替代。仍禁止用文件 hash、删除字段或静默降级替代逻辑修订核验。

以下 JSON 是契约例子，非当前 STORY-017 的已确认可执行场景／验证事实：

```json
{
  "id": "SC-STORY-017-01",
  "artifactDependencies": [
    {"predecessorStoryId": "STORY-016", "artifactKey": "project.design-index"}
  ]
}
```

其余版本 1 必填场景字段照原规范提供；缺字段不构成完整场景。解析器仍只从唯一 `requirement-scenarios` 块建立声明，编译器按场景原文／JSON 冻结。默认空数组新增到旧场景序列化后，旧场景义务及 Feature 清单 hash 会改变，必须重新编译，不能继续使用旧检查点。原件 hash 未改的文档仍保持其原件字节 hash；不批量改写用户 Story。

验证计划：旧场景缺字段的兼容空集合、有效多键与原文往返、危险／路径键、非法编号／修订、重复与自依赖、错误版本／类型、场景只读输出及换源 hash；已验证场景依赖不可由 AI 换义，未验证场景可在现有授权内细化且不能自签结果。使用真实模块和临时根／内存 DB，跑 FEAT-003 定向测试与 `cargo +1.95 check --all-targets`。UI-SCROLL-001 不适用（没有界面或滚动区域变化）。结果和停止写入指纹记本包交接，不以本包解析通过替代 FEAT-019／020 的派发和生产消费验收。

实际结果（历史基线；修订标识现行规则见第10节）：正式 crate 的场景语义定向 **12 通过、0 失败**（其中4项本次新测试），完整需求源既有定向 **6 通过、0 失败**。新测试覆盖缺字段和同源空数组、普通正文／示例不推导、有效多键、类型往返、无权威修订明确阻断、危险键／编号／重复／自依赖、未知版本、历史验证事实保护，以及权威 Feature 清单的依赖原文／JSON／itemHash／换源 hash。直接运行测试 EXE 首次在装载时返回既有 `0xc0000139`，只对临时副本嵌入仓库已有 Common Controls v6 清单后执行，不改生产配置、工具链或断言。`cargo +1.95 test --lib --no-run --offline` 编译通过，`rustfmt +1.95 --check`（本次语义源）与限定文件 `git diff --check` 通过；`cargo +1.95 check --all-targets --offline` exit 0，保留既有警告。无实际 CLI／模型／前置产物消费或用户验收，本包不提升历史 Story／Feature 的总体完成状态。

## 10. 场景权威产物输出声明（2026-11-27，编码前冻结）

执行身份：`/root/cr107_feat003_dependencies + FEAT-003`；沿用 CR-107 正式开发授权与 STORY-017 AC-13／15，执行包 `CR107-FEAT003-artifact-outputs-work-package.md`。仅修改需求场景语义及其私有测试、必要类型导出和本 Story／方案。复用原件、场景义务及 Feature 清单，无 DB、UI、运行配置或其他 Feature 修改；UI-SCROLL-001 不适用。

版本 1 的场景对象可选 `artifactOutputs: [{ artifactKey, relativeUri, allowEmpty? }]`。缺字段和 `[]` 都明确为空；`allowEmpty` 缺省 `false`，只接受布尔值；`null`、未知字段、无效结构拒绝。逻辑键沿用第9节。路径是工作树根内普通文件的精确 `/` 相对路径（最长4096字节），不允许绝对路径、空段、`.`、`..`、反斜杠、冒号、控制字符、Windows 设备名、尾随点／空格或宿主 `.nestcraft-evidence` 目录。语义服务只校验声明；链接、文件存在及长度由交付服务复检。同 Story 跨场景键唯一，路径按 Windows 大小写不敏感语义唯一；不同 Story 可以复用键和路径，宿主按生产 Story 绑定。

```json
{"artifactOutputs":[{"artifactKey":"report.final","relativeUri":"deliverables/report.md"}]}
```

普通正文及普通代码围栏不定义输出。有效声明随场景序列化进入原件／义务／清单，旧义务和检查点重新编译。已验证场景的输出不能由 AI 改写、删除或挪用旧结果；未执行场景可声明计划输出，不允许自签证据或通过状态。FEAT-019 负责完整依赖图和消费门禁，FEAT-020 负责实际产物、可信修订与证据。跨 Feature 契约已确定逻辑修订标识采用 `sha256:<64位小写十六进制>`；格式合法的 `expectedRevision` 自本节起保留并编译为声明，缺省应省略字段，显式 `null` 拒绝，替代第9节的临时阻断。需求源未确认修订存在、文件匹配或已消费，执行侧不能将声明当证据。

验证以真实模块和隔离原件测试空声明、多个输出、非法路径、键及跨场景路径去重、跨 Story 复用、布尔默认值、未知字段、原件及各层 hash、AI 保护和修订格式。明确不以源编译或定向测试代替跨任务实际消费验收。

实际结果：正式 Rust crate 用独立临时测试程序副本嵌入既有 Common Controls v6 清单，场景语义 **15/15**、完整需求源 **6/6**，0失败。`cargo +1.95 test --lib --no-run --offline` 和 `cargo +1.95 check --all-targets --offline` 通过，保留仓库既有编译警告。未验证真实跨任务消费和用户验收；本次需求源输出声明不代表工作树文件或交付修订已验证。

## 11. 正式crate与业务工具集成证据映射（2026-11-28）

本节同步集成已执行事实，不改需求、源码、历史验收或需求原件。后台全库v8实际915项：904通过、0失败、11忽略、451.15秒、exit0；113份Rust源测试前/后/本轮独审逐SHA一致。完整日志 `docs/tmp/CR107-final-v8-backend-full.log`，结果 `CR107-final-v8-backend-result.json`，原测试EXE SHA `47D5A07FC45E6358B594952566485462C3E3304D57D930C4FE1233D35573C7AF`。11忽略不计通过。

| Story017本次AC | 正式crate实际测试及集成路径 | 结论边界 |
|---|---|---|
| 11／12 | `projects::sources::full_sources_keep_missing_metadata_and_checked_reads_fail_on_change_or_escape`、`knowledge_independent_requirement_manifest_keeps_unindexed_sources`、`ai_tools::cr107_requirement_tool_reads_the_exact_listed_plan_source_version`；v10 READ02 27请求/26断言、semantic旧hash读取拒绝 | 不再只有独立harness；返回原件与可信项目/权限核验已接正式handler。旧候选不能代签新候选，需要最终正式MCP复验 |
| 13／14 | `projects::semantics::scenarios_require_story_local_ids_known_ac_design_and_evidence`、AI自签/清历史/输出换义保护系列、`ai_tools::cr107_requirement_write_rejects_untrusted_status_and_scenario_evidence_before_write`；v10 stdio真实新建层级、更新场景、伪造passed/evidence拒绝 | 证明本地正式工具与规则，不证明真实模型理解质量或原始业务意图 |
| 15 | 完整源authority manifest防漏/括号AC/未知边界，`execution::authority`三项及dispatch缺场景/换源/跳过源/独立分母/输出依赖系列；v10 stdio缺AGENTS阻断、补规则后ready及宿主真实派发 | 场景义务不是由模型自报缩分母；D1最后同条件原生与新候选仍待汇总 |
| 16 | `knowledge_independent_requirement_manifest_reports_duplicate_and_cycle`、`unreadable_or_unknown_ownership_never_becomes_a_complete_ready_manifest`、`chat::execution_feature_rejects_non_feature_missing_project_and_broken_parent`及dispatch图校验 | 没有按猜测给存量文档补父项或升级状态，当前仓库所有历史需求不因此验收 |

v10是14:46的历史候选，因后续UI补修撤销最终地位；以上接口证据仅在对应Rust逐SHA未变的范围内继承。最终新候选、真实MCP、worker/原生各责任包和独立审查齐备后再结算技术交付；用户尚未验收。无UI/数据结构变化，本次文档同步不产生新UI-SCROLL-001场景。

## 12. v14现行后台复验结论（2026-11-29）

更新§11当时“最终正式MCP／D1仍待”的现行状态，保留其历史原文。v14在342份源／12份构建输入及双bin冻结下实际完成完整桌面smoke、五组正式MCP及生产验证器8组。需求READ02 27请求／26断言、文件边界22请求／4组、语义业务35请求均exit0，需求全源、受检原件、换源拒绝、场景写前防自签与缺规则阻断／补齐ready已接正式handler。完整smoke中管理5／阶段7／逆向宿主6项非skipped，派发PID31860→19896、阶段19896→24424。

[集成原件](../tmp/CR107-final-v14-integration-result.json)与[精确继承](../tmp/CR107-v14-evidence-inheritance-result.json)记录实际候选；[D1规定原生报告](../Test/REPORT-CR107-FEAT019-D1最终原生验证-v5.md)已闭合四配置选区差异，保其v13真实候选身份。v14相对v13仅工具显示名／目录三处局部修复，113份Rust源未变，904通过／0失败／11忽略按原源继承，不能写成新一轮Rust重跑。Story017本批后台AC技术验证通过、待用户验收，不提升历史CR032／CR009或全仓需求质量，跨批／跨Feature及外部真实服务保持未验证。UI与DB未变，无新增滚动区域。
