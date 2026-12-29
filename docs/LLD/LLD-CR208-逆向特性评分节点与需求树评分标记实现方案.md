# LLD-CR208：逆向特性评分节点与需求树评分标记实现方案

- 关联：[CR-208](../PRD/CR-208-逆向特性评分节点与需求树评分标记.md)；[STORY-142 CR-208](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr208)、[STORY-170 CR-208](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr208)、[STORY-010 CR-208](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr208)。
- 状态：**已授权编码并实现（2026-12-28）· 隔离验证通过 · 待验收**；真实运行/桌面/DB 未验证，Rust 定向单测因本机 `0xC0000139` 未运行。实现与验证记录见[REPORT-CR208-软件实现验证](../Test/REPORT-CR208-软件实现验证.md)；本文保留为设计依据，实际落盘位置见该报告 §1。
- 责任边界（编码时按 §7.2.1 分执行会话）：评分语义、台账写入与来源记录 → FEAT-005；评分节点与 reverse@7 模板 → FEAT-031；需求树标记展示 → FEAT-003。共享 DB 迁移在 FEAT-005 会话内完成，其他会话只读复用。

## 1. 当前实现与受影响模块

- 逆向默认模板 `reverse@6`：`src/modules/orchestration/templates.ts`（start → scan → 三域取证 → extract 自动对账写入 → prd/lld/db/ui 并行 → 汇聚 → end，13 节点）；运行器与登记回执在 `src-tauri/src/commands/orchestration/`。
- 需求树/导图展示：`requirementMindmap.ts`、`RequirementMindmapPane.tsx`（FEAT-003）；需求实体以 `docs/Plan/*.md` front matter 为源，`requirement_index` 为派生投影。
- 持久化：SQLite，表结构由 `src-tauri/src/db.rs` 迁移管理；`requirement_index` 可重建。

## 2. 选定方案

### 2.1 流程节点（FEAT-031）

- 模板版本化新增 `reverse@7`：完整复制 `reverse@6` 的节点、契约与自动对账行为，在 `join`（设计资料汇聚）之后、`end` 之前插入评分节点 `score`。`flowTemplate` 的默认版本从 6 升为 7；已保存的 reverse@6 及更早流程按其保存版本运行，不迁移。
- 节点类型沿用 `exec`，新增非阻断配置 `required: false`（或等效 `nonBlocking: true`）：运行器对该节点失败／超时／输出无效的处理从「运行失败」改为「记录评分未完成并继续」，不进入需求评审轮次语义，不占用修正额度，不重置预算；运行终态仍由原有规则判定。
- 评分节点提示词契约（新版本化）：输入为宿主封存的受管只读材料；输出仅 JSON：`{"scores":[{"featureId":"FEAT-…","semantics":0-100,"summary":"≤200字"}]}`，`featureId` 必须逐字引用登记回执中的 Feature ID；非法输出整批拒绝，不入台账。

### 2.2 评分语义与台账（FEAT-005）

- 宿主在评分节点输出校验后，为每个 Feature 计算三项分项并合成总分：
  - 可证性（确定性）：该 Feature 关联能力／AC 的 `evidenceRefs` 可解析且 `path` 属于本次冻结快照清单的比例，百分制。
  - 覆盖（确定性）：该 Feature 关联 surface 中覆盖账本 `covered` 的比例，百分制。
  - 语义（模型参考）：评分节点输出的 `semantics`，clamp 到 0–100。
  - 总分 `round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)`，四舍五入整数；权重常量集中定义，不散落。
- 写入评分台账（[DB-CR208](../DB/DB-CR208-逆向特性评分台账数据设计.md)）：每 Feature 每次有效评分一行，含分项来源、模型、提示词版本、runId、时间、文档哈希；同一 run 重试以 `(runId, featureId)` 幂等去重，历史行保留。
- 来源台账：自动登记写入路径（现有 `register-requirements` / 对账落盘）在 create 或成功 update 后追加/更新来源行 `origin=ai-reverse`、写入 run、时间、写入时文档哈希；人工编辑路径不触碰该表。
- 评分与来源写入均不修改需求 Markdown、front matter、`requirement_index` 及任何需求状态；写失败只影响评分可用性，不影响登记回执。

### 2.3 需求树展示（FEAT-003）

- 新增只读查询（建议 `reverse_requirement_scores_list(projectId)`）：一次返回 `{entityId, origin, latest:{score,band,evidenceScore,coverageScore,semanticsScore,current:boolean,docHash,scoredAt,runId,scorerModel,provider,promptVersion}, history:[…]}`；`current` 由「最近一条 scored 且 documentHash 与当前 Feature 文档哈希一致」判定，当前哈希由现有需求源扫描的文档哈希提供。
- 前端在 Feature 节点行尾渲染标记（复用现有节点渲染管线，不新增层级）：`AI逆向 · 86`（分档色）、`AI逆向 · 未评分`、`AI逆向 · 评分已过期`、`已确认` 附加标。标记为按钮，点击／聚焦在右侧详情区（导图详情面板复用）展示分项、模型、时间、run、文档版本与历史评分列表；无任何写操作入口。
- 台账查询失败或为空时标记降级（未评分／不显示），不阻塞树加载；数据为合成夹具设计（[UI-CR208-v1](../UI/文档/UI-CR208-需求树逆向特性评分标记设计.md)）。

## 3. 复用机制与取舍

- 复用：冻结快照与覆盖账本（评分分项的确定性来源）、登记回执（Feature ID 与文档哈希）、requirement_index 文档哈希（current 判定）、导图详情面板与滚动机制（展示）、运行器节点执行与重试分类（非阻断语义）。
- 取舍：总分由宿主合成而非模型直出，保证公式可复现、分项可解释；语义分仅为参考项。评分不入需求文档，避免机器元数据污染人工正文，代价是台账与文档哈希需要联查判定过期。
- 不采用：「低于阈值自动覆盖」——与现行「不按模型置信度胜出」冲突；评分失败回填估算分——失败即未评分，不伪造。

## 4. 兼容性与安全

- reverse@1～6 保存流程行为不变；`requirement_index` 与需求扫描不感知评分表。
- 台账不随索引重建清空；实体删除后来源与评分历史保留（只读审计），删除的需求不自动恢复。
- 无凭证、无私密数据；评分输入仅限本次运行封存材料。评分结果可复现性依赖冻结快照与提示词版本登记。

## 5. 实现步骤与验证计划（编码授权后）

1. FEAT-005：DB 迁移（两张新表）+ 来源台账写入 + 评分合成与幂等写入 + 单测（公式、去重、哈希过期判定、非法输出拒绝）。
2. FEAT-031：reverse@7 模板 + 评分节点非阻断执行语义 + 定向回归（节点失败不改变终态、预算不重置、旧模板回归）。
3. FEAT-003：只读查询 + 树标记与详情面板 + 软件隔离验证（按 UI-CR208-v1 场景与 UI-SCROLL-001 动态）。
4. 集成：三会话产物按 LLD 接口联调；真实模型评分质量与完整视觉另行验证，不以设计稿通过代验收。

## 6. 未决项与假设

- 权重 0.4/0.3/0.3 为默认值，正式实现前可在评审中调整一次；调整即变更记录。
- 「已确认」的人工确认入口本轮不实现（仅保留展示形态），如需交互另立需求。
- 分档阈值（80/60）与未评分/过期文案随 UI-CR208-v1 固定；软件实现须与设计稿一致。
