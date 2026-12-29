# UI-CR211-v1：顶栏对象 Tab 直接关闭释放与软件退出精简弹窗设计

- 状态：**已获用户同步设计及编码授权（先完设计验证，随后按本版落地正式软件并做同条件对照）**。
- 日期／版本：2026-12-28，`UI-CR211-v1`（局部替代 `UI-CR128-v7` 中「关闭对象 Tab 保留草稿/运行确认框」、CR-173「关闭对象 Tab 双选项弹窗与 Top 3 Warm 缓存」与 `UI-CR184-v30` 中「数据源标签关闭弹出『关闭对象 Tab？』确认框」）。
- 关联需求：[CR-211](../../PRD/CR-211-顶栏Tab直关释放与软件退出精简弹窗及项目关闭AI续跑.md)
- 唯一归属：[EPIC-001](../../Plan/Epic/EPIC-001-工作台导航与视觉体验.md) → [FEAT-001](../../Plan/Feature/FEAT-001-工作台框架与可操作评审.md) → [STORY-061 AC-20～24](../../Plan/Story/STORY-061-固定首页与独立窗口导航.md#cr-211顶栏对象-tab-直接关闭释放与软件退出精简弹窗2026-12-28)
- 方案链接：[LLD-CR211](../../LLD/LLD-CR211-顶栏Tab直关与关闭项目AI续跑实现方案.md)
- 唯一公开原型入口：
  - 顶栏对象 Tab 直关与主窗口精简退出弹窗：[仿真原型UI.html?design=top-tabs-overflow](../仿真原型UI.html?design=top-tabs-overflow)（与 [?design=top-tabs](../仿真原型UI.html?design=top-tabs)）
  - 数据源对象 Tab 直关同步：[仿真原型UI.html?design=database-cr184](../仿真原型UI.html?design=database-cr184)
- 滚动条义务：**UI-SCROLL-001**，采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（700ms），适用容器为顶栏溢出折叠下拉列表 `.top-tabs-pop` / `.nc-tabs-pop`；精简退出弹窗仅一行 14 字正文，无滚动溢出容器。

## 1. 视觉与交互规格

| 交互项 | 设计采用值 | 说明 |
| --- | --- | --- |
| 顶栏对象 Tab 关闭（项目／知识库／服务器／数据源） | 点击 `×`（含溢出折叠下拉行内 `×`）立即关闭 | **不弹任何确认模态框**，不显示「保留状态并关闭 Tab／释放内存并关闭」选项；立即释放前端实例与缓存；关闭当前激活标签回到「首页」，关闭非激活标签保持当前窗口不变；首页不可关闭 |
| 服务器／数据源对象 Tab 关闭副作用 | 保持后台断连 | 关闭 `server:*` 自动断开主机连接；关闭 `database:*` 自动断开数据源连接；关闭 `project:*` **不中断**后台执行中的 AI 会话 |
| 内部子 Tab 保护（不变） | 保留既有保护 | 编码区未保存文件 Tab、办公文档未保存编辑 Tab、数据库内部 SQL 未保存草稿与未提交手动事务保持原确认提示 |
| 软件主窗口关闭弹窗 | `Modal`（宽 `380px`，`modal-sm`） | 标题：`退出栖造？`<br>正文：`退出将结束所有运行中的任务。`<br>底部按钮：`取消`（次按钮）+ `退出`（危险按钮 `.btn.danger`）<br>关闭/取消方式：点击「取消」、右上角 `×`、按 `Escape` 或遮罩均取消退出留在本窗口；点击「退出」触发确认退出；存在窗口关闭错误时保留 `role="alert"` |

## 2. 场景与状态覆盖矩阵

| 场景编号 | 场景／状态 | 主题与视口 | 验证方式 |
| --- | --- | --- | --- |
| SC-211-01 | 顶栏展开多标签，点击项目／知识库／服务器 Tab `×` 立即关闭无弹窗、释放视图缓存、激活项回首页、非激活项保当前页 | 浅色 1440×900 | `scripts/verify-cr211-design.mjs` |
| SC-211-02 | 顶栏标签溢出折叠下拉，点击下拉行内 `×` 立即关闭无弹窗、剩余折叠数同步更新 | 浅色 1440×900 | `scripts/verify-cr211-design.mjs` |
| SC-211-03 | 数据源对象 Tab（`database-cr184`）点击 `×` 立即关闭无弹窗（关闭激活回管理卡片页、关闭非激活保当前数据源） | 浅色 1440×900 | `scripts/verify-cr211-design.mjs` |
| SC-211-04 | 主窗口右上角关闭按钮弹出精简确认弹窗：「退出栖造？」／「退出将结束所有运行中的任务。」／「取消」「退出」；点取消关闭弹窗留原页，点退出确认 | 浅色 & 深色 1440×900 | `scripts/verify-cr211-design.mjs` |
| SC-211-05 | 窄屏（390×844）下精简退出弹窗与顶栏直关无溢出、按钮清晰可点 | 浅色 390×844 | `scripts/verify-cr211-design.mjs` |
| SC-211-06 | `UI-SCROLL-001` 折叠下拉超高滚动保持按需显隐（默认透明 → 滚轮显示 → 停止 700ms 隐藏） | 浅色 1440×900 | `scripts/verify-cr211-design.mjs` |

不适用状态说明：顶栏对象 Tab 关闭不再有异步确认态或双选项态；主窗口精简退出弹窗为单句静态提示，不涉及分页、列表空态或内部滚动。

## 3. 设计资源与 SHA-256 指纹

| 资源路径 | SHA-256 | 职责 |
| --- | --- | --- |
| `docs/UI/workbench-v4/core.js` | `41C96836244E224736976DB46212D4DDE94E8855826CBE7180BAF1B53ECBC047` | 对象 Tab 直接关闭并删除 `objectViews` 缓存；主窗口关闭改为精简确认弹窗「退出栖造？」 |
| `docs/UI/workbench-v4/main.js` | `755997B0FEE9E8C8F80C3EC422F5118FDB2373ADC108A393654E478B758F245D` | 移除 `close-window-confirm`，新增 `window-close-confirm` 动作 |
| `docs/UI/workbench-v4/cr128-top-tabs.js` | `AD5291DC2AFD8FC8E7DF3EF0ACD9D0448510D9E3A88A8F0A50F029CBF6D1657C` | 继承溢出折叠与下拉行内直接关闭 |
| `docs/UI/workbench-v4/cr128-top-tabs.css` | `C7FC9D2F90B9143BB463D46F0D91D0AEFC781848485EC04FABC570E7952E488E` | 继承顶栏无底色相连页签与折叠浮层样式 |
| `docs/UI/database-cr184/v30/index.html` | `3FCF95D0651FDA1EEDED88D75C347853C4C25B46DC65E9A34AA95BD18C30E1E3` | 同步数据源对象 Tab 点击 `×` 直接关闭无确认框 |

## 4. 对应正式软件实现位置（授权编码范围）

- `src/store/app.tsx`：`closeWindow` 直接卸载对象窗口并断开 `server:`/`database:` 连接，移除 Top 3 Warm 缓存与 `trimColdClosedWindows`。
- `src/App.tsx`：移除 `closingTab` 状态与「关闭对象 Tab？」弹窗，顶栏与折叠下拉直接调用 `closeWindow`；主窗口退出弹窗精简为「退出栖造？」／「退出将结束所有运行中的任务。」／「取消」「退出」。
- 跨特性联动（FEAT-011）：`src/modules/chat/ChatPanel.tsx` 确保关闭项目 Tab 卸载时不中止后端运行中 AI 会话，重开项目时同步列表运行态并在后台会话结束时刷新状态与未读。
