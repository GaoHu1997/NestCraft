# WP-BUG068-FEAT005：逆向取证 logicalDesign 稳定性修复工作包

- 执行会话身份：`projectId = AI_Delelovelop` + `featureId = FEAT-005`（唯一实施特性）
- 关联条目：[BUG-070](../PRD/BUG-070-逆向取证logicalDesign校验与长JSON组失败.md)、[FEAT-005](../Plan/Feature/FEAT-005-项目接管与逆向草稿.md)、[STORY-142](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr207)、[CR-207](../PRD/CR-207-逆向需求统一格式与逻辑设计.md)
- 工作层级与授权：正式编码层；用户 2026-12-28 明确指令「授权修改代码」。不含便携版打包替换、不含真实付费全仓模型运行、不含 Git 提交/推送/发布。
- UI / DB / `UI-SCROLL-001` 核查：本次纯后端 `frozen_facts` 协议归一化、提示词与校验修复，无任何前端或界面变更，无受影响滚动容器，`UI-SCROLL-001` 与 UI 视觉对照不适用；无持久化表结构或迁移改动，DB 不适用。

## 1. 允许修改文件范围与工作区保护

| 文件 | 当前工作区基线 | 本次改动职责 |
| --- | --- | --- |
| `src-tauri/src/commands/orchestration/reverse_coverage.rs` | clean | 将 `logical_item_valid` 暴露为 `pub(super)`，支持 ≥2 个有效字符的具体业务词（如 `"批次号"`、`"发送方"`、`"初始化"`），扩充空泛占位词黑名单，在错误详情中保留定位能力，补充 BUG-070 单测 |
| `src-tauri/src/commands/orchestration/reverse_facts.rs` | clean | ① `STANDARD_FACTS_INSTRUCTIONS` 补齐 `logicalDesign` 精确 JSON 数组骨架、禁止附加键与未转义引号说明；② v6/v7 标准取证分组采用 `STANDARD_GROUP_SURFACES = 8` / `56 KiB`（v5 保持 `16` / `88 KiB`）；③ 仅在 v6/v7 信封归一化层：`logicalDesign` 有效具体单字符串→单元素数组、`logicalDesign.unknowns` 归并迁移、非标准 `null` 键清理、两字段 `condition + result/then` 错误对象带标签转文本；不自动补造缺失 `dispositions`；④ `checked_response` / `shard` 增加带安全 UTF-8 边界的 JSON 行列与 `<<<HERE>>>` 片段诊断，`normalize_standard_facts` 与 `string_array` 附带 `facts[i]`/字段定位；⑤ 补充单元测试与真实样本回归 |
| `src-tauri/src/commands/orchestration/runtime.rs` | 有既有 CR-208 修改（只读保护） | 仅在 `call_frozen_fact_groups` 增加单组模型输出校验失败分支：v6/v7 下将该组 assigned surfaces 记为显式 `unresolved`（注明 `model_output_invalid` 原因）并保留其他成功组检查点；不改 `frozen_retry_prompt`（保持通用于 scan/facts），不触碰 CR-208 评分节点及其他编排逻辑 |
| `docs/PRD/BUG-070-*.md`、`docs/LLD/WP-BUG068-*.md`、`docs/Test/REPORT-BUG068-*.md`、`docs/PRD/CR-207-*.md`、`docs/Plan/Story/STORY-142-*.md`、`docs/Plan/Feature/FEAT-005-*.md`、`docs/需求汇总.md`、`docs/README.md` | 部分有既有未提交改动（增量追加保护） | 登记缺陷、方案、验证记录并同步汇总索引 |

## 2. 必需义务台账（§7.2.1）

