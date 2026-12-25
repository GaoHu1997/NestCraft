# UI-CR205-v1：AI 侧栏与工作区图标重绘

- **版本**：`UI-CR205-v1`（2026-12-25，响应用户「重绘这两个图标，重绘后，ai侧栏的图标使用图1，工作区的图标使用图2」；仅设计稿，**未授权编码，正式软件未改**）
- **状态**：设计验证通过（`node scripts/verify-cr205-design.mjs` **117/117、0 页面异常、19 图**）；待用户确认是否授权编码。
- **归属**：EPIC-001 → FEAT-001 → [STORY-250](../Plan/Story/STORY-250-主菜单极窄与普通双形态.md)（工作区图标）；FEAT-010 → [STORY-011](../Plan/Story/STORY-011-AI侧栏上下文与会话.md)（AI 侧栏开关图标）
- **关联**：[CR-205 需求](../../PRD/CR-205-AI侧栏与工作区图标重绘.md) · [UI-CR196-v1.5](UI-CR196-主菜单折叠与工作区会话管理设计.md)（主菜单结构、尺寸与颜色基线）· [CR-096](../../PRD/CR-096-AI会话字号与聊天区视觉校正.md)（工作台页签隐藏 AI 侧栏开关）· [UI-CR203-v1](UI-CR203-主菜单图标重设计候选.md)（候选仍待选定，本次不采用）· [设计验证报告](../../Test/REPORT-CR205-设计验证.md)
- **唯一公开可操作入口**：[仿真原型UI.html?design=icons-cr205](../仿真原型UI.html?design=icons-cr205)（支持 `&theme=dark`）
- **内部设计资源**：`docs/UI/icons-cr205/index.html`、`icons.css`、`icons.js`、`refs/ref-1-ai-sidebar.png`、`refs/ref-2-workspace.png`（自包含，无外部依赖；姓名与计数为合成夹具）

## 1. 设计判断与继承

用户提供两张低分辨率参考截图（81×69／73×72），要求重绘并替换两处图标。本稿不改任何布局与交互，只在平台统一的 24×24 栅格、1.7px 圆头圆角描边与 `currentColor` 语言下，把两枚图标重绘为可复用矢量符号：

| 参考 | 重绘符号 | 图形构成 | 应用位置 |
| --- | --- | --- | --- |
| 图 1（圆角面板内「Ai」＋右上星芒） | `aiSidebar` | 圆角面板 3.5–20.5 栅格（圆角 2.6），右上开口由圆角四角星芒占据；实心「A」为无横杠圆润粗体、下缘带内凹缺口；短竖「i」＋圆点；星芒为圆角四角星（描边 1.3 圆角），与「i」点、面板均留间隙 | 项目页顶栏右侧「AI 侧栏」开关按钮图标 18px（30×30）；工作台页签仍按 CR-096 隐藏 |
| 图 2（四瓣回环＋中心加号） | `workspace` | 四瓣回环外轮廓按 90° 旋转对称（斜角鼓起、上下左右浅凹谷）；四条弧形内线自凹谷／侧腰向中心方向卷入，圆头收尾；中心等臂加号（竖 9.75→14.25、横 9.75→14.25） | 主菜单「工作区」入口 18px 普通／20px 极窄；工作区页头 15px |

重绘对照说明：两枚图标与参考截图在同尺寸（1.76／1.77px 每栅格）下做灰度掩膜辅助核对，IoU 分别约 **0.769**、**0.823**（抗锯齿与重采样差异下的辅助参考值，不等同验收）；放大对照见 `docs/Test/screenshots/cr205-design-extra/reference-vs-redraw-zoom.png`。

## 2. 图标规范

