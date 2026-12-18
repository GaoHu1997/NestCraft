import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CardGraph, computeGraphLayout, clearCardGraphCache } from '../src/modules/knowledge/CardGraph';
import '../src/modules/knowledge/card-graph.css';
import type { CardAnchor, CardLink, CardType, KnowledgeCard } from '../src/api/knowledge-cards';

// CR-169 正式软件组件验证夹具：挂载真实生产 CardGraph.tsx，提供与 UI-CR169-v1 同源的 24 节点 / 30 边多格式数据与合成 Tauri IPC。
const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'ready';
const holdSync = q.get('holdSync') === '1';
if (q.get('theme') === 'dark' || q.get('theme') === 'light') {
  document.documentElement.dataset.theme = q.get('theme')!;
}

interface RawSeed {
  id: string;
  type: CardType;
  hub?: boolean;
  title: string;
  qualifier?: string;
  body: string;
  entities: string[];
  doc: string;
  locatorJson: string;
  quote: string;
}

const SEEDS: RawSeed[] = [
  {
    id: 'c-hub-fingerprint',
    type: 'method',
    hub: true,
    title: '文件指纹增量跳过可消除重复解析与锁竞争',
    qualifier: '源文档 (mtime, size) 与规则版本均未变化时',
    body: '在自动同步入口优先对比持久化的文件指纹与规则代数，未变更文档零磁盘重读、零重复建卡，仅对新增或变更切片执行增量更新并自动重算关联连线。当单库文档规模扩大到数百篇时，增量指纹结合只读连接池可将热切入耗时稳定压在毫秒级，同时保证源文档一旦保存即可精确触发局部图谱自愈。',
    entities: ['增量指纹', 'SWR 缓存', '自动同步', 'SQLite'],
    doc: '架构规范/增量索引架构.md',
    locatorJson: '',
    quote: '以已发布正文指纹与规则版本作为唯一增量凭据：未变文档直接跳过，变更文档局部重抽并自动同步关系边。',
  },
  {
    id: 'c-hub-grant',
    type: 'concept',
    hub: true,
    title: '项目级知识只读授权是所有图谱与检索的硬边界',
    qualifier: '跨项目会话或子智能体访问知识库时',
    body: '知识图谱、卡片检索与原文读取共用同一套项目授权校验门禁；撤权后立即清空前端内存缓存并拒绝后台查询，绝不退化为全局所有者权限。',
    entities: ['项目授权', 'KB_ACCESS_DENIED', '零泄露'],
    doc: '安全设计/知识授权边界.docx',
    locatorJson: JSON.stringify({ format: 'docx', section: '权限校验门禁规格', tableOrdinal: 1 }),
    quote: '任何图谱查询与自动整理任务均须先通过 ensure_access 校验当前项目绑定，撤权即刻返回 KB_ACCESS_DENIED。',
  },
  {
    id: 'c-hub-autolink',
    type: 'method',
    hub: true,
    title: '四维确定性关系派生让相关节点无需人工审批即可连线',
    qualifier: '本地零 Token 自动同步阶段',
    body: '结合同文档章节论证结构、Markdown [[双链]] 显式引用、跨文档方法/概念枢纽命中以及高区分度共享术语星簇，自动产出 asserted 关系边并附带可读中文理由。该机制在后台同步事务内一次性幂等完成，不依赖付费大模型，也不会因为源文档删改而残留悬空死线。',
    entities: ['自动连线', '双链引用', '共享术语星簇', '枢纽桥接'],
    doc: '架构规范/三维星图规范.md',
    locatorJson: '',
    quote: '自动整理流水线在同一事务内派生同篇结构、显式双链、枢纽归属与共享核心术语四类生效连线，无需人工逐条确认。',
  },
  {
    id: 'c-hub-lazy',
    type: 'concept',
    hub: true,
    title: '按格式按需拆包与实例保活兼顾首屏体积与瞬开体验',
    qualifier: '知识库混合存放 Markdown、PDF 与 Office 文档时',
    body: '将重型阅读与预览子引擎拆为按需加载分包，同时对星图画布采用 SWR 内存缓存与隐藏保活，在切页返回时保留三维视角且零等待重绘。',
    entities: ['按需分包', 'SWR 缓存', 'OnlyOffice 预热'],
    doc: '性能优化/阅读器分包方案.pdf',
    locatorJson: JSON.stringify({ format: 'pdf', page: 3 }),
    quote: 'Reader 主包拆出 7 个按需 lazy 子包缩减 85.8% 体积，配合卡片星图 SWR 缓存实现 0ms 切回瞬显。',
  },
  {
    id: 'c-claim-0ms',
    type: 'claim',
    title: 'SWR 内存缓存配合空闲预取让图谱再次打开零等待',
    qualifier: '同一知识库二次进入图谱页',
    body: '在进入知识库空闲 550ms 时后台静默预取图谱投影，切换到知识图谱时直接渲染缓存星网并在右上角无感校验增量。',
    entities: ['SWR 缓存', '空闲预取'],
    doc: '架构规范/增量索引架构.md',
    locatorJson: '',
    quote: '按库维护 SWR 内存缓存并在阅读空闲期预取，切换至图谱页立即呈现已有节点与连线。',
  },
  {
    id: 'c-data-bench',
    type: 'data',
    title: '500 篇混合文档热切入图谱耗时从 1.8s 降至 14ms',
    body: '压测样本包含 320 篇 Markdown 与 180 篇 Office/PDF，开启指纹跳过与单卡索引查询后，无变更重入图谱主线程绘制耗时 14ms。',
    entities: ['增量指纹', '压测耗时', 'SQLite'],
    doc: '评测报告/冷启动压测报告.xlsx',
    locatorJson: JSON.stringify({ format: 'xlsx', sheet: '热切入对比', rows: '1-12' }),
    quote: '表 3：500 篇基准库二次切入知识图谱 P95 响应由 1840ms 降至 14ms，零全表扫描。',
  },
  {
    id: 'c-case-recheck',
    type: 'case',
    title: '段落跨章节移动后四级锚点自动重定位保持连线不断',
    body: '当作者将某核心定义从第一章剪切至第三章时，重定位器通过逐字引文唯一匹配自动更新字节偏移，原卡片及其关联连线维持生效状态。',
    entities: ['锚点重定位', '自动同步'],
    doc: '架构规范/增量索引架构.md',
    locatorJson: '',
    quote: '原句移至同文档新章节后，四级重定位自动写回新坐标，卡片与已连关系边保持 active。',
  },
  {
    id: 'c-question-ambig',
    type: 'question',
    title: '同一短引文在同篇出现多次时如何避免错误锚定',
    body: '若抽取出的短句在全文重复出现，自动重定位不得静默绑定第一处命中，应标记证据待核对并保留原上下文线索。',
    entities: ['锚点重定位', '歧义保护'],
    doc: '架构规范/增量索引架构.md',
    locatorJson: '',
    quote: '多处命中同一引文时拒绝静默猜测首个位置，转标 stale 以保护溯源准确性。',
  },
  {
    id: 'c-claim-wikilink',
    type: 'claim',
    title: '作者手写的 [[双链]] 是最可信的跨文档知识连线信号',
    body: 'Markdown 正文中的 [[目标文档]] 代表作者显式声明的脉络，图谱应自动把源切片节点与目标文档代表节点直接连通。',
    entities: ['双链引用', '自动连线'],
    doc: '架构规范/三维星图规范.md',
    locatorJson: '',
    quote: '读取 kb_link 已解析双链，自动将引用处节点与被引用文档核心节点建立 asserted 连线。',
  },
  {
    id: 'c-case-star',
    type: 'case',
    title: '共享核心术语采用中心星簇连线可避免完全图毛球化',
    body: '当 6 篇性能报告都提到「OnlyOffice 预热」时，选定度数最高的中心节点建立 5 条辐射边，而非两两互连成 15 条交叉乱线。',
    entities: ['共享术语星簇', 'OnlyOffice 预热', '自动连线'],
    doc: '架构规范/三维星图规范.md',
    locatorJson: '',
    quote: '同实体跨文档命中超过 3 篇时采用星簇中心拓扑（k-1 条边），既保持连通又消除团簇毛球。',
  },
  {
    id: 'c-claim-zerobtn',
    type: 'claim',
    title: '全自动图谱应清零人工运维按钮以聚焦知识关系探索',
    body: '建卡、复核、建边、回收与分批续跑全部由后台静默托管后，画布无需暴露抽取、审阅、质量或新建按钮。',
    entities: ['零按钮画布', '自动连线'],
    doc: '架构规范/三维星图规范.md',
    locatorJson: '',
    quote: '移除顶栏运维按钮组、右下角新建卡片与常驻通知条，仅在后台实际同步时显示右上角静默胶囊。',
  },
  {
    id: 'c-claim-fullmesh',
    type: 'claim',
    title: '旧草案曾假设同实体卡片两两全连接能展示更全信息',
    qualifier: '节点规模超过 40 张时的早期实验（已被实测推翻）',
    body: '早期尝试对所有共享任一名词的卡片做完全图直连，结果在 50 张卡片的库上产生逾 300 条重叠灰线，掩盖了核心论证主干。',
    entities: ['共享术语星簇', '压测耗时'],
    doc: '评测报告/冷启动压测报告.xlsx',
    locatorJson: JSON.stringify({ format: 'xlsx', sheet: '拓扑信噪比实验', rows: '2-8' }),
    quote: '对比组 A 将同词卡片两两全连接后边数平方级膨胀至 312 条，视觉信噪比严重恶化。',
  },
  {
    id: 'c-case-revoke',
    type: 'case',
    title: '撤销项目知识库授权后图谱缓存与连线即刻清零',
    body: '在授权页关闭某项目对架构库的读取开关后，切回该项目触发的图谱访问立即清空 SWR 缓存并显示无权限状态。',
    entities: ['项目授权', 'KB_ACCESS_DENIED', 'SWR 缓存'],
    doc: '安全设计/知识授权边界.docx',
    locatorJson: JSON.stringify({ format: 'docx', section: '撤权缓存清理', paragraphRange: '8-11' }),
    quote: '收到 KB_ACCESS_DENIED 时立即调用 clearCardGraphCache，不残留上一会话的节点或计数。',
  },
  {
    id: 'c-claim-recycle',
    type: 'claim',
    title: '源文档移入回收站后关联自动边应同步撤销不留悬空线',
    body: '当某篇设计稿被删除时，其派生卡片退出活动图谱，指向它的自动关系边同步转入撤销态，避免点击关联跳到空白节点。',
    entities: ['自动同步', '零泄露'],
    doc: '安全设计/知识授权边界.docx',
    locatorJson: JSON.stringify({ format: 'docx', section: '删除级联清理', paragraphRange: '14-16' }),
    quote: 'sync_auto_links 每次核对两端卡片可见性，源文档移除后即时撤销悬挂自动边。',
  },
  {
    id: 'c-question-grant',
    type: 'question',
    title: '只读授权项目能否通过 AI 工具间接触发跨库关系推理',
    body: '工具网关必须以会话绑定的可信 projectId 为准校验单库读权限，禁止跨未授权库拼接实体或卡片连线。',
    entities: ['项目授权', '零泄露'],
    doc: '安全设计/知识授权边界.docx',
    locatorJson: JSON.stringify({ format: 'docx', section: '跨库隔离问答', paragraphRange: '19-21' }),
    quote: '知识图谱查询严格按单库 + 可信会话 projectId 隔离，不跨库合图。',
  },
  {
    id: 'c-data-bundle',
    type: 'data',
    title: 'Reader 首包体积由 1,824 kB 缩减至 259 kB（-85.8%）',
    body: '将 CardGraph、PDF、CSV、绘图与导出模块改为路由级按需加载后，冷启动进入正文首屏解析脚本量下降超过八成。',
    entities: ['按需分包', '压测耗时'],
    doc: '性能优化/阅读器分包方案.pdf',
    locatorJson: JSON.stringify({ format: 'pdf', page: 2 }),
    quote: '构建产物对比：Reader chunk 由 1,824.52 kB 降至 259.06 kB，CardGraph 独立按需加载。',
  },
  {
    id: 'c-case-office',
    type: 'case',
    title: 'OnlyOffice 固定优先端口与延迟预热激活浏览器静态缓存',
    body: '知识库空闲后再后台启动文档服务并优先复用固定本地端口，使二次打开复杂 Word/Excel 原件命中静态脚本缓存。',
    entities: ['OnlyOffice 预热', '按需分包'],
    doc: '性能优化/阅读器分包方案.pdf',
    locatorJson: JSON.stringify({ format: 'pdf', page: 5 }),
    quote: '固定优先端口保持同源 URL，使 WebView2 完整复用 OnlyOffice 前端静态资源缓存。',
  },
  {
    id: 'c-claim-eager-preload',
    type: 'claim',
    title: '应用冷启动立即全量预载全部重型预览器会拖慢首屏可交互时间',
    body: '实测表明在主窗口挂载帧同步拉起 OnlyOffice 与全部渲染子包会争抢磁盘 IO 与主线程解析预算，与按需分包策略相冲突。',
    entities: ['OnlyOffice 预热', '按需分包', '压测耗时'],
    doc: '评测报告/冷启动压测报告.xlsx',
    locatorJson: JSON.stringify({ format: 'xlsx', sheet: '冷启动对照', rows: '3-9' }),
    quote: '冷启动第 0 秒同步拉起全部预览引擎会使首屏交互延迟增加 620ms，不应全量急切预载。',
  },
  {
    id: 'c-data-pdf',
    type: 'data',
    title: 'PDF 256KB Range 分块与 16 路并发大纲提速长文档首屏',
    body: '针对百页技术手册采用流式范围读取与 SHA 缓存，避免一次性把整份大文件读入前端内存。',
    entities: ['按需分包', 'SQLite'],
    doc: '性能优化/阅读器分包方案.pdf',
    locatorJson: JSON.stringify({ format: 'pdf', page: 6 }),
    quote: '256KB Range 流式读取配合 16 并发大纲解析，40MB PDF 首屏渲染控制在 180ms 内。',
  },
  {
    id: 'c-case-microstar',
    type: 'case',
    title: '4px/7px 单色实心微星配合 11px 独立命中半径兼顾克制与易点选',
    body: '把视觉尺寸与指针命中半径解耦后，密集星图不再出现硕大发光球体遮挡连线，同时鼠标轻点微星外沿仍可精准打开详情。',
    entities: ['零按钮画布', '微星节点'],
    doc: '架构规范/三维星图规范.md',
    locatorJson: '',
    quote: '普通节点 4px、枢纽 7px 单色实心，鼠标命中半径独立保持 11px，重合优先最近中心。',
  },
  {
    id: 'c-data-batch',
    type: 'data',
    title: '超过 50 篇单批上限的大库由后台空闲自动续跑直至全量完成',
    body: '单轮控制在 50 篇以内保障单次事务轻快，若有剩余待同步文档则在空闲帧自动接续下一批，无需人工点击继续整理。',
    entities: ['自动同步', '增量指纹'],
    doc: '架构规范/增量索引架构.md',
    locatorJson: '',
    quote: 'documentsRemaining > 0 时前端在空闲回调自动续跑下一批，全流程无需人工按钮介入。',
  },
  {
    id: 'c-claim-wal',
    type: 'claim',
    title: 'SQLite WAL 只读连接池让图谱读取与后台写入互不阻塞',
    body: '图谱渲染查询走并发只读连接池，后台增量同步写事务独立提交，彻底消除浏览星图时的锁等待卡顿。',
    entities: ['SQLite', '增量指纹'],
    doc: '评测报告/冷启动压测报告.xlsx',
    locatorJson: JSON.stringify({ format: 'xlsx', sheet: '并发读写压测', rows: '4-9' }),
    quote: '引入 WAL 只读连接池后，后台自动抽卡期间图谱查询延迟无抖动。',
  },
  {
    id: 'c-case-arch-img',
    type: 'case',
    title: '系统拓扑图展示非 MD 原件经隐藏中转层入图后仍直连原文件',
    qualifier: '图片 / Office / PDF 多格式混合知识库',
    body: '架构图（PNG）经本机系统级离线 OCR 识别出模块框图与流向文字后，在后台隐藏中转并抽出图谱节点；图谱连线与证据锚点直接绑定原 PNG 图像文件，不产生任何可见中转文档。',
    entities: ['离线 OCR', '增量指纹', '自动连线', '零泄露'],
    doc: '架构规范/系统拓扑图.png',
    locatorJson: JSON.stringify({ format: 'image', ocr: true, width: 1920, height: 1080 }),
    quote: '[图像识别文本] 原文档 (PNG/DOCX/PPTX/XLSX/PDF) → 指纹增量校验 → 语义节点与跨格式连线 → 锚点 100% 回指原文档',
  },
  {
    id: 'c-claim-ppt-roadmap',
    type: 'claim',
    title: '季度架构评审明确多格式资料无需手工转存即可参与跨文档关系网',
    body: 'PPT 幻灯片标题、对比表格与演讲者备注按空间阅读顺序结构化提取后，与仓库内的 Markdown 规范、Excel 压测台账及 PNG 拓扑图自动通过共享术语与枢纽连成一体。',
    entities: ['离线 OCR', '自动连线', '按需分包'],
    doc: '方案汇报/季度架构评审.pptx',
    locatorJson: JSON.stringify({ format: 'pptx', slide: 4, title: '全格式知识自动织网' }),
    quote: '第 4 页结论：业务团队直接放入原始 PPT、Excel 与架构截图即可自动生成跨格式知识连线，禁止要求用户手动转写 Markdown。',
  },
];

