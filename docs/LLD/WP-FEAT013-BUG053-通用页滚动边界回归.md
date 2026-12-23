# WP-FEAT013-BUG053：通用页滚动边界回归（单特性执行工作包）

- projectId：`NestCraft@D:\github\AI_Delelovelop`；featureId：`FEAT-013`（本次唯一 Feature，不实现其它 Feature）。
- 工作层级：正式实现（回归缺陷修复）＋同批需求／设计／验证记录。
- Story / AC：STORY-023「BUG-053」段 `AC-STORY-023-BUG053-01～04`；继承 STORY-232 的 AC-STORY-232-02（2026-12-21 修订）。
- 授权：2026-12-21 用户反馈「设置->通用，又出现了菜单栏上面和顶部的穿透」；沿用 2026-12-20 发布验收修复授权「…有问题就处理，授权你直接编码优化，直到满足发布要求，我只要结果」。授权不含 git push、发版、替换便携版或付费实网调用。
- 来源与需求：[BUG-053](../PRD/BUG-053-设置通用页顶部与分组条滚动穿透回归.md)；有效设计：[UI-CR140-013-v2](../UI/文档/UI-CR140-FEAT013-通用滚动边界.md)；方案：[LLD 回归节](LLD-CR140-FEAT013-通用滚动边界.md#2026-12-21-回归cr-168-统一壳覆盖bug-053)。
- 有效壳基线：CR-168／UI-CR168-v1（弹框 1040×700、68px 页头、42px 二级页签、卡片语言、其它页 18/24/28）。
- 起始基线：`main@a34348d`，工作区使用中的未提交改动（`.github/workflows/ci.yml`、`docs/README.md`、`src-tauri/*`、临时 MCP 文件与发布工作包）均非本包所有，不修改、不回退；设置前端起始无未提交改动。

## 允许修改／新增文件

- `src/modules/settings/cr168-unified.css`：撤销通用页顶部 18px 后置覆盖；注释边界归属。
- `src/modules/settings/general.css`：仅注释；保留可见通用页 `padding-top: 0` 有效规则。
- `scripts/verify-cr140-regression.mjs`：新增真实组件回归验证（含截图、几何与动态滚动）。
- `docs/PRD/BUG-053-*.md`、`docs/Plan/Story/STORY-023-*.md`（BUG-053 段）、`docs/Plan/Story/STORY-232-*.md`（AC 修订）、`docs/PRD/CR-168-*.md`、`docs/UI/文档/UI-CR140-FEAT013-通用滚动边界.md`、`docs/UI/文档/UI-CR168-设置中心统一与模型检测重构.md`、`docs/UI/settings-cr168/index.html`、`docs/UI/文档/设计资源索引.html`、本工作包、`docs/LLD/LLD-CR140-FEAT013-通用滚动边界.md`、`docs/Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md`、`docs/Test/screenshots/cr140-regression/*`、必要的 `docs/README.md`／`docs/需求汇总.md` 状态行。
- 不改：其它页面／组件、后端、IPC、数据库、依赖、构建产物、便携版；不提交或推送代码。

## 义务清单（编码前）

| 编号 | 义务与基准源 | 实现／验证 |
| --- | --- | --- |
| AC-01 | 可见通用页 `.set-scroll` `padding-top=0px`；初始／中段／连续／访问模型页后返回不变；标题与 `.g-bar` 间无正文（不靠 z-index／禁滚／隐藏） | `cr168-unified.css`；`general.css`；`verify-cr140-regression.mjs`：computed style、几何、命中测试 |
| AC-02 | 1440×900／1100×700／390×844、浅／深：`.g-bar` 贴滚动区顶边（≤1px）、跳转与保存可用、无正文横溢出、输入/光标/选区/未保存计数保持 | 同上：多视口/主题、滚动、输入后滚回、截图 |
| AC-03 | CR-168 统一壳保持：7 页 1040×700、68px 页头、其它页 18/24/28、二级页签/卡片不变 | `node scripts/verify-cr168-software.mjs` 期望 33/33；截图对照 |
| AC-04 | UI-SCROLL-001（UI-CR049-v1，700ms）：正文 `.set-scroll` 与 `.g-jump` 初始隐藏→滚动显示→连续→停止隐藏，嵌套隔离、悬停不唤醒、宽度不跳 | `verify-cr140-regression.mjs` 动态三帧与宽/外溢测量；设计稿 `general-cr140` 为可视基准（v2 视觉未改） |
| UI-SCROLL-001 | 采用 `docs/UI/文档/UI-CR049-滚动条按需显示.md`（UI-CR049-v1，700ms）与 CR-049；滚动区：通用 `.set-scroll`（纵）、`.g-jump`（横）；`.g-group` 无独立滚动 | 不修改共享滚动机制；动态视觉序列与 `scrollbar-active` 时序并记；不 `overflow:hidden`、不改宽度 |
| DB／权限 | 无数据库、权限、后端变化（复用现有 `setting_default`；仅 CSS 布局） | 不生成空 DB 文档；只跑前端隔离组件 |

## 执行顺序与验证门槛

1. 先更新有效设计（UI-CR140-013-v2）、UI-CR168-v1 修订、AC 与总览；实际打开设计稿检查（`general-cr140`，node 脚本截图）。
2. 再改 `cr168-unified.css`／`general.css` 注释；`node scripts/verify-cr140-regression.mjs` 必须全绿并出浅/深、宽/窄、滚动中段/初始及三帧截图；`node scripts/verify-cr168-software.mjs` 33/33。
3. `npm run build`（tsc --noEmit && vite build）通过；查看最终 diff 确认无其它文件变化。真实 Tauri 桌面窗口／用户验收若未执行，如实保留待验收，不把隔离组件检查当完整视觉验收。
4. 更新 BUG-053、STORY-023、验证报告与文档导航状态；未验证项如实列出。回退仅还原 CSS 一条规则与新增回归资源/文档。

## UI 准入登记

- 场景／状态：设置→通用全页 v1 六组及 SC-140-013-01～08（初始、中段连续滚动、深色、1100／390、分组跳转／草稿、隐藏模型页、CR-168 回归、UI-SCROLL-001 动态）。
- 可视设计：`docs/UI/general-cr140/index.html`（入口 `仿真原型UI.html?design=cr140-general`），采用版本 UI-CR140-013-v2（视觉未改 v1 资源）；壳设计 UI-CR168-v1 继承，例外见 UI-CR140-013-v2。
- 覆盖核对：v1 六组完整、状态覆盖；本次无新增控件或权限状态；原 v1 设计稿已实际打开（paddingTop=0、barTop 与滚动区 top 重合、0 页面异常）。
- 先设计后软件：设计记录与总览已先更新并登记，随后修改软件；对照计划：同视口/主题、滚动中段截图对照 v1 稿的边界关系（旧壳与 CR-168 壳差异属既有 CR-168 继承，不属本次边界）。
- 授权：见上；不授权发布环节。

## 实际执行结果（2026-12-21）

- 已完成：先更新 UI-CR140-013-v2、UI-CR168-v1 §5、STORY/AC 与设计资源索引并实际打开设计稿；再改 `cr168-unified.css`、`general.css` 注释并新增 `scripts/verify-cr140-regression.mjs`。
- `node scripts/verify-cr140-regression.mjs` 192/192 通过；`node scripts/verify-cr168-software.mjs` 33/33 通过；`node --check` 与 `npm run build` exit 0。
- 证据：[REPORT-BUG053-FEAT013-通用页滚动边界回归验证](../Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md)、`docs/Test/cr140-regression-results.json`、`docs/Test/screenshots/cr140-regression/`。
- 未执行／未授权：真实桌面 WebView2、其它域全量回归、便携版重建、git push／发版。状态：已实现，隔离组件验证通过，待用户验收。
