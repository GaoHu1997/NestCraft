# CR-115 调研补充：DSH / codex / ZCode 子智能体的实际用法（2026-11-30）

> 这份记录用于把「抄哪一家、抄什么」写清楚。它只描述参考实现的机制与本项目采用的映射，不引入参考产品名称到正式文档正文（正式文档见 [CR-115](../PRD/CR-115-平台主代理派发CLI子智能体.md) 与 [LLD-CR115](../LLD/LLD-CR115-平台主代理派发CLI子智能体.md)）。

## 1. 证据来源

| 对象 | 可核对位置 | 说明 |
| --- | --- | --- |
| ZCode | `docs/参考/ZCode/apps/zcode-cli/docs/design/v2/tool/07-subagent.md`、`packages/contracts/src/tools/{agent,send-message,task-output,task-stop,get-workflow-run}.ts`、`packages/core/src/tool/scheduler.ts` | 源码与设计文档齐全 |
| codex | 本机安装 `@openai/codex` 0.172.0 的 `bin/codex.exe` 字符串、`codex features list`；参考目录 `docs/参考/openai-codex` 只有 `exec-cli.rs` | 没有完整源码，只能读二进制字符串与命令行 |
| DSH | 本会话宿主 `app.asar` 内的 `subagent` / `wait_agent` / `list_agents` / `send_message` / `interrupt_agent` 契约文本；本会话实际工具定义 | 工具契约可读，实现细节不可读 |

## 2. 三家共同的控制面

三家都不是「一个同步函数调用」，而是四个动作：

| 动作 | ZCode | codex | DSH |
| --- | --- | --- | --- |
| 派发 | `Agent`，默认后台，返回 `async_launched{agentId,childSessionId,outputFile}` | `spawn_agent`，另有 `assign_agent_task` | `subagent`，立即返回名字 |
| 等待 | `TaskOutput{task_id,block,timeout}`，默认 30s、上限 600s | `wait_agent` | `wait_agent`（等调用者下一步收件箱） |
| 查看 | `TaskOutput{block:false}` / 子会话目录 | `list_agents` | `list_agents` |
| 停止 | `TaskStop{task_id}` | `close_agent` / `interrupt_agent` | `interrupt_agent`（默认关闭） |
| 续接 | `SendMessage{to,message,summary}`，`queued`/`steered`/`resumed_background` | `send_input` / `resume_agent` / `followup_task` | `send_message` |
| 结果回传 | `<task-notification>`（task-id/tool-use-id/output-file/status/summary/note/result/usage） | 父轮收到完成事件 | 完成通知自动送达 |

并发：ZCode 通用工具调度 `DEFAULT_MAX_CONCURRENCY = 10`，workflow 另有可配置 `max_concurrency`（无上限，≥1）；codex `max_concurrent_threads_per_session` 可配置且 ≥1；DSH 未声明固定上限。**没有任何一家把并发写死为固定小数。**

## 3. 本项目采用映射

| 参考机制 | 本实现 | 差异 |
| --- | --- | --- |
| `spawn_agent` / `Agent`(后台) / `subagent` | 平台工具 `subagent`，立即返回 `{status:"async_launched", agentId}` | 无 |
| `wait_agent` / `TaskOutput` | `wait_subagent{agentIds?,timeoutMs?}`，默认 30000ms、上限 600000ms；超时只返回快照、不停止 | 无 |
| `list_agents` | `list_subagents` | 无 |
| `close_agent` / `TaskStop` | `stop_subagent{agentId}` | 无 |
| `send_input` / `SendMessage` / `send_message` | `send_message{agentId,message}`：运行中排队，结束后按 CLI 原生会话引用续接 | grok 无原生引用，明确拒绝续接 |
| `<task-notification>` | `format_task_notification`：`task-id`/`status`/`summary`/`result`/`tokens`/`duration_ms` | 简化字段，不含 output-file 与 note |
| 完成通知注入 | 每轮模型请求前注入尚未通知的终态；父轮准备结束时若仍有运行中子代理，先等待它们完成再继续一轮 | 强于「可能丢通知」 |
| 无进展提醒 | **未实现**（ZCode 每 15 分钟起倍增、上限 4 小时，只报告不杀） | 登记为后续增量 |
| 子代理再派生子代理 | 禁止（平台 runtime 不递归；CLI 自身能力由其权限决定） | 与三家一致 |

## 4. 关键取舍

1. **同步工具的局限**：本项目平台工具循环是「模型 → 工具 → 模型」，所以派发必须异步，否则单个子代理会阻塞父轮；这也是抄三家的直接原因。
2. **超时**：`timeoutSec`（默认 300s）是子代理硬超时，与 ZCode 后台「不硬杀、只提醒」不同；原因是本实现的子代理是 CLI 子进程，缺少 observer 式进展检测，硬超时是唯一的失控兜底。默认值可由模型调大到 1800s。
3. **通知注入时机**：注入为 `ChatMsg::User` 并显式标注「系统消息，不是用户新指令」，避免模型把后台结果误当用户新需求（ZCode 用 `<task-notification>` XML 块表达同一语义）。
4. **续接能力**：claude 取 `system.session_id`/`result.session_id`，codex 取 `thread.started.thread_id`，grok 的 `end.sessionId` 虽解析但不支持续接（CLI 单轮）。
5. **容量**：并发上限沿用 ZCode 调度器的 10，作为资源保护而非臆定；超出时明确报错并提示先 wait/stop。

## 5. 未验证

- 真实 claude/codex/grok 的异步派发、`wait_subagent` 阻塞与续接、`send_message` 恢复三条链路；
- UI 多行子智能体状态与通知呈现；
- 引擎崩溃后注册表丢失的行为（本实现注册表在内存，进程重启后子代理记录消失，与 CR-062 既有边界一致）。
