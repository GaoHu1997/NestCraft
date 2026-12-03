# UI-CR123-v1：知识库卡片与目录树

> 左树刷新、计数与行尾状态已由 [UI-CR134-v1](UI-CR134-知识库本地目录与Markdown响应.md)在当前原型中取代。此处保留旧设计及其证据。卡片、自动分页和大纲其他约束按各自现行范围追踪。

- 归属：[CR-123](../../PRD/CR-123-知识库卡片与目录树精简.md)／FEAT-008、FEAT-009／[STORY-138](../../Plan/Story/STORY-138-知识库卡片布局与快捷进入.md)、[STORY-139](../../Plan/Story/STORY-139-知识库目录树精简.md)。
- 授权依据：用户 2026-12-01 明确回复“授权编码”，覆盖本次可视调整与对应源码实现；不代表用户已完成验收。
- 当前状态：设计已实际查看并通过设计检查；软件已实现并通过隔离预览 46/46，待用户验收。唯一公开入口仍为 [仿真原型UI.html](../仿真原型UI.html)，知识库场景入口为 `?design=knowledge-inline-markdown` 与工作台知识库页，不新增第二个公开入口。

## 场景覆盖

| 场景 | 内容 |
| --- | --- |
| SC-CR123-01 | 知识库首页两列短卡、深色、更多菜单展开；固定“授权”，菜单含编辑／重新扫描／删除。 |
| SC-CR123-02 | 知识库目录：刷新图标、根“已加载 N 项”、父目录展开／收起、行尾加载图标、行尾失败警示，无文字状态行与底部说明。 |
| SC-CR123-03 | Markdown 右栏：无顶部标题和关闭按钮；标题树、12px 子级缩进、父节点折叠／展开，深色状态。 |
| SC-CR123-04 | 长目录：三级缩进与虚拟窗口；滚动初始隐藏、实际滚动显示、停止 700ms 隐藏。 |
| SC-CR123-05 | 390 窄视口单列卡片与目录抽屉；正文、目录和树各自滚动，无水平溢出。 |

## 视觉与交互

- 卡片沿用现行知识库外壳、14px 标题、12px 描述、项目标签与 40px 图标砖；卡片两列、12px 间距、12～14px 内边距，底部分隔线以上显示篇数和索引版本。
- 卡片只有“授权”“进入”“更多”三个正面按钮。授权不区分是否已授权；菜单使用原生 details 浮层，危险操作用错误色。
- 双击卡片非交互区域进入；悬停与点击按钮不误触发行进入，“进入”始终可用。
- 左树根工具只保留统计和刷新图标。文件夹状态位于行尾 24×24 区域；失败图标可点击重试，不出现文字按钮。分页由滚动触发，不显示“加载下一页”。
- Markdown 目录树每级 12px，折叠按钮 16×24，标题行 28px；保留键盘焦点与当前项样式。Office／PDF 目录顶部标题保持。

## 资源与验证

- 可操作设计：`docs/UI/workbench-v4/screens-more.js`、`pages.css`、`knowledge-workspace.js`、`knowledge-workspace.css`、`knowledge-inline-markdown/index.html`、`prototype.js`、`style.css`。
- 设计验证：[verify-cr123-design.mjs](../../../scripts/verify-cr123-design.mjs)；截图和结果位于 `docs/Test/screenshots/cr123-design/`。
- 设计检查：33/33 通过、0 个脚本／资源异常；卡片高度约 146px，授权文案 3/3 为“授权”，目录树折叠、缩进、行尾状态和 Markdown 顶部删除均通过。软件隔离预览 46/46、0 页面异常，截图位于 `docs/Test/screenshots/cr123-software/`。
- 资源 SHA-256（2026-12-01）：
  - `screens-more.js`：`378BCD6F57BAD26924D298EDE304891C72ACD5B94016724F64A8A68DB4681966`
  - `pages.css`：`4BF951541754F1C7E904B52175B38A95373AAC0B23D736F6B9BEF6CF05407B93`
  - `main.js`：`93AE7D510D435E55B3AD76124BEBAB674877D0764CF81BC17873D5F1465DCF22`
  - `knowledge-workspace.js`：`105E9EAD6B86F3B2D8FB83949B8F4EDA090B11279BB0A3941BB13F48A8CBEDF8`
  - `knowledge-workspace.css`：`A9855B5E722BB722EFD089DBBA89E7E09D6DC0978E37D19B18068423C66D4551`
  - `data.js`：`AF4A287CEBE2A8BA629DCBD0E877A8051F6C704F475EE7E85A64DB827FEF649D`
  - `knowledge-inline-markdown/index.html`：`E7455AEA38BE90FC21B69DE0F63A44EDCB5BA9136C229188A639B67E8C4D2171`
  - `prototype.js`：`0724D3D67E5195497553B5397DCA89390BC81866EC84234BA02BC8A866E9EBC9`
  - `style.css`：`525FC96B2A72A31980A453B002A8B3F9868744D7A22ECC8C064F11D68842B4C5`
  - `verify-cr123-design.mjs`：`8FA7E7D54C8C9B738B0B022ABA16F1319821F71FC3FA5F54F64AED718BE8A28D`

## UI-SCROLL-001 义务

- 采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)，停止 700ms 隐藏。
- 适用区域：首页卡片页主滚动、左侧知识文件树 `.kb-docs`／`.kp-tree-viewport`、Markdown 目录 `.kp-toc-viewport`、长正文 `.kw-scroll`；嵌套滚动分别计时。
- 动态验证：初始隐藏、实际滚动显示、停止隐藏；滚动树和目录时正文不显示；输入框草稿、焦点与选区保持；设计截图与软件隔离预览分别采集，不互相冒充。

## 实现与对照计划

- 实现文件：`src/modules/knowledge/KnowledgeHome.tsx`、`knowledge.css`、`performanceModel.ts`、`PagedKnowledgeTree.tsx`、`TocPanel.tsx`、`knowledge-cr045.css`、`knowledge-performance.css`、`zy-doc.css`，Markdown 顶部处理按 LLD 采用最小范围修改。
- 软件验证：`scripts/verify-cr123-software.mjs`，隔离 `?preview=design`，覆盖 1440×900 浅／深与 390×844，不使用真实知识库。
- 软件构建：`npm run build`。未执行的真实 Tauri、真实目录扫描、真实大数据分页与安装版在验证报告中明确列为未验。
