# LLD-CR136：AI 编排草稿与统一执行

> 2026-12-07：编排入口、模板模型、保存／启动、定时和会话导航按 [LLD-CR143](LLD-CR143-通用编排与需求入口方案.md)设计增量替代；新方案尚未授权实现，旧实现证据保留，不把旧发布／确认步骤当新界面约束。

> **2026-12-05 默认逆向入口新设计**：点击逆向实例化平台维护的模板，再按项目画像细化；不以从零AI规划作为默认前提。详见 [默认逆向模板方案](LLD-CR136-默认逆向模板与项目适配.md)及[新可操作设计](../UI/文档/UI-CR136-默认逆向模板与项目适配.md)。新增系统动作、业务端口、条件适配和完成门均待实现，本轮仅设计授权；下方历史实现／待验收状态不证明该增量已落地。

- 关联：[CR-136](../PRD/CR-136-AI编排草稿与提示词规范.md)、[UI-CR136-v1](../UI/文档/UI-CR136-AI编排草稿与提示词规范.md)、[STORY-170](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md)、FEAT-031。
- 状态：**实现完成，技术验证通过，待用户验收**。2026-12-03 用户回复「授权执行」；实际结果见 [REPORT-CR136](../Test/REPORT-CR136-AI编排草稿与统一执行.md)。
- 工作层级：正式开发。允许修改 CR-136 相关前端、Rust 编排命令与测试、文档；不清理、不提交工作区其它未提交内容。

## 1. 结论

正向与逆向共用一个编排器、一套节点属性、一套确认语义和一套 `orchestration/` 执行账本。方向只决定预设节点、输入范围、默认权限和输出契约。

AI 只生成可编辑草稿：

1. 规划模型只接收项目元数据、CLI/模型能力与源码路径清单，不接收源码正文。
2. 生成、保存、发布都不创建运行，也不启动 CLI。
3. 运行使用已发布定义；前端确认计划后，服务端重新计算计划 hash。
4. 逆向运行还必须单独确认源码发送；服务端重新生成源码范围 hash，并与前端提交值复核。

不在本轮新建第二套执行引擎，也不把旧逆向 HTTP/SSE 分析链作为统一编排的执行路径。

## 2. 现有实现与复用点

- 流程定义、发布版本、运行、节点尝试与事件已在 `src-tauri/src/commands/orchestration/` 实现。
- `runtime::preflight()` 校验 CLI、模型路由、评审隔离；`runtime::process()` 按节点 `config.cli` 启动 CLI。
- `ledger.rs` 把节点执行桥接到既有 `execution_*` 账本，不硬编码 Codex。
- 前端 `OrchestrationPanel` 已有流程列表、草稿编辑、发布、运行与运行详情；`NodeInspector` 已有 CLI、模型、权限、提示词和输入文件。
- `ReverseReview` 与 `reverse_analysis_*` 结果保留兼容，但不再作为项目内发起逆向编排的主入口。

## 3. 数据与接口

### 3.1 流程定义

`FlowDefinition` 兼容扩展：

```text
direction?: "forward" | "reverse"   // 缺省 forward
origin?: "manual" | "ai"            // 缺省 manual
```

旧流程缺省按正向、手动解释，不升级 `schemaVersion`，不批量迁移历史版本。`FlowDetail` 增加派生字段：

```text
draftPlanHash: string
publishedPlanHash: string | null
```

两者分别对当前草稿 JSON 和已发布定义 JSON 计算 SHA-256；不新增数据库列。运行只接受与 `publishedPlanHash` 一致的确认。

### 3.2 源码范围

新增 `orchestration_source_scope(projectId, direction)`：

```text
manifestHash, fileCount, paths[], truncated, excludedDirs[], generatedAt, note
```

盘点只返回产品源码相对路径、大小与修改时间，不返回正文。排除 `.git`、依赖/构建目录、文档、测试夹具、缓存、敏感文件名和二进制。逆向盘点与启动复核均使用文件内容 SHA-256 生成清单 hash，避免修改时间口径不一致导致合法确认被误判；逆向范围被截断或读取失败时不允许发起运行。

