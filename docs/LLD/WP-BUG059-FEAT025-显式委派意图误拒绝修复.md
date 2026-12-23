# WP-BUG-059：FEAT-025 显式委派意图误拒绝修复

- 关联：[BUG-059 与 AC](../PRD/BUG-059-平台子智能体显式委派意图误拒绝.md)；[FEAT-025](../Plan/Feature/FEAT-025-平台主代理运行时.md) → [STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md)。
- 来源与授权：2026-12-22，目标会话请求“调用四个不同的 cli 各自选择生成……”被宿主拒绝；用户随后“授权修复”。执行范围限定 FEAT-025／STORY-129，无其他 Feature 工作。
- 修改文件：`src-tauri/src/commands/platform_agent.rs`；BUG-059 PRD、工作包、STORY-129 与文档导航。
- 设计/数据/UI：纯后端布尔门禁，不改用户可见界面、数据结构、依赖、CLI 权限或产物流程。数据库、UI、UI-SCROLL-001 不适用。
- 方案：只读取本轮原始用户消息；已存在的显式 `subagent`/委派词与命名 CLI 路径保留。对泛称 `CLI`/“命令行”要求调用动作、多个/分别等分工信号及可执行任务动词同时出现，避免将“解释 CLI 调用方式”等资料问题误判为派发授权；否定表达先行拒绝。宿主派发和续接处的共同门禁不移动，门禁通过后继续既有 CLI、权限与审批流程。
- 验证计划：新增原始失败文本、泛称多 CLI 正例、说明性查询/普通图片/否定请求反例；运行 `cargo test --lib cr178_explicit_delegation_requires_current_user_request`，并做 `cargo check --lib` 或在环境阻断时记录实际结果。只运行定向隔离测试，不调用供应商、不启动真实 CLI、不替换便携版。
- 回退：仅回退判定词表与该测试，不涉及迁移或部署恢复。

## 实际验证

- **2026-12-22 10:50～11:02（Asia/Shanghai）**；Windows x64；当前工作区（HEAD `a34348d` + 既有未提交差异），修改后源码通过库检查与目标测试编译。
- `cargo check --lib`（`src-tauri`）：exit 0；报告大量既有 warning，无错误。
- `cargo test --lib cr178_explicit_delegation_requires_current_user_request --no-run`：exit 0，目标测试二进制成功编译。
- `cargo test --lib cr178_explicit_delegation_requires_current_user_request`：Rust test profile 编译完成；启动 `target/debug/deps/agent_workbench_lib-…exe` 后立即异常退出，Windows 状态 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，测试断言**未运行**。因此 BUG-059 正反例目前仅编译通过，不能记作运行时通过；本机已有相同测试二进制启动故障记录。
- `cargo fmt --all -- --check`：未通过，输出包含多个未涉及文件的既有格式差异及本源文件格式建议。未运行全库 formatter，避免改写工作区中与本工作包无关的既有未提交内容；门禁函数改动按输出手动整理。格式门禁仍未通过。
- 未启动 CLI、未调用模型供应商、未进行真实会话端到端复跑；未构建、替换或发布便携版；无 UI/DB 变更。
- 结论：源码实现完成且可通过 `cargo check --lib`；运行时回归尚未验证，BUG-059 保持待验收，不声称故障已由真实子代理端到端关闭。
