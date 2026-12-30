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

<a id="cr220"></a>
## 7. CR-220 增量：任务与模板管理样式调整（2026-12-30，已授权编码并实现）

- 关联：[CR-220](../PRD/CR-220-任务编排与模板管理样式调整.md) · [STORY-170 AC-STORY-170-CR220-01～11](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr220) · [UI-CR220-v1](../UI/文档/UI-CR220-任务与模板管理样式调整设计.md) · [DB-CR213 §4](../DB/DB-CR213-任务模板数据设计.md#4-cr-220-增量默认全局模板初始化标记2026-12-30已授权编码并实现)。状态：用户 2026-12-30 回复「授权编码」后已实现正式前后端；正式组件隔离验证 77/77、0 页面错误、29 图，`npm run build` 通过，待真实 Tauri/WebView2 与用户验收（[REPORT-CR220-软件实现验证](../Test/REPORT-CR220-软件实现验证.md)）。
- 设计阶段证据：`docs/UI/orchestration-cr143/cr220.css`、`app.js`（增量）、`index.html`（加载 `cr220.css`）；唯一入口仍为 `docs/UI/仿真原型UI.html?design=orchestration`。设计验证见 [REPORT-CR220-设计验证](../Test/REPORT-CR220-设计验证.md)。

### 7.1 影响模块与边界

| 对象 | 正式实现位置（计划） | 变更要点 |
| --- | --- | --- |
| 任务行选中与 `⋯` | `src/modules/orchestration/OrchestrationPanel.tsx`（行 DOM）、`cr213.css`（行样式） | 行容器 `.orch213-task-row` 作为选中底色/圆角承载；`⋯` 绝对定位在行内右侧（或行内 flex 但行容器统一底色）；默认 `opacity:0`，仅 `:hover` / `:focus-within` / `[aria-expanded="true"]` 显示，选中本身不再强制显示；名称右侧预留按钮宽度防止显隐抖动；窄屏/`hover:none` 常显。 |
| 运行记录列表 | `RunView.tsx`（或新增 `RunListView.tsx` 由 `OrchestrationPanel` 在 `view==="run"` 且未选运行详情时渲染）、`cr143-run.css`／`cr220.css` | 用 `api.runList(projectId, flowId)` 取该任务全部运行摘要，按 `startedAt ?? createdAt` 倒序（稳定排序），渲染列表列：运行序号（`runs.length - index`）、状态、开始时间、耗时（`endedAt - startedAt`，活动/未知显示 `—`）、节点进度（`completed / total`）、操作「详情」。`selectRun(id)` 进入既有详情，`返回运行记录` 清除 `runId` 回列表；原工具栏 `<select aria-label="选择运行记录">` 在任务内视图移除（跨流程筛选入口保留其用途或按设计简化）。运行触发后新 run 进入详情并排列表首位；加载/失败/空态沿用现有 `cr143-run-empty` 与错误提示。 |
| 标题自适应与状态标记 | `OrchestrationPanel.tsx` 标题输入、`cr143.css`／`cr220.css` | 移除 `style.width = min(32, max(10, len+1))em` 固定最小占位；使用隐藏测量元素或 Canvas `measureText` 取同名文本实际像素宽度，设置 `width = ceil(textWidth) + 2px`（长名封顶：既有 max-width 65% 或可用宽度），输入时即时更新；标题行（`.orch143-title-row`）内状态徽标与标题间距统一 8px；`latestStatus` 从说明行移至标题后（或保留说明行时不显示重复状态），确保运行/列表/编辑三个视图一致。标题只读态（运行详情）移除最小宽度。 |
| 模板图标 | `OrchestrationPanel.tsx` 极窄菜单 `模板` 按钮、`cr213.css` | 以 24×24 viewBox 内联 SVG（`stroke="currentColor"`、`stroke-width="1.6"`、`linejoin/linecap="round"`、`fill="none"`）替代 `▤` 字符：前层方框 `rect x≈4.8 y≈8.2 width≈12.2 height≈12.2`；内嵌菱形 `M10.9 10.7 L14.3 14.3 L10.9 17.9 L7.5 14.3 Z`；后层旋转方框露出路径 `M7.6 7.4 L10.2 3.2 L20.2 6.8 L17.4 14.5`（可按实现微调，保持语义与参考图一致）。任务行菜单「创建为模板」复用同一组件/图标。无第三方 SVG 资产引入。 |
| 模板管理单列表 | `TemplateManager.tsx`、`cr213.css`／`cr220.css` | 移除三组 `orch213-tpl-group` 渲染；合并 `projectTemplates` 与 `globalTemplates`（含正向开发、逆向整理、重构前重大问题分析三个既有全局模板）为单一 `orch213-tpl-table`，表头「模板名称 / 模板类型 / 模板描述 / 操作」；模板类型仅「项目」/「全局」两类，不存在内置类型或只读内置组；类型列渲染「项目」/「全局」标签；行内描述单行/两行截断，title 显示完整；操作列默认隐藏 `.orch213-tpl-more`，`:hover` / `:focus-within` / `[aria-expanded="true"]` 显示，点击弹出该行菜单（查看/编辑/复制/删除）。窄屏改为卡片行（首行名称+类型+`⋯`，次行描述），操作按钮常显。 |
| 模板操作菜单 | `TemplateManager.tsx`、`OrchestrationPanel.tsx` | **查看**：只读 `Modal`（名称、类型、起点类型、说明、流程步骤；无保存按钮）。**编辑**：沿用现行编辑弹窗（范围锁定）。**复制**：打开新建模式预填对话框（名称「原名 · 副本」，说明同源，范围默认项目模板可改，复制安全 `definition` 中节点/连线/提示词，ID 新生成）；调用既有保存接口，不继承任务身份/运行记录/日志/产物/审批/凭证/定时；原模板不变。**删除**：沿用现行二次确认与运行中/启用定时阻止删除；所有全局模板统一按全局模板规则管理，无特殊保护或只读例外。 |
| 既有全局模板 | `templates.ts`／`template.rs`（种子或查询映射）、`OrchestrationPanel.tsx` 新建下拉 | 用户已澄清「没有普通全局和内置全局，之前是因为没有设计入口」：模板只有项目／全局两类，正向开发、逆向整理、重构前重大问题分析即全局模板。下拉移除「内置起点」optgroup 并归入「全局模板」分组，仍可用原 `flowTemplate` 构建对应流程；模板列表与下拉数据来源统一为模板行。实现时可将这三项作为 `orchestration_template` 的 scope=global 默认行或等价稳定映射；不得复制到各项目产生副本，不改历史任务与已保存流程；对既有 `flow.templateRef`/默认模板标识的兼容属技术方案，见 §7.4。 |
| 新建下拉 | `OrchestrationPanel.tsx`、设计原型 `templateSelectOptions` | 保持 `无模板` 默认；optgroup 仅 `项目模板 · {项目名}` 与 `全局模板`（正向开发／逆向整理／重构前重大问题分析即全局模板，归入全局）。 |
| 滚动条 | `cr220.css`／`cr143-run.css`／`cr213.css` | 新增运行列表滚动容器 `.run-list-view`（或等价类）沿用 `useStableOverflowGutter` / `UI-SCROLL-001` 700ms 规则；模板管理滚动容器 `.orch213-templates`、任务列表与弹窗沿用；不得用 `overflow:hidden` 或隐藏滚动条禁用滚动。 |

### 7.2 数据与兼容

- 数据实现：无既有表列变更、无用户数据迁移；新增仅内部迁移标记表 `orchestration_template_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`（`CREATE TABLE IF NOT EXISTS`，不存业务数据），详见 [DB-CR213 §4](../DB/DB-CR213-任务模板数据设计.md#4-cr-220-增量默认全局模板初始化标记2026-12-30已授权编码并实现)。运行列表复用 `orchestration_run_list` 返回的 `RunSummary`（`id/projectId/flowId/name/versionNo/trigger/status/startedAt/endedAt/completed/total`），模板列表复用 `orchestration_template_list`。正向开发、逆向整理、重构前重大问题分析作为 `scope='global'` 默认行一次性写入：新增命令 `orchestration_template_seed_defaults`（`template::seed_defaults`），仅当标记 `defaults.cr220.v1` 不存在时执行，同 id 或同名全局模板存在则跳过、不覆盖用户模板，写标记后返回；删除后不恢复，编辑与普通全局模板同一路径。新建下拉移除「内置起点」分组，这三个选项归入「全局模板」。
- 兼容：既有 `flow.templateRef`/`templateVersion`（含 reverse@7/8、refactor-assessment@1）与运行快照不改；本次只改变入口呈现与列表读取方式；旧任务与历史运行保留。

### 7.3 验证计划（授权后）

- 前端构建 `npm run build`；组件隔离脚本覆盖：任务行选中整行与 `⋯` 悬浮显隐、运行列表倒序与 `详情`→返回→列表、标题宽度/8px 间距、模板图标 SVG 结构、模板单列表四列与类型标签（模板仅项目／全局两类，既有全局模板统一呈现）、操作菜单四项及查看/编辑/复制/删除流程、新建下拉分组、UI-SCROLL-001 动态三态（`.templates`/`.run-list-view`）。
- 设计/软件同视口（1440×900、1100×700、390×844；浅/深色）成对截图与动态证据，记录差异；真实 Tauri/WebView2 与真实运行数据、既有全局模板初始化/兼容方案验证单列。

### 7.4 未决项与风险

1. 用户 2026-12-30 已澄清「没有普通全局和内置全局，之前是因为没有设计入口」：模板只有项目／全局两类，正向开发、逆向整理、重构前重大问题分析即全局模板，统一开放查看/编辑/复制/删除，无内置只读或不可删除的保护。实现采用「前端按当前能力生成默认定义、后端一次性写入 `scope='global'` 行 + `orchestration_template_meta` 标记」；相同 id/同名全局模板存在时跳过不覆盖，删除不恢复。对真实旧库数据与能力读取失败时序的兼容仍需桌面验收核对。
2. 运行列表的耗时、节点进度等补充列依赖既有 `RunSummary` 已返回字段，若后端摘要字段不完整需在实现阶段补齐只读投影，不新增写接口。
3. 模板「查看」的流程步骤来自模板定义节点标题（或正向／逆向／重构前分析模板的固定步骤），只读展示不等同于编辑画布。

### 7.5 正式实现记录（2026-12-30，已授权编码）

- 前端：`OrchestrationPanel.tsx`（标题 Canvas 测宽＋8px 状态徽标、任务行样式接入、`TemplateIcon`、`runViewNonce` 使再次点击运行记录回列表、能力就绪后调用 `templateSeedDefaults` 并重载模板、下拉仅项目/全局两组）；`RunView.tsx`（任务作用域且未指定 `runId` 时历史倒序列表、列字段、详情面包屑与「← 返回运行记录」、任务作用域移除旧运行选择下拉、刷新不自动打开最新运行）；`TemplateManager.tsx`（单列表四列、悬浮 `⋯` 四项菜单、查看只读弹窗、编辑/复制/删除、加载/空态）；`cr220.css`（行、标题、运行列表、图标、模板列表/菜单/查看弹窗、1100/720 响应式）；`types.ts` 新增 `DefaultTemplateInput`；`api.ts` 新增 `templateSeedDefaults`。
- 后端：`template.rs` 新增 `DefaultTemplateInput`、`seed_defaults`（幂等一次性、同 id/同名跳过、校验/裁剪、标记）；`store.rs` 新增 `orchestration_template_meta`；`mod.rs` 注册 `orchestration_template_seed_defaults`；`lib.rs` 加入调用表；`template_tests.rs` 新增 2 项初始化/删除/同名保护测试（因既有 `fs_ops.rs` 测试编译错误未运行）。
- 验证：见 [REPORT-CR220-软件实现验证](../Test/REPORT-CR220-软件实现验证.md)：`node scripts/verify-cr220-software.mjs` 77/77、0 页面错误、29 图；`npm run build` exit 0；CR-214 UI 入口临时适配回归 6/6、0 页面错误；`cargo check --lib --tests --offline` 库目标通过、测试目标因既有无关 `fs_ops.rs:438-439` 类型错误未通过，Rust 单测未执行。
- 未验证：真实 Tauri/WebView2、真实 SQLite 首启与旧库兼容、真实运行数据、真实模型/CLI 与用户验收；正式模板管理头未加设计原型的「让 AI 创建模板」按钮（CR-213 既有实现差异保留）。

<a id="bug078"></a>
## 8. BUG-078 修复：SCHEMA_VERSION 递增以创建缺失表（2026-12-30，已授权修复代码 · 仅静态检查通过 · 未构建 exe）

- 关联：[BUG-078](../PRD/BUG-078-既有数据库跳过迁移导致模板管理缺少三个默认全局模板.md) · [STORY-170 AC-STORY-170-BUG078-01～05](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug078) · [DB-CR213 §5](../DB/DB-CR213-任务模板数据设计.md#bug078) · 联动 [DB-CR222 §2](../DB/DB-CR222-运行节点执行器覆盖数据设计.md#2-迁移与回退)。
- 问题：§7.2 与 DB-CR213 §4 记录 CR-220「无 `SCHEMA_VERSION` 变更」，但 `orchestration_template_meta` 只写在 `store::ensure_schema` 中；`db.rs` 的迁移按 `PRAGMA user_version` 门控，v0.0.21 起的既有库已是 `user_version=6`、代码 `SCHEMA_VERSION=6`，启动跳过迁移，导致建表与 `orchestration_template_seed_defaults` 全部失败，三个默认全局模板未写入模板管理。同一遗漏还使 CR-222 的 `orchestration_run_node_executor` 在既有库缺失。
- 修复实施（用户「授权修复，但是不要重构exe,我后面自己重构」后已改代码）：`src-tauri/src/db.rs` 将 `SCHEMA_VERSION` 由 6 递增为 7，并在注释注明本次新增表；既有 v6 库下次启动时执行一次完整幂等迁移（`store::ensure_schema` 创建 `orchestration_template_meta`、`orchestration_run_node_executor` 及既有全部 `IF NOT EXISTS`/带列检查的 DDL），随后写 `user_version=7`。迁移完成后前端既有 `templateSeedDefaults` 初始化流程写入三条全局模板并刷新列表；同 id／同名跳过、标记已存在不重写、删除后不恢复（延续 CR-220 规则）。新增回归单测 `db::tests::bug078_schema_version_bump_creates_missing_orchestration_tables`（模拟 `user_version=6` 旧库，断言迁移后两表存在、`6 < SCHEMA_VERSION`、重复迁移幂等）。
- 实际验证：`cargo check --lib --offline` 通过（exit 0，43.52s）；`git diff --check -- src-tauri/src/db.rs` 通过；`cargo test --lib bug078 --offline` **未执行**（lib test 目标存在既有无关 `fs_ops.rs:438-439` E0308 测试编译错误，未改他人文件）；按用户指示未构建／未替换 exe，未执行前端构建、真实旧库升级与界面验证。
- 不改范围：不改 `store::ensure_schema` 表定义、不改前端组件/API/模板定义、不改 `UI-CR220-v1` 设计与文案、不新增滚动容器、不恢复用户已删除模板、不重写既有任务与运行数据。
- 回退：仅结构迁移，旧版本程序忽略新增表；如需回退保留数据库备份即可，无用户数据改写。下一步由用户自行重构 exe 后首次启动旧库完成迁移与默认模板写入，并核对模板管理三条全局模板、新建下拉与既有 15 条任务；核验后回写报告。

<a id="cr228"></a>
## 9. CR-228 增量：模板流程编辑与结果产物清单（2026-12-30，已授权实现并集成／部分验证／待验收）

用户在收到设计交付后于2026-12-30回复「授权编码」，本节正式实现已集成，采用UI-CR228-v1.1（主体v1＋编码前补读取／保存／权限状态及同进程恢复）。[工作包](WP-CR228-FEAT031-模板流程编辑与交付物清单.md)列明唯一Feature、AC、文件范围与滚动义务；[软件报告](../Test/REPORT-CR228-软件实现验证.md)记录部分验证及未解决视觉偏差V-CR228-01～03，当前只交付代码，非全部AC完成。

- 关联：[CR-228](../PRD/CR-228-模板流程编辑与结果产物清单.md) · [STORY-170 AC-STORY-170-CR228-01～08](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr228) · [UI-CR228-v1](../UI/文档/UI-CR228-模板流程编辑与结果产物清单设计.md)。归属仍为 EPIC-010／FEAT-031；依据为用户 2026-12-30 直接要求编辑／复制流程及注明产物位置与结果清单。设计阶段尚无正式编码授权的历史结论保留于原[设计验证](../Test/REPORT-CR228-设计验证.md)；当前以本变更新授权为准，不继承或扩大 §4／§7 或 CR-227 的授权。

### 9.1 方案与边界

1. 模板管理编辑／复制直接复用现行任务流程画布与节点配置抽屉，支持现有节点／连线增删、串并行／依赖、提示词、CLI／模型、输入／输出；名称、说明、范围降为辅助折叠设置，不另造元数据主编辑器。保留现行结构校验、模板安全合同及 CR-227 模板行 `⋯` 常显。
2. 编辑从模板定义建立独立可变草稿，范围锁定；全局模板持续提示保存影响所有项目后续选择、不回写已有任务。复制先深拷贝安全定义为未保存草稿，默认当前项目，可改全局；新 ID 仅在成功保存时生成。仅显式保存提交，抽屉关闭不提交；取消／离开确认放弃，保存失败保留完整图与编辑上下文。沿用安全裁剪，不继承运行、实际产物、凭证、审批或已启用定时；编辑仅成功保存时更新目标模板，复制不改原模板，两者不回写已有任务与历史，模板编辑不提供运行／定时启用按钮。
3. 产出节点配置交付物名称、类型、目标位置及最终／内部中间属性；结束／结果汇总节点按来源关联派生清单，显示名称、类型、来源、预期位置／实际位置和状态，不重复手填。文件使用授权根下相对位置，模型使用真实库内实体定位；不展示敏感绝对路径，不为位置展示改变报告／模型存储。
4. 设计态只给预期清单并标尚未运行；运行态只采用本次运行／节点尝试回执。已生成、未生成、失败、不适用须有依据；读取中／失败／无回执不得假装空清单或成功。无产物明确暂无，缺位置明确未提供；预期位置不得冒充实际位置，缺失交付不伪称成功，运行终态与交付完整性分开表达。

### 9.2 已集成的数据复用与实现边界

- 复用 [DB-CR213](../DB/DB-CR213-任务模板数据设计.md) 的模板完整 `definition` 和既有节点运行 `artifactJson`，不新增表或迁移。声明存入 `FlowNode.config.deliverables`，保存／复制仍走原权限和安全裁剪；前后端补字段长度、位置、重复目标及结构校验。
- 模板编辑的独立clone调用 `withTemplateDeliverableDefaults`，只对明确forward／refactor／reverse预设补缺省预期声明，已有属性含显式[]保留；新forward／refactor起点补对应声明，目录／数据库预期不猜文件名或实体ID，不批量改历史。项目切换使用dirty／busy守卫，卸载重入草稿仅同会话内存恢复，不承诺跨进程。
- 逆向资料宿主成功物化后在 `artifact.materialization` 保存精简回执：绑定runId／nodeRunId／attempt及resultAction／documentKind，保留相对文件引用或modelId／标题／存储与回读事实，剔除正文和绝对sourceUri；不信任任意模型JSON，不改变原报告／模型存储或运行终态。运行清单取本次最新尝试，按精确路径／实体身份关联；多项认领同目标／真实身份转待核实并单列实际产物，session共用输出仅标已记录。
- 延续CR-227按需详情读取，缓存同时核对身份、status与endedAt，过期／inactive响应不回填；light与detail先后差异采用有界重取，不无限轮询。独立审查五类发现已静态闭环，实际边界见软件报告；真实Tauri／模型／业务库写入回读尚未执行验证，保留原模板、任务、发布快照和历史运行，不移动已有报告或导出模型。

### 9.3 设计资源与验证计划

- 唯一公开入口仍为 `docs/UI/仿真原型UI.html?design=orchestration`；内部可操作资源由主代理维护 `orchestration-cr143/` 的 CR-228 增量。设计版本、资源 hash、总览及交互／视觉实际结果以 UI-CR228 和主代理整合记录为准，本节不预报测试通过。
- 逐项验证 Story CR228-01～08：完整流程编辑、复制草稿独立／保存才建 ID、保存／取消／失败、文件与库内模型位置、结果／空态／缺位置、合成回执状态、范围与不回写，以及响应式和设计边界。浅／深 × 1440×900、1100×700、390×844，同样例／选中节点核对，所有样例明确合成，不执行真实 CLI／调度。
- UI-SCROLL-001 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，规范 SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`、700ms；适用 `.drawer-body`、`.graph-scroll`、结果清单及原生提示词输入／弹窗。验证初始隐藏、实际滚动显示、连续续时、停止隐藏、悬停／聚焦不唤醒、嵌套隔离与宽度／草稿／光标／选区保持，必须留动态视觉证据，不用静态图、DOM 或隐藏滚动条测试参数代验。
- 历史设计验证：`node scripts/verify-cr228-design.mjs` 53/53、0页面异常、18图，见 [设计报告](../Test/REPORT-CR228-设计验证.md)；当时原型同步localStorage、真实异步／权限等未模拟的结论仍为历史，不冒充软件验收。
- 当前软件验证：真实组件＋模拟IPC最终 **114/114、0页面错误、79图**，覆盖完整流程／复制／保存防重失败保稿、读取／无权限、项目切换与同会话恢复、产物回执／尝试缓存及有界请求、浅深视口／长清单和动态滚动；pure **137/137**。TypeScript、`npm run build`（约74秒）、`cargo check --lib --tests`（最终约68秒，测试目标编译）通过；源码新增CR228模板与宿主投影回归共13个 `#[test]`（template_tests 9、runtime 4），但 `cargo test --lib cr228` 编译约600秒超时、未执行断言，不能记13项通过。
- 成对视觉判读保留 **V-CR228-01**（结果抽屉清单上移约一行／卡片纵向间距偏紧）和 **V-CR228-02**（局部字号／说明与焦点描边等），不签精确视觉一致；真实Tauri／模型／业务库回执和用户验收未执行。逐AC结果及限制以[软件报告](../Test/REPORT-CR228-软件实现验证.md)与Story为准，部分验证／待验收，不称全部AC完成；未打包、未替换exe、未提交、未发布。
