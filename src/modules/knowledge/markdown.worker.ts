import { marked, type Token, type TokensList, type TokenizerAndRendererExtension } from 'marked';

type Input = { type: 'start'; requestId: string; source: string } | { type: 'ack'; requestId: string };
const scope = globalThis as unknown as { onmessage: ((event: MessageEvent<Input>) => void) | null; postMessage: (value: unknown) => void };
const encoder = new TextEncoder();
const weight = (html: string) => encoder.encode(JSON.stringify(html)).byteLength;
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (text: string) => escape(text).replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');

/** A stateful counter for footnote anchors; reset for every document. */
let footnoteNumbers = new Map<string, number>();
let footnoteOrder: { id: string; text: string; index: number }[] = [];

/**
 * YAML frontmatter at the very top of a document is document metadata, not markdown content.
 * A plain marked lexer would otherwise turn the closing `---` into a setext <h2> heading and
 * leak all fields into the table of contents. Parse only a conservative scalar/list subset.
 */
function parseFrontmatter(source: string): { body: string; prefix: string } {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]{0,16384}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { body: source, prefix: '' };
  const body = source.slice(match[0].length);
  const pairs: { key: string; values: string[] }[] = [];
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const entry = /^([\w.-]+)\s*:\s*(.*)$/.exec(line);
    if (entry) {
      const raw = entry[2].trim();
      let values: string[] = [];
      if (/^\[.*\]$/.test(raw)) {
        values = raw.slice(1, -1).split(',').map(v => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      } else if (raw) {
        values = [raw.replace(/^['"]|['"]$/g, '')];
      }
      pairs.push({ key: entry[1], values });
    } else if (/^\s*-\s+/.test(line)) {
      const previous = pairs[pairs.length - 1];
      if (previous) previous.values.push(line.replace(/^\s*-\s+/, '').trim());
    }
  }
  if (!pairs.length) return { body, prefix: '' };
  const limit = 4;
  const rows = pairs.map((pair, index) => {
    const chips = pair.values.length > 1 || pair.key === 'tags';
    const value = chips
      ? pair.values.map(item => `<span class="kb-md-fm-tag">${escape(item)}</span>`).join('')
      : escape(pair.values.join(' '));
    return `<div class="kb-md-fm-row${chips ? ' kb-md-fm-wide' : ''}${index >= limit ? ' kb-md-fm-extra' : ''}"${index >= limit ? ' hidden' : ''}><span class="kb-md-fm-key">${escape(pair.key)}</span><span class="kb-md-fm-val">${value}</span></div>`;
  }).join('');
  const toggle = pairs.length > limit ? `<button type="button" class="kb-md-fm-toggle" data-md-fm-toggle="1" aria-expanded="false">展开全部 (${pairs.length})</button>` : '';
  return {
    body,
    prefix: `<section class="kb-md-frontmatter" data-md-frontmatter="1" aria-label="文档属性"><div class="kb-md-fm-head"><span class="kb-md-fm-label">文档属性</span>${toggle}</div><div class="kb-md-fm-grid">${rows}</div></section>`,
  };
}

/** Pull GFM footnote definitions (`[^id]: text`) out before marked sees them as ordinary text. */
function extractFootnotes(source: string): { body: string; defs: { id: string; text: string; index: number }[] } {
  const lines = source.split('\n');
  const kept: string[] = [];
  const defs: { id: string; text: string; index: number }[] = [];
  let fence = '';
  for (const line of lines) {
    const edge = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (edge) {
      const char = edge[1][0];
      if (!fence) fence = char;
      else if (fence === char) fence = '';
      kept.push(line);
      continue;
    }
    if (!fence) {
      const match = /^\[\^([^\]\n]+)\]:[ \t]?(.*)$/.exec(line);
      if (match) {
        defs.push({ id: match[1], text: match[2], index: defs.length + 1 });
        continue;
      }
    }
    kept.push(line);
  }
  return { body: kept.join('\n'), defs };
}

function footnoteFooter(): string {
  if (!footnoteOrder.length) return '';
  const items = footnoteOrder.map(def => {
    const rendered = marked.parseInline(def.text);
    const html = typeof rendered === 'string' ? rendered : '';
    return `<li data-md-anchor="kb-fn-${def.index}">${html}<a href="#kb-fnref-${def.index}" class="kb-fn-backref" aria-label="返回正文引用处 ${def.index}">↩</a></li>`;
  }).join('');
  return `<section class="kb-footnotes" aria-label="文档脚注"><div class="kb-footnotes-title">脚注 (Footnotes)</div><ol>${items}</ol></section>`;
}

function diagramLabel(code: string): string {
  const first = code.trim().split('\n')[0]?.trim() ?? '';
  if (/^(?:flowchart|graph)\b/i.test(first)) return '流程图';
  if (/^sequenceDiagram\b/i.test(first)) return '时序图';
  if (/^classDiagram/i.test(first)) return '类图';
  if (/^stateDiagram/i.test(first)) return '状态图';
  if (/^erDiagram/i.test(first)) return 'ER 图';
  if (/^gantt\b/i.test(first)) return '甘特图';
  if (/^pie\b/i.test(first)) return '饼图';
  if (/^mindmap\b/i.test(first)) return '脑图';
  if (/^gitGraph/i.test(first)) return 'Git 图';
  return 'Mermaid 图';
}

function isMermaidFence(lang: string, text: string): boolean {
  const normalized = lang.trim().split(/\s+/)[0].toLowerCase();
  if (normalized === 'mermaid' || normalized === 'mmd') return true;
  if (['flowchart', 'graph', 'sequence', 'gantt', 'mindmap', 'sequencediagram', 'classdiagram', 'statediagram', 'erdiagram'].includes(normalized)) return true;
  return !normalized && /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap|gitGraph)\b/i.test(text.trimStart());
}