const CARDS: KnowledgeCard[] = SEEDS.map(s => {
  const anchor: CardAnchor = {
    anchorId: `anc-${s.id}`,
    noteId: `note-${s.id}`,
    relativeUri: s.doc,
    chunkOrdinal: 0,
    quote: s.quote,
    startByte: 0,
    endByte: s.quote.length,
    sourceHash: `hash-${s.id}`,
    status: 'current',
    locatorJson: s.locatorJson,
  };
  return {
    cardId: s.id,
    libraryId: 'lib-cr169',
    relativeUri: `.cards/${s.id}.card.md`,
    cardType: s.type,
    subtype: 'auto',
    title: s.title,
    body: s.body,
    qualifier: s.qualifier ?? '',
    origin: 'rule',
    status: 'active',
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    anchors: [anchor],
    entities: s.entities,
    hubIds: [],
  };
});

const mkLink = (
  linkId: string,
  fromCardId: string,
  toCardId: string,
  predicate: string,
  rationale: string,
  scope: 'intra' | 'bridge' = 'bridge',
): CardLink => ({
  linkId,
  fromCardId,
  predicate,
  toCardId,
  rationale,
  scope,
  status: 'asserted',
});

const LINKS: CardLink[] = [
  mkLink('l01', 'c-claim-0ms', 'c-hub-fingerprint', 'uses_method', '同篇《增量索引架构.md》主张依托文件指纹跳过重复解析', 'intra'),
  mkLink('l02', 'c-data-bench', 'c-hub-fingerprint', 'provides_data_for', '跨文档《冷启动压测报告.xlsx》实测数据验证「增量指纹」耗时收益'),
  mkLink('l03', 'c-case-recheck', 'c-hub-fingerprint', 'exemplifies', '同篇章节迁移案例展示增量复核与四级锚点自动重定位', 'intra'),
  mkLink('l04', 'c-question-ambig', 'c-case-recheck', 'qualifies', '同章节问题限定了短引文重复出现时的重定位边界', 'intra'),
  mkLink('l05', 'c-data-batch', 'c-hub-fingerprint', 'supports', '同篇分批自动续跑机制依赖持久化文档完成指纹', 'intra'),
  mkLink('l06', 'c-claim-wal', 'c-hub-fingerprint', 'supports', '跨文档共享核心术语「SQLite / 增量指纹」：读写分离支撑静默增量'),
  mkLink('l07', 'c-claim-wikilink', 'c-hub-autolink', 'supports', '同篇《三维星图规范.md》定义 [[双链]] 作为高优先级自动建边源', 'intra'),
  mkLink('l08', 'c-case-star', 'c-hub-autolink', 'exemplifies', '同篇星簇中心拓扑案例印证跨文档共享术语自动连线', 'intra'),
  mkLink('l09', 'c-claim-zerobtn', 'c-hub-autolink', 'uses_method', '全自动建边消除了待审阅队列，支撑画布零运维按钮体验', 'intra'),
  mkLink('l10', 'c-case-microstar', 'c-claim-zerobtn', 'supports', '同篇《三维星图规范.md》微星节点与零按钮画布共同降低视觉噪声', 'intra'),
  mkLink('l11', 'c-case-star', 'c-claim-fullmesh', 'contradicts', '跨文档冲突：星簇中心拓扑（k-1 条边）反驳早期同词两两全连接假设'),
  mkLink('l12', 'c-hub-autolink', 'c-hub-fingerprint', 'derived_from', '原文通过 [[增量索引架构]] 双链显式引用：建边在指纹增量同步后自动触发'),
  mkLink('l13', 'c-case-revoke', 'c-hub-grant', 'exemplifies', '同篇《知识授权边界.docx》撤权清缓存案例印证授权硬边界', 'intra'),
  mkLink('l14', 'c-claim-recycle', 'c-hub-grant', 'supports', '同篇文档回收站撤销悬挂边，确保已移除资料零残留', 'intra'),
  mkLink('l15', 'c-question-grant', 'c-hub-grant', 'qualifies', '同篇安全问题限定 AI 工具查询不得跨未授权库拼接连线', 'intra'),
  mkLink('l16', 'c-case-revoke', 'c-claim-0ms', 'qualifies', '跨文档共享核心术语「SWR 缓存」：撤权时必须立即失效内存图谱缓存'),
  mkLink('l17', 'c-claim-recycle', 'c-hub-autolink', 'supports', '跨文档自动保鲜：源文档删除后自动撤销关联的自动派生边'),
  mkLink('l18', 'c-data-bundle', 'c-hub-lazy', 'provides_data_for', '同篇《阅读器分包方案.pdf》打包体积缩减 85.8% 验证按需拆包方案', 'intra'),
  mkLink('l19', 'c-case-office', 'c-hub-lazy', 'exemplifies', '同篇 OnlyOffice 空闲延迟预热与固定端口案例配合主包瘦身', 'intra'),
  mkLink('l20', 'c-data-pdf', 'c-hub-lazy', 'provides_data_for', '同篇 PDF Range 流式读取数据支撑大文档瞬开目标', 'intra'),
  mkLink('l21', 'c-claim-0ms', 'c-hub-lazy', 'derived_from', '原文通过 [[阅读器分包方案]] 双链引用：CardGraph 独立分包后靠空闲预取瞬显'),
  mkLink('l22', 'c-case-office', 'c-case-star', 'contrasts_with', '跨文档共同探讨核心术语「OnlyOffice 预热」'),
  mkLink('l23', 'c-claim-eager-preload', 'c-hub-lazy', 'contradicts', '跨文档冲突：实测冷启动第 0 秒全量急切预载增加 620ms 延迟，与按需分包相悖'),
  mkLink('l24', 'c-data-bench', 'c-data-bundle', 'contrasts_with', '跨文档共同探讨核心术语「压测耗时」：分别度量热切入与首包体积'),
  mkLink('l25', 'c-data-pdf', 'c-claim-wal', 'contrasts_with', '跨文档共同探讨核心术语「SQLite」：SHA 元数据缓存与只读连接池协同'),
  mkLink('l26', 'c-data-batch', 'c-claim-zerobtn', 'supports', '跨文档联动：后台自动续跑 50+ 篇大库，彻底消除手动「继续整理」按钮'),
  mkLink('l27', 'c-case-arch-img', 'c-hub-autolink', 'derived_from', '《三维星图规范.md》嵌入并引用架构图《系统拓扑图.png》'),
  mkLink('l28', 'c-case-arch-img', 'c-hub-fingerprint', 'uses_method', '跨格式（PNG 图像识别 → MD 方法枢纽）：原件指纹变更是重译与重算连线的触发源'),
  mkLink('l29', 'c-claim-ppt-roadmap', 'c-case-arch-img', 'supports', '跨格式（PPTX 第 4 页 → PNG 架构图）：共同围绕核心术语「离线 OCR / 自动连线」'),
  mkLink('l30', 'c-claim-ppt-roadmap', 'c-hub-lazy', 'uses_method', '跨格式（PPTX 汇报 → PDF 方案）：幻灯片备注引用按需分包与原生预览定位架构'),
];

