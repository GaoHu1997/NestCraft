# BUG-081：reverse@8 模板漏登记执行版本门控，修改配置后重跑仍被旧严格合同拦截

- 2026-12-30 · P1 · **已授权修复代码，未构建／未替换便携版，待新构建复验**（用户「授权修复，但是不要构建」）。
- 关联：[CR-221](CR-221-逆向评分扩展至史诗特性用户故事.md)／[CR-222](CR-222-取消运行时长限制与失败重试改配模型CLI.md)／[STORY-170](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug081)／[LLD-CR221 §5](../LLD/LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md#bug081)／FEAT-031／[STORY-142 CR-221](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr221)（自动对账联动）。
- 用户反馈：部署在 `D:\devlop\NestCraft_portable`，任务 `flow-5c167d88db8c428cad629e784baa3522` 修改配置后重跑会失败。

## 1. 部署库只读事实

- 流程名称 `1123`，发布快照开始节点为 `templateRef=reverse`、`templateVersion=8`、`reverseMode=augment-existing`、`reverseTransport=frozen-facts-v1`、`scanBatchVersion=1`、`scanInventoryStrategy=entry-map-delta-v1`。
- 运行 `flowrun-9b3ba426251048048aa5a5f1c4e8526c` 最终 `failed`。`scan` 只成功执行 attempt 1；输出 `checkedPaths` 共 935 条，其中 `checked=17`、`unresolved=918`；`surfaces` 共 38 个，其中 `service=28`、`integration=10`、`interaction=0`。
- `evidence-interaction` attempt 1～5 全部为 `reverse_contract_invalid`，包含 918 条相同 `incomplete_facet_inventory` 诊断；五次尝试均未进入节点实际执行（`startedAt=null`、无输出、无会话消息、无 `execution_claimed`）。
- `orchestration_run_node_executor` 已记录 10 条本次运行覆盖（attempt 2 的 7 个节点、attempt 4 的 2 个节点、attempt 5 的 1 个节点），CLI／供应商／模型／思考等级均有不同组合。改配已保存；失败发生在调用新模型之前，与模型或 CLI 是否可用无关。
- 下游 `extract`、文档、汇聚、评分、结束均因 `evidence-interaction` 失败而 `blocked`；未生成需求候选或设计文档。

## 2. 根因

1. CR-221 新增 `reverse@8`，只扩展末尾非阻断评分对象（Epic／Feature／Story）及评分合同 v2，声明继承 `reverse@6/@7` 的扫描、冻结取证、读视图、自动登记与对账执行语义。前端模板与六步识别已包含 8，但后端多处执行版本门控只列到 `6 | 7`（部分扫描／读视图只到 7）。
2. `runtime.rs` 的 `is_reverse_v6` 不识别 8，导致下游能力取证提示词使用严格的 `shard_surface_ids`，而不是 v6 家族的 `shard_surface_ids_v6`。现有账本存在未核路径且 `interaction` 尚无已确认入口时，严格分支按合同返回 `incomplete_facet_inventory`；v6 合同允许在冻结事实下以显式 `unknowns`／`omissions` 保留未决范围，不伪造入口或完整覆盖。
3. 同一漏登记还使 `reverse@8` 的扫描批次／`entry-map-delta-v1`、冻结取证、执行 JSON 读视图、自动登记、模型暂态重试和自动对账入口可能不按继承合同进入。只放宽下游空 facet 提示词但不修这些入口，流程仍会在后续阶段偏离 `reverse@6/@7` 的既定行为。任务冻结的 `reverse@8` 未自动迁移，旧发布快照本来无需改写。

## 3. 修复

- `src-tauri/src/commands/orchestration/types.rs`：在 `FlowDefinition` 增加 `reverse_template_version()` 与 `uses_reverse_v6_contract()`；仅在逆向方向且 `templateRef=reverse` 时返回显式版本，统一登记 v6 家族 `6 | 7 | 8`；其它内置模板不会因存在版本号被误命中。
- `src-tauri/src/commands/orchestration/runtime.rs`：`is_reverse_v6` 使用统一判定；扫描批次版本范围扩至 `4 | 5 | 6 | 7 | 8`，JSON 读视图扩至 `3 | 4 | 5 | 6 | 7 | 8`；`is_reverse_v5` 使用同一版本解析。`uses_frozen_facts`、自动登记、意图候选识别、模型重试、扫描轮次等既有调用随 `is_reverse_v6` 正确承接 8。
- `src-tauri/src/commands/orchestration/run.rs`、`reverse_reconcile_store.rs`：自运行自动对账与手动对账入口改用统一判定，不再各自维护只到 7 的版本清单；对账校验接受 `reverse@8` 并保留 `reverse@5～8` 的合法范围。
- 不修改 `reverse_coverage.rs` 的严格／宽松合同，不把未决路径改标 `checked`，不猜造交互入口，不自动改写已保存流程、历史运行、覆盖配置或部署数据库。
- 无界面与滚动容器变更，不新增 UI 设计；`UI-SCROLL-001` 不适用。无数据库表结构、索引或迁移变更。

## 4. 回归测试与验证

- 新增 `runtime::tests::reverse_v8_inherits_v6_scan_frozen_facts_and_unresolved_empty_facet_contract`：验证 8 命中 v6 执行合同、扫描批次／增量策略、冻结取证、执行 JSON 读视图、自动登记；以「无 interaction surface、存在 unresolved 路径」的账本验证 v8 选择宽松合同可进入调用前准备，严格旧分支仍报 `incomplete_facet_inventory`。
- 扩展 `runtime::tests::reverse_v6_scan_uses_three_rounds_without_changing_legacy_limits`：断言 7、8 均沿用三轮扫描上限，4 仍为旧上限。
- 新增 `reverse_reconcile_store_lifecycle_tests::reverse_v8_automatic_reconcile_inherits_v6_registration`：在隔离生命周期夹具中以版本 8 走自动对账，断言创建三条需求且回读成功。既有 v7 及更早回归断言保留。
- 按用户「不要构建」：**未执行 `cargo check`／`cargo test`／前端构建或二进制回归**；已执行改动文件 `git diff --check`，无空白错误。新增测试仅完成静态编写，编译与通过结果未验证。
- 未替换 `D:\devlop\NestCraft_portable`，未重试真实任务，未验证真实模型调用、对账写入或用户验收。新构建后的复验步骤：先在隔离环境确认版本门控测试，再用新程序打开原任务，从失败节点继续并确认 `evidence-interaction` 进入新合同、未决范围如实保留；是否继续完成剩余流程以真实运行结果为准。
