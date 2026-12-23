# CR-168：设置中心统一、模型检测重构、模型视觉回填与 Office 打开修复

- **状态**：**已授权编码 · 已实现，待验收**（2026-12-18 用户直接列出四项问题并要求统一／重构／修复）
- **来源**：2026-12-18 用户反馈原文：
  1. 「现在设置的各页面风格不统一，需要统一一下，且不应因为切换菜单导致弹出框高度变化，同一个菜单不同 tab 的样式、操作尽可能统一，模型检测整个页面都需要重构」
  2. 「模型管理自动获取思考等级有一些支持图片输入的(deepseek v4.1 flash、gpt6.1sol)没有勾选视觉，不知道是没有获取到还是怎么回事，需要修复」
  3. 「知识库打开 word 报错：UNSUPPORTED_RESTRICTED: 部件包含宏、活动对象或外部更新字段（部件：word/_rels/settings.xml.rels）需要修复不能打开 dec/docx/excle/ppt 等的问题」
  4. 「现在所有的关闭按钮提示文字都太多了，精简，没需要写一堆。」
- **关联层级**：
  - 设置中心统一骨架：[EPIC-007](../Plan/Epic/EPIC-007-AI设置与引擎管理.md) → [FEAT-013 统一设置入口与菜单](../Plan/Feature/FEAT-013-统一设置入口与菜单.md) → [STORY-232 设置中心跨页统一与弹窗定高](../Plan/Story/STORY-232-设置中心跨页统一与弹窗定高.md)
  - 模型检测页重构：[EPIC-007](../Plan/Epic/EPIC-007-AI设置与引擎管理.md) → [FEAT-014 供应商模型与能力适配](../Plan/Feature/FEAT-014-供应商模型与能力适配.md) → [STORY-233 模型检测页整体重构](../Plan/Story/STORY-233-模型检测页整体重构.md)
  - 自动获取思考等级回填图片输入：[FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md) → [STORY-234 自动获取思考等级回填视觉模态](../Plan/Story/STORY-234-自动获取思考等级回填视觉模态.md)
  - 知识库 Office 打开误拦截：[EPIC-005](../Plan/Epic/EPIC-005-知识资料与语义检索.md) → [FEAT-009 知识库目录与正文阅读](../Plan/Feature/FEAT-009-知识库目录与正文阅读.md) → [STORY-235 知识库 Office 常见文档打开误拦截修复](../Plan/Story/STORY-235-知识库Office常见文档打开误拦截修复.md)
  - 关闭按钮提示文案：[FEAT-001 工作台框架与可操作评审](../Plan/Feature/FEAT-001-工作台框架与可操作评审.md) → [STORY-236 关闭按钮提示文案精简](../Plan/Story/STORY-236-关闭按钮提示文案精简.md)
- **可操作设计基准**：[UI-CR168-v1 设计说明](../UI/文档/UI-CR168-设置中心统一与模型检测重构.md) · [唯一公开原型 → settings-cr168](../UI/仿真原型UI.html?design=settings-cr168)
- **工作边界**：按用户本条四项直接要求进行正式编码；仅改正式软件与对应文档，不新增依赖、不改数据表结构、不发布、不替换便携版。

## 1. 现状问题诊断

