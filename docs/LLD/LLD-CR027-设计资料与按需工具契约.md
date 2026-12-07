# LLD-CR027：设计资料与按需工具契约

- 关联：[CR-027](../PRD/CR-027-Code项目设计资料与按需加载.md)、STORY-016/018/060；现行UI为[UI-CR027-v1](../UI/文档/UI-CR027-设计资料四入口.md)，[DB-CR027](../DB/DB-CR027-设计资料索引与模型记录.md)。
- 状态：设计方案，**工具/IPC/SQLite扩展/真实HTML托管均未实现**；本批仅离线演示，不注册宿主工具，不修改正式源码、依赖或运行配置。

## 1. 事实、复用与局部变更

- 既有ADR采用Markdown正文、SQLite索引/授权/配置/会话：[ADR-001](ADR-001-文档正文与统一能力网关.md)。PRD/方案继续这一权威安排。
- 正式[项目命令:238–250](../../src-tauri/src/commands/projects.rs#L238-L250)的`read_doc/write_doc`读取/写回全正文，接口未具备本次AI读取的项目绑定、片段预算、基线CAS，不直接暴露给AI。正式[设计工作区:424–433](../../src/modules/projects/Workspace.tsx#L424-L433)扫描UI根层MD，与CR-024唯一HTML入口/子目录文档不兼容，后续需在编码授权后照新稿修订。
- 正式[提示编译:323–359](../../src-tauri/src/commands/chat.rs#L323-L359)的知识引用存在全文注入；现有ContextRef不是带版本/范围的按需读取。新工具是未来契约，不把只增加名字当作这些行为已经修复。
- 复用原项目身份、文档/文件读写与Markdown安全渲染、权限网关、模型/调整草稿实体、分支/HEAD与差异包机制，不新建需求树、AI会话源、执行计划库存或第二数据库。
- **CR-027局部权威变更**：数据库设计模型采用同一SQLite中专用版本化设计记录，不复用供应商AI`model`表；旧DB设计的`model_design`文件权威仅继承为历史/受控导入来源。导出Markdown是只读派生，不与数据库形成双向同时编辑。

## 2. 人类工作区与保存

- 保持外层需求/设计/任务/编码和返回。设计区内部PRD/UI/方案/数据库设计，默认PRD；主内容 + 224px右菜单嵌于AI左侧主区，不修改AI的400/380px规则。
- 主区宽度≤720px时右菜单收起为主区内部抽屉；正文工具栏按钮开关，Escape关闭并回到入口，不跨入AI。沿用原窄屏AI顺序回落。
- PRD/方案默认Markdown阅读，章节定位；编辑有独立草稿、即时dirty状态、放弃确认、失败保留；不同资源草稿不互相覆盖。
- UI默认打开项目唯一入口内容，保持相对资源基址与项目隔离。正式托管策略：宿主解析项目内入口/相对依赖；在隔离WebView中禁宿主IPC、文件任意读取、父页导航、网络/弹窗/下载，HTML仅作为不可信设计资源。允许脚本的本地仿真不能拿到宿主权限；**该正式托管适配尚未实现**。本原型直接绘制合成预约首页，不递归嵌本工作台、不另造公开入口；不宣称已读取真实HTML文件。
- Markdown正式渲染复用marked + DOMPurify，HTML/链接/资源均检查协议与根目录，不执行文档脚本。本次离线小型渲染器仅支持演示标题、段落、引用、列表、表格、代码和粗体，全部先转义，不冒充完整编辑器实现。
- GUI文件编辑先持有baseHash、受管相对路径、项目/分支/HEAD与授权修订；保存冲突拒绝并保留草稿。文件临时写入/rename不等于跨文件+DB真事务，索引失败显示待重建，不伪同步。
- 模型保存创建不可变版本，父记录CAS更新currentRevision；验证名称、字段、类型、约束、同项目FK/索引和关联。涉及Story/AC变化继承原差异提案/整包确认，不凭保存自动同步/完成Story。
- 原型复用同一aux命名空间`projectDesignResources`，旧草稿不搬走/覆盖；保存合成资料后仅用原状态机把关联Story设计标待同步，正文/AC、Run与AI不变；原“返回关联需求/显式同步设计依据”评审路径保留。显式同步仅原DEMO，不当真实配套差异包已实现。

## 3. 两个拟议只读工具

宿主在调用边界注入`projectId/sessionId/workLevel/grantRevision/executionPlanRef`，模型参数**不包含任意路径、rootUri或可自报的projectId**。正式名称为拟议`project_design_list`、`project_design_read`，不是现有已注册工具。

### 3.1 project_design_list

```ts
input = {
  category?: 'prd' | 'ui' | 'solution' | 'model',
  query?: string,             // 编号、标题、受管定位和摘要；不隐式全文读取
  linkedStoryId?: string,
  cursor?: string,            // opaque；绑定过滤、索引代次、授权、项目
  limit?: number
}
output = {
  schemaVersion: 1, indexRevision: string,
  items: [{
    id: string, category: string, title: string,
    locator: string,           // 项目相对文件地址或model://project/id，不当授权
    summary: string, summaryRevision: string, summaryStatus: 'current'|'pending'|'stale',
    sourceRevision: string, contentHash: string,
    syncState: 'synced'|'pending'|'conflict',
    linkedStoryIds: string[], linkedAcIds: string[],
    outline: [{id:string,title:string,startLine?:number}],
    bodyLoaded: false
  }], nextCursor?: string, truncated: boolean
}
```

- 默认8项、最多20项，摘要每项不超过160字、outline最多12个标题，响应UTF-8硬限8KiB；返回分页游标，不自动追完。**可逆方案默认值，不是用户承诺的固定产品额度**。
- 索引在本机解析/缓存文件元数据：优先front matter的title/summary，缺少时取首标题和受限“目标/范围”摘要，不请求LLM一次读全库。长摘要/大纲按需后续页；重名保留稳定ID与相对路径，禁止靠文件名合并。
- 摘要/索引随源修订失效；不能给r2正文配r1摘要却声称current。失败保留上代并标stale/pending，不以空列表掩盖加载失败。

### 3.2 project_design_read

```ts
input = {
  id: string,
  sourceRevision: string,
  selector?: { headingId?:string, startLine?:number, maxLines?:number,
               fieldNames?:string[], includeRelations?:boolean },
  cursor?: string,
  maxBytes?: number
}
output = {
  schemaVersion: 1, id: string, locator: string,
  sourceRevision: string, contentHash: string,
  format: 'markdown'|'model-description'|'ui-description'|'html-source',
  range: {startLine?:number,endLine?:number,fieldNames?:string[]},
  content: string, truncated: boolean, nextCursor?:string, eof:boolean,
  citation: {id:string,locator:string,sourceRevision:string,range:object},
  usage: {tokens:number|null,measurement:'measured'|'estimate'|'unknown',bytes:number}
}
```

- 默认当前选中的小章节/80行，最多160行且单次8KiB；模型默认字段/约束摘要，显式指定才读相应关系；UI默认页面/资源说明，`html-source`须明确需要，不递归打包依赖。
- selector互斥规则：headingId与起始行不可混用；模型字段选择不与文件行选择混用；续读cursor不可同时重新指定selector。范围必须有效，过大返回截断与游标，长单行按UTF-8安全字符边界续读，不能丢余段。
- 源版本必须来自当前list；变化返回`SOURCE_CHANGED`，不给混合片段。每次read包括复用缓存都复查授权；缓存命中仍占当前编译输入，不等于0token。
- 错误：`NOT_FOUND_OR_DENIED`（对外不区分是否存在）、`SOURCE_CHANGED`、`INDEX_PENDING`、`READ_FAILED`、`INVALID_RANGE`、`BUDGET_EXCEEDED`、`UNSUPPORTED_FORMAT`。错误不返回旧正文冒充成功；不增加批量全文`read_many`或AI写接口。

### 3.3 离线演示与生产契约区别

`ProjectDesignResources.list/read`只使用合成夹具，默认8项/片段8行，演示简单数值游标及`demo-rN`，返回未知token。版本变化后静态夹具摘要标`stale-fixture`。未实现opaque签名cursor、真实hash/CAS、授权绑定、字节/模型token硬预算与真实文件/DB读取；不以该DEMO放行正式安全验收。

## 4. AI按需流程、缓存与预算

1. 默认提示只含“该项目有设计资料，可使用这两个只读工具按需查找”的短发现信息和当前任务/项目身份；不把目录内容/全文塞system或每轮消息。
2. AI根据目标list某分类/关键词/关联Story，选必要资料；按版本read需要章节/模型字段；只有不足时追加片段，不硬性全读PRD+UI+方案+全数据库。
3. 引用保存对象ID、版本/hash、范围、授权修订。子代理只传任务所需引用/片段，宿主重新缩权复检；换项目或撤权立即失效。
4. 缓存键为项目+对象+源版本+范围+授权修订+工具schema；源改动或授权变化立即失效。无新增内容不重复注入，只记录引用；摘要保留来源，不能把摘要冒充完整正文。
5. 编译前预算按system+所选工具定义+当前历史/摘要+用户输入+**实际载入片段**计，再预留模型输出与安全余量。默认按小片段逐次读取；模型计量未知时用保守字节上限和unknown说明，不按0放行。
6. 建议检索上限来自配置和当前模型可用窗口的交集，不在本批强加固定4096tokens/3篇等用户未确认额度。父子任务/重试沿同一受管预算，不用开启新上下文绕过止损。
7. 原生文件/shell/MCP若仍能旁路读其他目录，必须由真实CLI适配/沙箱兑现；没有证据只标未知，不宣称两个工具自动隔离所有渠道。

## 5. 后续实现顺序与验证（需另行授权）

1. 先通过UI版本与受影响状态准入；实现受管文档索引和模型版本记录，补兼容解析与冲突提示。
2. 实现GUI文件/模型读写与CAS，隔离UI托管，保留已有提交调整/关联需求入口。
3. 注册两只读工具并接ContextRef分段引用；不复用任意绝对路径全文IPC或默认知识全文注入。
4. 验证跨项目/撤权/缓存失效/游标绑定/大文件与UTF-8边界/未知token/源变更；按[DB方案](../DB/DB-CR027-设计资料索引与模型记录.md)验证迁移与恢复。
5. 同主题、视口、数据和状态逐页面设计/软件成对视觉对照后交付；仅本次原型测试不得代替。

## 6. 已知差异与并行边界

- 软件根层MD扫描、全文引用、无版本ContextRef与设计方案有差异，保持正式能力“未实现/待编码”，不改源码。
- 独立调研最初发现两份CR-025；并行执行计划随后已顺延CR-026，本批**CR-027**，只改自身编号，不覆盖对方文件或冻结证据。
- 已有功能布局/AI样式与配置以各有效稿继承，本批不全量核对/声称全软件视觉统一。设计验证与遗留见[REPORT-019](../Test/REPORT-019-设计资料四入口与按需加载验证.md)。

## BUG-043 设计资料目录超限

2026-12-03，用户反馈编码项目的「设计」页要求缩小资料域，并要求复用编码区与知识库的优化；用户随后明确授权修复。归属 FEAT-004，负责代理为主代理，优先级 P1。当前根因修复已实现，技术验证中，待用户验收。复现及验收见 [STORY-016](../Plan/Story/STORY-016-局部导航与项目设计工作区.md#bug-043-设计资料目录超限)。

**根因。** 「设计」页进入后调用 `fsListTree(rootUri, 20, "docs")`，等宿主返回整个 `docs` 的目录元数据才在前端筛选 PRD、UI、方案或数据库。旧接口在序列化达到 8 MiB 时拒绝整棵树，四个分类共用一次失败结果，且此时尚未读取文件正文。2026-12-03 隔离 Windows 桌面 A 已复现，按四个分类单独调用 IPC 时能枚举资料。本轮核对了当前源码与既有证据，未重放用户现场。见 [Workspace.tsx](../../src/modules/projects/Workspace.tsx#L46)、[fs_tree.rs](../../src-tauri/src/commands/fs_tree.rs#L155)、[原生复现报告](../Test/REPORT-CR032-IPC正向与纯源码逆向对照-20261203.md#33-设计页无法读取整库)。

| 选项 | 影响与选择 |
| --- | --- |
| 调高 8 MiB 或仅把全树调用移到当前分类 | 分类限制能减少当前样本的无关枚举，但每个分类仍是一次递归返回，规模继续增长会重现。调高上限增加内存与传输压力。 |
| 复用编码区的本地目录分页，借鉴知识库的虚拟渲染与状态保留 | 采用。编码区接口只枚举一层，每页至多 200 项，按响应字节预算继续分批。前端已有同目录请求合并、刷新和会话隔离；设计页进一步按分类建立独立会话，只渲染视口附近行。单层超过 32 MiB 时由宿主转磁盘快照，不再拒绝整层。见 [fs_performance.rs](../../src-tauri/src/commands/fs_performance.rs#L55)、[directory-session.ts](../../src/modules/editor/directory-session.ts#L53)、[PagedKnowledgeTree.tsx](../../src/modules/knowledge/PagedKnowledgeTree.tsx#L40)。 |
| 整体接入知识库目录服务 | 知识库分页基于 SQLite 盘点发布和后台任务轮询，会增加设计资料可见性的依赖。采用它的列表渲染和状态处理方式，本地浏览走编码区已有文件服务。见 [RESEARCH-022-知识库本地目录树加载与自动更新差距.md](../调研/RESEARCH-022-知识库本地目录树加载与自动更新差距.md#2-当前真实读取链路)。 |

外部成熟实现调研见 [RESEARCH-025](../调研/RESEARCH-025-超大文本与目录打开机制对照.md)。本项目采用的共同机制是：读取前识别大小与内容通道；正文按有界块流式读取；分页状态与输出预算分离；只渲染可视区域；读取失败保留当前可用状态。没有复制参考源码或引入新依赖。

**实际实现。**

1. [Workspace.tsx](../../src/modules/projects/Workspace.tsx#L520) 删除整棵 `docs` 请求，为 PRD、UI、LLD、DB 各建一个 `DirectoryTreeSession`。首屏只读当前分类根目录第一页；点击目录才读下级；滚动接近底部或点击“加载更多”才续页；已有深层路径仍直接打开目标，不依赖首屏枚举。
2. 设计目录响应仍遵守单页 200 项和 256 KiB 响应预算。宿主在 [fs_performance.rs](../../src-tauri/src/commands/fs_performance.rs#L55) 流式枚举单层目录；小目录留在内存，超过 32 MiB 时分片写盘并最多 32 路归并。磁盘游标按稳定有序清单的字节偏移读取。目录完成、过期、变化或异常时释放临时快照。
3. 前端不重复设置目录字节上限，防止后端已支持的超宽目录被第二次固定预算拦住。目录会话仍有 32 个目录上限；文件行用固定行高虚拟化，只挂载视口附近项；四个分类会话在项目变化时释放。已知 10,000 项目录会话分页、续页失败保留和请求代次由既有定向用例覆盖。
4. 普通文档继续完整读取并保持编辑。目录元数据已知超过旧接口 1 MiB 时，设计页直接进入 [WindowPreview.tsx](../../src/modules/editor/WindowPreview.tsx#L1)，不再先触发一次旧全文接口失败。宿主租约按 64 KiB 源字节顺序返回窗口、revision 和 EOF；前端不把整篇正文放入一个 JavaScript 字符串，也不交给 Markdown 全量解析器。
5. 超大文本窗口只缓存最近 32 段（约 2 MiB 正文），每页保存独立绝对段序；“上一段”从有界缓存恢复，“下一段”优先复用缓存中的前向页；到达缓存末端后，才用当前文档的 `nextCursor` 向宿主读取。读取失败、revision 变化或请求代次失效时保留当前正文与滚动位置，不把空白页发布成新版本。切换文档或卸载组件时关闭旧租约，迟到响应不能写入新文档。
6. 目录缓存是可重建派生数据，没有数据库迁移。正文窗口使用既有受保护文档租约，没有新增持久化结构。

**设计与验收。** [UI-BUG043-v1.1](../UI/文档/UI-BUG043-设计资料目录分页.md) 覆盖分页、空态、失败保留、超大文本前后翻阅、浅深主题和窄屏。`UI-SCROLL-001` 采用 UI-CR049-v1，规范 SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；目录列表、正文、编辑区、章节列表和超大文本窗口均验证初始隐藏、实际滚动显示、停止后 700 ms 隐藏及嵌套隔离。设计共用目视对照与机器证据见 [UI-BUG043](../UI/文档/UI-BUG043-设计资料目录分页.md#4-实现准入)，软件动态结果见 [REPORT-BUG043](../Test/REPORT-BUG043-设计资料目录分页验证.md)。

**验证边界。** 本轮已通过设计 35/35、软件组件 53/53、目录会话 16/16、宿主定向 12＋2 项、生产构建与 Rust 检查；软件组件覆盖超大文本滚动三态和第 33 段绝对段序，宿主定向覆盖文档所有权释放。宿主超 32 MiB 用例使用超过阈值的有序合成清单，经分片、归并和磁盘游标读取，尚不能替代真实物理目录与真实 Tauri IPC 的整链路证据。尚未在用户原机重放其全部资料；超大文本当前是只读顺序窗口，不宣称全文编辑、全文语法高亮、任意字节跳转或完整原件导出已经实现。最终验收状态保持“待用户验收”。
