# CR-206：UI 资料节点失败不阻塞流程整体

- 状态：已实现（用户 2026-12-26 明确要求「另外 ui 的失败不影响整体」）
- 来源 / 关联：`flow-37d6c7e083394fe693a02fd6124adbae`（运行 `flowrun-684385192a914f1a89fa9c785defe16a`）唯一失败节点为 UI 资料节点，导致 documents-merge/end blocked、运行 failed；关联 [STORY-136](../Plan/Story/STORY-136-流程运行观测与失败处理.md) 与 [CR-204](CR-204-从失败节点续跑与节点工具网关环境修复.md)。
- 背景：UI 资料节点的 prompt 允许模型在确认无前端时输出 `notApplicable`，但节点 CLI 调用本身失败时（本次为 claude 5 秒退出 exit 1，配置与成功的 PRD/LLD/DB 完全一致）没有豁免，merge 会一直等待 ui 并把整个运行拖成失败。
- 规则：
  - `documentKind=ui` 的节点当前尝试状态为 `failed` 时，宿主新建一次尝试并标记 `skipped`，原因写明原失败信息与「按无 UI 跳过」；原失败尝试保留在历史中可查。
  - 因该节点被阻塞、且所有入边已无阻塞源的下游节点（documents-merge、end 等）自动重置为新尝试并继续执行。
  - 非 UI 节点的失败仍按原逻辑阻塞下游并把运行判为失败，不改变其他流程语义。
- 实现位置：`src-tauri/src/commands/orchestration/engine.rs`（`ui_failure_skips`、`blocked_without_blocking_upstream`）；`src-tauri/src/commands/orchestration/run.rs` 的 `advance` 接入跳过与阻塞释放。
- 验证：
  - `cargo check --lib` 通过（2026-12-26）。
  - 集成测试 `src-tauri/tests/cr205_ui_skip.rs`：2/2 通过（ui failed → 新尝试 skipped、merge succeeded、运行 succeeded；非 UI 失败仍 blocked/failed）。
  - 未做：重新构建部署 exe（用户 2026-12-25 指示不构建），真实流程重跑验证未执行。
- 变更记录：
  - 2026-12-26 新建并实现。