| 编号 | 现状事实 | 用户可见后果 |
| --- | --- | --- |
| G1 | 设置弹窗默认 `1040×700`，但 `cr118-routing.css` 对「模型路由」用 `:has(...)` 特判为 `760px`；`cr085-abilities.css` 对 Tools 的 `max-width` 也随切换变化；页头有 66/68/71 三种高度、四种内边距，正文顶部 padding 有 0/18/24/32 四种值。 | 切换一级菜单时弹窗上下抖动、内容起点跳动，页面不像同一个设置中心。 |
| G2 | 设置内二级页签各自实现：`.set-tabs` 38px/13px、`.cap-tab` 42px/12.5px、`.plug-tab` 42px/13px、路由筛选 `.route-tab` 26px；同类操作（图标/数量徽章/选中下划线）各不相同。 | 「同一个菜单不同 tab」样式与操作不统一。 |
| G3 | 「模型检测」仍是 CR-058/CR-085 叠加的旧页面：整块工具栏裸放在滚动区，结果区只有 108px 定高文本格，20 针是长列表，无清晰的配置区/结果区/列表区层级，和 CR-164 之后的设置工作台语言完全脱节。 | 「模型检测整个页面」观感陈旧、层级混乱。 |
| G4 | 内置思考等级知识库源 `knowledge.ts` 每条有 `input: ['text','image']`，但 `scripts/gen-think-kb.mjs` 生成 `think_kb.rs` 时只抽出 efforts/defaultEffort/contextWindow/maxTokens/imageGen/note，丢掉了 `input`。`resolve_efforts` 的 `vision` 只取上游 `/models` 信号，模态库回填只有「独立生图」，图片输入永远 unknown。 | 自动获取思考等级后 `deepseek-v4.1-flash`、`gpt-6.1-sol` 等已声明含 `image` 的模型，视觉未勾选且来源未知。 |
| G5 | `kb_preview.rs::check_xml` 对每个 XML 标签做整串小写子串扫描，特征含 `attachedtemplate`；正常的 `word/_rels/settings.xml.rels` 中 `Type=".../relationships/attachedTemplate"` 必然命中，整份文档被报 `UNSUPPORTED_RESTRICTED: 部件包含宏、活动对象或外部更新字段（部件：word/_rels/settings.xml.rels）`。同时正常外链超链接（hyperlink 关系）也会在 TargetMode 非 Internal 分支被拒。 | 带 Word 模板关系或超链接的普通 docx 打不开，用户以偏概全为「doc/docx/excel/ppt 都不能开」。 |
| G6 | 多个关闭按钮的悬浮 `title` 是说明长句：窗口页签关闭 `关闭此Tab，保留内存状态`，顶层折叠列表关闭 `关闭 ${item.label}`，设置 `关闭设置`，侧栏开关 `关闭侧边栏`/`关闭辅助栏` 等；同功能不同文案。 | 提示文字「太多」，且没有统一。 |

## 2. 需求与范围

### 2.1 设置中心跨页统一（STORY-232 / STORY-233）
1. 设置弹窗在 7 个一级菜单间切换时外框尺寸恒为同一值：桌面 `1040×700`，受限视口 `max-width:100vw-32`／`max-height:100dvh-40`；切换菜单不改变宽、高、位置。
2. 所有一级页共用同一 68px 页头：18px 标题 + 一行 11.5px 说明（使用 `TABS[].sub` 同一来源，不写第二套）；右侧动作区统一同高、右对齐，保留原有无障碍名称。
3. 所有一级页的滚动正文共用同一内边距 `18px 24px 28px`；不再用 `:has()` 使顶部 padding 随菜单变化（模型路由自己的 `.route-scroll` 保留原内部滚动）。**2026-12-21 BUG-053 修订**：可见通用页是例外，因 `.g-bar` 分组条粘附在滚动区顶边，顶部内边距为 `0px`（左右 24、底部 28 不变）；有效设计 [UI-CR140-013-v2](../UI/文档/UI-CR140-FEAT013-通用滚动边界.md)。
4. 设置内二级页签统一为同一规格：42px 高、12.5px 字号、4px 间隔、11px 水平内边距、选中 2px 主色下划线、数量徽章同一圆角/字号；`.set-tabs`（模型管理/SDK 与 CLI）与 `.cap-tab`/`.plug-tab` 一致，`.route-tab` 仅作筛选胶囊保留其筛选语义。
5. 模型检测页整体重构（详见 §2.2）。

