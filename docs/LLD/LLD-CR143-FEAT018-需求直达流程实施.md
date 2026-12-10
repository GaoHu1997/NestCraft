# LLD-CR143-FEAT018：需求直达流程实施

- 身份：projectId `AI_Delelovelop`，featureId `FEAT-018`，STORY-038 AC-09～11；2026-12-07 用户「授权编码」。执行上下文 `/root/feat018`，分支 `codex/cr143-feat018`。
- 先行基准：[CR-143](../PRD/CR-143-通用任务编排与流程模板精简.md)、[UI-CR143-v1](../UI/文档/UI-CR143-通用编排与节点会话.md)、[总工作包](WP-CR143-正式实现与集成.md)。源hash见 `docs/Test/cr143-design/baseline.json`；未修改其他设计。
- 允许文件：Workspace、需求流程API／选择组件、历史任务适配；`requirement_orchestration.rs`、该模块注册和迁移入口；本包测试与文档。不改 FEAT-031 画布、规划器、执行引擎，由责任包接入约定接口。

## 根因与方案

原需求派发入口先打开执行工作包预检，任务页又分别显示派发与编排，并保留方向及重复创建入口。本次需求页点击派发只做“当前范围 → 规划 → 草稿”并直接定位统一编排；运行意图仍由编排主按钮表达。

1. 新 `requirement_orchestration_preview(projectId, scope)` 按磁盘权威清单解析唯一对象。支持史诗／特性／用户故事（兼容缺陷），只展开后代；父项作为身份摘要不加入执行对象或发送父项全部正文。重复编号、父关系环、坏实体或读取缺失拒绝，不使用客户端正文或全项目拼接。
2. 保存本次源清单及 SHA-256，包含实际选中需求和它们引用的有效设计；用户未确认、设计缺失等门槛记录为启动阻断原因。允许先规划草稿，不把生成草稿当作执行授权。
3. `requirement_orchestration_generate` 接收 input `{projectId,scope:{kind,id,version?},name,requestId,expectedScopeHash}`。复检源再调用 FEAT-031 `default_input`／`draft_with_context`；从平台最近模型配置解析规划模型，不增加全局模型表单，不调用 CLI。无能力如实错误、不替换静态流程。模型返回后及事务保存/提交前再次复核源和真实Git基线，只保存未发布未启用草稿。
4. 幂等账本保留请求摘要；相同请求重复返回同一流程；同键不同内容拒绝；相同源已有流程定位原流程；规划中重复请求返回明确状态，失败可重试。存在范围内旧活动执行任务时定位历史记录，不生成重复执行。
5. 起始节点 `config.requirementSource` 保存版本化范围及源hash。FEAT-031 在启动前调用 `verify_definition_scope`：当前选中范围／源／设计变化拒绝启动，门槛未满足拒绝，范围外依赖不会扩大执行集合。普通无需求模板无此字段，不适用。
6. Workspace 直接挂统一编排，历史任务以外接单行记录合入列表；旧账本详情保留真实执行记录。去除独立派发导航，旧记录不迁移成假图，不删除数据库行。

## 数据设计与兼容

新增 `requirement_flow_request`，项目复合身份+requestId主键，保存 requestHash/scopeHash/snapshotJson/state/flowId/errorCode/createdAt/updatedAt；state 为 planning/saved/failed。同项目生成互斥、立即事务和同范围已保存回执复用防双建；上进程遗留planning可原键显式重试，不能当成功或承诺远端HTTP恰好一次。schema1未完成请求按原算法重核，schema2完整绑定规划/执行/排除/阻断，实际结构见[后端契约](LLD-CR143-FEAT018-需求生成后端.md)与[DB](../DB/DB-CR143-FEAT018-需求流程来源与幂等.md)。

草稿本体复用 `orchestration_flow`，开始节点元数据为权威回执的schema2投影：scope/scopeHash/rootUri/storyIds/planningStoryIds/eligibleStoryIds/excluded/executionBlockers/sources/baseline，另附requestId；不复制秘密，不修改原需求正文。物理迁移使用本模块ensure_schema，在db初始化现有编排迁移之后调用。新表无旧数据重写；回退可停用入口并保留表与草稿，不降级或删除历史执行。

## 验证与义务

| 义务 | 责任实现 | 验证 |
| --- | --- | --- |
| AC-038-09 当前范围直达、无自动执行 | scope解析、Workspace | Story／Feature／Epic范围测试、点击后仅generate无run调用 |
| AC-038-10 可选需求与runtime规划 | 选择组件、generate、planner适配 | 取消关联、三层级、失败保持、节点模型独立 |
| AC-038-11 状态、幂等与旧记录 | 请求账本、错误呈现、历史列表 | 重复／冲突／并发、源变化、活动任务定位、历史真实数据 |
| 继承权限／版本／外部依赖 | verify_definition_scope | 源变化及缺依赖拒绝，未选范围不扩张 |
| SC-143-02／10、UI-SCROLL-001 | 选择字段／需求页／历史正文 | 1440/1280/390浅深，700ms静止/实际滚动/停止/嵌套/编辑保持，成对视觉证据 |

滚动规范已读取：[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；复用全局滚动显隐，不更改宽度、overflow或正文实例，不使用hide-scrollbars。

## 检查点

2026-12-07：源和设计已读，接口已发 FEAT-031 协商；开始正式实现。初始hash `docs/tmp/cr143-initial-manifest.json`。本文件不声称测试或用户验收通过。
