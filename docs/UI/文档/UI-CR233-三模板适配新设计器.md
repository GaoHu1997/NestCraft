# UI-CR233-v1：三套内建编排模板适配新设计器

- 日期／状态：2026-12-31 设计；2027-01-01 用户确认并授权编码；**正式组件已按本稿实现，隔离级设计／软件对照通过，待用户验收**。
- 归属：[CR-233](../../PRD/CR-233-三套内建编排模板适配新设计器.md)；[STORY-134 CR-233](../../Plan/Story/STORY-134-画布编排与串并行分支汇聚.md#cr233)；FEAT-031。
- 唯一入口：[仿真原型UI.html](../仿真原型UI.html?design=orchestration-designer-cr232)。内部资源：`docs/UI/orchestration-cr232/v4.2/`。v1～v4.1 保留历史，不再作为当前浏览基准。
- 继承：[UI-CR232-v4](UI-CR232-流程设计器重设计.md) 的三栏布局、BPMN 形状、拖入／悬浮拖线、线上条件、右栏 I/O、显式保存和运行分层记忆；本稿只替代三套内建模板、宿主投影、退回线与旧模板适配范围。
- 滚动义务：`UI-SCROLL-001` / UI-CR049-v1；实际滚动时仅目标容器显示，最后一次滚动后 700ms 隐藏，悬停／聚焦不唤醒。本稿新增模板横向条、画布、右栏和适配弹窗均为独立滚动目标。

## 视觉与交互

1. 顶栏第二行固定显示“全局模板 3 个”及三张模板页签，当前项以主色底线和浅底标识；每项显示用途摘要与“新编排／待适配／未保存”状态。桌面保留三张并排的页签；窄屏横向滚动，第三项以部分露出提示可继续滑动。
2. 模板页头把“任务运行”语义换成“保存模板”。顶部持续显示生效模板版本；保存按钮只在草稿有改动时可用。保存成功显示新版本，保存失败保留内容和未保存状态。
3. 模板编辑器复用同一画布：节点库在左，BPMN 画布居中，配置栏在右；底部“更多设置”继续进入专业配置抽屉。
4. 条件网关为带 `×` 菱形；条件只配置在出线上。退回线使用橙色虚线、方向绕行到责任节点，线上标签显示实际表达式，避免穿过中间任务卡。
5. 宿主节点有“宿主”小标记和“宿主输入 · N 个投影端口”摘要。右栏使用“输入／提示词／输出”页签，并在输出页显示模型原始交付 → 宿主校验封存 → 运行产物投影。
6. 宿主 JSON 字段允许用于下游变量和条件，但字段来源标注“宿主回执派生”；文档端口必须有写入与回读证明；记忆端口只属于本次运行，不晋升长期记忆。
7. 旧模板页签显示“待适配”。打开适配弹窗后并列展示旧编排与新编排；确认按钮只把转换结果放入草稿，保存仍由用户完成。
8. 只读、保存失败、保存中、遗留字段失效、适配冲突和模板已被其他窗口更新的状态，均保留可检查草稿并提供准确定位。

## 三套模板覆盖

| 模板 | 画布与端口 | 条件／失败 | 截图 |
| --- | --- | --- | --- |
| 正向开发 | 开始 → 需求理解 → 实现 → 验证 → 评审 → 条件网关 → 结束；JSON、文档和分层记忆全链路 | 正常结束为默认线；`review_result.passed == false` 时退回“实现任务”，最多 3 次 | [浅色退回条件](../../Test/screenshots/cr233-design/01-forward-return-condition.png) |
| 逆向整理 | 入口账本 → 三域取证 → 宿主自动登记 → 四类资料 → 汇聚 → 宿主评分 → 结束 | 登记、资料与评分显示宿主投影；模型原始交付与回执不覆盖 | [宿主投影](../../Test/screenshots/cr233-design/02-reverse-host-projection.png)／[深色](../../Test/screenshots/cr233-design/06-reverse-dark.png) |
| 重构前重大问题分析 | 流程基线 → 设计／异常双路分析 → 根因汇总 → 宿主保存完整报告 → 宿主评分 → 条件网关 → 结束 | `score_projection.continue == false` 时返回根因汇总，最多 2 次；低分不扣留报告 | [宿主评分](../../Test/screenshots/cr233-design/03-refactor-host-score.png)／[退回条件](../../Test/screenshots/cr233-design/04-refactor-return-condition.png) |

旧模板适配预览：[05-legacy-adapt-preview.png](../../Test/screenshots/cr233-design/05-legacy-adapt-preview.png)。窄屏画布：[07-forward-mobile.png](../../Test/screenshots/cr233-design/07-forward-mobile.png)。

## 场景编号

| 编号 | 入口参数 | 覆盖 |
| --- | --- | --- |
| SC-233-01 | `template=forward&scene=forward-return` | 正向模板、类型化退回线、线上条件 |
| SC-233-02 | `template=reverse&scene=reverse-host` | 逆向宿主输入、模型原件、只读运行投影、JSON／文档／记忆端口 |
| SC-233-03 | `template=refactor&scene=refactor-host` | 报告与评分宿主投影、非阻断状态 |
| SC-233-04 | `template=refactor&scene=refactor-return` | 评分继续判断、类型化退回与返回上限 |
| SC-233-05 | `template=forward&state=legacy` | 旧模板识别、差异预览、仅在草稿中适配 |
| SC-233-06 | `template=forward&state=dirty` | 未保存、保存可用、切模板保留草稿 |
| SC-233-07 | `state=save-error` 后触发保存 | 保存失败保稿 |
| SC-233-08 | `state=readonly` | 只读、编辑和保存禁用 |
| SC-233-09 | `theme=dark` | 深色主题 |
| SC-233-10 | 390×844，无 `scene` | 画布优先、模板条横向滚动、保存入口可见 |

## 确认与实现边界

用户已于 2027-01-01 确认“宿主专用合同 + 独立运行投影”、两类默认退回线和旧模板显式保存三项取舍，并授权编码。正式 `TemplateFlowEditor`、`FlowDesigner`、`OutputPanel` 与 `ConditionPanel` 已按本稿接入；隔离 IPC 软件验证为 **12/12 通过、0 失败**。新增检查确认退回线为橙色虚线、使用独立箭头，并在线保留类型化条件标签。

软件隔离壳使用正式 React 组件和合成模板读取／保存响应，不连接真实 SQLite、模型、CLI 或业务运行。所有截图均作为实现证据，不替代真实 Tauri／WebView2 整窗、真实文件选择器与后端整链验收。

## 验证与资源指纹

2027-01-01 通过 `node scripts/verify-cr233-design.mjs` 实际打开唯一入口映射的 v4.2 资源：**31／31 通过、0 页面异常**。覆盖三模板、正向与重构退回条件、逆向和报告宿主投影、旧模板预览与确认后未保存草稿、保存失败保稿、深色、390px 画布优先、保存入口可见、模板条横向滚动，以及右栏实际滚动后显示、800ms 复核已隐藏的 `UI-SCROLL-001` 动态证据。结构化结果与资源 hash 见 [cr233-design-results.json](../../Test/cr233-design-results.json)，实际说明见 [REPORT-CR233-设计验证](../../Test/REPORT-CR233-设计验证.md)。

| 资源 | SHA-256 |
| --- | --- |
| `index.html` | `c18a730b5558175b8e0ece565cb3dff622f5c8ad8cdd010c58c4f737d2bda7a5` |
| `template-model.js` | `5133286a130ef9e88e7132bd8a593639b21883b582c3bec6f507dae0825da393` |
| `templates.js` | `f825dccf46cb5559e54e2c7ed5069303e722e37f094d8816d0a5a4bedae9d2b7` |
| `templates.css` | `2599674e876221fb68faa5570b7f50220e458a7dfeab3c5ac392a6757b70bafb` |

本验证仅限设计资源和浏览器隔离环境；没有启动 Tauri／WebView2、正式 SQLite、真实模型、文件系统导入、模板保存接口或业务流程。

## 正式组件对照

2027-01-01 对正式 React 组件重复三类视口与状态，机器结果见 [cr233-software-results.json](../../Test/cr233-software-results.json)，实现说明见 [REPORT-CR233 实现与设计对照](../../Test/REPORT-CR233-实现与设计对照.md)。

| 场景 | 设计稿 | 正式组件 | 对照结论 |
| --- | --- | --- | --- |
| 正向模板与线上退回条件 | [设计](?design=orchestration-designer-cr232&template=forward&scene=forward-return) | [浅色软件](../../Test/screenshots/cr233-software/01-forward-light.png) · [条件](../../Test/screenshots/cr233-software/02-forward-return-condition.png) | 三栏骨架、菱形网关、普通出线和橙色虚线退回箭头一致；条件只在线上编辑，标签显示 `passed = false` |
| 逆向宿主投影 | [设计](?design=orchestration-designer-cr232&template=reverse&scene=reverse-host) | [文档投影](../../Test/screenshots/cr233-software/03-reverse-host-document.png) · [验收记忆](../../Test/screenshots/cr233-software/09-reverse-acceptance-memory.png) | 右栏保留模型原始交付、宿主校验封存、运行产物投影三段关系；宿主端口只读，文档名不再重复“资料” |
| 重构评分与退回 | [设计](?design=orchestration-designer-cr232&template=refactor&scene=refactor-host) | [宿主评分](../../Test/screenshots/cr233-software/04-refactor-host-score.png) · [退回条件](../../Test/screenshots/cr233-software/05-refactor-return-condition.png) | 报告先交付、评分非阻断；条件读取 `continue = false`，达到上限继续的语义可见 |
| 旧模板安全适配 | [设计](?design=orchestration-designer-cr232&template=forward&state=legacy) | [差异预览](../../Test/screenshots/cr233-software/06-legacy-adapt-preview.png) · [未保存草稿](../../Test/screenshots/cr233-software/07-legacy-adapt-unsaved-draft.png) | 目标明确显示 `forward@2`；确认后仍为未保存草稿，必须再次保存 |
| 保存冲突 | 设计稿 `state=save-error` | [冲突保稿](../../Test/screenshots/cr233-software/08-save-error-draft-retained.png) | 按钮恢复可用，名称、草稿和重试入口保留 |
| 深色与窄屏 | 设计稿 `theme=dark`、390×844 | [深色](../../Test/screenshots/cr233-software/10-forward-dark.png) · [390px](../../Test/screenshots/cr233-software/11-forward-390.png) | 深色语义令牌覆盖画布与宿主卡；390px 默认画布宽 390，模板条可横滑，保存入口在视口内 |
| `UI-SCROLL-001` | 700ms 动态设计证据 | [滚动中](../../Test/screenshots/cr233-software/12-scroll-inspector-active.png) · [停止后](../../Test/screenshots/cr233-software/13-scroll-inspector-idle.png) | 配置区实际滚动时显示、停止后隐藏；宽度保持 `412.475px`，未见抖动 |

实机检查还确认：390×844 无页面级水平溢出；模板页签 `clientWidth=366 / scrollWidth=735`；右栏从 `scrollTop=0` 滚至 `219.2` 时出现 `scrollbar-active is-scrolling`，停止后类名清除且宽度不变；深色 `--surface=#1e2126`。这些是隔离 Chromium 读数，仍需在真实 WebView2 中复核。
