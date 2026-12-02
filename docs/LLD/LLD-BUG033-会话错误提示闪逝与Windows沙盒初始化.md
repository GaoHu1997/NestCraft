# LLD-BUG033：会话错误提示闪逝与 Windows 沙盒初始化

- 关联：[BUG-033](../PRD/BUG-033-会话错误提示闪逝与Windows沙盒初始化.md)、[STORY-032](../Plan/Story/STORY-032-AI会话正式实现.md#bug-033会话终态错误稳定呈现与-windows-沙盒2026-12-02)。
- 工作层级：用户 2026-12-02“授权修复”，允许正式源码、测试、构建和便携版替换；唯一责任 Feature 为 FEAT-011，Windows 派发配置沿用现有 Codex 适配边界。
- 当前实现基线：失败消息已落库，但事件身份与前端缓存身份不一致；Windows 派发写死 elevated。

## 1. 方案

### 1.1 终态错误身份与历史合并

1. [chat.rs](../../src-tauri/src/commands/chat.rs) 统一构造 `error_payload`：所有聊天 error 事件都带 `turnId`、`message`、`persisted`；持久化失败继续写入稳定 ID `msg-${turnId}-failure`，meta 中保存 `turnFailure` 与同一 `turnId`。
2. [chatErrors.ts](../../src/modules/chat/chatErrors.ts) 提供纯函数：识别终态失败、生成稳定 ID、将缓存中快照缺失的终态错误合入快照、把每轮最后一个终态错误提升到该轮末位。
3. [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx) 在快照同步时先保留子智能体消息，再合入快照缺失的本地终态错误；即时失败使用后端一致的稳定 ID 和 `turnId` 元数据。写入数据库失败仍标记未保存，不伪装成功。
4. [MessageList.tsx](../../src/modules/chat/MessageList.tsx) 从 `metaJson.turnId` 恢复轮次身份，并在构建轮次块前执行终态错误提升。提升只在本轮用户消息到下一条用户消息之间发生，不改变其他块顺序。

选择“稳定身份 + 快照补缺 + 本轮末位提升”，而不是隐藏错误、强制滚动或把整个回合改成终态。这样实时与回读使用同一事实，迟到事件不会改变错误含义，也不新增数据库结构。

### 1.2 Windows 沙盒首选项

[dispatch.rs](../../src-tauri/src/commands/dispatch.rs) 把 Windows Codex 参数集中为 `codex_windows_overrides()`：

- `windows.sandbox="elevated"` 保留为兼容回退；
- 增加 `features.prefer_mxc=true`，让当前 Codex 在可用时优先初始化 MXC；
- 不使用 `full` 权限绕过，也不因沙盒失败放宽授权。

该参数只进入 Codex 派发配置，不写入用户数据或日志；其他 CLI 与平台主代理路径不变。

## 2. 数据、界面与兼容性

- DB：复用 `message.metaJson` 和 `execution_session_turn`；无新增字段、索引或迁移。历史已有 `msg-${turnId}-failure` 可直接读取，旧的无 `turnId` 本地错误仍按现有角色识别。
- UI：本缺陷不新增或修改错误呈现的按钮、颜色、布局和状态条。验证版显示的是并行独立任务 [CR-127](../PRD/CR-127-会话最终失败提示样式.md) 的中性状态条；BUG-033 只保证同一终态错误在实时、快照、切换重开和迟到过程块之后保持稳定身份、唯一与末位，不把该样式计入本缺陷实现。
- UI-SCROLL-001：本次不新增或修改滚动容器；消息区继承现行滚动条按需显隐。报告记录该范围复用及未重复做容器矩阵的边界。
- 兼容性：error 事件的 `turnId` 为可选字段，旧事件仍可按原有方式收尾；持久化消息 ID 固定后可安全重复 upsert／忽略重复插入。

## 3. 验证

- Node 纯函数回归：稳定 ID、同轮去重、快照暂缺补回、迟到过程块后的末位提升、跨用户消息不迁移、`system+turnFailure` 兼容。
- Rust 定向测试：error payload 带轮次身份与持久化标志；失败记录使用稳定 ID；Windows 参数同时包含 MXC 首选与 elevated 回退。
- 前端：全量 TypeScript、Vite 生产构建。
- 后端：定向 `cargo test`、`cargo check --lib`；若其余并行任务长期占用构建锁，记录等待与实际结果，不虚报。
- 现场：只读核对目标会话数据库与原生记录；不重放模型请求，不执行失败工具。
- 部署：正常关闭便携版进程，备份旧 exe、便携标记与说明，只替换程序文件；比对 `data` 清单，启动新版做只读会话冒烟。

## 4. 风险与未决

- 上游 `invalid_request_error` 可能仍会复现，本方案只保证拒绝原因稳定显示；真实请求成功必须另行验证。
- 迟到事件若缺少 `turnId`，只能按同轮内最后一个终态错误识别，不能反推其原生身份。
- 全量构建、等价界面和真实 Tauri 窗口证据在验证记录中逐项给出；未执行项不记通过。

