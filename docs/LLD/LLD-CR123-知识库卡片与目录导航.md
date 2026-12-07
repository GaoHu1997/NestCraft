# LLD-CR123：知识库卡片与目录导航

- 关联：[CR-123](../PRD/CR-123-知识库卡片与目录树精简.md)、FEAT-008／FEAT-009、[STORY-138](../Plan/Story/STORY-138-知识库卡片布局与快捷进入.md)、[STORY-139](../Plan/Story/STORY-139-知识库目录树精简.md)。
- 当前事实：首页为单列长卡，正面有图标、授权、编辑、进入、重新扫描和删除；目录模型用 `status`／`more` 行表达加载、错误和下一页；Markdown 目录仍是扁平行，右栏顶部有标题与关闭按钮。
- 本次目标：在不改后端契约与持久化结构的前提下，把首页卡片收敛为两列短卡，把目录状态挪到行尾并自动翻页，把 Markdown 目录改为可折叠树。

## 卡片

1. `KnowledgeHome.tsx` 使用“卡片顶部＋底部操作区”结构：顶部图标砖、名称／启停、描述、项目标签；底部件数／索引版本与操作。
2. 卡片根节点处理双击。事件目标命中 `button`、`summary`、`a`、`input`、`select`、`textarea`、`details` 或菜单时直接返回；其余区域调用既有 `openObject({ page: "knowledge-lib", libId })`。
3. 图标砖继续使用 `IconPopoverTrigger`；授权按钮固定“授权”；编辑／重新扫描／删除进入原生 `<details>` 菜单。“进入”保留为显式主操作。
4. `knowledge.css` 将列表覆盖为两列网格，卡片采用 12px／14px 紧凑内边距；980px 以下单列。样式只作用于知识库首页，不改共享 `.card`、`.btn` 或设计资源。

## 左侧目录

1. `DirectoryModel.rows()` 只投影实际文件／文件夹节点，不再生成 `status`／`more` 行。`pages` 中的 `cursor`、`loading`、`error`、`taskId`、`task`、`request`、`revision` 保留，用于行尾状态、重试、竞态拒绝和分页。
2. 每个文件夹行读取其子页状态：读取中或目录盘点中显示行尾加载图标；失败显示可点击警示按钮。根页状态不占用树行，绑定到工具栏刷新按钮。文件行不显示目录状态。
3. 工具栏保留“已加载 N 项”；刷新按钮使用 `refresh`／`loader`／`alert` 图标并设置稳定的 `aria-label="刷新目录"`。失败点击后重新发起目录刷新；扫描中禁用重复操作。
4. 自动翻页：滚动或布局变化后，对根目录和已展开目录求最后一条实际行位置；当该位置进入视口底部阈值且对应页仍有 cursor、未加载、无错误时，调用既有 `load(parentId, true)`。加载完成后重新检查，直到当前可见区域被填满或没有下一页。
5. 自动翻页复用 `begin`／`accept` 请求序号与 `page.revision` 校验；同一页 `loading` 时不得重复请求；不同目录只更新自己的页状态。删除 `Enter` 对 `more` 行的处理及 `.kp-more`／`.kp-tree-status` 文字行。

## Markdown 目录

1. `TocPanel` 将扁平 `TocEntry[]` 按标题级别构树：级别不大于当前栈顶时弹栈，再挂到最近父项；跳级标题仍成为树节点。
2. 新增 `collapsed: Set<string>`。父节点可折叠，展平时只输出未折叠节点的可见行；每行保存深度、是否有子项和展开状态。
3. 可见行保持在 28px 虚拟窗口中；≤100 行使用普通容器，>100 行继续使用 `.kp-toc-viewport` 与绝对定位。折叠改变可见行数时重整滚动位置和键盘 lead。
4. 行结构为“折叠按钮＋标题按钮”。父级按钮使用 `aria-expanded`；无子项保留占位。缩进由 `--toc-depth` 控制，每级 12px。保留 Home／End、上下键、Enter／Space 跳转。
5. `Reader.tsx` 右键目录在 Markdown 场景不渲染顶部标题和关闭按钮；文档顶栏的 `PaneToggle` 保留。条件与 `TocPanel` 渲染条件一致（`md || info.kind === "markdown"`），Office／PDF／HTML 继续保留原头部。
6. 删除“目录随正文标题更新。”说明。空目录仍显示既有状态提示，不增加常驻文字。

## 数据、滚动与验证

- DB：不适用。仅投影既有目录分页与标题数据，不新增持久化字段。
- `UI-SCROLL-001`：继续由 `src/components/scrollbar.ts` 统一处理；新增／调整的 `.kb-docs`、`.kp-tree-viewport`、`.kb-toc .kp-toc-viewport` 不改变 overflow、宽度或常显外观。
- 验证：`npm run build`；隔离预览检查卡片布局与双击、菜单、固定授权、根／子目录图标状态、自动翻页、Markdown 树折叠／缩进、浅深与窄屏、滚动三帧、输入与选区保持。真实知识库数据、真实 Tauri 与安装版另列未验。

## 回退与风险

- 回退点：恢复 `KnowledgeHome.tsx` 卡片结构、`knowledge.css` 规则、`DirectoryModel.rows()` 的 status／more 行、`PagedKnowledgeTree` 手动加载和 `TocPanel` 扁平列表即可回到原行为；无迁移、无数据删除。
- 风险：目录自动翻页在极大目录中可能连续请求；以视口阈值、单页 `loading` 和 cursor 校验限制。目录树折叠会改变 lead 索引；以可见行重算和焦点恢复避免指向隐藏项。Markdown 顶部标题与关闭按钮改为按文档类型条件不渲染，Office／PDF／HTML 继续保留原头部；软件测试已确认 Markdown 节点数量为 0，Office／PDF 本次未做视觉回归。