### 3.3 AI 草稿

新增 `orchestration_ai_draft(input)`：

```text
projectId, direction, objective, providerId, modelId, protocol, maxNodes
```

规划模型输出严格 JSON，由宿主转换为 `FlowDefinition`。宿主固定加入开始节点和人工结束节点，并校验：

- 每个执行节点的 CLI 已安装、已启用，模型路由可用；
- 节点依赖存在且无重复 key；
- 节点数、提示词、权限和标题在现有限制内；
- 返回定义通过 `flow::validate`；
- 生成结果 `origin = ai`，只返回草稿，不写库、不发布、不运行。

若规划模型、CLI 或模型路由不可用，直接报错。不得回退为规则草稿并冒充 AI 结果。

### 3.4 运行确认

`orchestration_run_now` 增加可选参数：

```text
planHash, sourceScopeHash, sourceConsent
```

服务端规则：

1. 重新读取当前发布定义并计算 hash；与 `planHash` 不一致返回 `PLAN_NOT_CONFIRMED`。
2. 逆向流程要求 `sourceConsent === true` 且提交范围 hash；缺失返回 `SOURCE_SCOPE_REQUIRED`。服务端按文件内容重新生成源码范围 hash，不一致返回 `SOURCE_SCOPE_CHANGED`。
3. 创建运行前写入 `plan_confirmed` / `source_send_consented` 事件，记录计划 hash、范围 hash、目标 CLI/模型、路径数量和排除目录，不记录源码正文。
4. 逆向流程禁止 cron；避免无人确认时自动发送源码。
5. 逆向“整体重跑”不能复用旧确认，必须回到编排页重新确认。

## 4. 前端实现

### 4.1 统一入口

- 编码项目任务页的「编排」只打开 `OrchestrationPanel`。
- 「从需求编排」「逆向编排」仅向同一面板传入方向预设；不再打开 `ReverseReview` 全屏壳。
- 新建项目不再自动弹出独立逆向窗口；保留 `ReverseReview` 文件和旧运行记录用于兼容。

### 4.2 画布

编辑画布改为纵向 DAG 展示，保留选择、缩放、适应画布、连线、删除和插入能力：

- 开始/结束使用胶囊节点，执行/评审/分支/汇聚使用不同色彩与图标；
- 并行分支按层自动分列，前后关系用正交连线；
- 节点下方圆形「＋」在当前节点只有一个后继时插入新执行节点，并把原后继改为新节点后继；
- 详细配置仍在右侧属性面板，不在卡片中塞入长提示词；
- 默认保持可读的 100% 比例，只按画布宽度收缩，剩余高度交给滚动；不再为塞下整图压到不可读的最小比例。

运行视图复用同一画布组件与状态色，避免编辑态和运行态出现两套视觉语言。

### 4.3 计划确认与源码发送

- 草稿发生任何修改后，已确认计划、源码勾选和开始按钮立即失效。
- 发布后显示 `publishedPlanHash`；用户点击「确认计划」才记录前端确认状态。
- 逆向在确认后显示源码范围、排除项、目标 CLI/模型与授权勾选；未勾选不可开始。
- 开始按钮调用新的 `runNow` 参数；服务端拒绝时保留当前草稿与确认记录。

### 4.4 提示词规范

使用本地确定性整理，不调用模型：

1. 原稿逐字保留在候选的「原始要求」段；
2. 补充目标、输入、必须遵守、输出格式、完成判定；
3. 采用前显示原稿/候选对照；
4. 采用时记录原稿 hash，可撤销本次规范；
5. 切换节点、关闭面板或取消不覆盖原稿；
6. 标签明确为「本地规范」，不声称是模型输出。

## 5. 工作包

