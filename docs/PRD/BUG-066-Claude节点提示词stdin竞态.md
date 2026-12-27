# BUG-066：Claude 节点提示词 stdin 管道竞态导致文档节点随机失败（cli_exit_code=1）

- 类型：缺陷修复（编排执行／CLI 启动）；日期：2026-12-26（Asia/Shanghai）。
- 来源与确认依据：用户反馈「flow-58e8a2776c3e45ddb4bcb7fffb9a1bad 这个重试了还是报错」。该 flow 为项目 `broker`（源码根 `D:\work\Trust.Service.Broker`）的逆向流程 `reverse@6`。
- 关联：FEAT-031／STORY-170（统一正逆向编排）、CR-204（从失败节点续跑与节点工具网关环境修复）。
- 状态：已定位并修复源码（`chat.rs`、`runtime.rs`），`cargo check --lib --offline` 通过；真实桌面复跑与用户验收未执行；未重新打包或替换便携版。

## 现象（来自便携版数据库 `orchestration_run`／`orchestration_node_run`）

flowrun `flowrun-cc6951ad9c36436d94083f6a9ea34d97`（flow `flow-58e8a2776c3e45ddb4bcb7fffb9a1bad`，trigger manual，最终 `failed`）：

- `scan`、`evidence-interaction`、`evidence-service`、`evidence-integration`、`extract`、`ui` 首轮成功；`db` 首轮因模型输出 JSON 校验失败（`reverse_document_invalid：invalid type: string "notApplicable", expected struct Document`），第 2 次尝试成功。
- `prd`、`lld` 三次尝试（首轮、2 次重试）均在 5～6 秒内失败，原因均为 `exec_failed：CLI未返回有效完成帧或执行失败，请查看模型配置并重试；cli_exit_code=1`，`orchestration_usage` 无 token 记录（未进入模型调用）。
- 失败后 `documents-fork` 已判 pass，但 `documents-merge`、`end` 因等待 `prd`／`lld` 阻塞，整次运行 `failed`。所以用户点重试仍报错：重试只是重新遇到同一个 CLI 启动失败。

## 根因

- 便携版登记的 Claude CLI 为 `D:\devlop\node-v24.8.0\claude.cmd`（@anthropic-ai/claude-code 2.1.357）。
- 编排 `process()` 启动 claude 时把提示词写入子进程 stdin 后立即关闭写端；Claude Code 2.1.357 在 Windows 上读取管道 stdin 存在竞态：偶发等 3 秒后输出
  `Warning: no stdin data received in 3s, proceeding without it. … Error: Input must be provided either through stdin or as a prompt argument when using --print`，以退出码 1 结束、stdout 无任何 JSON 帧。
- `safe_error` 未匹配到已知关键词，归类为通用 `exec_failed：CLI未返回有效完成帧或执行失败…` 并追加 `cli_exit_code=1`，原 stderr 被折叠，表面看像模型配置问题；实际与模型、供应商、额度无关。
- 独立复现（同一 CLI 版本、同一模型/供应商配置、隔离 `CLAUDE_CONFIG_DIR` 与 `--settings`）：最小提示词「只回复 OK」3 次中 1 次同样失败；`prd` 提示词多次测试随机成功/失败；改为 `-p <prompt>` 命令行参数后 5/5 成功。因此这是 CLI stdin 竞态而非提示词内容或 `prd`／`lld` 节点特有配置问题。

## 修复

- `src-tauri/src/commands/chat.rs`：
  - `CliLaunch::Orchestration`／`OrchestrationBroker` 增加 `prompt_arg: Option<&'a str>`；claude 分支在提供时以 `-p <prompt>` 传入，否则保持原 `-p`（stdin）语义。
  - 新增 `claude_native_binary`：当登记路径是 `.cmd`／`.bat` 垫片且 `node_modules\@anthropic-ai\claude-code\bin\claude.exe` 存在时直接启动原生 exe，规避 cmd.exe 8191 字符命令行限制。
- `src-tauri/src/commands/orchestration/runtime.rs`：
  - 非评审（`!review_only`）的 claude 调用，提示词字符数 ≤ `CLAUDE_PROMPT_ARG_MAX_CHARS = 28000`（CreateProcess 32767 上限留余量）时通过 `prompt_arg` 传入并不再写 stdin；超长提示词与评审通道保持 stdin。
- 未改提示词、模板、模型／供应商配置、节点状态机、错误分类文案或数据库。

## 验证

- `cargo check --lib --offline` 通过（2026-12-26）。
- 隔离 CLI 实测：`claude.exe -p <prompt> …` 5/5 成功进入流式输出；stdin 方式复现随机 `no stdin data`。
- 未执行：真实 Tauri／WebView2 界面点击「从失败节点续跑」、重建便携版后的端到端复跑、用户验收。

## 恢复与后续

- 需要以含本修复的构建替换便携版 `NestCraft.exe` 后，在运行详情对 `flow-58e8a2776c3e45ddb4bcb7fffb9a1bad` 使用「从失败节点续跑」：已成功的 scan／三槽取证／extract／ui／db 保留，仅重跑 prd、lld、documents-merge、end。
- `db` 首轮的 `notApplicable` 结构错误属模型输出格式问题，重试已成功，不在本缺陷修复范围。
