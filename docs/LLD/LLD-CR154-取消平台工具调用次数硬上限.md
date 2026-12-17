# LLD-CR154：取消平台工具调用次数硬上限

- 关联需求：[CR-154](../PRD/CR-154-取消平台工具调用次数硬上限.md)；归属 FEAT-025／STORY-090。
- 本次设计范围：平台主代理工具循环的终止条件与检查点校验。

## 1. 当前实现与受影响模块

| 模块 | 现状 | 本次改动 |
| --- | --- | --- |
| `src-tauri/src/commands/platform_agent.rs` | `run_tool_loop_with_policy` 以 `for round in 1..=MAX_TOOL_ROUNDS` 限制 8 轮，单轮 >8 或累计 >24 即抛错 | 改为无固定轮次上限的循环；仅保留失败止损、用户中止与上下文预算 |
| `src-tauri/src/commands/platform_receipt.rs` | 检查点恢复用 `MAX_TOOL_CALLS_TOTAL=24` 限制 calls/receipts 数量 | 改用独立的高位防篡改上限 `MAX_CHECKPOINT_RECEIPTS`，不再限制代理执行次数 |

## 2. 选定方案

- `run_tool_loop_with_policy`：
  - `let mut round = 0usize; loop { round += 1; ... }`；`round` 继续用于 `generationStep` 与 `step/end` 编号。
  - 删除轮次、单轮数量、累计数量三处终止判断及 `total` 计数；模型返回空 `tool_calls` 时正常返回。
  - 保留 `close_pending_pairs` 在失败／中止／连续全失败路径上闭合工具交换。
- 保留的安全边界：
  - `abort` 停止信号。
  - `ContextBudget::check` 按模型窗口限制请求体；`compress_context` 工具可压缩旧轮次。
  - `MAX_SAME_CALL_FAILURES=2`：同工具同参数连续失败 2 次后不再执行。
  - `MAX_ALL_ERROR_ROUNDS=3`：连续 3 轮全部工具结果失败时结束并标注未完成。
  - 副作用工具同参数去重；工具可见性、启停、权限与检查点校验不变。
- `platform_receipt.rs`：
  - `MAX_CHECKPOINT_RECEIPTS = 65_536`，仅作为检查点结构合法性上限（远大于正常数百次工具调用，配合既有 64MB 字节上限与恢复轮次上限）。

## 3. 取舍

- 不引入 `maxTurns` 类配置：参考实现中主循环默认不设次数上限，MiMo-Code 的 `steps` 缺省也为无限；当前直接遵循无次数上限方案，避免新增设置与界面设计。
- 无轮次上限的任务依赖上下文预算与用户中止；真实会话的上下文增长会触发既有 `CONTEXT_BUDGET_EXCEEDED` 或提示模型压缩，不会无限膨胀。

## 4. 验证计划

- 更新 `platform_agent.rs` 中 `mock_tool_loop_scenarios`：
  - 原连续 8 轮上限用例改为 30 轮工具调用后正常完成。
  - 原单轮 9 个调用拒绝对用例改为 9 个调用全部执行后正常完成。
  - 原累计 24 次上限用例改为多轮累计超过 24 次后正常完成。
- 运行 `cargo test --lib commands::platform_agent::tests::mock_tool_loop_scenarios` 及相关 `platform_receipt` 测试。
- 既有失败止损／重复副作用测试保留，回归验证。

## 5. 验证结果

- 2026-12-16：`cargo test --lib commands::platform_agent::tests::mock_tool_loop_scenarios --offline -- --nocapture` 通过（1 通过／0 失败）。该用例覆盖 30 轮且累计 30 次调用正常完成、单轮 9 个调用全部执行并完成，以及既有副作用去重、只读重复、停用过滤、协议回放等场景。
- 2026-12-16：`cargo test --lib commands::platform_agent --offline` 结果 195 通过／4 失败／2274 过滤。4 项失败中 `bug042_platform_ssh_tools_use_the_application_runtime`、`cr141_platform_ssh_waits_for_original_receipt_and_never_resubmits` 单独复跑通过；`cr111_v4_platform_loop_journals_real_typed_deployment_receipts_without_replay` 单独复跑仍失败，为既有跨进程测试复制测试可执行体后子进程未启动（无 stdout/stderr，同类运行环境启动问题已在 STORY-090 记录）；`platform_image_loop_tests::cr141_anthropic_parent_reads_managed_image_and_persists_final_answer_without_pixels` 在并行模块运行中失败，未完成独立复跑（存在其他构建进程占用 `target`），不能计为通过。
- 未验证：真实 WebView2／Tauri 运行、真实模型端到端长工具链、数百次真实工具调用预算行为；需在重新构建部署后验证。