| 范围 | 文件 | 责任与验收 |
| --- | --- | --- |
| 契约 | `src-tauri/src/commands/orchestration/types.rs`、`flow.rs` | 方向/来源兼容、hash、逆向 cron 校验；旧定义仍可读 |
| 源码范围 | 新增 `src-tauri/src/commands/orchestration/scope.rs`、`files.rs` | 路径清单、排除、正文零返回、范围 hash；截断阻止逆向运行 |
| AI 草稿 | 新增 `src-tauri/src/commands/orchestration/planner.rs`、`mod.rs`、`lib.rs` | 真实模型调用、严格 JSON、能力校验、只返回草稿 |
| 运行确认 | `src-tauri/src/commands/orchestration/mod.rs` | 服务端复核 plan/scope hash、审计、禁用逆向无确认启动 |
| 前端契约 | `src/modules/orchestration/types.ts`、`api.ts`、`templates.ts` | 方向/来源、hash、AI/范围接口、正逆向模板 |
| 编排壳 | `src/modules/orchestration/OrchestrationPanel.tsx`、`orchestration.css` | 统一入口、AI 弹窗、计划确认、源码同意、失效语义 |
| 画布 | `src/modules/orchestration/FlowCanvas.tsx` | 纵向 DAG、缩放、适应、插入、运行状态，不依赖 LogicFlow 视觉 |
| 属性与提示词 | `src/modules/orchestration/NodeInspector.tsx`、新增 `prompt-normalize.ts` | 原稿/候选、采用/撤销、token 保留校验 |
| 入口收敛 | `src/modules/projects/Workspace.tsx`、`ProjectHome.tsx` | 逆向入口进入统一编排；旧逆向壳不主动打开 |
| 验证 | Rust `orchestration` 单测、前端构建、`scripts/verify-cr136-software.mjs`、`scripts/verify-cr136-native.mjs` | 覆盖旧定义、hash、范围、逆向无确认、提示词采用/撤销、画布比例、真实 WebView2 分步确认与拒绝 |

## 6. 数据、权限与兼容

- 数据库：不新增表或列；流程方向/来源随 `draftJson`/`definitionJson` 保存，确认事件进入既有 `orchestration_event`。
- 权限：沿用项目编排授权与 CLI 权限；AI 规划不获得工具权限，不读取源码正文。
- 兼容：旧流程按 `forward/manual`；旧逆向候选、运行和 `ReverseReview` 数据不删除。
- 回退：移除新入口与新增命令即可恢复原编排；已保存的方向字段可被旧代码忽略。已写入的确认事件不可删除。

## 7. 验证

1. Rust：`cargo test orchestration --lib --no-run` 编译通过；使用隔离测试宿主追加清单副本后执行，**60 passed、0 failed、1599 filtered out**。
2. 前端：`npm run build` 通过；仅有既有动态导入与 chunk 过大警告。
3. 静态约束：`node scripts/verify-cr136-software.mjs` **22／22 通过**，覆盖单一入口、AI 不自动运行、计划/源码两步、修改失效、提示词对照/采用/撤销、纵向画布、默认 100%、窄屏与滚动条。
4. 真实宿主：`node scripts/verify-cr136-native.mjs` 在真实 Tauri/WebView2 隔离实例中 **28／28 通过、0 页面异常**；覆盖 1440px、390px、计划确认、源码同意、范围变化拒绝与 UI-SCROLL-001。
5. 设计稿：`scripts/verify-cr136-design.mjs` 维持 19／19 通过、9 张截图。
6. 未验证：真实规划模型业务质量、真实源码正文发送、真实 CLI 端到端、正式软件深色主题、屏幕阅读器与用户验收。

详细证据、截图和未验证项见 [REPORT-CR136](../Test/REPORT-CR136-AI编排草稿与统一执行.md)。

## 8. 风险与边界

- CLI 进程仍以项目目录为工作目录，本轮源码范围确认解决“计划与审计”，不在文件系统层实现只读副本沙箱；若要在执行层物理阻断范围外读取，需另立工作包。
- AI 规划质量依赖所选模型；宿主只做结构、能力和安全校验，不代表计划业务上正确。
- 旧 `ReverseReview` 兼容壳仍存在，但不再作为主入口；“流程跑完”不表示需求候选已接纳或用户已验收。

## 9. v2.1：CLI 调用与产物引用