function mermaidCard(code: string): string {
  const label = diagramLabel(code);
  return `<div class="kb-md-diagram" data-md-diagram="mermaid" data-md-diagram-label="${escape(label)}"><div class="kb-md-diagram-head"><span class="kb-md-diagram-badge"><span class="kb-md-diagram-dot"></span>${escape(label)} · Mermaid</span><div class="kb-md-diagram-actions"><div class="kb-md-diagram-modes" role="tablist" aria-label="图表视图切换"><button type="button" role="tab" aria-selected="true" data-md-diagram-mode="graph">图形</button><button type="button" role="tab" aria-selected="false" data-md-diagram-mode="code">源码</button></div><button type="button" class="kb-md-btn" data-md-diagram-zoom="1">放大</button><button type="button" class="kb-md-btn" data-md-diagram-copy="1">复制</button></div></div><div class="kb-md-diagram-stage" data-md-diagram-stage="1" role="group" aria-label="Mermaid 图表"></div><pre class="kb-md-diagram-source" data-md-diagram-source="1" hidden>${escape(code)}</pre><div class="kb-md-diagram-error" data-md-diagram-error="1" role="alert" hidden></div></div>\n`;
}

function codeCard(text: string, lang: string): string {
  const safeLang = escape(lang || 'text');
  return `<div class="kb-md-code-block" data-md-code="1" data-md-code-lang="${escape(lang)}"><div class="kb-md-code-head"><span class="kb-md-code-lang">${safeLang}</span><button type="button" class="kb-md-btn kb-md-code-copy" data-md-code-copy="1">复制</button></div><pre><code class="language-${escape(lang)}">${escape(text)}</code></pre></div>\n`;
}

const CALLOUT_ALIAS: Record<string, { kind: string; label: string; icon: string }> = {
  note: { kind: 'note', label: '提示', icon: 'ℹ' },
  info: { kind: 'note', label: '说明', icon: 'ℹ' },
  todo: { kind: 'note', label: '待办', icon: '☐' },
  tip: { kind: 'tip', label: '技巧', icon: '✦' },
  hint: { kind: 'tip', label: '提示', icon: '✦' },
  success: { kind: 'tip', label: '完成', icon: '✓' },
  important: { kind: 'important', label: '重要', icon: '◆' },
  warning: { kind: 'warning', label: '注意', icon: '▲' },
  caution: { kind: 'warning', label: '警告', icon: '▲' },
  danger: { kind: 'danger', label: '危险', icon: '✖' },
  error: { kind: 'danger', label: '错误', icon: '✖' },
  bug: { kind: 'danger', label: '缺陷', icon: '✖' },
  question: { kind: 'tip', label: '问题', icon: '？' },
  example: { kind: 'tip', label: '示例', icon: '◈' },
  quote: { kind: 'note', label: '引用', icon: '❝' },
  cite: { kind: 'note', label: '引用', icon: '❝' },
};

