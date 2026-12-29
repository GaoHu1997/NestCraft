# LLD-CR213：任务编排模板管理与任务行操作实现方案

- 关联：[CR-213](../PRD/CR-213-任务编排模板管理与任务行操作.md) · [FEAT-031](../Plan/Feature/FEAT-031-流程编排与定时触发.md) · [STORY-170 AC-64～71](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr213) · [UI-CR213-v1](../UI/文档/UI-CR213-任务编排模板管理与任务行操作.md) · [DB-CR213](../DB/DB-CR213-任务模板数据设计.md)。
- 授权：2026-12-29 用户回复「授权编码」；仅实现 CR-213 范围，不发布、不提交、不修改版本号。工作区已有 CR-214 等并行改动，编辑时保留其内容。

## 1. 架构与边界

- 后端新增 `commands/orchestration/template.rs`：模板持久化、项目/全局可见性、安全裁剪、预览哈希校验、从模板创建任务、任务复制/软删除辅助；命令注册在 `orchestration/mod.rs` 与 `lib.rs`。
- 数据存 SQLite 新增表 `orchestration_template`，`orchestration_flow` 增量 `templateId`、`deletedAt`（见 DB-CR213）。既有 `orchestration_flow` 草稿、版本、运行、事件、定时结构不改语义。
- 前端 `OrchestrationPanel` 增加极窄双菜单、模板管理页、任务行菜单；新建弹窗模板卡片改为下拉框；任务头部复制按钮移除。模板管理组件放在 `src/modules/orchestration/TemplateManager.tsx`，API 在 `src/modules/orchestration/api.ts`，类型在 `types.ts`，样式新增 `cr213.css`。
- AI 侧栏：新增只读平台工具 `orchestration_template_draft` 生成预览（不写库）；会话工具结果由 `src/modules/chat/TemplateDraftCard.tsx` 展示名称、范围、步骤和跨项目提示；用户点击确认后调用 `orchestration_template_confirm_preview` 保存模板。工具调用不创建或运行任务。

## 2. 安全裁剪（复制任务、创建模板、套用模板共用）

`sanitize_definition` 对 `FlowDefinition` 深拷贝后：

1. 开始节点重置 `trigger=manual`，删除 `cron`、`nextPlannedAt`、`enabled` 等定时启用字段；其余安全调度参数保留默认值。
2. 递归移除项目绑定与运行态字段：`requirementSource`、`sourceFiles`、`sourcePaths`、`sourceManifest`、`manifestHash`、`snapshotId`、`sourceHash`、`baselineHash`、`candidateHash`、`projectId`、`projectRoot`、`rootUri`、`rootPath`、`workspaceRoot`、`workingDirectory`、`cwd`、`credentials`、`apiKey`、`token`、`secret`、`password`、`passphrase`、`privateKey`、`env`、`environment`、`mcpConfig`、`mcpServers`、`sessionId`、`runId`、`taskId`、`executionTaskId`、`attemptId`、`artifact`、`artifacts`、`logs`、`messages`、`approvals`、`history`、`runs`、`run`、`snapshot`、`publishedVersionId` 等。`inputFiles` 清空为 `[]`。
3. 字符串值做有限脱敏：Bearer 后续 token、常见密钥前缀（`sk-`/`ghp_`/`github_pat_`/`xoxb-`/`AKIA` 等）与本地绝对路径（盘符路径、常见用户目录路径）替换为占位符。提示词保留可复用指令正文；不声称穷尽所有秘密，正式保存前仍提示用户核对。
4. 校验使用 `flow::validate` 的结构性错误子集（与草稿保存一致），允许模板保留未配置完的节点供后续编辑；名称 1～100 字，说明 ≤2000 字，定义 JSON 上限 2 MiB。

## 3. 后端命令与契约

