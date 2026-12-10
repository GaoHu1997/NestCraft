# LLD-CR143／FEAT031：画布与表单视觉修复

- 2026-12-08；`projectId=AI_Delelovelop`，`featureId=FEAT-031`；本域执行代理 `/root/feat031_canvas_forms_fix`。
- 授权：[主工作包](WP-CR143-正式实现与集成.md)登记用户「授权编码」「继续。完成所有」。仅正式原生验收发现的NV143-04、FV143-01／02与本域密度修正，不扩其他Feature，不含发布／安装版替换。
- 关联：[STORY-170 AC-19／20／22／26](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md)、[UI-CR143-v1.1及v1继承](../UI/文档/UI-CR143-通用编排与节点会话.md)。采用v1.1 styles/app现行资源hash及父baseline；设计保持有效稿，不追随软件错误修改。
- 唯一责任源：`FlowCanvas.tsx`、`NodeConfigDrawer.tsx`、`cr143-node.css`、`cr143.css`。Panel、RunView、Popover及后端由同Feature状态包负责。本次无持久数据、接口或依赖变化，DB复用现行定义且不修改。

## 实现前根因与方案

1. 画布mount-only居中在桌面→390后保留旧scrollLeft，700px舞台中心离开可视区域。每次resize强制居中会丢手动位置；选容器ResizeObserver维护图中心相对的世界坐标锚点，初次居中、resize／缩放按锚点转换。返回viewport显式恢复优先，隐藏零宽不污染锚点，不引起resize循环。
2. 删除节点受旧danger类红色继承，而有效稿文字操作显示主色；在本域专用文字按钮规则消除旧继承，保持删除动作／确认／禁用不变。
3. 抽屉／创建的10px有效宽差、纵向密度需先量真实组件与设计outer/client/gutter/padding/line-height后修最小继承；不能凭截图断言根因或动态改滚动条宽度。新增精确回归对齐同CSS390，滚动前后尺寸稳定。
4. 1280深抽屉单次失败未再复现，根因未确定；只记录代码路径与未证假设，不加盲重试。

## 工作包义务与验证

