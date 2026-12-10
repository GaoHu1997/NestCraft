# WP-CR143-FEAT018：需求直接生成流程

- projectId：AI_Delelovelop；featureId：FEAT-018；关联 STORY-038 AC-09～11 与继承 AC-01～08；当前负责人 `/root/feat018`，继承前轮 `/root/cr143_requirements` 产物，仅正式实现本Feature。
- 用户已于2026-12-07在CR-143设计交付后回复「授权编码」；根协调文件 `docs/tmp/cr143-f018-coordination.md` 明确续接原独立worktree，旧writer已停止。
- 工作区：`C:/Users/gaohu/.codex/worktrees/cr143-feat018/AI_Delelovelop`；起点清单沿用 `docs/tmp/cr143-worktree-start.json`，不覆盖初始已有改动；不提交、推送或替换安装版。
- 设计：UI-CR143-v1，SC-143-02、10、11；完整资源hash使用 `../Test/cr143-design/baseline.json`。需求/方案见 CR-143、LLD-CR143 和 STORY-038 源文档，软件结果待实际验证登记。

## 执行计划

`update_plan` 工具不在本环境可用目录，已检索确认；以本工作包记录实际计划，不虚构调用。

1. 已完成：核对需求范围、原实现、共享契约、设计hash与继承约束。
2. 已实现：需求选择/生成适配、完整范围与执行阻断、提交前源/代码复核及持久幂等；成功只保存草稿。
3. 已实现：任务入口合并、真实历史记录投影与重复定位。
4. 验证中：组件47项/25截图已取，后端22项隔离用例交根组合运行；整库构建、原生集成及完整视觉由根记录，未验不记通过。

## 义务清单

| 编号 | 源与约束 | 责任文件/任务 | 验证方式 |
| --- | --- | --- | --- |
| F018-143-01 | STORY-038 AC-09：当前Epic/Feature/Story，直接打开新流程，不自动执行 | Workspace.tsx、requirement-orchestration.ts、requirement_orchestration.rs | 选中范围与导航用例；后端只新增草稿 |
| F018-143-02 | STORY-038 AC-10：正向可选需求，真实runtime生成，无全局模型/节点数输入 | RequirementFlowPicker.tsx、生成API、后端planner适配 | 空/有选中、真实能力失败及测试替身；不称付费模型已实测 |
| F018-143-03 | STORY-038 AC-11：规划/失败/不可用保留输入、幂等、历史可追溯 | 生成状态、请求ID、历史适配 | 重试/同键异请求/已存在结果/历史无图记录 |
| F018-143-04 | 继承AC-01～08：只当前项目范围、基线/来源版本、依赖/权限，不扩大范围 | 后端范围与快照 | 稳定ID、漂移、错项目、外部依赖、权限、并发 |
| F018-143-05 | UI-SCROLL-001，UI-CR049-v1，hash A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C | 需求正文、选择框、历史详情；全局scrollbar机制复用 | 初始隐藏、hover隐藏、实际滚动、连续、停止700ms、嵌套、焦点/选区与宽度；成对视觉；未执行不记通过 |
| F018-143-06 | 不改FEAT-031引擎/画布；不删历史数据、不伪造graph/message、不调真实付费模型 | 全部本包 | 最终差异与接口审查 |

## 分工与接口

- 父代理负责 Workspace、RequirementFlowPicker、requirement-orchestration.ts、locate、任务历史适配及前端验证。
- 本轮父代理负责后端及前端实现；最多一个同Feature子代理只读审查，不修改编排目录或继续写正式源码。
- FEAT-031的OrchestrationPanel接收 `runFocus?: {flowId:string;runId?:string}`；无runId打开编辑；需求选择组件/API按根 `docs/tmp/cr143-feat031-contract.txt` 对接。
- 数据优先复用现有编排草稿定义的start.config版本化来源元数据；后端实施者先补物理持久化结论。真实运行快照、CLI/模型门槛与文件权限由FEAT-031继续执行，本包生成不自动执行。

## 检查点

2026-12-07：确认旧writer停止，读完整CR143/UI/Story038/继承LLD/UI-SCROLL规范。尚未修改正式源码，未声称软件或视觉已通过。

2026-12-07恢复执行：前后端已实现，后端阶段冻结清单及源指纹交根；前端行为与滚动/输入保持采用真实组件和合成IPC，47项通过，25截图。真实runtime/CLI、22Rust用例运行、完整同条件软件对照与用户验收尚待根实际验证；当前成果为验证中，旧记录保留。具体事实见 [本包报告](../Test/REPORT-CR143-FEAT018-需求流程实现验证.md)。
