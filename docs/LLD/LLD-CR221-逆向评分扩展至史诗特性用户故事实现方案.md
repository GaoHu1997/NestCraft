# LLD-CR221：逆向评分扩展至史诗、特性与用户故事实现方案

- 关联：[CR-221](../PRD/CR-221-逆向评分扩展至史诗特性用户故事.md)；[STORY-142 CR-221](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr221)、[STORY-170 CR-221](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr221)、[STORY-010 CR-221](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr221)。[DB-CR221](../DB/DB-CR221-逆向评分台账多层级扩展.md)／[UI-CR221-v1](../UI/文档/UI-CR221-史诗特性用户故事全层评分设计.md)。
- 状态：**已授权编码并实现 · 隔离级验证通过 · 待验收**（2026-12-30）。已按 FEAT-005／FEAT-031／FEAT-003 三个归属落地并在同一 CR-221 授权范围集成验证（[WP-CR221](WP-CR221-全层评分执行工作包.md)）；模板 `reverse@8` 默认、运行时 v2、台账三前缀、需求树＋导图三层标记与 UI-CR218 尺寸均已完成。隔离验证：软件 67/67、模板 8/8、v7 7/7、执行器 9/9、CR-189 36/36、tsc/build exit 0；Rust 单测实跑、真实桌面/模型/台账未验证（[REPORT-CR221-软件实现验证](../Test/REPORT-CR221-软件实现验证.md)）。
- 依据与口径：用户「调整一下模板，史诗/特性/用户故事都要评分」；确认覆盖所有 AI 逆向 Epic/Feature/Story、历史不回溯（「历史的不管」）、同公式且 Epic 聚合子级/Feature 沿用现规则/Story 取自身 AC/证据/surface、语义分模型按各层材料评分、新增 reverse@8 默认并保留 reverse@7、需求树＋导图均显示、UI-CR218 胶囊缩小一起实现。

## 1. 当前实现与受影响模块

| 模块 | 当前实现（只读核查） | 需改动 |
| --- | --- | --- |
| `src-tauri/src/commands/orchestration/reverse_score.rs` | `valid_feature_id` 仅接受 `FEAT-…`；`upsert_score`、`record_reverse_origin` 使用该校验；`origin_records_from_receipt` 只取 `kind="feature"`；`list_for_project` 仅扫描 `node.kind=="feature"` 文档哈希；`list_scores_with_hashes` 只纳入 `entityId.starts_with("FEAT-")`，并在 origins/score 两个查询后用前缀过滤 | 支持 `EPIC-…\|FEAT-…\|STORY-…`；所有来源/评分/哈希/列表改为 E/F/S；保留内部校验（长度 ≤120、ASCII 字母数字与 `-`/`_`）；DDL 不变、无 `SCHEMA_VERSION` 升级 |
| `src-tauri/src/commands/orchestration/reverse_reconcile_store.rs` | `automatic_reconcile` 仅在 `target["kind"]=="feature"` 且 applied create/update 时写来源台账 | 扩展为 `kind in (epic, feature, story)` 且 applied create/update 时写来源台账；其它动作/类型不触碰 |
| `src-tauri/src/commands/orchestration/reverse_template.rs` | `record_reverse_origins_from_receipts` 由回执解析（当前内部过滤 feature）；登记回执 `kind` 已包含 epic/feature/story | 回执提取接受 E/F/S 的 created/reconciled/updated；其余不变 |
| `src/modules/orchestration/templates.ts` | 模板版本 `5\|6\|7`、默认 7；reverse@7 评分节点 `scoreContract: reverse-feature-score-v1`／`promptVersion: reverse-score-v1`；提示词仅 Feature、输出 `featureId` | 版本类型扩为 `5\|6\|7\|8`，默认 8；新增 reverse@8（继承 reverse@7 14 节点/非阻断评分节点）并将评分节点升级为 `reverse-requirement-score-v2`／`reverse-score-v2` 与全层提示词；reverse@7 及更早契约完全保留 |
| `src-tauri/src/commands/orchestration/runtime.rs` | 评分合同常量 v1；`reverse_score_target_briefs` 仅收 feature 回执/来源；`build_reverse_score_plan` 仅 Feature 目标（自身+子 Story 证据/AC/覆盖）；解析 `featureId`；成功/失败记录 `featureId`，观察 `features` | 识别 v1/v2 评分节点；v2 目标/材料/解析/记录支持 Epic/Feature/Story；v1 行为与输出结构不变；非阻断语义不变 |
| `src/modules/projects/{RequirementsReading.tsx,RequirementMindmapPane.tsx,ReverseScoreView.tsx,projects.css}` | 需求树/导图仅 `feature` 渲染评分标记；胶囊树 22px/12px、导图 18px/9.5px；详情文案写「该特性/Feature」 | 树与导图的 Epic/Feature/Story 均渲染；应用 UI-CR218 尺寸（树 18px/10px、导图 16px/9px）；详情文案泛化；其余 CR-217 行为保持 |