### 2.2 模型检测页重设计（STORY-233）
- 统一层级：**配置卡 → 结果概览 → 20 针清单** 三段卡片，沿用 CR-164 的 10px 圆角卡片、1px 边框、10px 间距与 13.5/12.5px 字阶。
- 配置卡：标题「检测目标」+ 说明；一行两个 label 的供应商/模型下拉（保留全部 aria-label 与禁用逻辑）；主按钮「开始检测」；指纹采样时显示「停止指纹采样」；历史记录仍在原 `probe-hist-wrap` 悬浮下拉中（`aria-expanded`、`role=listbox`、`aria-selected` 全保留）；历史回看显示「退出历史回看」。
- 状态信息：客户端身份从裸 caption 改为同卡 `probe-config-meta` 胶囊；供应商读取失败、切换提示、blockReason 文案原样保留在卡片内。
- 结果概览：原 6 项（状态/评分/等级/真伪/渠道/耗时）改为等宽 6 格指标块（≤720px 3 列），`probe-result` 的 `aria-progressbar` 进度条和 `AttributionLine` 原样保留；结果区不再固定 108px 死高，随归因行自然增高；空闲时使用虚线边框空态。
- 20 针清单：`probe-list-card` 标题「20 针探针」+ 进度计数「n / 20」；`.probe-rows` 改 **2 列网格**（≤720px 单列），每针 `P1` 编号胶囊 + 状态点（原 `role=img aria-label` 不变）+ 名称/note + 耗时。保留 `role=list/listitem` 语义。
- 状态覆盖：空闲、运行中（逐针 running、进度、P20 指纹采样文案）、完成（六格有值）、证据不足（`ratingAvailable=false`）、历史回看、供应商读取错误重试。
- 不改变：20 针清单与名称、`PROBE_LIST`、`modelProbeRun`/`modelProbeCancelFingerprint` IPC、历史 API、归因算法、任何后端计算。

### 2.3 模型视觉自动回填（STORY-234）
- 根因：`scripts/gen-think-kb.mjs` 没抽出参考知识库的 `input: ['text','image']`，`think_kb::Entry` 无该字段，`resolve_efforts` 的 `vision` 只信上游信号。
- 修复：`Entry` 增 `vision: Option<bool>`（由 `input` 是否含 `image` 生成，缺 `input` 记 None 未知）；`resolve_efforts` 做 `vendor.or(library)` 逐字段回填，`modality_sources.vision` 给出 `knowledge` 来源；`modality_source` 含 knowledge。vendor 显式 false 仍优先（不覆盖厂商信号），未知继续 unknown 不猜。
- 必须修复示例：`deepseek-v4.1-flash`（别名 `deepseek-flash`）、`gpt-6.1-sol` 在无 vendor 行时 `vision === Some(true)` 且来源 `knowledge`。

### 2.4 知识库 Office 打开误拦截（STORY-235）
- 根因一：`check_xml` 的整串兜底特征表把关系 `Type` URI 里的 `attachedTemplate` 当「外部更新字段」。正常 `word/_rels/settings.xml.rels` 必有此 URI，整份拒开。
- 根因二：`check_xml` 的 TargetMode 非 Internal 分支只认「缓存图表外链/工作簿外链」，把普通 `hyperlink` 超链接关系与 `attachedTemplate` 模板关系一律拒绝；`EmbeddedLinks::record` 又会用 `relationship_target` 把 URL/文件路径当包内路径拒掉。
- 修复：移除 `attachedtemplate` 全局子串；新增 `inert_external_relation` 只放行「`hyperlink` 类型」和「`word/settings.xml` 的 `attachedTemplate` 类型」且 TargetMode=External、target 非空非控制字符的关系；这些关系不解析目标、不入 external/缓存校验、不联网；`check_xml` 与 `EmbeddedLinks::record` 共用同判定。
- 仍拒绝：宏（vbaProject、macroEnabled、ActiveX）、DDE/INCLUDETEXT/INCLUDEPICTURE 外部字段、未知外部关系、OLE 活动对象、外部更新关系等全部原规则不变。
- 覆盖：docx/doc/xlsx/xls/pptx/ppt 常见文档不再因正常模板关系/超链接被拒；同一修复覆盖三格式的导出链（check_office 共用）。

### 2.5 关闭按钮提示文案（STORY-236）
- 所有「关闭」语义图标按钮的悬浮 `title` 一律精简为「关闭」（若按钮还承担打开/关闭切换，保留语义后同样只用「关闭」）；不再写解释长句，不改变 `aria-label`（读屏名称保留完整）。
- 涉及：`src/App.tsx` 窗口页签关闭与窗口关闭、`src/components/top-window-tabs.tsx` 折叠列表关闭、`src/modules/settings/index.tsx` 设置关闭、`src/modules/workbench/Workbench.tsx` 侧栏/辅助栏关闭。

