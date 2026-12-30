# WP-CR228：模板流程编辑与交付物清单执行工作包

- 身份：`AI_Delelovelop + FEAT-031`；范围仅 [STORY-170 CR-228 AC-01～08](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr228)，不实现并行CR-227、229等其它需求。
- 授权：用户在收到CR-228需求、可操作原型及验证交付后回复「授权编码」（2026-12-30）。本次允许正式实现与针对性验证；不提交、不打包、不部署、不发布、不替换exe。
- 当前阶段：正式实现已集成，部分验证／待验收；最终组件114/114、纯函数137/137、设计60/60，前后端编译与前端构建通过；Rust断言与精确视觉仍有未闭环项，见 [软件报告](../Test/REPORT-CR228-软件实现验证.md)。设计为 [UI-CR228-v1](../UI/文档/UI-CR228-模板流程编辑与结果产物清单设计.md)，资源hash引用该文档及 [设计结果](../Test/screenshots/cr228-design/results.json)。既有53项设计检查不替代软件验证。
- 工作区：main，开始HEAD `cf90cde961071c8efa149505f1fc8962721bd1a5`。开始相关diff(numstat)：TemplateManager 100/54、NodeInspector 2/1、RunView184/53、RunNodePopover16/6、OrchestrationPanel78/16、templates27/25、template.rs77/1、template_tests48/1。大量并行未提交改动（后续仍有其它会话写入），基于磁盘版本增量编辑、不回退他人内容；不对整个工作区变更归责本任务。

## 义务清单与文件边界

| 义务 | 源与设计场景 | 允许实现文件／方法 | 验证 |
| --- | --- | --- | --- |
| CR228-01 完整流程编辑 | AC-01；SC-228-01/06 | TemplateManager.tsx、TemplateFlowEditor.tsx；复用FlowCanvas/NodeConfigDrawer/flow-edit | 实际打开模板修改节点、依赖、提示词并保存完整definition |
| CR228-02 复制独立 | AC-02；SC-228-02 | 同上；深拷贝完整definition，新ID交后端成功保存创建 | 编辑复制不改原件或已有任务；取消不创建 |
| CR228-03 保存与离开 | AC-03；SC-228-06 | 同上及OrchestrationPanel.tsx离开守卫；显式提交、防重与保稿 | 异步请求失败、重试、防重、放弃确认 |
| CR228-04 产出位置 | AC-04；SC-228-03/05 | deliverables.ts、Deliverables.tsx、NodeInspector.tsx、templates.ts；必要模板后端校验 | 文件相对位置/会话入口/模型库定位，不移动存储，不以配置冒充真实产物 |
| CR228-05 结果清单 | AC-05；SC-228-03/04/05 | 同上及RunNodePopover.tsx/RunView.tsx | 多项清单、来源定位、空态、缺位置、内部产物 |
| CR228-06 结果真实性 | AC-06；SC-228-07 | 基于既有NodeRun.output/artifact与当前尝试；节点详情按需读取 | 不同生成/读取状态及尝试隔离，缺回执待核实，不凭success猜文件 |
| CR228-07 范围安全 | AC-07；SC-228-01/02 | template.rs/template_tests.rs按需；保留已有sanitize | get/save项目隔离、全局共享、范围锁定、无执行入口，任务与历史不回写 |
| CR228-08 响应式 | AC-08；SC-228-08 | cr228.css与既有视觉令牌 | 浅深×1440/1100/390同条件设计软件截图及实际判读 |
| UI-SCROLL-001 | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)＋[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，规范hash A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C | 画布、配置抽屉、模板设置、结果清单、textarea、确认弹窗复用共享机制，700ms | 初始/悬停隐藏、滚动显示、连续、停止隐藏、隔离、正文宽度与草稿光标选区不变，动态证据；不使用hide-scrollbars |

## 数据与兼容

模板复用 `orchestration_template.definitionJson`，声明放 `FlowNode.config.deliverables`（name/type/storage/location/purpose/required）；未知实际位置不能用预期位置补齐。运行复用 `NodeRun.output/artifact` 与按尝试读取，无新表／迁移。具体宿主回执形状先只读核对再落码；不新增未经证明的成功状态，不修改运行终态、旧模板合同或历史记录。报告会话结果依实际正文展示可定位入口，文件／模型只依据已归档引用或宿主登记回执。

## 协作与检查点

主代理负责接口与集成／文档／验证；同Feature子代理分别负责模板编辑和交付物显示，文件归属分离。各自保留并行未提交内容，源设计变更先更原型。正式UI必须同条件对照；设计缺失的读取失败／无权限／异步保存等状态先补可视覆盖再实现。遇到无法执行的真实环境保留未验证，不降低AC。

## 验证与交付

计划：原型补足设计缺口→真实组件隔离交互与截图→TypeScript检查→相关纯函数/后端定向测试→独立审查→同条件视觉及动态滚动→同步Story/PRD/UI/DB复用记录与报告。构建仅在验证需要且不生成发布包时执行，绝不替换用户exe。无用户验收前维持待验收；未通过项明列阻塞。