const blockMathExtension: TokenizerAndRendererExtension = {
  name: 'kbBlockMath',
  level: 'block',
  start(src: string) {
    const match = /(?:^|\n)[ \t]{0,3}(?:\$\$|\\\[)/.exec(src);
    return match ? match.index + (match[0][0] === '\n' ? 1 : 0) : undefined;
  },
  tokenizer(src: string) {
    let match = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
    if (match) return { type: 'kbBlockMath', raw: match[0], text: match[1].trim() };
    match = /^\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src);
    if (match) return { type: 'kbBlockMath', raw: match[0], text: match[1].trim() };
    return undefined;
  },
  renderer(token) {
    const text = String((token as { text?: string }).text ?? '');
    return `<div class="kb-md-math-block" data-md-math="1" data-md-math-display="true" data-md-math-tex="${attr(text)}">${escape(text)}</div>\n`;
  },
};

/** Skip candidates inside an inline code span (backticks) so `$PATH` in code stays literal. */
function findOutsideBackticks(src: string, predicate: (index: number) => number | undefined): number | undefined {
  let i = 0;
  while (i < src.length) {
    if (src[i] === '`') {
      let ticks = 1;
      while (src[i + ticks] === '`') ticks++;
      const close = src.indexOf('`'.repeat(ticks), i + ticks);
      if (close >= 0) { i = close + ticks; continue; }
      i += ticks;
      continue;
    }
    const hit = predicate(i);
    if (hit !== undefined) return hit;
    i++;
  }
  return undefined;
}

const inlineMathExtension: TokenizerAndRendererExtension = {
  name: 'kbInlineMath',
  level: 'inline',
  start(src: string) {
    return findOutsideBackticks(src, index => {
      if (src[index] === '\\' && src[index + 1] === '(') return index;
      if (src[index] === '$' && src[index + 1] !== '$' && src[index + 1] && !/\s/.test(src[index + 1]) && src[index - 1] !== '\\') return index;
      return undefined;
    });
  },
  tokenizer(src: string) {
    if (src.startsWith('\\(')) {
      const match = /^\\\(([\s\S]+?)\\\)/.exec(src);
      if (match && !match[1].includes('\n')) return { type: 'kbInlineMath', raw: match[0], text: match[1].trim() };
      return undefined;
    }
    if (src[0] !== '$' || src[1] === '$' || !src[1] || /\s/.test(src[1])) return undefined;
    for (let j = 1; j < src.length && src[j] !== '\n'; j++) {
      if (src[j] === '$' && src[j - 1] !== '\\') {
        const text = src.slice(1, j);
        // An unescaped `$` or an inline-code backtick inside the candidate means this
        // `$` was not really an opening math delimiter (e.g. `$100 ~ $200` prose).
        if (text.includes('$') || text.includes('`')) return undefined;
        const after = src[j + 1] ?? '';
        if (text && !/\s$/.test(text) && !/[0-9]/.test(after)) {
          return { type: 'kbInlineMath', raw: src.slice(0, j + 1), text: text.trim() };
        }
      }
    }
    return undefined;
  },
  renderer(token) {
    const text = String((token as { text?: string }).text ?? '');
    return `<span class="kb-md-math-inline" data-md-math="1" data-md-math-display="false" data-md-math-tex="${attr(text)}">${escape(text)}</span>`;
  },
};

const highlightExtension: TokenizerAndRendererExtension = {
  name: 'kbHighlight',
  level: 'inline',
  start(src: string) {
    return findOutsideBackticks(src, index => {
      if (src[index] === '=' && src[index + 1] === '=' && src[index + 2] !== '=' && src[index + 2] && !/\s/.test(src[index + 2])) return index;
      return undefined;
    });
  },
  tokenizer(src: string) {
    const match = /^==(?=[^\s=])([^\n]*?[^\s=])==/.exec(src);
    if (!match) return undefined;
    return { type: 'kbHighlight', raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) };
  },
  renderer(token) {
    return `<mark class="kb-md-mark">${this.parser.parseInline(token.tokens ?? [])}</mark>`;
  },
};

const footnoteExtension: TokenizerAndRendererExtension = {
  name: 'kbFootnoteRef',
  level: 'inline',
  start(src: string) {
    const index = src.indexOf('[^');
    return index < 0 ? undefined : index;
  },
  tokenizer(src: string) {
    const match = /^\[\^([^\]\n]+)\](?!:)/.exec(src);
    if (!match) return undefined;
    const index = footnoteNumbers.get(match[1]);
    if (!index) return undefined;
    return { type: 'kbFootnoteRef', raw: match[0], id: match[1], index };
  },
  renderer(token) {
    const index = Number(token.index);
    return `<sup class="kb-fn-ref" data-md-anchor="kb-fnref-${index}"><a href="#kb-fn-${index}">[${index}]</a></sup>`;
  },
};