const { positions } = computeGraphLayout(CARDS, LINKS);

let autoRunCalls = 0;
const callbacks = new Map<number, (msg: unknown) => void>();
let nextCbId = 1;

(window as any).__cr169SwTest = {
  cards: CARDS,
  links: LINKS,
  openedDocs: [] as { noteId: string; path: string }[],
  getAutoRunCalls: () => autoRunCalls,
  clearCache: () => clearCardGraphCache(),
  getProjectedNode(cardId: string) {
    const el = document.querySelector('.card-graph canvas') as HTMLCanvasElement | null;
    const pt = positions.get(cardId);
    if (!el || !pt) return null;
    const box = el.getBoundingClientRect();
    const yaw = -0.44;
    const pitch = 0.21;
    const dist = 495;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const x = pt[0] * cosY - pt[2] * sinY;
    let z = pt[0] * sinY + pt[2] * cosY;
    const y = pt[1] * cosP - z * sinP;
    z = pt[1] * sinP + z * cosP;
    const depth = dist + z;
    const factor = (Math.min(box.width, box.height) * 1.18) / Math.max(70, depth);
    return { x: box.left + box.width / 2 + x * factor, y: box.top + box.height / 2 - y * factor };
  },
};

(window as any).__TAURI_INTERNALS__ = {
  transformCallback: (fn: (msg: unknown) => void) => {
    const id = nextCbId++;
    callbacks.set(id, fn);
    return id;
  },
  unregisterCallback: (id: number) => {
    callbacks.delete(id);
  },
  invoke: async (command: string, args: Record<string, any> = {}) => {
    if (scene === 'denied') throw 'KB_ACCESS_DENIED';
    if (scene === 'error') throw 'KB_IO_FAILURE: 模拟磁盘繁忙';
    if (command === 'kb_cards_graph') {
      if (scene === 'empty') return { cards: [], links: [], hubs: [] };
      return {
        cards: CARDS,
        links: LINKS,
        hubs: CARDS.filter(c => c.cardType === 'method' || c.cardType === 'concept').map(c => c.cardId),
      };
    }
    if (command === 'kb_card_recheck') {
      return { checked: CARDS.length, relocated: 0, stale: 0, failed: 0 };
    }
    if (command === 'kb_cards_auto_run') {
      if (args.action === 'cancel') return {};
      autoRunCalls += 1;
      const ch = args.channel;
      const sendProgress = (payload: unknown) => {
        if (typeof ch?.onmessage === 'function') {
          ch.onmessage(payload);
          return;
        }
        const rawId = typeof ch === 'string' && ch.startsWith('__CHANNEL__:') ? Number(ch.split(':')[1]) : ch?.id;
        const cb = typeof rawId === 'number' ? callbacks.get(rawId) : null;
        if (cb) cb(payload);
      };

      if (scene === 'syncing') {
        sendProgress({
          documentsTotal: 12,
          documentsSkipped: 0,
          documentsAttempted: 8,
          documentsDone: 8,
          documentsRemaining: 4,
          created: 0,
          skippedDuplicate: 0,
          failed: [],
          cancelled: false,
        });
        if (holdSync) {
          await new Promise(() => {});
        }
        await new Promise(r => setTimeout(r, 120));
        return {
          documentsTotal: 12,
          documentsSkipped: 0,
          documentsAttempted: 12,
          documentsDone: 12,
          documentsRemaining: 0,
          created: 0,
          skippedDuplicate: 0,
          failed: [],
          cancelled: false,
        };
      }

      if (scene === 'multibatch') {
        // 模拟 62 篇大库：第 1 批处理 50 篇剩 12 篇，前端应无需人工点击自动发起第 2 批处理完剩余 12 篇
        if (autoRunCalls === 1) {
          sendProgress({
            documentsTotal: 62,
            documentsSkipped: 0,
            documentsAttempted: 25,
            documentsDone: 25,
            documentsRemaining: 37,
            created: 10,
            skippedDuplicate: 0,
            failed: [],
            cancelled: false,
          });
          await new Promise(r => setTimeout(r, 60));
          return {
            documentsTotal: 62,
            documentsSkipped: 0,
            documentsAttempted: 50,
            documentsDone: 50,
            documentsRemaining: 12,
            created: 20,
            skippedDuplicate: 0,
            failed: [],
            cancelled: false,
          };
        }
        sendProgress({
          documentsTotal: 62,
          documentsSkipped: 50,
          documentsAttempted: 6,
          documentsDone: 6,
          documentsRemaining: 6,
          created: 2,
          skippedDuplicate: 0,
          failed: [],
          cancelled: false,
        });
        await new Promise(r => setTimeout(r, 60));
        return {
          documentsTotal: 62,
          documentsSkipped: 50,
          documentsAttempted: 12,
          documentsDone: 12,
          documentsRemaining: 0,
          created: 4,
          skippedDuplicate: 0,
          failed: [],
          cancelled: false,
        };
      }

      return {
        documentsTotal: 7,
        documentsSkipped: 7,
        documentsAttempted: 0,
        documentsDone: 0,
        documentsRemaining: 0,
        created: 0,
        skippedDuplicate: 0,
        failed: [],
        cancelled: false,
      };
    }
    return null;
  },
};

