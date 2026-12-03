# DB-200：Agent 工作台数据基线

## 1. 存储

- 引擎：SQLite，WAL 模式。
- 位置：应用数据目录 `data/db/workbench.db`，冒烟模式使用独立 `workbench-smoke.db`。
- 迁移：启动时按版本执行，失败保留原库并记录日志。

## 2. 核心实体

| 实体 | 关键字段 | 约束 |
| --- | --- | --- |
| project | id, name, type, rootUri, owner, description, tagsJson | name 唯一；type 为 code/work；rootUri 为可访问目录 |
| chat_session | id, projectId, runner, title, createdAt, updatedAt | 绑定项目；runner 标识执行器 |
| chat_message | id, sessionId, role, content, status, createdAt | 按会话排序；终态不可重复写入 |
| provider | id, name, protocol, apiMode, disabled | protocol 为 openai/anthropic |
| provider_endpoint | id, providerId, protocol, baseUrl, enabled | 同一供应商可有双协议端点 |
| provider_key | id, providerId, secretRef, masked, protocol, modelsJson | 仅保存秘密引用与掩码 |
| model | id, providerId, modelId, contextWindow, maxTokens, effortsJson | 同一供应商内 modelId 唯一 |
| knowledge_library | id, name, rootUri, createdAt | 目录必须可读 |
| knowledge_grant | libraryId, projectId, permission | 项目授权唯一 |
| server_host | id, name, host, port, username, authRef | 凭据只保存引用 |
| execution_task | id, projectId, featureId, storyId, state, attempts | 状态机驱动；保留尝试记录 |

## 3. 需求数据

需求实体不单独建表，以 `docs/Plan/{Epic,Feature,Story}/*.md` 为源。平台读取 front matter 的 id/type/parent/status/owner/title/summary，构建派生树。编号冲突或父项缺失作为错误呈现，不自动改写文件。

## 4. 一致性与回退

- 项目、任务、授权写入使用事务。
- 删除知识库授权不影响源文件；删除项目不删除用户目录。
- 数据目录迁移先复制校验，失败保留原目录。
- 数据库升级失败时保留备份并阻止继续写入。
