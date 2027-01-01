# WP-CR232：流程设计器最终方案与执行清单

2026-12-31，projectId=D:/github/AI_Delelovelop，featureId=FEAT-031，主代理；[STORY-134 CR232-01～23](../Plan/Story/STORY-134-画布编排与串并行分支汇聚.md#cr232)。用户在收到 v4 后要求「最后审查给出最终版的方案，然后开始编码，授权编码」。按此授权采用 v4 与集成细化作为开发基准，未代替用户作软件验收。基线 1e66a5f2ad466aa4a72740262211086655df24ce；进入时已跟踪差异 SHA-256 8c009175af253fbc1b791829de46f147a57cdbb74efe66ead9aa8c7ed9b36831，含未提交 CR-231；初始逐文件指纹 docs/tmp/cr232-implementation-20261231/before.json。

## 计划与完成状态

1. 已完成：复核并冻结[需求](../PRD/CR-232-流程设计器BPMN图形与显式保存.md)、[UI-CR232-v4](../UI/文档/UI-CR232-流程设计器重设计.md)＋[集成细化](../UI/文档/UI-CR232-v4.1-工作台集成.md)、[LLD](LLD-CR232-节点输入输出与运行记忆设计.md)、[数据约束](../DB/DB-CR232-流程定义与产物绑定.md)。
2. 已完成：正式编辑器替换为 BPMN 形状画布、拖入节点与悬浮拖线、右栏输入／提示词／输出、线上条件、显式保存、撤销重做和问题定位；保留工作台任务／运行切换及专业设置。
3. 已完成：正式宿主增加 `flow_save_and_activate`、整图校验、输入冻结、输出封套、类型与文件校验、运行记忆落盘、条件路由、评审输出派生及不可变读取回执。
4. 已完成：隔离正式组件与正式 crate 定向测试、前端构建、宽窄／深浅设计对照、390px 按需面板、畸形导入保护与 UI-SCROLL-001 动态验证。

## 义务与范围

|编号／关联 AC|依据、负责位置与操作|验证|
|---|---|---|
|W232-A 01～03、09、19、23|SC-232-01/05/09～12；src/modules/orchestration 下 designer、OrchestrationPanel、draft-save。任务使用三栏画布；模板管理和运行记录沿用各自基线|拖入、连接、条件、视口、撤销与回退，检查不再在线插入任务节点|
|W232-B 04、19、20|同上、api、src-tauri/src/commands/orchestration 下 mod、flow、actions 与 src-tauri/src/lib.rs 命令注册；整图保存，运行不代存|失败保稿、版本冲突、启用定时告知与取消、旧运行不变|
|W232-C 05～08、10～18、23|SC-232-01～08/16；designer、NodeInspector、既有执行器与文件选择，宿主设计合同、engine、run、runtime、run_memory、files、template、collaboration|稳定引用、跨分支、多源、文件权属、层级、精确版本、字段失效、输出与优化建议|
|W232-D 20～23|SC-232-13～16；同一编辑器与宿主，继承 [UI-CR231-v1](../UI/文档/UI-CR231-可靠协作与计划提案设计.md)，不改跨特性公共运行时|禁用、错误定位、协调冲突、提案隔离、状态不冒充已读|
|W232-E 09|[UI-SCROLL-001 / UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，SHA256 A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C，[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。designer 的侧栏、画布、节点列表、输入编辑、原生提示词、弹窗及嵌套容器|同视口与主题，初始悬停、滚动、连续、停止 700ms、目标隔离、宽度／选区／草稿。对比结构位置偏差 ≤2 CSS px；字体抗锯齿、光标及示例时间可单列，漏控件不豁免|
|W232-F 全部|scripts、上述模块测试和 docs 的设计／实施记录，禁止覆盖 CR-231 在途改动。仅本地构建测试，不使用真实业务、付费调用、部署或发布|复核源码、单元与集成、原图和软件视觉差异；未执行如实列出|

## 执行结果

- 状态：正式源码实现完成，隔离级技术验证通过，待用户验收；未提交、推送、打包、替换安装版或发布。
- 实现入口：[FlowDesigner.tsx](../../src/modules/orchestration/designer/FlowDesigner.tsx#L189)、[DesignerCanvas.tsx](../../src/modules/orchestration/designer/DesignerCanvas.tsx#L12)、[flow.rs](../../src-tauri/src/commands/orchestration/flow.rs#L576)、[designer_io.rs](../../src-tauri/src/commands/orchestration/designer_io.rs#L149)、[designer_execution.rs](../../src-tauri/src/commands/orchestration/designer_execution.rs#L846)、[designer_routes.rs](../../src-tauri/src/commands/orchestration/designer_routes.rs#L148)。
- 自动化：`npm run build` 通过；`cargo check --lib --tests --offline` 通过；正式定向 Rust 测试 18／18 通过，其中包含“生产者自动重试后，下游读取最新尝试并冻结精确消费版本”的回归。
- 浏览器：正式 React 组件在隔离 IPC 壳中覆盖拖入、撤销／重做、悬浮拖线、线上条件、JSON 字段消费、本地文件、多输出、提示词优化、保存成功／失败、只读、畸形导入、协作保护、1100／390 视口及浅深主题。
- 视觉：1440 浅／深、1100 浅、390 浅共 4 组设计／软件配对；1100 缩放 89%、390 缩放 92%，关键 world 尺寸一致。390 默认画布，节点库与配置互斥按需打开。
- 滚动：配置栏、画布、节点库、原生 textarea、弹窗 textarea／正文均验证真实滚动显示和约 700ms 停止隐藏；宽度、光标、选区和草稿保持。
- 完整证据、未验边界和 AC 局部账：[REPORT-CR232-实现与设计对照](../Test/REPORT-CR232-实现与设计对照.md)。

真实 Tauri／WebView2、真实业务 SQLite 整链、真实系统文件选择、模型／CLI、定时执行、计划审批、运行恢复和副作用对账仍未验证，不能据此宣称整个 FEAT-031 或用户验收完成。
