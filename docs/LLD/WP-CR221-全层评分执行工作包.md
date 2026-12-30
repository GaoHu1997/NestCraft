# WP-CR221：史诗／特性／用户故事全层评分执行工作包

- 关联：[CR-221](../PRD/CR-221-逆向评分扩展至史诗特性用户故事.md)／[LLD-CR221](LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md)／[DB-CR221](../DB/DB-CR221-逆向评分台账多层级扩展.md)／[UI-CR221-v1](../UI/文档/UI-CR221-史诗特性用户故事全层评分设计.md)；Story：[STORY-142](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr221)、[STORY-170](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr221)、[STORY-010](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr221)。
- 执行边界：projectId `D:\github\AI_Delelovelop`；变更 CR-221（覆盖 FEAT-005 台账语义／FEAT-031 模板与运行时／FEAT-003 需求树与导图界面）；来源拆分按三个归属记录，实际由用户对 CR-221 的明确「授权编码」在同一集成交付会话内完成并记录为明确授权例外（未虚构三个独立执行会话；三域接口按同一合同集成验证，后续可按本工作包追溯拆分）。
- 授权依据：用户 2026-12-29／30 需求与口径确认（历史不回溯、同公式与各层取数、reverse@8 默认保 reverse@7、树＋图显示、UI-CR218 一并实现）；2026-12-30 用户回复「授权编码」。
- 允许修改文件：`src-tauri/src/commands/orchestration/{reverse_score.rs,reverse_reconcile_store.rs,runtime.rs}`、`src/modules/orchestration/{templates.ts,types.ts}`、`src/modules/projects/{RequirementsReading.tsx,RequirementMindmapPane.tsx,ReverseScoreView.tsx,reverseScore.ts,projects.css}`、`scripts/verify-cr221-{software,template}.mjs`、`scripts/verify-cr208-template.mjs`、`scripts/verify-cr155-executors.mjs`、`scripts/verify-cr143-flow-edit.mjs`（仅注释）、以及对应需求/设计/验证文档。共享文件中的并行 CR-222/CR-219 等改动未回退。
- 源版本：设计 `docs/UI/requirement-score-cr221/index.html` SHA-256 `DC9027A49DACF0AFDA4E58FED8B23F5DAAAA685792C61450B36797A7266AE5BF`（UI-CR221-v1，含 UI-CR218-v1 尺寸）；入口 `docs/UI/仿真原型UI.html` SHA-256 `D98D930C79666FCBD17B143B06E2EDA296A5E2CFB5659D1C872A94B5E3052991`；设计验证脚本 `verify-cr221-design.mjs` SHA-256 `69904DB47169FFA6182BE42517721AFCF5099582EF6E0D801ED0E0616D6C8F1D`；滚动条规范 [UI-CR049](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`（UI-CR049-v1，700ms）；UI-CR218-v1 资源 `docs/UI/requirement-score-cr218/index.html` SHA-256 `CB6673A063944458DAFEE4EA878ECA67F2EC5B8EC9124AAF142A25C0773F00D3`。

## 1. 义务清单与验证映射

| 义务/AC | 源 | 实现/验证 | 实际结果 |
| --- | --- | --- | --- |
| STORY-142 AC-CR221-01 三前缀校验与无 schema 变更 | `reverse_score.rs` | `valid_requirement_id`；upsert/origin/回执/查询全接入；DDL/`SCHEMA_VERSION` 未改；单测断言更新；`cargo check --lib` 初测通过 | 已实现；Rust 单测未实际运行（见报告） |
| STORY-142 AC-CR221-02 E/F/S 回执与自动对账写来源 | `reverse_score.rs`、`reverse_reconcile_store.rs`、`reverse_template.rs`（既有委托） | `origin_records_from_receipt` 接受 epic/feature/story；`automatic_reconcile` 条件扩展；单测期望更新 | 已实现；真实对账联调未执行 |
| STORY-142 AC-CR221-03 只读查询三层与哈希扫描 | `reverse_score.rs`、`requirements` 读取 | `list_for_project` 扫 E/F/S 哈希；`list_scores_with_hashes` 三前缀；隔离软件验证 fixture 展示三层 81/86/88 与降级 | 隔离展示通过；真实 SQLite/项目扫描未执行 |
| STORY-142 AC-CR221-04 幂等/公式/历史/只读边界 | `reverse_score.rs`、runtime 写入 | 既有 `upsert_score` 公式与幂等逻辑未改；前端无写命令；隔离验证浮层公式/声明/无写入口；源码静态检查 `reverse_requirement_score_upsert` 0 处 | 实现/隔离验证通过；真实写入/幂等未执行 |
| STORY-142 AC-CR221-05 历史不回溯 | 全链路 | 未新增 marker 扫描/回填；空台账/无来源条目不显示标记；隔离验证 FEAT-200/空台账/失败场景；未写需求 Markdown | 设计/隔离验证通过；真实历史项目未扫描验证 |
| STORY-170 AC-CR221-01 reverse@8 默认、v7 保留、版本识别 | `templates.ts`、`types.ts` | `verify-cr221-template.mjs` 8/8、`verify-cr208-template.mjs` 7/7、`verify-cr155-executors.mjs` 9/9 | 通过 |
| STORY-170 AC-CR221-02 v2 目标集合 | `runtime.rs` `reverse_score_target_briefs` | all_levels true 接受 E/F/S applied create/update/reconciled、extract requirements 回退与 origins 合并；复用/确认/人工不进入；静态实现 | 已实现；运行时实跑未执行 |
| STORY-170 AC-CR221-03 三层材料/确定性分项 | `runtime.rs` `build_reverse_score_plan_v2` | Epic 聚合自身+后代 Feature/Story/AC 证据与后代 Story surfaceIds；Feature 沿用；Story 自身+AC 证据/自身 surfaceIds；空集 0；材料 schemaVersion 2 | 已实现；真实材料/聚合结果未执行验证 |
| STORY-170 AC-CR221-04 v2 严格输出校验 | `runtime.rs` `parse_reverse_score_output_v2` + 新增 5 项单测 | 仅四字段、entityId+kind 匹配目标且不重复、semantics 数值 round/clamp 0–100、summary ≤200、缺失允许、非法整批拒绝；v1 解析不变 | 单测已编写；未实际运行 |
| STORY-170 AC-CR221-05 v2 成功/失败记录与非阻断保持 | `runtime.rs` `record_reverse_score_success/failure`、`execute_reverse_score_node` | 成功写三层 ScoreInput/回读；失败写 failed 并观测 `targets`；仍更新节点为 succeeded 不改运行终态；v1 形状保持 | 已实现；真实运行/故障注入未执行 |
| STORY-170 AC-CR221-06 输入/输出说明与运行详情 | `templates.ts`、runtime observation | 模板 v2 input/outputLabel 全层说明；observation v2 targets 含 kind/entityId/status/score/band；节点 reason 单位「个目标」 | 模板断言通过；真实运行详情 UI 未执行 |
| STORY-010 AC-CR221-01 树三层标记位置/尺寸/状态 | `RequirementsReading.tsx`、`projects.css`、`reverseScore.ts` | 隔离验证 67/67：EPIC-001 81、FEAT-101..106、STORY-101 88 共 8 标记；几何/尺寸/状态/aria/折叠保持；对照设计 23/23 | 隔离验证通过；真实桌面视觉待验收 |
| STORY-010 AC-CR221-02 导图三层紧凑标记与不选中 | `RequirementMindmapPane.tsx`、`projects.css` | 隔离验证：导图 8 标记、尺寸 16/9/4px、节点无重叠、Epic/Story/Feature 悬浮不改选中/右侧详情、缩放重定位；CR-189 36/36 | 隔离验证通过；真实桌面视觉待验收 |
| STORY-010 AC-CR221-03 三层悬浮只读详情 | `ReverseScoreView.tsx`、两个宿主组件 | 隔离验证：Epic 81/Story 88/Feature 86 内容/分项/声明/无按钮/单浮层/Esc 回焦/不切换文档；文案泛化；总分 32px 样式未改 | 隔离验证通过；真实桌面视觉待验收 |
| STORY-010 AC-CR221-04 UI-CR218 尺寸/文档无评分/滚动条/主题/视口/回归 | `projects.css`、组件、验证脚本 | 隔离验证 67/67：18px/10px、16px/9px；文档无评分；`UI-SCROLL-001` 700ms 三容器动态；1440/1100/390 与深浅主题无溢出；CR-189 36/36；对照 23/23 | 隔离验证通过；逐像素/真实桌面待验收 |
| STORY-010 AC-CR221-05 历史无伪造/降级/不写文档/不改几何 | 多组件 | 隔离验证空台账/错误/`scan_failed` 降级不阻塞、无标记伪造、无评分写命令；CR-189 回归通过 | 隔离验证通过；真实数据未执行 |

## 2. UI-SCROLL-001（强制）适用场景与验证

- 依据 [UI-CR049 滚动条规范](../UI/文档/UI-CR049-滚动条按需显示.md)（UI-CR049-v1，700ms）与 CR-049：滚动条默认隐藏外观，仅实际滚动的目标容器显示，停止后隐藏；不以 `overflow:hidden`、禁用滚动或改变滚动条宽度隐藏。本 CR 未新增/修改滚动容器，复用既有树/文档/浮层/详情滚动容器。
- 适用场景：
  1. 需求树 `.req-tree-scroll`（长树 28 行可纵滚）；
  2. 文档阅读区 `.req-reader`（FEAT-101 长正文可纵滚）；
  3. 评分浮层内部 `.req-score-popover-scroll`（长历史/详情超高时 `overflow-y:auto`）；
  4. 导图节点详情/未关联模型等既有容器（CR-189 回归覆核）。
- 实现文件：`src/modules/projects/RequirementsReading.tsx`、`RequirementMindmapPane.tsx`、`ReverseScoreView.tsx`、`projects.css`（未改滚动条机制/类名，使用全局 `installScrollbarReveal`）。
- 验证方式与结果：`scripts/verify-cr221-software.mjs` 动态读取 `scrollTop` 与控制台类名——树、文档、浮层均「初始隐藏→实际滚动只目标显示→连续滚动保持→停止后隐藏（700ms 后）」，浮层滚动时不改变树/文档滚动位置（3 项检查通过）；CR-189 回归另验证导图画布/详情/宽表滚动 36/36。真实桌面 WebView2 滚动条外观未执行，不声称已通过真实桌面视觉验收。

## 3. 检查点与恢复要点

- 代码 HEAD 未提交；变更集中于上列文件；共享文件引用的并行 CR-222/并发任务改动未回退。
- 已执行：`verify-cr221-design.mjs` 50/50；`verify-cr221-software.mjs` 67/67（0 错误、27 图、对照 23/23）；`verify-cr221-template.mjs` 8/8；`verify-cr208-template.mjs` 7/7；`verify-cr155-executors.mjs` 9/9；`verify-cr189-software.mjs` 36/36；`npx tsc --noEmit` exit 0；`npm run build` exit 0；`cargo check --lib` 初测通过。
- 未完成/阻塞：Rust 单测实跑（链接/环境/并行锁）；`cargo check --lib --tests` 被并行 `cr202_continue`/`cr206_timeout_window` 编译错误阻断；`verify-cr143-flow-edit.mjs` 被并行 CR-222 移除 `timeoutSec` 的旧断言阻断；真实 Tauri/WebView2、真实模型/台账/历史项目未执行；用户验收待执行。详见 [REPORT-CR221-软件实现验证](../Test/REPORT-CR221-软件实现验证.md)。
- 下一步：在真实桌面/数据环境执行 reverse@8 一次端到端（含三层评分、失败非阻断、历史条目不回溯），补跑 Rust v2/台账单测与 flow-edit 回归（由 CR-222 负责人更新断言后），由用户/合格验收者完成逐场景视觉与功能验收；未通过前保持待验收，不宣称完成。