| 命令 | 输入 | 输出 / 行为 |
| --- | --- | --- |
| `orchestration_template_list` | `projectId` | 当前项目可见模板摘要（项目模板 + 全局模板），含 `steps`、`direction`、`nodeCount` |
| `orchestration_template_get` | `projectId, templateId` | 模板详情（含 `definition`）；项目模板跨项目访问返回不存在 |
| `orchestration_template_save` | `{projectId?, scope, id?, name, description?, definition?}` | 新建或编辑；编辑不允许改 `scope`/所属项目；全局模板 `projectId` 存 NULL；重名返回可读错误 |
| `orchestration_template_delete` | `projectId, templateId` | 校验可见性；有启用定时或活动运行的任务引用时拒绝；删除模板行，不改任务 |
| `orchestration_template_confirm_preview` | `{projectId?, payload:{name,scope,description,steps,definition}, previewHash}` | 重新计算规范化 payload 哈希；不一致返回「预览内容已变化，请重新生成预览」；校验通过后保存 |
| `orchestration_flow_create_from_template` | `{projectId, scope, templateId, name}` | 读取可见模板 → 安全裁剪 → 新建独立流程，写 `templateId`；不复制运行/版本/事件/定时 |
| `orchestration_flow_delete` | `projectId, flowId` | 有活动运行或启用定时时拒绝；否则软删除 `deletedAt`、停用定时、追加 `flow_deleted` 事件 |
| `orchestration_flow_duplicate` | `projectId, flowId` | 读取源流程 → 安全裁剪 → 新 ID/名称「副本」唯一化 → 新流程 `templateId=NULL`、手动执行、无运行记录 |

权限：全部命令经 `store::project` 校验项目存在与类型；项目模板按 `projectId` 隔离，全局模板任一项可读写同一行；模板/任务命令不改变 `orchestration_authorization`，运行仍走既有执行授权。

## 4. 前端交互

- `OrchestrationPanel` 外层加 `orch213` 类与极窄 rail（58px，≤720px 50px）：两项「任务编排」「模板管理」，`aria-current` 标记；切换保留草稿与选中任务。模板管理模式隐藏任务列表，主区渲染 `TemplateManager`。
- 新建弹窗：`<select>` 默认 `""`（无模板）；optgroup 内置起点（正向开发、逆向整理、重构前重大问题分析）、项目模板、全局模板；无模板调用 `flowTemplate("blank")`；内置调用既有 `flowTemplate`；自定义模板调用 `flowCreateFromTemplate`。`openNew` 与入口重置默认无模板，既有任务不变。
- 模板管理：项目模板、全局模板、内置只读起点三组；新建/编辑弹窗（名称、说明、范围、起点）；删除确认与阻止删除提示；全局模板提示任一项目可管理同一份。
- 任务行：`visibleList` 每行右侧「⋯」菜单（复制任务 ID、复制任务、创建为模板、删除任务），仅对编排流程行提供；点击外部/Escape 关闭；菜单目标固定为该行 `flow.id`。删除需确认，运行中/已启用定时显示后端拒绝原因。
- 顶部任务名称后的复制按钮删除。
- AI 预览卡片：`MessageList` 对 `orchestration_template_draft` 的 tool_result 解析 JSON；卡片展示名称、范围、说明、步骤、全局提示与警告；「确认保存」按钮调用 `orchestration_template_confirm_preview` 并显示成功/失败；取消不发请求。工具输出仅是预览，不写模板。

## 5. 验证计划

- 后端新增 `template_tests.rs`：项目隔离、全局共享与编辑、删除保护、安全裁剪（cron/inputFiles/requirementSource/secret）、复制独立、软删除过滤、预览哈希篡改拒绝、从模板创建。
- 前端 `npm run build`（含 `tsc --noEmit` + Vite）；隔离脚本 `scripts/verify-cr213-software.mjs` 或 esbuild 组件验证覆盖下拉默认无模板、rail 切换、模板管理 CRUD、行菜单四项与顶部复制移除、AI 预览确认保存。
- 设计对照：使用 UI-CR213-v1 与正式软件同视口截图核对；滚动条沿用共享规则，按 UI-SCROLL-001 动态验证。
- 不执行真实模型调用/发布/提交；AI 工具通过后端单元与前端卡片模拟结果验证。

## 6. 未决与风险

- 模板保存前安全裁剪为有限规则，不能保证识别所有敏感文本；正式产品应结合用户预览确认与后续敏感信息扫描增强。
- 任务删除采用软删除保留历史以满足既有不可变账本触发器；与设计原型中“运行记录一并移除”的演示文案有差异，正式界面文案改为「任务将从列表移除，历史运行记录保留用于追溯」并在报告中登记。
- AI 工具预览在会话中展示与确认依赖平台/CLI 工具结果能回到当前会话；工具本身只读，确认保存由宿主 UI 调用普通 Tauri 命令完成。
- 工作区并行 CR-214 改动可能继续修改 `OrchestrationPanel`/`templates.ts`；本实现保留其重构前分析模板，不做回退。