不改：`db.rs` schema/迁移版本、API 命令签名与前端只读封装 `reverseRequirementScoresList`（返回项形状不变，仅 entityId 扩展到三前缀）、Rust 命令注册（仍为 upsert/list，前端无写入口）、评分权重/分档、需求 Markdown、导图布局/灯笼/节点几何、其它 Feature 文件。

## 2. 选定方案

### 2.1 FEAT-005：多层级评分与来源台账（`reverse_score.rs` 等）

- 将 `valid_feature_id` 泛化为 `valid_requirement_id`：前缀为 `EPIC-`／`FEAT-`／`STORY-` 之一，长度 ≤120，字节仅允许 ASCII 字母数字、`-`、`_`。`upsert_score`、`record_reverse_origin` 使用新校验；错误文案改为「仅史诗／特性／用户故事（EPIC-/FEAT-/STORY-）可写入评分/来源台账」。
- `origin_records_from_receipt`：取消 `kind=="feature"` 限制，接受 `kind in ("epic","feature","story")`，仅 `mode in ("created","reconciled","updated")` 且 entityId/documentHash 非空；映射 action 保持 created/reconciled→create、updated→update；返回 entityId/action/hash。
- `automatic_reconcile`：来源写入条件 `target["kind"] in epic/feature/story && state=="applied" && action in create/update`；其它不变。
- `list_for_project`：扫描 `collect_requirement_sources` 中 `node.kind in ("epic","feature","story")` 的 `document_hash` 写入 `current_hashes`；`source_missing`/`project_unavailable`/`scan_failed` 降级沿用。
- `list_scores_with_hashes`：origins 查询后保留 `entityId` 前缀为 EPIC-/FEAT-/STORY-；scores 查询结果同样纳入三前缀；items 按 entityId 升序输出形状不变（`entityId/origin/latest/latestFailed/history`）。历史不存在的新类型条目不会出现；不新增/不修改旧记录。**历史不回溯**：不扫描旧 marker 写 origin、不补历史行、不清理旧数据。
- 单测更新/新增（编码后）：`valid_requirement_id` 三前缀正例与非法/错误前缀负例；`upsert_score`/`record_reverse_origin` 接受 EPIC/STORY；回执提取含 E/F/S 且忽略 reused/needs_review；`list_for_project` 三类哈希与过期判定；原仅 Feature 断言更新为新范围。⚠️ 现有 `cr208_*` 单测中「仅 Feature 可写」「仅 Feature 来源」断言需按新需求更新，保留历史记录并在报告中说明。

### 2.2 FEAT-031：reverse@8 模板与评分节点合同 v2