// Register extensions once per worker. Extended inline tokenizers take priority over `_` / `*` emphasis,
// so a subscript like `a_1 + b_2` is no longer split into an <em> node before math is recognized.
marked.use({ extensions: [blockMathExtension, inlineMathExtension, highlightExtension, footnoteExtension] });
marked.use({
  renderer: {
    code(token) {
      const lang = (token.lang ?? '').trim().split(/\s+/)[0].toLowerCase();
      if (isMermaidFence(lang, token.text)) return mermaidCard(token.text);
      if (['math', 'latex', 'katex'].includes(lang)) {
        const text = token.text.trim();
        return `<div class="kb-md-math-block" data-md-math="1" data-md-math-display="true" data-md-math-tex="${attr(text)}">${escape(text)}</div>\n`;
      }
      return codeCard(token.text, lang);
    },
    blockquote(token) {
      const text = String((token as { text?: string }).text ?? '');
      const match = /^\[!([A-Za-z]+)\]([+-])?(?:[ \t]+([^\n]*))?(?:\n|$)/.exec(text);
      if (!match) return false;
      const info = CALLOUT_ALIAS[match[1].toLowerCase()] ?? { kind: 'note', label: match[1], icon: 'ℹ' };
      const title = match[3]?.trim() || info.label;
      const rest = text.slice(match[0].length);
      const inner = rest.trim() ? marked.parser(marked.lexer(rest)) : '';
      const body = `<div class="kb-md-callout-body">${inner}</div>`;
      if (match[2]) {
        return `<details class="kb-md-callout" data-callout="${info.kind}"${match[2] === '+' ? ' open' : ''}><summary class="kb-md-callout-title"><span class="kb-md-callout-icon">${info.icon}</span><span>${escape(title)}</span><span class="kb-md-callout-chevron">▸</span></summary>${body}</details>\n`;
      }
      return `<div class="kb-md-callout" data-callout="${info.kind}" role="note"><div class="kb-md-callout-title"><span class="kb-md-callout-icon">${info.icon}</span><span>${escape(title)}</span></div>${body}</div>\n`;
    },
  },
});

let requestId = '', ordinal = 0, stream: Generator<{ html: string; limited: boolean }> | null = null;

function* frames(tokens: TokensList, prefix: string, suffix: string): Generator<{ html: string; limited: boolean }> {
  if (prefix) yield { html: prefix, limited: false };
  let pending = '', bytes = 0;
  for (const token of tokens) {
    let html: string;
    // 注意：marked.parser 的第二个参数会整体覆盖实例 options（含 extensions），
    // 因此必须不传或传入 marked.defaults 的展开；传 {async:false} 会让扩展渲染器丢失。
    try { html = marked.parser(Object.assign([token], { links: tokens.links }) as TokensList); }
    catch {
      if (pending) { yield { html: pending, limited: false }; pending = ''; bytes = 0; }
      // Only this malformed token loses formatting; never discard the rest of the document.
      yield { html: `<pre class="kp-large-raw">${escape(token.raw)}</pre>`, limited: true };
      continue;
    }
    const size = weight(html);
    if ((bytes + size > 16 * 1024 || ((pending + html).match(/</g)?.length ?? 0) > 128) && pending) { yield { html: pending, limited: false }; pending = ''; bytes = 0; }
    // A table/list/fence is a semantic unit. Passing it intact avoids corrupting its structure
    // merely because it is larger than a scheduling batch. ACK still bounds outstanding batches.
    if (size > 16 * 1024) yield { html, limited: false };
    else { pending += html; bytes += size; }
  }
  if (pending) yield { html: pending, limited: false };
  if (suffix) yield { html: suffix, limited: false };
}

function sendNext() {
  const next = stream?.next();
  if (!next || next.done) { scope.postMessage({ type: 'done', requestId }); stream = null; return; }
  scope.postMessage({ type: 'chunk', requestId, index: ordinal++, ...next.value });
}
scope.onmessage = ({ data }) => {
  try {
    if (data.type === 'start') {
      requestId = data.requestId; ordinal = 0;
      const front = parseFrontmatter(data.source);
      const foot = extractFootnotes(front.body);
      footnoteOrder = foot.defs;
      footnoteNumbers = new Map(foot.defs.map(item => [item.id, item.index]));
      stream = frames(marked.lexer(foot.body), front.prefix, footnoteFooter()); sendNext();
    } else if (data.type === 'ack' && data.requestId === requestId) sendNext();
  } catch (error) { scope.postMessage({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error) }); stream = null; }
};