function HarnessApp() {
  const [opened, setOpened] = useState<{ noteId: string; path: string } | null>(null);
  const narrow = window.innerWidth <= 860;
  return (
    <div className="kb-shell" data-software-version="CR-169-CardGraph">
      <nav className="kb-rail" aria-label="知识库活动栏">
        <button type="button" className="rail-btn" aria-selected={Boolean(opened)} title="目录" onClick={() => setOpened({ noteId: 'n', path: '架构规范/系统拓扑图.png' })}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3 6h6l2 2h10v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /></svg>
        </button>
        <button type="button" className="rail-btn" aria-selected={!opened} title="管理" onClick={() => setOpened(null)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="12" r="3.2" /><circle cx="4.5" cy="5" r="2" /><circle cx="19.5" cy="6" r="2" /><circle cx="5" cy="19.5" r="2" /><circle cx="19.5" cy="19" r="2" /><path d="m6.2 6.4 3.6 3.4m4.8-1.1 3-2m-7.4 7.8-3.6 3.4m7.8-3.2 3.4 2.8" /></svg>
        </button>
      </nav>
      {!narrow && (
        <aside className="kb-sidebar" aria-label="知识库管理导航">
          <div className="kb-side-head"><span>管理</span></div>
          <div className="kb-lib-badge">
            <b>架构与研发知识库</b>
            <span>7 份多格式原件 · 自动同步已开启</span>
          </div>
          <nav className="kb-side-nav">
            <button type="button" className="side-nav-item" aria-current="page" onClick={() => setOpened(null)}>知识图谱</button>
            <button type="button" className="side-nav-item">AI 授权</button>
            <button type="button" className="side-nav-item">回收站</button>
          </nav>
        </aside>
      )}
      <div className="kb-main-area">
        <header className="kw-tool-head">
          <b id="sw-workspace-title">{opened ? opened.path.split('/').pop() : '知识图谱'}</b>
          <span style={{ flex: 1 }} />
          <button type="button" className="head-link-btn" id="sw-back-btn" onClick={() => setOpened(o => (o ? null : { noteId: 'n', path: '架构规范/增量索引架构.md' }))}>
            {opened ? '返回知识图谱' : '返回文档'}
          </button>
        </header>
        {opened ? (
          <section id="sw-opened-doc" style={{ padding: '28px 36px' }}>
            <p id="sw-opened-path" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{opened.path}</p>
          </section>
        ) : null}
        <div style={{ flex: 1, minHeight: 0, display: opened ? 'none' : 'flex' }}>
          <CardGraph
            libraryId="lib-cr169"
            visible={!opened}
            revision={1}
            onOpen={(noteId, path) => {
              (window as any).__cr169SwTest.openedDocs.push({ noteId, path });
              setOpened({ noteId, path });
            }}
          />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<HarnessApp />);
