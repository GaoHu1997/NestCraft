# BUG-033：会话错误提示闪逝与 Windows 沙盒初始化失败

- 类型：缺陷；优先级 P1；负责人：主代理；状态：已授权修复、验证中。
- 归属：[EPIC-006](../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-011](../Plan/Feature/FEAT-011-会话历史与后台任务.md) → [STORY-032](../Plan/Story/STORY-032-AI会话正式实现.md#bug-033会话终态错误稳定呈现与-windows-沙盒2026-12-02)。错误卡呈现关联 [STORY-062](../Plan/Story/STORY-062-会话答复呈现与文件定位.md) 的既有能力，不另建重复归属。
- 授权：2026-12-02 用户明确回复“授权修复”。范围包括本缺陷的正式源码、测试、构建、验证及便携版替换；不包含上游供应商错误的事实改写。
- 现场会话：`sess-25ff08ab0fa347168a20e770ab0efec1`；失败轮 `turn-13212e8ac75b4bd095ba40311205f15e`；保存的失败消息 `msg-turn-13212e8ac75b4bd095ba40311205f15e-failure`。

## 1. 现象与事实

用户看到模型服务失败提示后，重新进入会话时提示只一闪而过，历史中不能稳定保留；同一现场还出现 Windows 工具进程初始化失败。

- 数据库中存在 `role=system`、`metaJson.kind=turnFailure` 的终态失败消息，内容为“模型服务拒绝了本次请求，请检查模型配置后重试。”；失败轮 `outcome=archived`、`reasonCode=STREAM_FAILED`。
- 该轮原生记录中两次 shell 工具启动失败，错误为 `Failed to create unified exec process: orchestrator_helper_exit_nonzero: setup helper exited with status Some(1)`，说明 Windows 沙盒初始化在工具调用前已失败。
- 上游最终返回 `invalid_request_error`，`param=null`，request id 为 `20261202015815284949766d02b6317nC3FIq27`。这是独立的上游拒绝，不能由前端展示修复推导为已经成功。
- 本地即时错误的 ID 原为 `error-${sessionId}-${generation}`，后端持久化 ID 为 `msg-${turnId}-failure`，且 error 事件缺少 `turnId`。快照同步与本地缓存不能按稳定身份对齐。
- 前端在快照刷新时可能用数据库快照替换本地终态错误；终态错误之后若又收到迟到工具或子智能体块，错误卡不再处于本轮最后一块，进入过程区后表现为“闪一下后消失”。
- Windows 派发原先把 `windows.sandbox="elevated"` 写死；当前 Codex 0.172.0 可启用 MXC，但未传入 `features.prefer_mxc=true`，elevated 初始化失败时没有首选项可用。

## 2. 本次范围

- 统一终态失败的轮次身份、稳定消息 ID 与去重规则。
- 实时错误与历史快照合并，避免快照暂时缺少错误时清空本地可见错误。
- 每轮最后一个终态错误稳定呈现在该轮末位；迟到过程事件不得把错误埋入过程折叠区，也不得跨轮移动。
- Windows Codex 派发增加 `features.prefer_mxc=true`，保留 elevated 作为回退，不使用 `full` 权限绕过。
- 本缺陷不修改错误呈现的视觉和交互；验证版中的中性失败状态条由并行的独立任务 [CR-127](../PRD/CR-127-会话最终失败提示样式.md) 提供。BUG-033 只负责其稳定身份、历史保留与本轮末位，不把 CR-127 的样式变更计入本缺陷成果。
- 不修改、隐藏或重写现场失败消息；不宣称上游 `invalid_request_error` 已解决，也不重放已执行工具。

## 3. 验收标准

- **AC-BUG033-01**：同一轮的实时 error 事件携带 `turnId`；持久化失败消息使用 `msg-${turnId}-failure`，`metaJson` 保留 `kind=turnFailure`、`isError=true`、`turnId`，同一轮不出现本地错误与历史错误的重复条目。
- **AC-BUG033-02**：发送失败时错误立即显示；切换到其他会话再返回、刷新消息快照或重新进入历史后，错误内容仍在且只出现一次。
- **AC-BUG033-03**：终态错误之后收到迟到工具、子智能体或过程块时，错误仍作为本轮最后一个终态结果呈现；错误不跨过下一条用户消息移动，其他块相对顺序不变。
- **AC-BUG033-04**：不改变聊天错误呈现的视觉和交互；验证时现行失败状态条在浅色、深色和 390px 窄屏下内容完整可读；本次不新增滚动容器，既有 `UI-SCROLL-001` 行为不回归。
- **AC-BUG033-05**：Windows Codex 派发同时包含 `features.prefer_mxc=true` 与 `windows.sandbox="elevated"`；配置可被本地测试验证，未启用 `full` 权限绕过。
- **AC-BUG033-06**：现场会话的失败消息、失败轮状态和上游拒绝证据保持可追溯；报告不得把本地错误稳定展示、沙盒首选项修复与上游请求成功混为一谈。

## 4. 约束与后续

- 复用现有 `message`、`metaJson` 与 `sessionTurn`，无数据库迁移、无新增持久化表。
- CR-127 中性状态条的样式与交互归独立任务；本缺陷只验证稳定身份、保留和排序与该现行样式兼容。后续如需再改错误样式，仍须按对应需求与设计准入执行。
- 上游 `invalid_request_error` 与本轮工具链拒绝仍是外部待办：需要用同一模型、同一请求与该请求 id 继续核对供应商参数；在获得成功响应前，本缺陷只关闭“错误消失”和“Windows 沙盒首选项”问题。

## 5. 关联

- [方案](../LLD/LLD-BUG033-会话错误提示闪逝与Windows沙盒初始化.md)
- [界面复用与场景覆盖](../UI/文档/UI-BUG033-会话终态错误稳定呈现.md)
- [验证记录](../Test/REPORT-BUG033-会话错误提示闪逝与Windows沙盒初始化验证.md)