- 模板版本：`templates.ts` 版本类型 `5|6|7|8`、默认 `8`；`reverse@8` 继承 `reverse@7`（14 节点，`join → score → end`，score `required:false`/`nonBlocking:true`/`retries:0`），节点 id 继续使用 `score`，标题沿用「⑦ 评分并写入台账」。节点配置改为 `scoreContract: "reverse-requirement-score-v2"`、`promptVersion: "reverse-score-v2"`；输入/输出说明更新为史诗/特性/用户故事。`reverse@7` 及更早版本的节点、提示词、合同与默认 Feature-only 行为不改；已保存流程不自动迁移。模板识别/版本判断（含六步识别与编辑器）同步允许 8。
- 提示词 v2：
  - 输入说明：宿主封存的只读材料包含本次逆向自动登记的 Epic／Feature／Story 目标清单（`kind`、`entityId`、标题、父链、业务正文/能力/价值行为与 AC 摘要、子级摘要、证据引用及冻结状态、覆盖 surface 及状态）；不得读取其它文件/联网/调用工具。
  - 语义评分标准按层级：Epic 看业务目标、成果范围、子级能力/故事覆盖与边界；Feature 看能力完整性、规则/边界；Story 看用户价值、行为完整性、AC 与逻辑设计/精度边界/异常分支清晰度；空泛/缺少可验证信息扣分。
  - 输出纯 JSON：`{"scores":[{"entityId":"EPIC-…|FEAT-…|STORY-…","kind":"epic|feature|story","semantics":0-100,"summary":"≤200字"}]}`；`entityId`/`kind` 必须匹配材料目标清单且不得重复；不输出总分/分项；非法 JSON/未知字段/清单外或重复目标整批拒绝、不入台账。缺失某目标由宿主记未评分（`model_omitted`）。
- 运行时（`runtime.rs`）：
  - 常量补充 v2：`REVERSE_REQUIREMENT_SCORE_CONTRACT="reverse-requirement-score-v2"`、`REVERSE_REQUIREMENT_SCORE_PROMPT_VERSION="reverse-score-v2"`；`is_reverse_score_node` 识别 v1 或 v2；按节点 `scoreContract/promptVersion` 选择 v1 既有路径或 v2 新路径（可共享函数但输出形状分别保持/定义）。
  - 目标集合（v2）：沿用 `reverse_score_target_briefs` 数据来源——本次运行 `automaticReconcile.targets` 中 `kind in epic/feature/story`、`state=="applied"`、`action in create/update/reconciled`，回退到 extract output `requirements` 中同条件行，再合并来源台账本次 run 的 create/update 行（`list_origins_for_run` 已返回 entityId+hash，按前缀识 kind）。按 entityId 去重；`reused/confirm/needs_review`、历史/D 非本次登记条目不进入目标。
  - 材料组装（v2）：在现有 candidate 索引（epics/features/stories/acceptanceCriteria/coverage/evidenceRefs）上按 kind 匹配目标：
    - Epic：按标题规范化匹配候选 Epic（必要时用父链为空/标题唯一）；材料含 `actor/outcome/scope`、子级 Feature/Story 摘要、自身+全部后代 Features/Stories/AC 的 evidenceRefs、全部后代 Stories 的 surfaceIds 及 coverage 状态。
    - Feature：按标题+父 Epic 标题（现有匹配逻辑）；材料含 `value`/规则、子 Story 摘要；证据=自身+子 Story+AC evidenceRefs；surface=子 Story surfaceIds。
    - Story：按标题+父 Feature 标题（若有重复再用祖父 Epic）；材料含 actor/goal/value/behavior/rules/AC 文本/证据；证据=自身+所属 AC evidenceRefs；surface=自身 surfaceIds。
    - 证据解析仍要求 `evidence_table[id].path` 属于 `reverse_frozen_paths(snapshots)`；`reverse_score_ratio(resolved,total)` 现有四舍五入；空集合记 0。Epic/Feature 的后代集合去重后计算；Story 仅自身与 AC。材料 JSON 用 `kind:"reverse_score_material"`, `schemaVersion:2`, `promptVersion:"reverse-score-v2"`, `targets:[{kind,entityId,title,body,stories,children,acceptanceCriteria,evidenceRefs,coverage}]`（实际实现为扁平目标对象，`body` 按层组装，`stories/children` 为摘要数组，`evidenceRefs/coverage` 含冻结判定/状态；v1 material 不改）。
  - 解析 v2：`scores` 仅允许 `entityId/kind/semantics/summary`；`(entityId,kind)` 必须匹配 v2 目标集合且不重复；semantics 数值有限四舍五入 clamp 0–100；summary ≤200 字；缺失目标允许（宿主记 `unscored/model_omitted`）；结构非法整批拒绝。v1 解析保持 `featureId` 逻辑不变。
  - 写入/观察 v2：成功时为每个目标写 `ScoreInput`（entity_id 任意三前缀、document_hash、evidence/coverage 宿主计算、semantics/summary 模型输出、scorer provider/model、prompt_version `reverse-score-v2`）；失败/超时/无效输出/预算耗尽时按 v2 目标写 failed 行；`reverse_score_observation` v2 输出 `targets`（含 `entityId/kind/status/score/band/...`）及 `targetCount/scoredCount/unscoredCount`；v1 的 `features`/`featureId` 形状不改。所有写入仍 best-effort，不改变运行终态、不阻断对账/评审/预算。