| 编号 | 源与版本 | 实现／验证责任 |
| --- | --- | --- |
| AC-170-20／26 | SC-143-04，UI-CR143-v1.1继承v1 | FlowCanvas；首次390、1440↔1280↔390、父容器独立resize、用户手动scroll后resize、90%缩放、显式viewport恢复的真实组件图和状态 |
| AC-170-19／26 | SC-143-03／05，有效节点及开始定时表单 | NodeConfigDrawer／cr143-node.css；相同样例／主题／视口几何、主色文字操作、思考等级后密度与可访问字段，成对截图 |
| AC-170-26 | SC-143-02／11，创建modal | cr143.css；实际modal宽／高与正文固定占位，低高度真实滚动，成对图 |
| UI-SCROLL-001 | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)及[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c` | 双向画布／抽屉／textarea／modal；固定10px轨道、实际scroll唤醒／连续／700ms停止／hover隐藏、嵌套隔离、文本／焦点／选区保持。禁止隐藏滚动的测试参数或样式 |

组件检查及TypeScript只证明本域行为；最终根同源前端构建、原生WebView2修复复验及完整成对视觉另行登记。修复输出根 `docs/tmp/cr143-feat031-final-canvas-fix-result.md` 与准确delta／源hash；不声称用户验收。

## 当前状态

本包源码修复与组件检查已完成，仍待根受检集入、原生候选重建及用户验收。[实际验证报告](../Test/REPORT-CR143-FEAT031-画布与表单视觉修复.md)分别登记Canvas36项、表单42项、受控通知延迟2项和本域18源0类型诊断。4产品源最终停止指纹见根tmp清单；未执行原生与完整构建不记通过。

2026-12-08实际测量补充：定时“仅在应用运行期间触发”的note继承旧1.5行高，12px字体下为18px；有效稿为19.2px。该项使note高度少1.1875px、未来时间表上移同量。按本域note显式1.6修，不更改定时行为、时区、提示或有效设计。

CV-143-01独立审查追加：仅scale/left/top快照不能覆盖“宽窗入会话／窄窗返回”和“手动偏移经宽窗保存后再窄”组合。先登记修订快照：FlowViewport追加可选horizontalOffset／viewportWidth／worldWidth，getViewport捕获真实scroll后同步偏移；同几何恢复原left精度、异几何按当前图中心加保存世界偏移恢复，宽窗clamp不重定义偏移。旧快照未带新字段仍按绝对left兼容，不声称可推回旧记录不存在的捕获尺寸。该对象继续由现有Panel/RunView原样传递，无API／DB变更，追加两组合及恢复后立即滚动回归。

静态原图独立审查继续发现定时内部radio左偏5px及星期chip每项少1px。真实同390 computed测量确定：设计radio保UA `margin:3px 3px 0 5px`，软件旧reset为`0 3px 0 0`；设计checkbox为`3px 3px 3px 4px`，软件旧reset为`0 3px`。按有效稿恢复这两类控件的明确margin，不改整个组宽、不改选择状态或逻辑，补radio／首checkbox／第五chip几何与成对图。

CV-143-02可见提交恢复缺口：`canvas-final-v4`浅色宽窗会话→窄窗返回一次出现left0，深色未现。不能凭再跑通过定因。增加真实组件的受控ResizeObserver通知600ms延迟夹具，浅深均确定复现：可见状态提交时scale/worldWidth不变，旧layout effect依赖不触发，pendingRestore只等异步通知。选定根因修复是每次React布局提交核对实际容器并消费可见pendingRestore；原有同几何guard阻止无关写scroll，纯CSS尺寸变化继续ResizeObserver，不加sleep/retry、不改UI或滚动条。用相同延迟夹具验证恢复不依赖通知时序，再复验正常resize/偏移/旧快照与700ms。

抽屉尾部密度封存补核：独立目视指出滑块长度差；`measure-tail`实际确认执行节点正文设计1014／软件990（24px），开始定时857／829（28px）。根因是新summary弱选择器被旧`.orch-panel summary`4px、advanced summary6px padding覆盖，闭合summary清12px margin规则与有效稿不同，以及软件条件渲染缺20px空错误预留。执行advanced本身同高、依赖少4px加错误20；定时两details各少4px加错误20，精确对账。按本域高优先级summary padding0/margin12、移除闭合清margin、保留20px错误预留修，不改展开字段内容／业务校验／滚动机制。仅解冻NodeConfigDrawer／node.css，Canvas92656仍冻结，不使状态包返回证据失效；修后核scrollHeight与底部成对图。

## 2026-12-08 窄屏会话往返及正文滚动占位

本增量执行者 `/root/feat031_gutter_recovery`，项目 `AI_Delelovelop`、FEAT-031，原第5／6条、STORY-170 AC-22／23／26。主工作包的「授权编码」「都完成一下」覆盖本域修复与必要验证。沿用 UI-CR143-v1.1 及 v1 的 SC-143-04／07～09／11，设计版本、记录与截图基线保持有效。允许写入 `cr143.css`、`cr143-run.css`、本节和复现脚本。数据库、API、视口快照契约和归档消息无变更。

原生候选713b在390浅深两组入会话时保存的画布 `clientWidth=390`，返回为380而外框仍为390.4。原有按世界锚点恢复代码因此增加4.8px横滚。点击会话前输出卡滚动未改变画布位置。设计中的节点浮层和会话正文实际分别占用10px竖轨道，软件的两处有效内容宽约多10px，改变提示词换行。根现有原生轨迹和图审提供现象证据。

Windows Chrome 158 隔离探针显示，标准 `scrollbar-width:thin`／`scrollbar-color` 在传统模式下预留10px，在覆盖型滚动条模式下占位为0。覆盖模式下仅加 `scrollbar-gutter:stable` 仍为0，同时把这两项设为 `auto` 可让既有 WebKit 自定义10px滚动条规则接管，两种模式均在溢出时预留10px。选取这一局部原生绘制路径统一占位，用 `@supports selector(::-webkit-scrollbar)` 保留其他引擎的标准细滚动条。保留 `overflow:auto` 自然处理无溢出，避免 `stable` 在普通空内容上预留一条不可用轨道。共享样式继续为滑块透明及活动色着色，保持已有700ms计时和原生滚动。

| 义务 | 实现与验证 |
| --- | --- |
| AC-22／26，SC-143-04／07／09 | 核画布390浅深各两条真实导航返回与桌面抽测。保存90%缩放、有意的横纵偏移，验证会话前后 `clientWidth`、外框、节点及浮层坐标保持。覆盖传统和覆盖型模式。 |
| AC-22／23／26，SC-143-08／09 | 核节点浮层正文、整页归档正文的外框、可用宽度、同源提示词卡。只在这两个实际滚动容器采用已有绘制轨道，嵌入的单条消息保留可见溢出。 |
| UI-SCROLL-001，SC-143-11 | 采用 UI-CR049-v1／CR-049（hash `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`），画布／浮层／会话测初始、hover、实际和连续滚动、停止790ms采样、父子隔离、无溢出；原生输入在根回归验证。实拍滑块，禁止隐藏参数或测试样式。 |

执行计划为先核实滚动实现和有效稿、再冻结本域补丁并运行组件回归、最后由根精确集入及重建候选并原生复验。Chrome 覆盖模式是原生机制的针对性实验条件，最终 WebView2 同条件结果仍由根登记。

本域回归已完成。Chrome 158普通模式与覆盖型滚动条模式各5项通过，三处滚动容器在390浅深各五态几何稳定。两条会话返回均维持90%及往返前同一偏移，归档气泡和浮层的可用宽各收回10px。短会话与短浮层不溢出时没有轨道占位。试验调整与原生复验边界见根工作区交接记录 `docs/tmp/cr143-feat031-narrow-gutter-fix-result.md`。