- **画布**：`viewBox="0 0 24 24"`，`fill="none"`，`stroke="currentColor"`，`stroke-width="1.7"`，`stroke-linecap="round"`，`stroke-linejoin="round"`；仅取 `currentColor`，无硬编码色值、渐变、投影。
- **`aiSidebar` 路径（设计稿 `#ic-aiSidebar`，建议正式 sprite id `aiSidebar`）**：
  - 面板开口：`M11.3 3.5H6.1A2.6 2.6 0 0 0 3.5 6.1V17.9A2.6 2.6 0 0 0 6.1 20.5H17.9A2.6 2.6 0 0 0 20.5 17.9V12.3`
  - 实心 A：`M9.44 7.95Q9.95 7.95 10.15 8.5L12.6 15.55Q12.86 16.36 12.05 16.36 11.35 16.36 11.16 15.75L10.8 14.3Q10.6 13.6 9.44 13.6 8.28 13.6 8.08 14.3L7.72 15.75Q7.53 16.36 6.83 16.36 6.02 16.36 6.28 15.55L8.73 8.5Q8.93 7.95 9.44 7.95Z`（`fill="currentColor" stroke="none"`）
  - i 竖：`M15.4 11.1V15.75`；i 点：`<circle cx="15.4" cy="8.05" r=".95" fill="currentColor" stroke="none"/>`
  - 星芒：`M19 2.25Q19.25 4.85 22.25 5.5 19.25 6.15 19 8.75 18.75 6.15 15.75 5.5 18.75 4.85 19 2.25Z`（`fill="currentColor" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"`）
  - 几何包围盒（不含描边）：x 3.5→22.25、y 2.25→20.5。
- **`workspace` 路径（设计稿 `#ic-workspace`，建议正式 sprite id `workspace`）**：
  - 四瓣回环：`M19.88 12C21.1 13.3 22.46 18.86 20.6 20.6 18.86 22.46 13.3 21.1 12 19.88 10.7 21.1 5.14 22.46 3.4 20.6 1.54 18.86 2.9 13.3 4.12 12 2.9 10.7 1.54 5.14 3.4 3.4 5.14 1.54 10.7 2.9 12 4.12 13.3 2.9 18.86 1.54 20.6 3.4 22.46 5.14 21.1 10.7 19.88 12Z`
  - 四条内旋弧线：`M12.35 4.25C10.63 5.02 8.33 6.26 7.75 8.05`、`M19.75 12.35C18.98 10.63 17.74 8.33 15.95 7.75`、`M11.65 19.75C13.37 18.98 15.67 17.74 16.25 15.95`、`M4.25 11.65C5.02 13.37 6.26 15.67 8.05 16.25`
  - 中心加号：`M12 9.75V14.25M9.75 12H14.25`
  - 几何包围盒（不含描边）：x／y 均 2.49→21.51，对称中心 (12,12.005)。

## 3. 尺寸、颜色与状态

- **尺寸**：AI 侧栏开关图标 18px（按钮 30×30，沿用 `.pw-ai-toggle`）；主菜单「工作区」普通 18px（项高 36px）／极窄 20px（项 40×40）；工作区页头 15px（页头高 44px）。设计稿另外给出 24px／32px／120px／132px 评估尺寸。
- **颜色与状态**（全部沿用现行令牌，不新增业务色）：
  | 图标／位置 | 默认 | 悬停 | 活动／展开 | 深色令牌 |
  | --- | --- | --- | --- | --- |
  | `workspace` 主菜单 | `--muted` | `--ink-2`，项底 `--surface-3` | `--primary-strong`，底 `--primary-soft` | `--muted #9aa3ae`／`--ink-2 #c2c8d0`／`--primary-strong #7ba4ff`／`--primary-soft #1e2a44` |
  | `workspace` 工作区页头 | `--ink-2` | —（不交互） | — | `--ink-2 #c2c8d0` |
  | `aiSidebar` AI 侧栏开关 | `--muted`，透明底 | `--primary`，底 `--primary-soft` | `--primary`，底 `--primary-soft`＋内描边 1px `--primary-line` | 对应深色令牌：`--primary #5b8dff`／`--primary-soft #1e2a44` |
- **不改**：主菜单宽 224／64px、项 36px／40×40、组内 2px／组间 16px、顺序与分组、计数 6／4／3、`aria-label`／`title` 语义、默认首页；项目页顶栏 44px、页签、按钮 30×30、图标位置与 `aria-label="AI 侧栏"`／`title` 展开收起文案；工作区页头 44px、标题「工作区」、计数胶囊与添加项目按钮。
- **UI-SCROLL-001**：本页为设计评审板，页面使用原生纵向滚动，无内部滚动容器（`.pw-top` 仅 `overflow:hidden` 裁切页签，不承载滚动）；本次交付不涉及滚动条动态显隐验收。未来软件实现只替换两枚图标引用，不新增／修改任何 overflow 或滚动容器，不产生新的适用滚动区域。

## 4. 设计稿结构