- 实际受影响代码：`templates.ts`（新增 `scorePromptV2`、默认 8、`version >= 8` 分支）、`types.ts`（六步识别含 8）、`runtime.rs`（v2 目标/材料/解析/记录/观察）；`reverse_template.rs` 无需修改（既有 `record_reverse_origins_from_receipts` 委托已支持三类回执）。测试新增 `scripts/verify-cr221-template.mjs` 8/8、保留并更新 `verify-cr208-template.mjs`（改为显式 v7）7/7、`verify-cr155-executors.mjs` 9/9；`runtime.rs` 新增 5 项 v2 解析/类型助手单测（cfg(test)），未实际运行；`cargo check --lib` 初测通过，`cargo check --lib --tests` 被并行 `cr202_continue`/`cr206_timeout_window` 编译错误阻断；`verify-cr143-flow-edit.mjs` 因并行 CR-222 移除 `timeoutSec` 的旧断言失败，均未改动他人代码。旧 reverse@7 流程合同与脚本回归保持。

### 2.3 FEAT-003：需求树＋导图全层标记与 UI-CR218 尺寸（前端）

- 共享评分投影 `reverseScore.ts`：`deriveFeatureScoreView`/`indexReverseScores` 数据形状不变（entityId 键，可用于 E/F/S）；更新注释/命名说明为通用需求评分（可保留导出名兼容）；`ScoreMark` 状态/分档/文案不变。
- `ReverseScoreView.tsx`：`ReverseScoreDetail` 文案泛化——`该特性文档`→`该条目文档`，源文档缺失/`currentReasonLabel` 中 `Feature`→`需求条目`；语义质量来源说明改为「业务目标、内容完整性、边界清晰度」（或按 kind 显示，UI 统一即可）；固定声明/无写操作/数字 32px 不变。`ReverseScorePopover`/`ReverseScoreMark` 无需结构性改动。
- `RequirementsReading.tsx`：树行渲染评分标记条件由 `kind==="feature"` 扩展为 `kind in ("epic","feature","story")`（且 entityId 存在、`deriveFeatureScoreView` 返回非空）；其余两行结构/位置/`toggleScorePopover`/浮层单例/Esc 回焦/文档打开不变。Epic/Story 行同样 `.req-tree-sub` 显示标记；Vision 无。
- `RequirementMindmapPane.tsx`：节点评分标记条件由 `node.kind==="feature"` 扩展为 `node.kind in ("epic","feature","story")`；点击标记仍只切换浮层不调用 `onSelect`；`repositionKey={zoom}` 保持；导图布局/灯笼不変。需核对 Epic/Story 节点宽度/工具按钮与新增 16px 胶囊不溢出、不重叠（编码后隔离/回归验证）。
- `projects.css`：应用 UI-CR218-v1 尺寸（若此前尚未落地，本次一起改）：
  - `.req-tree-sub { min-height: 18px; }`；`.req-score-mark { height:18px; padding:0 6px; gap:3px; font-size:10px; }`；`.req-score-mark .req-score-dot { width:5px; height:5px; }`；圆角 999px 保持。
  - `.req-map-node > .req-score-mark { height:16px; padding:0 5px; gap:2px; font-size:9px; margin-right:2px; }`；其 `.req-score-dot { width:4px; height:4px; }`。
  - 不改 `req-score-popover*` 尺寸/总分 32px/滚动条规则/树行两行结构与位置间距。