## 3. 不包含
- 不修改模型检测的探针算法、后端请求、评分或归因规则。
- 不新增/删除任何设置字段、供应商配置能力或数据表。
- 不重写 OnlyOffice／Office 内核，不放开真实宏、ActiveX、DDE 等安全拒绝。
- 不改窗口标签页结构、不增加新的导航入口。

## 4. 验收标准（AC）

| 编号 | 验收标准 | 归属 |
| --- | --- | --- |
| AC-CR168-01 | 给定设置中心在 7 个一级菜单间切换，当切换前后量测 `dialog.set-modal`，则外框宽高一致（1440×900 下 1040×700），无高度/宽度跳动。 | STORY-232 / FEAT-013 |
| AC-CR168-02 | 给定任一一级页，则页头为同一 68px 结构（18px 标题 + 源自 `TABS[].sub` 的一行说明），正文滚动区内边距一致（18/24/28），无 `:has` 的每菜单 padding 特例。**2026-12-21 回归修订**：可见通用页 `.set-scroll` 顶部为 `0px`（`.g-bar` 贴滚动区顶边），左右 24／底部 28 与其它页 18/24/28 不变。 | STORY-232 / FEAT-013 |
| AC-CR168-03 | 给定设置内二级页签（模型管理、SDK 与 CLI、能力管理、插件），则它们同为 42px 高、12.5px 字号、2px 选中下划线、同一数量徽章样式。 | STORY-232 / FEAT-013 |
| AC-CR168-04 | 给定模型检测页，则呈现配置卡→结果概览→20 针清单三段卡片；空闲、运行中、完成、证据不足、历史回看、错误重试六态可用；20 针编号/名称/状态/耗时、历史下拉、进度条、归因行完整保留。 | STORY-233 / FEAT-014 |
| AC-CR168-05 | 给定上游无视觉信号的 `deepseek-v4.1-flash` 或 `gpt-6.1-sol`，当自动获取思考等级，则 `vision=true` 且视觉来源为「模态库」；vendor 显式 false 不被覆盖；无 `input` 条目仍为未知。 | STORY-234 / FEAT-014 |
| AC-CR168-06 | 给定 `word/_rels/settings.xml.rels` 带 `attachedTemplate`（外部）或任何格式的普通 `hyperlink` 外部关系的 docx/xlsx/pptx，则 `check_office` 通过；宏、DDE、未知外部关系、OLE 仍然拒绝。 | STORY-235 / FEAT-009 |
| AC-CR168-07 | 给定所有带 `title` 的关闭图标按钮，则悬浮提示为「关闭」二字且不含解释长句；`aria-label` 的完整读屏名称保持不变。 | STORY-236 / FEAT-001 |
| AC-CR168-08 | 给定 `UI-SCROLL-001`（`UI-CR049-v1` 700ms），则新模型检测页的 `.set-scroll`、探针列表滚动区在静止隐藏→滚动显现→连续→停止隐藏成立，嵌套隔离，输入不丢焦点。 | STORY-233 / FEAT-014 |

## 5. 确认与变更记录
- 2026-12-18 · CR-168：用户以本次对话原文直接提出四项修改（见来源），视为本批正式编码授权；先更新 UI-CR168-v1 设计与可操作原型，再改 `src/modules/settings`、`scripts/gen-think-kb.mjs`、`src-tauri/src/commands/{think_kb.rs,providers.rs,kb_preview.rs,kb_openxml_parts.rs}` 与 4 个 `title` 文案点；验证见 [验证报告](../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。
- 2026-12-21 · BUG-053 回归修订：用户反馈「设置->通用，又出现了菜单栏上面和顶部的穿透」；CR-168 的统一 `.set-modal .set-scroll:has(... .g-general) { padding-top: 18px }` 覆盖了 CR-140 的通用页顶部 0px 规则。保留 CR-168 壳与其它页内边距，仅撤销该覆盖；需求见 [BUG-053](BUG-053-设置通用页顶部与分组条滚动穿透回归.md)，设计/验证据 [UI-CR140-013-v2](../UI/文档/UI-CR140-FEAT013-通用滚动边界.md)。
