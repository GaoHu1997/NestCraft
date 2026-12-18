import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownContent } from '../src/modules/knowledge/MarkdownContent';
import { importMarkdown } from '../src/modules/knowledge/markdownEditing';
import type { TocEntry } from '../src/modules/knowledge/TocPanel';
import type { OutLink } from '../src/api/knowledge-links';

// CR-172 正式软件组件验证夹具：直接挂载真实 MarkdownContent（真实 Worker / DOMPurify / 懒加载增强层）。
const params = new URLSearchParams(location.search);
const theme = params.get('theme');
if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
const scene = params.get('scene') ?? 'ready';

const READY = [
  '---',
  'tags: [混合检索, Mermaid流程图, LaTeX公式, 离线架构]',
  'doc_id: ARCH-KB-042',
  'updated: 2026-12-18',
  'status: 已评审基线',
  'owner: 知识引擎组',
  'aliases: Hybrid-RAG, RRF评分',
  '---',
  '',
  '# 混合检索与多路重排评分架构',
  '',
  '本文定义本地知识库从查询改写、关键词 FTS5 与语义向量双路召回到 ==倒数秩融合（RRF）== 的离线链路[^1]。详细评分推导可直达本页锚点 [[#3. 检索评分数学模型|§3 评分公式]]，底层存储参见 [[向量索引规范]]。',
  '',
  '> [!TIP] 离线零外链约束',
  '> 全部流程图（Mermaid SVG）与数学公式（KaTeX 离线字体）均在本地沙箱完成渲染，严格禁用远程脚本与外链请求。',
  '',
  '## 1. 检索执行主流程图（Mermaid Flowchart）',
  '',
  '当知识库收到授权检索请求时，按如下双通道流水线并发执行：',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[查询请求 Q] --> B[FTS5 关键词通道]',
  '  A --> C[BGE 语义通道]',
  '  B --> D{RRF 融合 k=60}',
  '  C --> D',
  '  D -->|Top-K| E([返回受限溯源片段])',
  '```',
  '',
  '## 2. 跨模块交互时序图（Mermaid Sequence）',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  participant UI as MarkdownContent',
  '  participant W as markdown.worker',
  '  UI->>W: start(source)',
  '  W-->>UI: chunk(HTML) + ACK',
  '```',
  '',
  '## 3. 检索评分数学模型（LaTeX 行内与块级公式）',
  '',
  '对于候选文档切片 $d \\in D$，设其在关键词通道与语义通道的排序名次分别为 $r_{\\text{fts}}(d)$ 与 $r_{\\text{sem}}(d)$，且时间衰减系数满足 $\\lambda_1 + \\lambda_2 = 1$。同时，普通商务预算文本如 $100 ~ $200 / 月 以及代码变量 `$PATH` 严格保持原文字面量。',
  '',
  '$$',
  '\\text{Score}_{\\text{RRF}}(q, d) = \\sum_{m=1}^{M} \\frac{w_m \\cdot e^{-\\alpha \\Delta t_d}}{k + r_m(q, d)} + \\gamma \\cdot \\frac{\\mathbf{u}_q \\cdot \\mathbf{v}_d}{\\|\\mathbf{u}_q\\|_2 \\|\\mathbf{v}_d\\|_2}',
  '$$',
  '',
  '> [!WARNING]- 折叠注意事项：超限宏展开与货币符号边界',
  '> 1. KaTeX 启用 trust: false 与 maxExpand: 1000。',
  '> 2. 单美元符要求紧邻非空白字符且闭合符右侧不接数字。',
  '',
  '## 4. 内嵌库内图片与待办状态（Obsidian Embed & Tasks）',
  '',
  '通过 ![[检索流水线拓扑.png|560]] 语法可直接从当前知识库安全载入光栅图像。',
  '',
  '- [x] Mermaid 流程图本地 SVG 渲染',
  '- [ ] 正式编码后接入工作台回归',
  '',
  '## 5. 离线语法着色代码块（Code Highlight & Copy）',
  '',
  '```rust',
  '/// 计算双路召回的倒数秩融合（RRF）得分',
  '#[inline]',
  'pub fn rrf_score(ranks: &[(f32, usize)], k: f32) -> f32 {',
  '    ranks.iter().map(|(weight, rank)| weight / (k + *rank as f32)).sum::<f32>() + 1e-6',
  '}',
  '```',
  '',
  '[^1]: Cormack et al., Reciprocal Rank Fusion, SIGIR (`k = 60`).',
  '[^2]: 阅读模式下任务复选框设为只读 disabled。',
  '',
  '补充脚注引用[^2]。',
].join('\n');

const SOURCE = scene === 'syntax-error'
  ? READY.replace('  B --> D{RRF 融合 k=60}\n  C --> D\n  D -->|Top-K| E([返回受限溯源片段])', '  B --> D{RRF 融合 k=60\n  C --> D\n  D -->|Top-K| E([返回受限溯源片段])')
    .replace('$\\lambda_1 + \\lambda_2 = 1$', '$\\frac{\\alpha_1 + \\beta_2$')
  : scene === 'xss'
    ? [
        '# 安全反例',
        '',
        '```mermaid',
        'flowchart LR',
        '  A[安全] --> B[节点]',
        '  click A "javascript:alert(1)"',
        '```',
        '',
        '恶意公式 $\\href{javascript:alert(1)}{click}$ 与 $\\htmlStyle{color:red}{x}$。',
        '',
        '普通段落保留。',
      ].join('\n')
    : READY;

const LINKS: OutLink[] = [
  { rawTarget: '[[向量索引规范]]', name: '向量索引规范', state: 'resolved', targetPath: '核心架构设计/向量索引规范.md', targetNoteId: 'note-vec' },
];

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const ROUNDTRIP = (() => {
  try {
    const imported = importMarkdown(SOURCE);
    return JSON.stringify({ hasProtected: imported.hasProtected, same: imported.serialize(imported.doc) === SOURCE });
  } catch (error) { return JSON.stringify({ error: String(error) }); }
})();

function App() {
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [retention, setRetention] = useState<{ blocks: number; nodes: number; htmlChars: number } | null>(null);
  const [linkClick, setLinkClick] = useState('none');
  return <div className="cr172-shell">
    <main className="cr172-main" id="cr172-main">
      <MarkdownContent
        source={SOURCE}
        documentKey={`cr172:${scene}`}
        onToc={setToc}
        onRetention={setRetention}
        links={LINKS}
        onLinkClick={link => setLinkClick(link.name || 'self')}
        resolveImage={async source => (source === '检索流水线拓扑.png' ? TINY_PNG : null)}
      />
    </main>
    <aside id="toc-panel" aria-label="TOC">
      {toc.map((item, index) => <button key={index} data-toc-id={item.id} data-toc-level={item.level}>{item.text}</button>)}
    </aside>
    <output id="retention-json" hidden>{JSON.stringify(retention)}</output>
    <output id="link-click" hidden>{linkClick}</output>
    <output id="roundtrip-json" hidden>{ROUNDTRIP}</output>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