基于本节现状拟定的正式工作包处于方案评审阶段，涵盖共享交接契约与逆向质量验证。 [LLD-CR136-统一编排交接与逆向质量方案.md](LLD-CR136-统一编排交接与逆向质量方案.md)

1. 普通执行、模型汇聚沿用统一 CLI 进程和执行账本；已确认定义绑定 CLI、模型、思考等级与提示词。未指定档位不构造模型上下文；显式档位不受支持时拒绝。规划模型只能起草，不是执行回退。独立无工具评审保留专用隔离与冻结输入契约。
2. 上游只发布 CLI 最终结果，不以流中进度代替结果。普通执行节点收到已授权项目目录下的同运行产物路径和冻结输入路径，CLI 自行按需读取；不在提示词附加全文。替代“提高拼接上限”的方案：继续拼接会重复传输且混淆模型上下文与文件交接，因此不采用。旧 Run 无引用时可从已有冻结输出物化同运行文件，已登记引用如果缺失或摘要不同则中止。
3. 复用 [DB-CR121](../DB/DB-CR121-任务编排数据设计.md) 的 `artifactJson`、`consumedJson`、`inputSnapshotsJson` 与执行账本，无表结构或数据迁移。正逆向共用项目目录下 `.nestcraft/orchestration-runs/<runId>/` 的内部产物空间；使用独立文件名、不覆盖工作区资料、不自动导入正式 Plan。原稿、历史正文和草稿导出不改变；成果页只列显式导出的草稿。
4. 保留计划确认、源码授权、受控工作目录、退出／取消／超时和工件校验；项目范围 hash 是授权审计，不宣称实现额外文件系统物理隔离。测试使用合成数据检查真实派发参数、大产物引用、无效文件和旧运行兼容；真实仓库质量仍另做盲测。
5. Codex 用原生最终消息文件，Claude 用最终 `result` 事件及原生 `--effort`，Grok 用原生无交互入口。运行状态与最终工件分开；未提供的用量保持未知。16 MiB 是普通 CLI 工件/采集保护而非模型窗口；显式文件冻结和无工具评审继续使用各自的资料限额。历史逆向按钮只导航到统一编排，旧 IPC 供历史兼容，不是回退路径。

## 10. v3：运行详情会话与上下文（2026-12-04）

用户确认方案 A 后实施。运行详情保留现有“运行 → 节点 → 尝试”导航，节点尝试内增加三个页签；不把 `ChatPanel` 整页嵌入，避免带入发送、审批与会话切换状态。

1. **数据**：新增 `orchestration_node_message`，按 `(nodeRunId,seq)` 唯一，角色限定 `user/assistant/tool_use/tool_result`，只追加且禁止改删；正文单条上限 64 KiB，超限截断并记 `truncated`。普通聊天 `session/message` 不受影响。
2. **采集**：`runtime.rs` 在 CLI 流中保留每条消息，不再只留最后一条。Codex 处理 `item.completed` 的 `agent_message`、`command_execution`、`mcp_tool_call`；Claude 处理 `assistant` 文本与 `tool_use`、`user` 的 `tool_result`；Grok 处理 `tool_call/tool_result`。最终结果仍取最后答复或原生最终消息文件，中间消息只作会话记录。
3. **接口**：`orchestration_node_messages(projectId, runId, nodeRunId)` 先校验节点尝试归属，再按 `seq` 返回消息；旧运行无记录返回空数组，由界面回退最终 `outputText`。
4. **界面**：`RunView` 的节点尝试增加「概览／会话／上下文」。会话把消息转换为 `UiMessage` 后复用 `MessageList` 只读渲染；工具调用与结果按 `toolId` 配对。上下文保留固定输入、消费版本、产物引用与输出日志，不再埋在概览折叠区。
5. **滚动**：会话容器使用原生溢出，由全局 `scrollbar.ts` 加 `.scrollbar-active`；初始隐藏、实际滚动显示、停止 700 ms 隐藏，不改变正文宽度或焦点。
6. **边界**：`preflight` 基线、折叠摘要、交接包、返工链和原文回读仍按统一交接方案 v2.0 后续交付；本轮未采集字段显示“未记录”，不以空值冒充成功。
