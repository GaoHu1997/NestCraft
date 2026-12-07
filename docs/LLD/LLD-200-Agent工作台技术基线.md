# LLD-200：Agent 工作台技术基线

## 1. 总体架构

- 桌面壳：Tauri 2（Rust 宿主 + WebView2）。
- 前端：React 18 + TypeScript + Vite，按 projects/chat/git/editor/servers/knowledge/settings 分模块。
- 后端：Rust commands 暴露 IPC，SQLite（WAL）保存项目、会话、供应商、知识库、服务器和任务状态。
- 外部执行：CLI 子进程（Codex/Claude/Grok）、MCP 工具、SSH/SFTP、模型 HTTP/SSE。

## 2. 主要数据流

1. 前端通过 `window.__TAURI_INTERNALS__.invoke` 调用命令。
2. 宿主校验参数、项目绑定和路径边界，再访问数据库或文件。
3. 模型请求由宿主发起，流式事件通过 Tauri channel 回传前端。
4. 需求实体以 Markdown front matter 为源，扫描后形成派生树。
5. 逆向分析先冻结源码路径清单，再按只读工具分页读取，最后提交语义候选。

## 3. 关键接口

- 项目：`create_project`、`update_project`、`list_projects`。
- 需求：`read_requirements`、`read_requirement_sources`、需求文档读写工具。
- 会话：`chat_session_create`、`chat_send`、会话历史与统计命令。
- 模型：`provider_save`、`provider_list`、`model_candidates`。
- 逆向：`reverse_analysis_preview`、`reverse_analysis_start`、`reverse_review_list`。
- 文件：`fs_list_dir`、`fs_read_file`、`fs_write_file`。

## 4. 安全与边界

- 所有文件路径经过规范化与根目录校验，拒绝链接、重解析点和越界路径。
- 密钥保存在受管秘密文件中，数据库只保存引用和掩码。
- 模型分析与工具调用按项目、会话和执行范围隔离。
- 服务器高危命令进入审批状态，审批记录与执行结果分离保存。

## 5. 性能与可靠性

- 大目录按层分页，超大文档按段只读，避免一次加载整库。
- SQLite 使用 WAL，写入使用事务，启动时恢复中断任务。
- 更新下载分块写入并校验 SHA-256，失败保留当前版本。

## 6. 已知限制

- 本基线不承诺所有历史需求文档都能自动结构化。
- 纯源码逆向只能推断可观察行为，不能恢复未实现的业务意图或历史批准记录。
- 不同 CLI 的权限档位能力由各自适配器维护，必须在使用前校验。