1. 顶栏：品牌、CR-205 标签、5 个锚点（参考对照／重绘图标／实景应用／状态／规范与边界）、浅／深主题切换、24 栅格开关。
2. 首屏：标题、导语（明确图 1→AI 侧栏、图 2→工作区，只替换这两处）、4 个统计胶囊。
3. 参考对照：两卡分别展示用户参考截图（原尺寸 2×）与重绘大图（120px，可叠 24 栅格），各 3 条结构说明。
4. 重绘图标：两枚 132px 大图（带 24 栅格叠加）、尺寸阶梯（`aiSidebar` 15/18/24/32；`workspace` 15/18/20/32）、用途／构成／描边说明。
5. 实景应用：
   - 主菜单 4 组：普通 224px 浅色（活动项「工作区」）、极窄 64px 浅色（活动项「日程」，「工作区」默认态）、普通 224px 深色（活动项「项目管理」）、极窄 64px 深色（活动项「工作区」）；导航项可点击切换活动项，仅影响当前预览。
   - 项目页顶栏 AI 侧栏开关：浅色／深色各一；浅色含 live 开关（点击在展开／收起间切换，状态文案同步）与默认／悬停／展开三态样本。
   - 工作区页头：浅色／深色各一，15px 新 `workspace` 图标。
6. 状态对照：`workspace` 与 `aiSidebar` 各自在浅／深 × 默认／悬停／活动（展开）共 12 格。
7. 规范、应用映射表（3 处引用）与边界声明（未授权编码、保留 `aiBot`／`briefcase`、CR-203 待定、UI-SCROLL-001）。

## 5. 验证与边界

- 验证脚本：`node scripts/verify-cr205-design.mjs` → **117/117、0 页面异常、19 图**；结果 [cr205-design-results.json](../../Test/cr205-design-results.json)，报告 [REPORT-CR205-设计验证](../../Test/REPORT-CR205-设计验证.md)，截图 `docs/Test/screenshots/cr205-design/`（01–19），放大对照 `docs/Test/screenshots/cr205-design-extra/reference-vs-redraw-zoom.png`。
- 资源指纹（SHA-256）：
  - `docs/UI/仿真原型UI.html` `9E1ED9EA56E78BA61E6147EC0B65534F8F17748A9C3A6E10559AD47F5E3E9B72`
  - `docs/UI/icons-cr205/index.html` `E6BBA98AE784A4D0693228611FFD2B87DD4FA15BF4FC693E3F1FE91919FA5057`
  - `docs/UI/icons-cr205/icons.css` `EF6224189400F85B7F2CD682AAA10A23B1D8F4CCB1FEA4EC0906FE64A1FD13DC`
  - `docs/UI/icons-cr205/icons.js` `1C5CE0FA0FA6235AC0F95734BF48F3FEF16B13EEE9556B763782A1DE00A340FE`
  - `docs/UI/icons-cr205/refs/ref-1-ai-sidebar.png` `A62B574D891B12928F01CA3A6279317CD61A34F3B266D9ABE518863D80F86135`
  - `docs/UI/icons-cr205/refs/ref-2-workspace.png` `856149211B1DF51400B899931903411C57F03464CB0BD055B1F5BB444DD803C5`
- 已目视核对：参考对照（浅色）、项目页顶栏 AI 开关浅色、工作区页头浅色、24 栅格叠加（`workspace` 大图）、首屏与主菜单实景浅色全页。
- 未验证／未执行：正式软件实现、sprite 更新与软件成对视觉；真实 Tauri／WebView2 桌面；真实屏幕缩放 125%／150% 与 Firefox／Safari 渲染；用户验收。**本次未修改正式软件源码、sprite、`ICON_NAMES`、依赖、运行配置、数据库或构建产物，未授权编码。**

## 6. 待确认与下一步

- 请确认是否授权按本稿编码：新增 sprite 符号 `aiSidebar`、`workspace`（`public/ui/icon-sprite.svg`、`docs/UI/workbench-v4/icon-sprite.svg` 与 `core.js` 内嵌 sprite、`ICON_NAMES`），将 `.pw-ai-toggle`、主菜单「工作区」、`.ws-tree-ico` 三处引用切到新符号，保留 `aiBot`／`briefcase` 的其它用途；随后执行 `npx tsc --noEmit`、`npm run build`、隔离软件验证与设计-软件同条件视觉对照。
- 若只希望替换主菜单入口、不改工作区页头 15px 图标，请在授权时说明（本稿默认统一替换）。