| 义务编号 | 来源与约束 | 实现位置 | 验证方式 |
| --- | --- | --- | --- |
| OB-068-01 | AC-BUG-070-01：v6/v7 标准提示词含 `logicalDesign` JSON 数组示例与引号/键名约束；v6/v7 分组 ≤8 surfaces（56 KiB），v5 保持 ≤16 surfaces（88 KiB） | `reverse_facts.rs`（`STANDARD_FACTS_INSTRUCTIONS`、`grouped_prompts`） | `cargo check --lib --offline` + `cargo check --lib --tests --offline` + 新增单测与脚本核验 |
| OB-068-02 | AC-BUG-070-02：v6/v7 `frozen_facts` 信封无损归一化（具体单字符串→数组、`logicalDesign.unknowns`→`fact.unknowns`、`null` 注释键移除、`condition + result/then` 错误对象带标签转文本），**缺失 `dispositions` 一律拒绝、不伪造 `covered`**，v5 与下游严格负例不退化 | `reverse_facts.rs`（`normalize_facts_envelope`、`normalize_structured_error`） | 新增单测 + 既有 `cr207_*`/v5 负例编译及真实样本回放核验 |
| OB-068-03 | AC-BUG-070-03：`logical_item_valid` 放行 2～3 字合法业务词（`"批次号"`、`"发送方"`、`"接收方"`、`"初始化"`、`"本金"`），继续拒绝空泛占位词、纯标点/数字序号（`"1."`、`"12."`）与无原因 `"待核验"`／`"不适用"` | `reverse_coverage.rs`（`logical_item_valid`） | 新增单测 + 真实 `flowrun-2b1724139e8b4ad1b83713475efaed0e` 落盘产物原生 Rust 回放 |
| OB-068-04 | AC-BUG-070-04：JSON 语法错误与标准字段错误保留原错误码前缀并携带精确行列/片段/`facts[i]` 定位；重试提示保持通用（不污染 scan） | `reverse_facts.rs`、`reverse_coverage.rs` | `cargo check --lib --tests --offline`、临时隔离原生 Rust 测试（68 项）及真实便携版 `flowrun-2b1724139e8b4ad1b83713475efaed0e` 落盘样本回放 |
| OB-068-05 | AC-BUG-070-05：v6/v7 单组模型输出校验失败且修复耗尽时，该组输出转为显式 `unresolved`，不连坐阻断其余成功组，不沿非法输出生成需求 | `runtime.rs`（`call_frozen_fact_groups` 输出校验分支） | `cargo check --lib --tests --offline`；真实运行端到端复跑未执行（未启真实付费模型） |

## 3. 设计细节与兼容性保障

1. **错误码前缀兼容**：所有错误字符串继续以 `frozen_facts_invalid：<原错误码>` 开头（例如 `frozen_facts_invalid：response_must_be_one_json_object（line 1, column 513: ...）`、`frozen_facts_invalid：logicalDesign.inputs_specific_text_required（facts[2]: "..."）`），所有 `.contains(...)` 断言零破坏。
2. **下游契约严格性不降级**：`reverse_coverage::normalize_standard_fields` 本身仍拒绝非数组的 `logicalDesign.<field>` 和未知的 `logicalDesign` 键（保持 `reverse_coverage.rs:2535-2536` 与 `reverse_synthesis.rs:1000` 的严格门禁）；仅在 v6/v7（`allow_unresolved_empty_facet=true`）的 `reverse_facts::normalize_facts_envelope` 做可逆信封自愈，且单字符串长度须 ≥4 并满足 `logical_item_valid`；v5（`allow_unresolved_empty_facet=false`）不执行上述新增宽容规则，保持原合同拒绝。
3. **不丢弃任何源码证据、未知项或覆盖缺口**：`logicalDesign.unknowns` 完整迁入同一 `fact.unknowns` 并去重；最小错误对象保留 `condition/result` 或 `condition/then` 字段标签及原值；缺少 `dispositions` 绝不自动视作 `covered`；v6/v7 单组校验失败耗尽后，由运行时在完整分母下显式登记该组 `unresolved` 与缺失原因，而非伪造成功或阻断已完成检查点。
