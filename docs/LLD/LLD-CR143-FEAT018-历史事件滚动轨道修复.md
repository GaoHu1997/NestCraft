# CR-143 FEAT-018 历史记录滚动条修复

- 项目 `AI_Delelovelop`、FEAT-018、HIST-VIS-143-01、STORY-038 AC-11 与 F018-143-05。正式编码、验证和本地构建沿用 2026-12-07 用户「授权编码」，范围含第13项的历史记录可追溯。开发文件限 `src/modules/projects/requirement-flow.css`，单特性工作树 `codex/cr143-feat018`。 [需求](../PRD/CR-143-通用任务编排与流程模板精简.md:65) · [验收](../Plan/Story/STORY-038-多粒度需求派发与执行准入.md:59) · [正式授权](WP-CR143-正式实现与集成.md:4) · [特性工作包](WP-CR143-FEAT018-需求流程执行.md:18)
- 设计准入采用 UI-CR143-v1.1 继承 v1 的统一任务入口与 SC-143-11，以及 UI-CR133-v1.1 AC-03／05 留存的历史过程及独立滚动约束。CR-133 原型 HTML 和脚本的 SHA-256 分别为 `d521de61d60b9b3b3147779eb77cd89b96e6277abdf67734a8c046dcd123d906` 和 `e83202d3d4959773182385b87fb97867d035c7f56cdf67e3618d2294fb3c14e7`，均实算匹配。UI-SCROLL-001 采用 UI-CR049-v1 及其规范 SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`。现有设计保留历史卡片及原生滚动，修复回到已登记基准。 [统一入口与场景](../UI/文档/UI-CR143-通用编排与节点会话.md:31) · [历史过程设计](../UI/文档/UI-CR133-正逆向编排与任务会话归档.md:11) · [设计原型资源](../UI/task-workflow-cr133/index.html:4) · [滚动义务](../UI/文档/UI-CR049-滚动条按需显示.md:9) · [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md:9) · [已登记总览](../UI/文档/设计资源索引.html:22)

## 诊断与选择

在 390×844 视口的 713b WebView2 中打开失败的历史分析记录，滚动「事件与尝试」。浅深两主题的真实滚动均增加 `scrollTop`，活动取图前后均处于显现状态，但右缘看不到滑块。外框约 362.4 CSS px，左右边框合计 1.6px，`clientWidth` 361px，在舍入范围内无轨道占位。共享滚动监听已经触发，问题落在该局部的实际轨道绘制。 [深色基线](../Test/cr143-native/final-713b-history-gutter-probe-v1/history-dark-scroll-observation.json:1) · [浅色基线](../Test/cr143-native/final-713b-history-gutter-probe-v1/history-light-scroll-observation.json:1)

受控对照始终使用同一份合成历史、同一候选和相同视口。单设 `scrollbar-gutter:stable` 有约 10.8px 实际轨道，活动图同时绘制上下箭头。将标准宽度与颜色设为 `auto` 可让该宿主使用既有 WebKit 细滑块样式，轨道约 9.8px，活动图有可辨滑块，初始和停止图透明，外框与 `clientWidth` 在各态固定。再加 `stable` 后活动图字节一致。保留 `overflow:auto` 的按需轨道，避免无溢出内容出现预留槽。 [受控测量](../Test/cr143-native/final-713b-history-gutter-probe-v1/diagnostic-history-gutter.json:1) · [原生箭头对照](../Test/cr143-native/final-713b-history-gutter-probe-v1/diagnostic-stable-active.png) · [细滑块对照](../Test/cr143-native/final-713b-history-gutter-probe-v1/diagnostic-classic-active.png) · [停止对照](../Test/cr143-native/final-713b-history-gutter-probe-v1/diagnostic-classic-stopped.png)

在支持 `::-webkit-scrollbar` 选择器的宿主中，仅为 `.task-legacy-detail .task-reverse-run-events` 选择现有 WebKit 绘制。三个复用容器分别展示事件与尝试、源码读取、原计划路径与排除项。其他宿主沿用共享标准 CSS。滚轮、键盘和轨道仍由浏览器处理。共享逐容器计时保留 700ms，皮肤保留现行透明轨道和主题滑块。数据库、接口和权限范围无变动，部署及迁移不适用。回退仅移除此局部样式规则。 [复用容器](../../src/modules/projects/TaskDispatchRunViews.tsx:100) · [共享样式](../../src/theme/base.css:26) · [共享计时](../../src/components/scrollbar.ts:10)

## 执行计划与验收义务

当前宿主未提供 `update_plan`，在本节记录进度。

1. 已核对源版本、未提交改动、授权、现行设计与 WebView2 对照。已实际查看活动滑块、静止及停止截图。局部 `auto` 声明采用已有配色与交互。
2. 单特性工作树已加入局部规则。使用 Chrome 158 加载本次实际 CSS 和简化夹具，确认长记录占位 10px、可键盘滚动且无横向溢出，短记录未产生轨道，工作树中的其他入口继续匹配共享样式。源差异和指纹交主代理集入。
3. 集成验证在新候选、无临时样式注入的浅／深 390×844 及桌面条件对照。取初始、悬停／键盘聚焦、滚动、连续滚动、停止五态，核对滑块可辨、父区不被唤醒、实际位置变化、滚动前后宽度固定和停止位置保持。历史为空或数据较短时无需滑块或轨道。源码读取及原计划路径展开后采用同一规则，有溢出才显示。该区域只有只读文本，焦点及原生输入方式适用，编辑草稿及光标回归不适用。
4. 历史定位、原计划、事件账本及无新执行／模型请求需继续核对。713b 临时声明只确定机制，待新候选完成动态证据后才可更新验收状态。

## 7455 冷挂载复现与按需占位

候选 7455 在两主题首次打开历史时命中标准属性 `auto`，但实际未分配轨道。九项原生检查中两项因约 0px 轨道失败。同一候选先保留两项 `auto` 再临时启用 `scrollbar-gutter: stable`，轨道随即约 9.8px，细滑块可见，停止后透明。移除该声明后的同页短时间结果受前一次布局影响，采用首组作为因果证据。 [冷挂载结果](../Test/cr143-native/final-7455-history-v1/results.json:1) · [首组对照](../Test/cr143-native/final-7455-history-gutter-probe-v2/diagnostic-history-gutter.json:1) · [活动图](../Test/cr143-native/final-7455-history-gutter-probe-v2/diagnostic-stable-active.png)

选用原生 `stable` 保留长记录的轨道，三个历史区域按实际纵向溢出启用。绘制前测量，观察容器和正文尺寸以覆盖刷新、宽度变化、折叠打开和字体换行。已保留轨道的正文在几何变化后仍溢出时，在同样式的隔离测量盒核对无轨道的完整宽度，避免此前变窄形成的换行导致短列表一直占位。测量盒只用于尺寸计算，原列表的节点、焦点、滚动位置和 700ms 显隐继续由浏览器与共享处理器维持。允许文件补充 `TaskDispatchRunViews.tsx`，原独立的历史派发展示以外的入口保持共享样式。 [历史区域](../../src/modules/projects/TaskDispatchRunViews.tsx:100) · [局部样式](../../src/modules/projects/requirement-flow.css:24)

复验覆盖冷挂载后的浅深五态、空计划、短记录、折叠区和窄屏变宽时的临界换行，继续核对历史账本与真实位置。新候选的实际显影取证在集成阶段执行。

第二轮本域验证完成九组定向检查：冷挂载长列表、键盘滚动与停止宽度／焦点保持、短／空／长互切、折叠列表展开、变宽释放轨道、15个宽度下临界换行及非历史入口禁用。采用当前文件中组件的准确源码、实际本域 CSS 和共享滚动监听，Chrome 158.0.8127.108 中零页面异常。模块递归内存打包通过。工作树整体 `tsc --noEmit` 返回三处错误，分别位于 App 的 `approvalRoute` 和 Workspace 的两处旧 `runFocus` 类型，本次文件未报错，也未修改这些范围。原生候选、设计动态对照及账本复验仍由集成阶段执行。本域执行脚本和日志保存在工作树 `docs/tmp/cr143-history-gutter-stable-check.cjs`、同名 `.log` 以及 `cr143-history-gutter-stable-tsc.log`，由精确交接清单记录指纹。