- 兼容旧历史：评分台账仅返回已有记录；未评分/无来源条目不显示标记（本地人工、历史未回溯均无标记）；已有 Feature 评分记录继续展示；不写需求 Markdown。
- 编码后验证：新增/更新隔离软件脚本覆盖——需求树 Epic/Feature/Story 标记存在且位于第二行编码右侧、Vision/本地人工无标记、尺寸 18/10 与 5px 圆点；导图 Epic/Feature/Story 紧凑标记 16/9/4px 且无节点重叠；Epic/Story 标记点击悬浮详情 81/88 等且不切换文档；文档/导图右栏无评分；三层/本地/空台账/失败/scan_failed 降级；UI-SCROLL-001 700ms；1440/1100/390 与浅深主题无溢出；CR-189 回归；同条件视觉对照（UI-CR221-v1 + UI-CR218-v1）。

## 3. 实施顺序、并行边界与验证

1. **FEAT-005（台账）**：`reverse_score.rs` + `reverse_reconcile_store.rs` + `reverse_template.rs` 来源回执接入；Rust 定向单测（若环境可运行）+ `cargo check --offline --lib --tests`。DB 无迁移。
2. **FEAT-031（模板/运行时）**：`templates.ts` 新增 reverse@8（保留 7）；`runtime.rs` v2 合同；模板结构脚本与运行时单测；与 FEAT-005 的 `ScoreInput`/`upsert_score` 接口联调。可与 FEAT-005 并行于独立上下文，但真实台账联调在两者之后。
3. **FEAT-003（UI）**：`reverseScore.ts`/`ReverseScoreView.tsx`/`RequirementsReading.tsx`/`RequirementMindmapPane.tsx`/`projects.css`；含 UI-CR218 尺寸；隔离组件验证 + 设计对照。
4. 集成：主代理审查跨 Feature 组合（模板 v8 → 运行时 v2 → 台账三前缀 → 前端三层标记）；回归模板旧版本、CR-189 导图、CR-217/218 UI 行为；真实 Tauri/WebView2、真实模型/台账与用户验收另记。

## 3.1 实现与验证结果（2026-12-30）

- 已完成：FEAT-005 台账三前缀校验/来源回执/自动对账/查询哈希扫描；FEAT-031 reverse@8 模板默认与 v1/v2 运行时分支、v2 目标材料/严格解析/成功失败观察（保持非阻断）；FEAT-003 树与导图三层标记、文案泛化、UI-CR218 尺寸。
- 实际实现差异：v2 material 目标为扁平结构 `{kind,entityId,title,body,stories,children,acceptanceCriteria,evidenceRefs,coverage}`（非嵌套 `material`）；常量名为 `REVERSE_SCORE_PROMPT_VERSION_V2`／`REVERSE_SCORE_CONTRACT_V2`；`is_reverse_score_node` 同时识别 v2 合同；`reverse_template.rs` 无需改动；验证脚本新增 `verify-cr221-software.mjs` 67/67（0 错误、27 图、对照 23/23）与 `verify-cr221-template.mjs` 8/8。
- 唯一归属执行说明：用户在 2026-12-30 对 CR-221 明确回复「授权编码」覆盖三项归属；本次在同一集成交付会话内完成并记录为明确授权例外（未虚构独立会话），集成验证覆盖三域合同接口；执行范围与证据见 [WP-CR221](WP-CR221-全层评分执行工作包.md)。
- 未验证：Rust v2/台账单测实际运行、真实 reverse@8 端到端运行（模型语义评分、Epic 聚合材料真实取数、失败/预算/超时非阻断、历史项目不回溯）、真实 Tauri/WebView2 桌面视觉与用户验收；本机 Cargo 并行锁及整合测试并行改动导致部分编译/回归未完成（详见软件报告）。

