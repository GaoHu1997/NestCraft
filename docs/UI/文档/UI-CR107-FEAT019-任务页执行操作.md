# UI-FEAT-019-v2：任务页执行操作

- 日期：2026-11-27（Asia/Shanghai）。状态：**已接入任务页，验证中**；v1.3 是此前只读基线。隔离 WebView2 已核实工作包预览与确认按钮，冻结、授权、启动、停止的完整桌面链路和同条件软件视觉仍未闭合。同步批次、既有需求页和 CR-026 的需求派发预检不由本稿替代。
- 来源与范围：[CR-107 用户开发授权](../../PRD/CR-107-Agent能力闭环开发授权与范围.md)；`NestCraft@D:/work/NestCraft + FEAT-019`。本工作包仅更新离线设计和验证资源。
- 关联：[STORY-041](../../Plan/Story/STORY-041-CLI隔离执行与故障恢复.md) AC-01～05、09～10，[STORY-059](../../Plan/Story/STORY-059-冻结执行计划的重试与交接追溯.md) AC-01、03～04、07、09～10，[STORY-068](../../Plan/Story/STORY-068-单特性执行会话与范围门禁.md) AC-01、03～04、06；沿用 [UI-FEAT-019-v1.3](UI-FEAT-019-任务执行状态.md) 的派发树、状态徽章、事件时间线和既有页面壳，继承 [UI-CR026-v4](UI-CR026-任务执行配置闭环.md) 的冻结组合、独立授权和实际结算边界。
- 公开入口：[仿真原型UI → 任务页执行操作](../仿真原型UI.html?design=cr107-task-execution)。内部资源 `docs/UI/task-execution-status/cr107/`。示例任务、源、行号、供应商、封存产物、授权、进程与事件均为本地合成夹具。底部「情景演示」和「离线设计演示」不进入软件；返回需求只演示返回位置，不替代正式需求页。稿件不保存用户数据或调用真实供应商。
- 测试视口：Edge，默认缩放 100%，1280×720、390×844，浅／深。宽屏保留左栏和右侧详情；窄屏由原任务侧栏切换派发树／详情，弹窗保持单列可滚动。控件继承项目颜色、间距、边框与字号；工作包预览和启动间不合并动作。

| 场景 | 结构、控制与状态 |
| --- | --- |
| SC-107-E19-01 派发树 | 统计、按批次列出任务、选中行与任务详情；列表加载中、加载失败可重试、空态可返回需求，详情区未选时保留空态。 |
| SC-107-E19-02 工作包 | 预览当前包、版本、源指纹、Story 处置及理由、全部义务及方法，含不适用举证。旧版本只读，明确选择当前版本后才可确认。缺源、方法或执行权限时点名缺项并禁止确认；返回需求修正。确认只记录该包版，不冻结或授权。 |
| SC-107-E19-03 冻结 | 选择登记供应商、其模型和可选档位；无可用组合时提示设置缺项。确认过当前工作包才可冻结；冻结返回实际不可变计划，未授权时不显示启动。取消时保留同任务选项草稿。 |
| SC-107-E19-04 授权 | 展示实际计划、项目/任务范围、CLI/模型/基线及受管权限，明确勾选后另点授予。撤回或过期会阻断原计划，本稿只提供复检组合和冻结新计划的入口；新计划须单独授权。高风险操作原有审批继续独立。 |
| SC-107-E19-05 运行／停止 | 点启动后先显示准备，再依据宿主更新运行中。停止需确认，只表示已提交意图；等待宿主确认整树退出期间显示停止中，计划与授权保留只读，不发出第二次启动。确认停止后保留历史；无本轮重跑入口。 |
| SC-107-E19-06 未知／待验证 | 停止结果未知保留活动锁，可查看只读对账信息，禁止立即重跑，不可填写任意确认人。进程退出且产物封存后显示待验证，允许看封存摘要；不会显示已完成、已验收。 |

本轮不含新同步方式、跨 Feature 同会话启动、旧任务自动迁移、重跑、编辑供应商、真实用量、审批通道扩权、验收按钮。空／错误／缺权已覆盖列表和所列预检场景；IPC 传输超时、动作期间被撤权和真正结果未知由后续软件场景单独对照。任何未返回可信状态的动作保持未验证。

`UI-SCROLL-001` 采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（SHA-256 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`），并读取 [CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)（`FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`）。适用区域为任务列表、任务详情、工作包弹窗正文及嵌套长义务列表；无溢出的短弹窗不造滚动。使用当前设计共享 `workbench-v4/scrollbar.js`（`5AE610F77E22B6A16A355CCDFE3DDA18E5DD0B4A19FFAC4AE857FF08F70F0E71`）和 `base.css`（`E712B690942DC67AF55C3908AF6C6F7A844CC7867CF02D7F098347DBD8149E9A`）。测试滚轮、连续滚动、700 ms 后隐藏、嵌套隔离、保宽、文本选择及输入选择草稿。后续软件由 `Workspace.tsx` 的 `TasksPane`、任务操作组件及共享滚动机制承担；保留同条件截图序列及 WebView2 编辑、键盘和受管状态验证。

## 软件接线约束

1. `execution_task_list`／`execution_event_list` 沿用。已注册 `execution_worker_status(projectId,taskId)` 返回 `{task,worker,workerAssessmentIsHistorical,currentDelivery}`；应用在活动期间按项目／任务／attempt/fence 隔离刷新结果，迟到的旧响应不得覆盖当前选择，不用 worker 历史评估代替当前交付。
2. 宿主只读投影 `execution_task_package_preview(projectId,taskId,revision?)` 从任务和批次解析当前／历史包，校验权威源后返回 Story 正文及处置、义务正文和方法、版本及阻断。旧包只读；无当前包时报告缺失。确认走 `execution_package_confirm(projectId,packageId,revision,taskId,expectedPackageHash)`，宿主再次校验当前任务、版本及指纹。切换修订重读，失败留在预览并刷新阻断。
3. `execution_runtime_freeze_plan({input:{projectId,taskId,providerId,modelRef,effort?}})` 已注册，仅可信主窗口；复用已登记模型目录，必要时增加无副作用的受管组合可用性筛选。提交后渲染服务端返回的 `{plan,runtime}`，不信任前端传入的 CLI、凭据或权限主张。计划须保留实际包 ID/修订/hash、源/设计/AC 指纹、Git 基线、CLI/模型与能力散列；授权过期、撤回或源不一致保持阻断。
4. `execution_plan_authorize({input:{projectId,planId,expiresAt?}})` 仅可信主窗口调用；用户身份、来源与单任务范围由宿主记录。`execution_plan_task_status` 读取当前授权与拒绝原因。只有可信计划有效时显示启动，工作包确认和冻结回执不视为授权。
5. `execution_worker_start(projectId,taskId,expectedPlanHash,requestId)` 独立触发，单次使用的幂等键在查询对账期间保持，不自动改键重发。`execution_worker_stop(projectId,taskId,expectedReceiptId)` 提交当前尝试的停止意图；按 `task.stopPending/activeKeyHeld`、`worker.state/unknownSideEffects/attemptId/taskFence` 及宿主证据判定，不能拿 IPC 成功当整树退出。`verifying` 只证明进入后续验证，业务验收由对应 Feature 独立处理。

采用版本指纹与执行证据见 [设计验证](../../Test/REPORT-CR107-FEAT019-任务页操作设计验证.md)。现有持久模型和工作包数据继续复用 [DB-CR047](../../DB/DB-CR047-工作包义务与检查点.md)；本设计不提出额外状态机、生产数据表或迁移。
