# CR-139 单特性执行与验收清单

日期为 2026-12-04，业务优先级为 P1。当前上下文承担跨 Feature 协调。2026-12-04 用户回复「授权开发」，覆盖首期三个工作包。各包分别登记正式执行上下文和准入。三位子智能体复审覆盖技术方案，原型证据、发行版实测、正式软件验证和用户验收各按实际记录。下文的 AC 标识引用 Story 唯一事实来源，表中列出责任位置和取证方法。 [AGENTS.md](../../AGENTS.md#721-单特性执行会话与防遗漏闭环强制) · [CR-139](../PRD/CR-139-新增CLI执行器与会话适配方案.md) · [REVIEW-CR139](../调研/REVIEW-CR139-多子智能体方案评审.md)

## 1. 分包与交接顺序

| 工作包 | 唯一执行身份 | 输入与输出 | 共享文件写入次序 |
| --- | --- | --- | --- |
| WP-139-15 | EPIC-007／FEAT-015／STORY-174 | 先冻结后端目录、安装就绪与 IPC v1，交付真实安装渠道和可复核检测。未核验适配器保持不可用于会话。 | 持有 `SettingsSdk.tsx` 的 SDK 目录、检测、任务和管理入口。先确定 CLI 页签消费投影的边界，再交包14。 |
| WP-139-14 | EPIC-007／FEAT-014／STORY-175 | 读取包15受检目录和修订。冻结能力、模型资格、权限、配置与启动快照合同，连同原三执行器回归交包11。 | 持有 `CliRoute.tsx`、模型资格与权限选项。接收 `SettingsSdk.tsx` 的 CLI 页签约定后再改配置接线，并先固定 `ModelPicker.tsx` 的能力输入接口。 |
| WP-139-11 | EPIC-006／FEAT-011／STORY-176 | 接收前两包的受检合同，完成三种适配器、普通会话状态与数据验证。按执行器和版本独立开放。 | `ModelPicker.tsx` 只增加普通会话的运行态消费，选项资格和模型映射仍由包14持有。修改 `db.rs` 仅限本包会话增量，目录数据复用包15合同。 |

每包正式执行前登记实际 `projectId + featureId`、Story／AC、负责执行上下文、允许修改的清单、授权原话／日期／范围和采用的需求／设计版本。`projectId` 取实际执行系统登记值。当前协调上下文的参考基线为 `d18da4bb522b3d2055150b88818f5f785e15b482`。每包记录实际接手的代码基线和工作区差异。单包子任务继承同一个 `featureId`，前包交接完成后再移交共享文件写入权。跨 Feature 集成使用受检产物，发现归属错误或需修订接口时返回相应包。 [LLD-CR139](LLD-CR139-执行器目录与会话适配方案.md#8-分-feature-工作包与依赖)

| 包 | 执行上下文与准入 |
| --- | --- |
| WP-139-15 | `com.agentworkbench.app / FEAT-015 / wp138_sdk`。独立后端目录、检测和 DTO 已准入，设置界面等待 SC-139-01～03／08 浏览器实查。 |
| WP-139-14 | `com.agentworkbench.app / FEAT-014 / wp138_caps`。能力合同和配置依赖上游目录版本，界面需要 SC-139-02／04／08。 |
| WP-139-11 | `com.agentworkbench.app / FEAT-011 / wp138_chat`。独立持久化与协议夹具可分步验证，正式发送链路消费前两包受检合同，界面需要 SC-139-04～08。 |

## 2. 共用准入与证据义务

| 编号 | 编码或开放前的核对 | 应留证据 |
| --- | --- | --- |
| WP-139-G01 | 正式开发前核对完整 Story／AC、确认范围与编码授权、依赖版本、实施文件和有效设计。如仍有会影响业务行为或验收的决策，记录阻塞和可独立继续的范围。 | 对话原话、时间、适用包，以及各包实际独立执行上下文和载入源版本。 |
| WP-139-G02 | 逐包核对 SC-139 场景、加载／空态／错误／禁用及原有功能覆盖。有效 UI 设计采用 `UI-CR139-v1` 或其正式登记的后继版本，按说明页和总览的已检查资源指纹锁定。显示或交互如有改变，先修订设计并登记新版本，再更新实现。 | 唯一入口、场景编号、UI 设计与实现位置、原型展示与覆盖结果、确认记录以及正式软件对照计划。见[设计说明](../UI/文档/UI-CR139-新增执行器与会话设计.md) · [设计资源索引](../UI/文档/设计资源索引.html#cr138) · [设计验证](../Test/REPORT-CR139-新增执行器设计验证.md)。 |
| WP-139-G03 | 需求采用 CR-139 现行确认版本，技术采用 LLD 现行有效版本，并逐文件记录版本或 SHA-256。v3 承接 v2 的技术复审并补充协议、数据和设计细化。逐项核对受影响约束，依赖包用交接时已核的合同版本。旧证据仅覆盖其来源版本。 | 分包检查点中的 PRD、Story、LLD、UI、DB、合同和测试证据指纹。 |
| WP-139-G04 | 首期适用面是 SDK／CLI 设置及普通 AI 会话。子代理、受管任务、编排与无工具评审保持原有目标的授权范围，新目标隐藏且直接调用拒绝。DSH web 宿主、TUI 自动输入、跨工具账号导入、第三方数据库写入与整套电脑／浏览器控制均在首期范围之外。 | 目录 `supportedSurfaces` 的负向样例与相应现有调用服务的拒绝结果。真实模型阶段使用隔离演示仓库与经授权的测试账号、费用边界。 |
| WP-139-G05 | 正式验收按同主题、视口、缩放、字体、数据与交互状态保存设计／软件证据。检查浅色和深色，覆盖 1440×900、1280×720、390×844、长内容、嵌套弹层和输入。滚动按 **UI-SCROLL-001** 逐实际容器取证。 | 原型与软件版本、浏览器／WebView2 和系统、实际动态截图序列或录像、差异及负责包。未对照场景保留未验证。 |
| WP-139-G06 | 实施完成后逐条记录 AC 的通过／失败／未执行／不适用及依据。适用时运行 `npm run build`、`cargo check --manifest-path src-tauri/Cargo.toml`、新增或现有的定向合同、回归与原生验证。按 AGENTS §5.3 区分技术通过、待验收和完成。 | 测试命令、时间、软件版本、夹具或发行入口指纹、结果路径与未验证范围。发布或远端操作沿用独立授权。 |

### UI-SCROLL-001 动态共用基准

采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，规范 SHA-256 为 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`。本次核对的需求 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 为 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。开发者在派发和恢复时重读原文并核对指纹。原型继承 [scrollbar.js](../UI/workbench-v4/scrollbar.js#L1)。软件复用 [scrollbar.ts](../../src/components/scrollbar.ts#L1) 与 [base.css](../../src/theme/base.css#L23)，各包负责自己的容器和样式。共享行为如需变更，先确认归属再回设计，不顺带跨 Feature 修改。

每个有溢出的适用区域按相同次序取设计／软件成对截图序列或录像。初始和静止时透明，悬停或聚焦不单独唤醒。触发实际位置变化后只显示目标滑块，连续滚动重置计时，最后一次滚动后 700ms 隐藏。分别滚动嵌套父区和子区，检查独立计时。比对内容宽度、滚动位置、焦点、草稿、光标及选区。结合场景覆盖滚轮、键盘、触控与原生滑块。无溢出时不显示滑块，原有永久隐藏横条保持。禁止使用 `--hide-scrollbars`、测试样式强制隐藏、禁用 overflow 或只用快照／色值／DOM 作为动态视觉验收。未覆盖的原生控件与跨文档区域逐项登记，写明原因与后续取证方法。

## 3. WP-139-15 · SDK 目录与实例就绪

归属 [FEAT-015](../Plan/Feature/FEAT-015-CLISDK装卸与会话可用性.md)，验收以 [STORY-174](../Plan/Story/STORY-174-新增执行器目录与实例就绪.md#验收标准) 为准。技术采用 LLD §3／6／8，持久化复用现有 `cli_sdk` 和设置仓库。目录种子用 `INSERT OR IGNORE`，实例设置按 schema 校验，保留已保存启用状态和旧历史。失效缓存重新检测，认证提示按现有发送资格复核。 [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md#2-实体与约束逻辑字段尚无建表脚本) · [db.rs](../../src-tauri/src/db.rs#L230)

候选写入范围为 SDK 目录与 IPC DTO、实例检测与任务、SDK 设置和相关测试。目录输出应将 executor ID、实例、二进制入口、安装来源、配置范围、适用面和适配器证据版本分开。MiMo Code／ZCode 由用户按官方渠道手动安装，应用负责检测并引导。DSH 受管核心包候选固定为 `@deepseek-ai/dsh@0.2.2-rc.5`，节点运行时至少 Node 24.9.0，同版依赖交核心包管理，预发布单独显式选择。持久化安装所有权，更新期间保留运行实例的旧入口。回退先停新发送，再禁用新增目录行，按所有权保留外部文件和历史。 [sdk.rs](../../src-tauri/src/commands/sdk.rs#L141) · [models.rs](../../src-tauri/src/models.rs#L254) · [index.ts](../../src/api/index.ts#L755) · [SettingsSdk.tsx](../../src/modules/settings/SettingsSdk.tsx#L53) · [sdkTaskTracker.ts](../../src/modules/settings/sdkTaskTracker.ts#L88)

| 义务／场景 | 实施及复核位置 | 计划取证 |
| --- | --- | --- |
| AC-STORY-174-01 | `sdk.rs`、`models.rs`、SDK IPC 投影及 `SettingsSdk.tsx` | 对六个 ID 验证单一目录投影与 DTO 序列化。检索并核对所有消费入口使用的 ID 和适用面，覆盖已有实例与未检测实例。 |
| AC-STORY-174-02／SC-139-01 | `sdk.rs`、SDK 版本和操作区域 | 检测官方安装的 MiMo／ZCode，检查手动渠道动作与真实结果一致。用 DSH 锁版、Node 低版本与命令失败样例复核稳定／预发布分区，并记真实 Windows 入口、版本与所有权。 |
| AC-STORY-174-03／SC-139-01／02 | `sdk.rs`、状态与诊断投影 | 在隔离目录对比纯版本检测前后无会话写入，单列显式连接探测的历史副作用。逐个注入坏路径、未知版本、缺认证和模型未配置。 |
| AC-STORY-174-04／SC-139-03 | SDK job、`sdkTaskTracker.ts` | 覆盖无记录、运行、成功、失败、取消、并发拒绝、关闭重开。检查缓存先显示、逐项刷新、最新五条、任务隔离、旧成功值及脱敏。 |
| AC-STORY-174-05 | SDK 安装所有权和入口修订 | 比对平台受管和用户手动文件范围，验证运行中更新不会覆盖原入口。旧 Claude／Codex／Grok 和启用状态读写回归。 |
| AC-STORY-174-06 | 目录候选、现有下游消费与拒绝分支 | 普通会话候选只读已核验实例。在子代理、任务、编排、评审中各验隐藏和直接拒绝。包15提交目录合同与拒绝证据，涉及其他 Feature 实施时移交归属包。 |
| AC-STORY-174-07／SC-139-01～03／08 | 设置 SDK、CLI 路由至包14、版本／日志弹层 | 卡片、安装渠道、版本与日志逐状态同条件成对比对，跨包配置入口跟踪包14证据。 [仿真原型UI.html](../UI/仿真原型UI.html?design=cli-integration&panel=sdk) |
| AC-STORY-174-08／SC-139-08 | `SettingsSdk.tsx`、`cr085-sdk.css` 及设置外层 | 在设置正文、长卡有实际溢出的位置、版本列表与日志弹层逐一执行 UI-SCROLL-001 序列。结合路径选择／版本弹层检查 Esc 返回、位置与编辑态保持。 |

包15独立完成条件为目录与设置证据齐备、Windows 发行入口及渠道可追溯、未适配实例安全关闭。向包14交目录版本、就绪字段与原因码、安装路径和所有权语义、兼容回退结果。实际拟改位置及用例以包15检查点为准。 [cr085-sdk.css](../../src/modules/settings/cr085-sdk.css#L1)

## 4. WP-139-14 · 能力、模型与配置

归属 [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md)，验收以 [STORY-175](../Plan/Story/STORY-175-新增执行器能力与配置适配.md#验收标准) 为准。技术采用 LLD §4／6／8，复用供应商、路由组、密钥引用与版本化设置。有效能力是版本静态上限、目标握手与已实现宿主能力的交集。设置和运行入口共享同一资格投影，包11发送前以目标确认和当前权限复核为准。 [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md#3-一致性与并发)

候选写入范围为 `model_route.rs`、`dispatch.rs`、CLI 能力及模型筛选、`CliRoute.tsx`、SDK 的配置接线和 `ModelPicker.tsx` 能力输入合同。XiaomiMiMo API 使用现有供应商配置。MiMo Code 从官方终端登录，ZCode 的产品服务地址与模型服务地址分别处理，DSH 的 ACP 连接状态与供应商认证分别判断。仅存放密钥引用与脱敏诊断，使用受管叠层和原子替换。回退保留现有供应商、路由组及原生配置，根据缓存 schema 失效重查。 [model_route.rs](../../src-tauri/src/commands/model_route.rs#L23) · [dispatch.rs](../../src-tauri/src/commands/dispatch.rs#L599) · [CliRoute.tsx](../../src/modules/settings/CliRoute.tsx#L134) · [cliCapabilities.ts](../../src/modules/settings/cliCapabilities.ts#L1) · [modelCapacity.ts](../../src/modules/settings/modelCapacity.ts#L1) · [ModelPicker.tsx](../../src/modules/chat/ModelPicker.tsx#L63)

| 义务／场景 | 实施及复核位置 | 计划取证 |
| --- | --- | --- |
| AC-STORY-175-01 | `model_route.rs`、`cliCapabilities.ts`、`modelCapacity.ts` | 交集矩阵验证未知协议、版本不支持、适配器能力缺失和无可用模型。正反向核对设置、会话与后端的相同资格。 |
| AC-STORY-175-02／SC-139-02／04 | `dispatch.rs`、模型引用和能力快照 | 同名但不同原生 ID、路由组与通用密钥、不同模型支持的 effort 分别验证。配置后拒绝或静默回退时证明没有发出 prompt，运行取证衔接包11。 |
| AC-STORY-175-03 | 供应商引用和受管配置叠层 | 验证 XiaomiMiMo API 走原模型目录，原 home 未被覆盖，日志不含明文密钥，没有导入其他工具凭据或预置模型价格。 |
| AC-STORY-175-04／SC-139-02 | 登录引导和能力缓存 | 覆盖官方登录、认证缺失／失效、ZCode providerRules 的模型地址、DSH 传输就绪而模型未就绪，以及版本、配置和账号变化后的失效复核。 |
| AC-STORY-175-05／SC-139-02／04 | `CliRoute.tsx`、`cliCapabilities.ts` 与选项合同 | 测设置与会话同源、未知或空选项失败关闭、只呈现经验证的模式。验证允许一次／拒绝同原生语义、plan 描述和后端复核，实际审批应答由包11取证。 |
| AC-STORY-175-06 | 启动快照、MCP／Skills／附件资格 | 分别验证 stdio／HTTP／SSE、fs／terminal 反向能力和 questions 等字段。不支持的组合在预检给出原因，不进入可选能力。 |
| AC-STORY-175-07／SC-139-02／04／08 | 设置表单、runtime／模型／思考／权限菜单 | 设置和会话入口的保存、取消、未保存、路径与 profile、版本／认证限制、空模型、失效候选和锁定态成对比对。运行状态证据与包11交接。 [仿真原型UI.html](../UI/仿真原型UI.html?design=cli-integration&panel=cli) |
| AC-STORY-175-08／SC-139-08 | `CliRoute.tsx`、`ModelPicker.tsx`、设置和菜单样式 | 长配置表单及模型／思考／权限弹层逐一验证 UI-SCROLL-001。涵盖长原生输入、切浮层以及焦点／选区保持，嵌套的无溢出菜单列为无滑块证据。 |

包14交付 capability／configuration／launch snapshot 合同、当前修订的选择器输入、拒绝理由和旧三 CLI 回归。包11用合同提供的原生模型和权限确认护栏，遇到资格或路由缺口回包14。 [model-picker.css](../../src/modules/chat/model-picker.css#L1)

## 5. WP-139-11 · 普通 AI 会话适配

归属 FEAT-011，验收以 STORY-176 为准。技术采用 LLD §5～9 和 DB-CR139-v1。复用普通会话、消息与绑定账本，扩展 `message.metaJson.executorEventV1` 并追加 `dsh_turn_delivery_v1`。写出 DSH prompt 前，同事务保存用户消息与提交预登记。重启后在任何原生恢复或发送前按平台会话与原生绑定指纹查找全部未解决记录，确认会话静止和确认输入未留队分别取证。保留复核进程所有权及回退所需的数据。回退先禁用新执行器的发送，核实受管连接并备份。仅能可靠拒绝 DSH 发送的旧版可使用新库。 [FEAT-011](../Plan/Feature/FEAT-011-会话历史与后台任务.md) · [STORY-176](../Plan/Story/STORY-176-新增执行器普通会话适配.md#验收标准) · [DB-CR139](../DB/DB-CR139-外部执行器轮次与提交保护.md) · [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md#cr-037-普通会话的持久绑定)

候选写入范围为 `chat.rs`、ACP 共享传输、三品牌适配器、`chat_binding.rs`／`chat_recovery.rs`、本包数据迁移、会话 IPC 和运行状态消费，以及已经冻结输入接口的消息、历史、统计与菜单组件。先跑隔离假进程，再逐个核对真实 Windows 发行入口和协议。MiMo／DSH 拥有各自 ACP 行为。ZCode 的独立 app-server 优先核验兼容接口，发行版只提供 V4 时须完整核验再开放。记录选用的单一协议、启动参数、方法、反向审批／提问 schema 与关闭自动答问的探针结果。 [chat.rs](../../src-tauri/src/commands/chat.rs#L945) · [grok.rs](../../src-tauri/src/commands/grok.rs#L234) · [chat_binding.rs](../../src-tauri/src/commands/chat_binding.rs#L320) · [chat_recovery.rs](../../src-tauri/src/commands/chat_recovery.rs#L1) · [db.rs](../../src-tauri/src/db.rs#L789) · [sessionRuntime.ts](../../src/modules/chat/sessionRuntime.ts#L170) · [MessageList.tsx](../../src/modules/chat/MessageList.tsx#L684)

| 义务／场景 | 实施及复核位置 | 计划取证 |
| --- | --- | --- |
| AC-STORY-176-01 | 三 adapter、ACP 传输、独立 ZCode envelope | 假进程分别覆盖握手、stderr 持续读取、过长／错误帧、反向未知方法与有界退出。固定真实入口、版本、哈希及已开 method。 |
| AC-STORY-176-02 | `chat.rs`、适配器、`sessionRuntime.ts` 的身份关联 | 多实例／多会话并发、单会话重复发送、ACK 后未完成、早到／重复／乱序／迟到事件。核对工具卡稳定 ID 和旧代事件隔离。 |
| AC-STORY-176-03／SC-139-05 | `chat.rs`、各适配器、`MessageList.tsx` 及批复路由 | 已开目标的允许一次、拒绝、提问回答、过期和进程退出真实往返。能力缺失时无可用提问入口，收到意外反向方法时回明确错误，不替用户生成答复。 |
| AC-STORY-176-04／SC-139-06 | 绑定、恢复、适配器及历史消费 | MiMo replay 与实时合流去重，DSH resume 保留平台投影且无 load，ZCode 用验过的 wire 与原工作区恢复。首轮原生身份及时 CAS。验证恢复失败时保留旧历史与草稿，准确提示未恢复。 |
| AC-STORY-176-05／SC-139-06 | 停止、关闭、后代管理与持久绑定 | 核对停止前失效待处理审批，MiMo `end_turn` 与取消意图竞态，DSH 后代迟到／旧输入停放、close 确认后静止及再次 resume。验证 Windows 所有权、正常退出、异常退出、重启核对和未确认状态隔离。 |
| AC-STORY-176-06／SC-139-07 | 用量投影、消息持久化与统计菜单 | MiMo 至少两个模型步骤加工具循环，逐消息账本核对部分／未知和完整覆盖。上下文占用、单轮 token、会话累计费用分开，重复快照不累计，DSH 未知逐 token 指标保留为空。 |
| AC-STORY-176-07／SC-139-04 | 会话默认值、现有选择器、历史与后台回写 | 覆盖平台默认、Claude／Codex／Grok、路由组、运行时锁定、切会话后回写原会话、草稿和历史搜索。验证四类首期范围外入口始终拒绝新执行器。 |
| AC-STORY-176-08 | `db.rs`、`chat_binding.rs`、`chat.rs` 消息写入／回读 | 使用旧库副本测试幂等迁移、无损元数据回读、授权撤销／绑定修订、失败恢复和停写或 SQLite backup／WAL 路径。比对历史与未知键，核对原生第三方数据范围。 |
| AC-STORY-176-09／SC-139-04～08 | `ChatPanel.tsx`、`ModelPicker.tsx`、`MessageList.tsx`、历史和统计 | 原型与正式软件逐状态配对。沿用中性错误及原阅读列，覆盖等待、空模型／未认证、运行锁定、停止未知、输入可能入队、明确新线程、恢复／失败、部分／未知用量。 [仿真原型UI.html](../UI/仿真原型UI.html?design=cli-integration&panel=chat) |
| AC-STORY-176-10／SC-139-08 | 会话输入、消息阅读列、工具详情、历史和 runtime／模型／权限／统计菜单 | 按 UI-SCROLL-001 对各实际可滚动容器和嵌套浮层取动态证据，检查光标／选区／草稿与布局。历史使用同一夹具和路径。 [SessionHistory.tsx](../../src/modules/chat/SessionHistory.tsx#L1) |
| AC-STORY-176-11／SC-139-06 | 轮次提交账本、恢复／发送拦截、显式新会话交互 | 注入预登记后崩溃、部分写入、RPC 报错／断开、close 后队列仍在、结果写入失败。核对同库实例争用与旧持有者仍在时的阻断。验证重启、路径别名、版本／配置变更和删除未决会话后，旧绑定继续拦截自动重发、手动重试、下条发送和借重建恢复。删除时只保留最小阻断信息。可靠核验后可以解除。新线程创建新上下文，由用户另行选择是否重发。 |

包11按执行器和能力逐项标记可用性。上线前核实真实的停止、审批、恢复及数据证据。没有凭据、未获真实模型验证权限或 Windows 证据不齐时，保持对应能力未验证和会话候选不可用。 [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L1) · [HistoryBody.tsx](../../src/modules/chat/HistoryBody.tsx#L1)

## 6. 单包检查点模板

每个正式执行上下文在首次写入、交接和中断恢复前更新本包检查点。恢复时逐项比对实际需求／设计／代码版本和工作区差异后重新认领写入权。遇到摘要遗漏、设计指纹变化、证据不足或上一写入代理未停时，暂停对应步骤，登记原因后再复核。 [AGENTS.md](../../AGENTS.md#721-单特性执行会话与防遗漏闭环强制)

## 7. 2026-12-04 续跑状态

- 前端 `tsc --noEmit` 与 Vite 生产构建通过；Rust `cargo check` 通过；三包定向 53 项与旧三 CLI／绑定回归 103 项串行通过。由于串行整组通过，并行下单项失败按测试进程时序竞争记录，未改测试。
- 修复 `executor_capability_snapshot` 未注册到 Tauri invoke handler 的集成缺口，并补齐前端 IPC 类型与调用函数。补齐后复验通过。
- UI-CR139-v1 已完成浅色 1440×900、深色 1440×900、浅色 390×844 静态展示，以及 SDK／CLI／会话历史单层容器的动态滚动序列；SC-139-01～06 的交互状态、深色滚动、1280×720、嵌套／焦点／选区仍未取证。
- 设置页已接入六个执行器目录、就绪状态和能力投影：SDK 管理支持新增卡、DSH 版本通道与安装、入口检测和路径保存；CLI 管理支持入口检测、能力来源的权限与诊断，未验证时保存和启用保持禁用。真实组件已在设计预览环境对照浅色 1440 的 SDK／DSH／CLI 三个状态，证据见构建报告。
- 会话运行时仍只读 `sdk_cli_candidates` 的已核验实例，新增执行器当前不出现，符合失败关闭设计；真实适配器就绪后才进入候选。深色、窄屏、1280×720、软件动态滚动与原生焦点／选区尚未取证。设计稿的「dsh 子代理」独立卡片在后端没有对应实体，保持未实现登记。
- 真实 MiMo／ZCode 安装、DSH 锁版、登录、模型、审批、停止与恢复仍未验证，发送门禁保持关闭。

```text
工作包／projectId／featureId／Story／适用 AC 与 SC =
执行上下文／工作层级／负责人和共享文件写入权 =
确认范围／授权原话与时间／未授权工作 =
PRD、Story、LLD、UI、DB、UI-SCROLL-001／版本与 SHA-256 =
受检前包产物／合同版本／证据与仍未验证的边界 =
代码 HEAD、分支／工作树／未提交差异指纹 =
允许写入的源文件、测试文件与文档 =
已做／待做／失败／未执行／不适用及依据 =
视觉成对证据／协议、权限、数据与回退证据 =
仍活动的进程、未收敛提交或其他未知副作用 =
阻塞、责任归属、下一步与最近复核时间 =
```
