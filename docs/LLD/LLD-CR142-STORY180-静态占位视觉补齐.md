# LLD-CR142-STORY180：VIS-STORY180-01 静态占位视觉补齐

- 身份：AI_Delelovelop / FEAT-009 / STORY-180；执行者 cr142-ole009。
- 状态：**Word静态部分已接入owned Rust并定向验证，API/SC06～07未修改**。2026-12-08 lead统一构建结束给出可写信号后，接入受检shadow算法；[新生产证据](../Test/REPORT-CR142-STORY180-静态框生产修复.md)为35普通/7可选分支/三格式内核绿。下文保留方案与探针时点描述，实际交付边界见生产报告。此次只处理已授权的必需视觉差异，不把未达设计项当普通后续优化。
- 有效设计：[UI-CR142-v2 SC-BUG022-05～07](../UI/文档/UI-CR142-知识库四项修正.md#23-场景-3office-嵌入对象)、[当前可操作资源](../UI/knowledge-cr142/index.html)。UI-SCROLL-001继承UI-CR049-v1；新占位本身无滚动，不禁用文档滚动。
- 事实与限制：[原生报告](../Test/REPORT-CR142-STORY180-原生编辑保存.md)。原生占位只有文案，Word无框；PPT/Excel缺辅助说明/图标及完整边框样式。未反向修改设计。

## 场景职责与最小方案

| 场景 | 静态 OOXML 可实现部分 | 必需宿主运行态／未决接口 |
| --- | --- | --- |
| SC-BUG022-05 阅读 | 原位置灰底、1px #A8B1BD虚线、6px圆角、34px等效图标、12.5px标题、11px辅助说明；对象不执行、不读内部预览 | 文档正文视觉需真实内核图审。图标采用本地静态几何／符号，不读取对象内缩略图 |
| SC-BUG022-06 编辑 | 同一静态框；不含OLE或活动关系。编辑删除/复制/改文案仍严格拒绝保存 | 设计的底部「对象不可交互；保存时原样恢复」是宿主提示；静态包不能判断当前阅读/编辑模式。需lead登记同Feature只读状态契约后由前端负责，不自行加API |
| SC-BUG022-07 保存 | 恢复算法继续保留对象字节/关系/位置、严格核验隐藏身份与全部占位文字 | 「正在恢复原始嵌入对象并核验字节一致…」是保存阶段的宿主提示，无法静态注入包完成；需统一会话阶段契约，不能用永久文案冒充动态状态 |

### Word

保持独立run位置和外包隐藏bookmark；将当前文字run改为 `w:pict/v:roundrect` 静态文本框：固定灰底、明确虚线与圆角，框内图标/标题和辅助文本，不插活动OLE/原缩略图，不添加外部关系。v:roundrect使用合法VML命名空间，其textbox内容为WordprocessingML文本。优先复用原对象已有宽高；探针夹具先用与设计示例相称的宽度，不能据此承诺全部对象尺寸布局。

风险：内核可能把VML转换为DrawingML或拆run；仅当隐藏bookmark仍一对一、边界内完整静态内容可核对、包无新活动部件，才能接入生产。若新增图片/关系依赖，则需显式独立保存与严格恢复，不能放宽guard。

2026-12-08有效UI05d17…新增SC05-small准入：合法96pt×48pt不因图标小而拒绝，原flow位置显示可读说明框，下限260px/72px受文档文字容器宽度约束，原fragment/原尺寸恢复不变。生产按该规则计算显示宽高和文本列宽，固定框内段落行高/尾空段落避免辅助说明裁剪；原件对象不被放大。实际审查红绿、同源PDF图及最终BC0源见[审查修复报告](../Test/REPORT-CR142-STORY180-审查修复与只读字段.md)。窄表格/任意版式仍需实际验证，不以此普通段落探针宣称全集兼容。

### PPT / Excel

保留原 `xfrm` / 原 `twoCellAnchor`，现有文本shape使用 `roundRect` 几何、灰底、明确虚线颜色宽度，标题/辅助为两个文本段，图标为独立静态符号/几何。无新OLE/活动关系，不删除原正文/单元格。唯一身份仍在 `cNvPr name`，不在正文。

框尺寸取原对象，不凭设计截图尺寸改原对象位置。文字需要适配高度/宽度，必须真实渲染核对；过小尺寸应记录兼容限制而不是静默裁剪辅助说明。

## 恢复校验影响（待探针后实现）

- 原对象/关系/位置保存方案不变；唯一隐藏身份不放宽，重复/缺失/跨文档/目标冲突拒绝。
- 精确核验从仅LABEL扩为完整标题+辅助说明+图标（按节点结构核对，容忍合法run拆分，不容忍文本变化）；结构由静态图形变更导致的内核改写必须有实测证据。
- 输出恢复后原OLE逐字复读核验及原件CAS保持；框/说明不写入恢复后的原对象，签名输出恢复原始XML与依赖。
- 必需回归：三格式prepare→内核save→restore→reopen；两对象/缺身份/复制身份/改辅助文字/预览依赖删除/混合图表；旧真实签名/CAS证据保留为旧基线，源码变更后受影响证据需重跑。

## 2026-12-08 单Word探针与严格双分支规则（生产尚未修改）

VML首图圆角过大、第二图辅助说明裁剪；改为原生DrawingML roundRect后真实PDF完整显示框/图标/标题/说明。唯一bookmark和同父bookmarkEnd在真实x2t保存后保持，但内核生成标准 `mc:AlternateContent` Choice/Fallback。详见[探针报告](../Test/REPORT-CR142-STORY180-静态占位视觉探针.md)。新视觉正例调用未修改的生产restore已红测：0通过/1失败，SAVE_FAILED，不能用新图成功充当保存成功。

预计严格识别规则（先反例后实现，不宽泛文本去重）：

1. 仅接受展开名 `http://schemas.openxmlformats.org/markup-compatibility/2006:AlternateContent`，恰好一个同命名空间Choice与一个Fallback，不嵌套；Requires必须解析到实测受支持WordprocessingGroup/Shape namespace，不接受未知前缀。
2. Choice只接受实测静态 `w:drawing/wp:inline/a:graphic/wps:wsp`；Fallback只接受实测静态 `w:pict/v:shape/v:textbox`。所有元素按展开namespace白名单，不以local-name判定；DOCTYPE/PI、OLE、控件、脚本、任意外联href/src、任意r:id/embed引用、未知元素/额外文本拒绝。
3. 每分支恰好一个WordprocessingML txbxContent；按 `w:t` 语义节点读取有序图标、标题、辅助文字，恰好等于固定三段（允许合法run拆分但不新增其他语义内容），两分支均必须精确一致。XML排版空白可忽略，任意重复实质文本不可去重。内核布局参数用独立约束核对，不以文本相等接受活动图形。
4. 图形extent/原锚点、颜色/几何/线型受检；Choice与Fallback宽高转换成统一单位对应，不以虚假fallback掩盖原对象位置变化。未知shapetype/活动形状属性拒绝。
5. bookmark仍全包一对一，复制/缺失/跨文档/范围重叠拒绝。两分支校验后仅把整bookmark包围静态run当一个可恢复对象，恢复原XML/关系/CFB，逐字原对象核验与CAS不变。
6. 必需反例：namespace伪造、额外Choice、嵌套AlternateContent、Fallback改标题/说明/图标、Choice相同但外联引用、同文本不同活动元素、复制bookmark、缺bookmarkEnd、额外语义文本、位置改变。不能靠所有反例当前均失败证明新规则正确；新的等价双分支正例须由红转绿。

## 同Feature宿主只读契约协调（尚未实施）

lead已提出待登记契约：`SessionView.hasInertObjects` 来自 `prepared.charts` 中递归OLE计划，而非任意外链图表。`OfflineCharts.has_inert_objects()` 为只读递归查询，不改变权限、DB、IPC输入。前端在true且编辑时显示固定说明，保存时合并唯一等待文案，不新增浮层、不伪造“恢复已开始”的细分进度。SC07有效设计需由设计者说明实际能表示的“保存并核验原对象保护”阶段，不能永久写入静态包。当前只是协调方案，未新增后端字段或前端源；允许范围与正式接口登记完成后由lead通知实施。

## 修改与并行边界

当前仅新增本专属LLD/合成XML探针/报告；**不改生产六源、SessionView/API、共享PRD/UI， 不写 `docs/tmp/cr142-story180-desktop`**（已交cr142-feat009独占181）。独立探针输出限 `docs/tmp/cr142-ole-visual-probe`，只读复用既有隔离x2t/字体。

探针通过并经lead协调后，预计生产文件仅 `kb_office_ole.rs` 与专属恢复测试；若确需运行态字段，先由lead登记共享契约再分派对应owned Rust/前端。未实现状态不能登记为已完成。

## 验证分层

1. 合成新包与XML合法、无CFB/活动OLE关系/外联新增，源包SHA保持。
2. 使用真实只读隔离x2t转换PDF并渲染逐图检查；允许等效单位差异须先登记，不用XML/exit0冒充视觉通过。
3. 检查内核往返后的bookmark/shape身份与占位全部文字；尚未跑生产严格restore时明确为技术探针。
4. SC06/07的宿主提示保持未实现，不能仅靠SC05探针关闭整个VIS。
