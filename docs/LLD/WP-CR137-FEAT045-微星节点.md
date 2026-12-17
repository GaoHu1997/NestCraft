# WP-CR137-FEAT045：知识卡片星链微星节点实现

- projectId=`AI_Delelovelop`；featureId=`FEAT-045`；执行者=`lead`；2026-12-17。
- 工作层级：正式编码。授权：2026-12-17 用户反馈「知识库的知识图谱，我记得我修改成了小节点，怎么现在还是很大一个球」后，在确认选项中明确选择「按 v3 微星实现正式软件」。范围仅限 [UI-CR137-v3](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md) 已采用的微星节点视觉与点选范围；不提交、不发布、不替换便携版、不改用户数据。
- 来源与归类：既有 [FEAT-045](../Plan/Feature/FEAT-045-知识卡片层.md)／[STORY-179](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md) 的三维知识卡片图界面缺陷增量。2026-12-11 用户「按推荐执行」仅确认设计；正式软件 `CardGraph.tsx` 仍是旧球体渲染，本次按有效设计补齐正式实现。
- 原文已核读：[AGENTS](../../AGENTS.md)、[CR-137](../PRD/CR-137-知识卡片层与卡片盒语义网络.md#视觉细化)、[UI-CR137-v3](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md)、[LLD-CR137](LLD-CR137-知识卡片层实现方案.md#8-ui-落点与准入)、[STORY-179](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md)、[UI-CR049](../UI/文档/UI-CR049-滚动条按需显示.md)、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。
- 基线：HEAD `5f305b0bc8d7d4d41a3834898931f865f2da88e8`；`CardGraph.tsx` SHA-256 `5cb90fe070d906e4f2273aaca91b442ef1eb364c9fab14a34cd9a3a8941e576e`；`card-graph.css` SHA-256 `db0444ceabbee5bb78bed610def70bc36a3d336aad5ad29fa5a4b843f0d34249`。工作区已有大量其他未提交改动，原样保留；本包只写下列文件。
- 允许写：`src/modules/knowledge/CardGraph.tsx`；本包专属验证脚本 `scripts/cr137-microstar-harness.tsx`、`scripts/verify-cr137-microstar.mjs`；既有回归脚本 `scripts/verify-cr142-feat045-component.mjs` 的点击坐标修正；本工作包、验证报告及对应 Story／Feature／LLD／UI 说明／需求汇总的必要状态行。

## 设计准入（编码前）

- 有效设计：`UI-CR137-v3`，设计资源 [knowledge-cards-cr137/index.html](../UI/knowledge-cards-cr137/index.html) SHA-256 `21c2f87305dfe5f0816cddbb335802d4e7111ebdc23dd227e4f4e8f19b674151`（与 [microstar-v3/validation.json](../UI/knowledge-cards-cr137/microstar-v3/validation.json) 一致）；设计说明 SHA-256 `fb49966241a5495f2960897424de2fd52fd29f0ab40807130e95b3b278a765b3`。
- 已核对设计覆盖：§3 节点尺寸、枢纽标记、悬停／选中、点选范围；§9 采用记录。其他类型色、关系边、标签、浮层、筛选与状态继承既有设计，不在本次改动范围。
- 设计资源先于软件存在；本次不修改设计稿，也不以软件实现反向覆盖设计。
- UI-SCROLL-001：采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，规范 SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`。本次只改 canvas 节点绘制与指针命中，不新增／修改滚动容器、DOM 结构或 `.cg-body` 等既有滚动显隐逻辑，滚动义务不适用；若验证脚本触及既有滚动区域，仅作既有行为回归记录，不冒称新增滚动验收。

## 稳定义务

| 编号 | 原文／边界 | 实现与验证 |
|---|---|---|
| O01 / AC-STORY-179-12 | 普通卡节点直径 4 CSS px、枢纽 7 CSS px；景深在参考直径 88%～112% 内变化；相机缩放移动投影，不放大点的屏幕尺寸；节点为单色实心点，移除高光、渐变、光晕与常驻外环 | `CardGraph.tsx` 节点绘制；canvas 像素／几何断言 + 浅深截图 |
| O02 / AC-STORY-179-13 | 悬停／选中保持点直径，添加距点外沿 3px 的同色细环，悬停线宽 .85px、选中 1.05px | `CardGraph.tsx` 绘制；悬停／选中像素断言与状态截图 |
| O03 / AC-STORY-179-14 | 点选中心半径：鼠标 11 CSS px、触控 22 CSS px；重合时选中心最近点；点的视觉尺寸与命中范围分开；拖动不误选 | `CardGraph.tsx` 命中逻辑；鼠标／触控点选与拖动回归 |
| O04 / AC-STORY-179-15 | 既有卡片详情、键盘选点、类型筛选、标签、自动整理与空／错误／无权限状态不回归 | 既有行为抽样回归；`npm run build`／`tsc` |
| O05 | 只改 FEAT-045 卡片图节点，不修改数据、接口、权限、其他 Feature | 最终 diff 审查 |

## 实施与验证计划

1. 仅修改 `CardGraph.tsx`：按 v3 半径公式绘制单色微星、hover/selected 细环、独立命中半径与指针类型判定，保留既有键盘、拖动、缩放、详情逻辑。
2. 新增隔离合成 IPC 的 CardGraph 真实组件 harness 与验证脚本；先记录改前大球证据，再跑改后：普通／枢纽直径、景深范围、缩放不变大、悬停／选中环、11/22px 命中、最近点优先、拖动不误选、详情打开、键盘与状态回归；保存浅深与视口截图。
3. `npm run build`（含 `tsc --noEmit`）与既有 CardGraph 定向回归。
4. 实际结果与未验项写入验证报告，并同步 Story／Feature／LLD／UI／需求汇总。

## 实际结果（2026-12-17）

- 代码：只改 `src/modules/knowledge/CardGraph.tsx`。`nodeRadius` 改为普通基数 2／枢纽 3.5，乘以 `clamp(view.dist / max(60, depth), 0.88, 1.12)`，视觉直径 4／7 CSS px，随景深仅 88%～112%，不再乘投影 `scale`；节点改为单色实心 arc，删除径向渐变、高光、光晕与枢纽常驻外环；悬停／选中各加距外沿 3px 的同色细环（0.85／1.05px，无填充，选中优先）；新增 `hovered` 状态并重写指针交互：`pointermove` 更新悬停与光标、拖动旋转，`pointerup` 位移 >3px 不选中，命中半径鼠标 11px／触控 22px 且按中心距离取最近点；保留滚轮缩放、键盘选点与详情浮层。`card-graph.css` 未改。
- 组件验证：`node scripts/verify-cr137-microstar.mjs`（Playwright + Edge，真实 `CardGraph` + 合成 IPC，1440×900／390×844，浅深双主题）**42/42 通过、0 失败、0 异常**；覆盖尺寸、景深区间、缩放不膨胀、无渐变、悬停／选中环、11/22px 命中边界、重合最近点、拖动不误选、键盘、空／无权状态。
- 构建：`npm run build`（`tsc --noEmit && vite build`）exit 0；仅有既有 Vite 动态导入提示。
- 既有回归：`scripts/verify-cr142-feat045-component.mjs` 首轮因旧脚本按旧 26px 命中半径把点击落在节点外 22px，在 `mouse hit opens actual card point` 失败；该脚本为遗留测试坐标，非产品回归。按新设计把点击改到节点中心后重跑 **61/61 通过、0 异常**。脚本已同步修正，本包允许写文件清单相应加入该脚本。
- 证据：[验证报告](../Test/REPORT-CR137-FEAT045-微星节点验证.md)；截图 `docs/Test/cr137-microstar/software-1440-light-overview.png`、`software-1440-light-zoomed.png`、`software-1440-light-hover.png`、`software-1440-light-selected.png`、`software-1440-dark-overview.png`、`software-390-light-overview.png`、`software-390-light-touch-selected.png` 与同条件设计稿 `design-1440-light-overview.png`、`design-1440-dark-overview.png`、`design-390-light-overview.png`。
- 未验证：真实 Tauri／WebView2 桌面端、真实知识库数据、真实触控设备；未用户验收。`docs/Test/` 与临时目录被 `.gitignore` 忽略，截图仅本地可查。UI-SCROLL-001 不适用（未新增／修改滚动容器）。
- 状态：验证中，待验收。未提交、未发布、未替换便携版。