## 4. 兼容、安全与未决项

- 兼容：`reverse@7` 与更早保存流程保持原评分合同/Feature-only；`reverse@8` 为新默认；DB 表结构/索引不变，旧 Feature 台账行继续可读；无历史回填/无破坏性迁移。回退：前端仅展示条件/尺寸变化；后端按 Feature 分别回退模板/运行时/台账校验；不删除旧台账行。
- 安全：评分仍只读输入+只读写入台账；无写需求 Markdown；模型输出严格校验、失败不入账不伪造；`upsert_score` 仍为宿主/内部命令，前端无写封装/无按钮；不读取凭证/私密数据。
- 未决/假设：① 候选材料中 Epic/Story 的字段以现有 candidate（`epics/features/stories/acceptanceCriteria/coverage/evidenceRefs`）为准；若真实 candidate 缺字段，材料缺失时按空集/0 分不伪造并记录；② "历史的不管"：不回溯历史来源/评分，不改变 CR-208 之前条目无标记状态；③ 大量 E/F/S 目标的评分材料体积/模型上下文预算需在实现时按现有压缩/分页约束核对（不得丢分母或截断为完整，若超预算按现有失败/未评分登记并观察）；④ `reverse@8` 默认切换后旧新建草稿/已保存流程的版本识别与 UI 兼容需在 FEAT-031 实现测试覆盖。

<a id="bug081"></a>
## 5. BUG-081 增量：reverse@8 继承执行合同统一登记（2026-12-30，已授权修复代码，未构建）

- 来源与根因：[BUG-081](../PRD/BUG-081-reverse-8模板漏登记执行版本门控导致重跑失败.md)。`reverse@8` 的实现只升级评分合同，后端执行门控仍写死到 `reverse@7`。部署运行 `flowrun-9b3ba426251048048aa5a5f1c4e8526c` 中扫描成功但交互入口为零、仍有 918 条未决路径；下游调用前走严格分片合同报 `incomplete_facet_inventory`。同一漏登记影响扫描批次／增量、冻结取证、JSON 读视图、自动登记与自动对账，不能只改评分或放宽单个校验。
- 方案：`types.rs::FlowDefinition::reverse_template_version()` 统一解析逆向方向、`templateRef=reverse` 与显式版本；`uses_reverse_v6_contract()` 集中登记 v6 家族 `6 | 7 | 8`。`runtime.rs` 的冻结事实、扫描批次、读视图、自动登记、模型重试、自动对账与 `run.rs`／`reverse_reconcile_store.rs` 的自动对账统一调用该判定；旧 v2～v7 范围和 `reverse_coverage` 严格门禁不变。无 DB／UI 变更，无模板或历史运行迁移。
- 验证：新增 v8 继承扫描／冻结取证／宽松空 facet 的运行时单测、扩展扫描轮次 7／8 断言、新增 v8 自动对账生命周期单测；按用户「授权修复，但是不要构建」未执行编译或单测，仅静态复核与 `git diff --check`。待新构建后隔离验证及原任务「从失败节点继续」复验，不预称原运行已成功。
