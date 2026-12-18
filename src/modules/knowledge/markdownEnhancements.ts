import DOMPurify from 'dompurify';
import { highlightCodeHtml } from './markdownCodeHighlight';

export type MarkdownTheme = 'light' | 'dark';

export const markdownTheme = (): MarkdownTheme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

type KatexApi = { renderToString: (tex: string, options: Record<string, unknown>) => string };
let katexPromise: Promise<KatexApi | null> | null = null;
function loadKatex(): Promise<KatexApi | null> {
  if (!katexPromise) {
    katexPromise = (async () => {
      try {
        const mod = await import('katex');
        await import('katex/dist/katex.min.css');
        return ((mod as unknown as { default?: KatexApi }).default ?? mod) as unknown as KatexApi;
      } catch {
        return null;
      }
    })();
  }
  return katexPromise;
}

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void;
  parse: (text: string) => Promise<unknown>;
  render: (id: string, text: string) => Promise<{ svg: string }>;
};
let mermaidPromise: Promise<MermaidApi | null> | null = null;
let mermaidTheme: MarkdownTheme | null = null;

const MERMAID_THEME_VARIABLES: Record<MarkdownTheme, Record<string, string>> = {
  light: {
    primaryColor: '#f0f5ff', primaryBorderColor: '#3b82f6', primaryTextColor: '#1d222b',
    secondaryColor: '#ecfdf5', tertiaryColor: '#fffbeb', lineColor: '#475569', textColor: '#1d222b',
    background: '#ffffff', mainBkg: '#f0f5ff', nodeBorder: '#3b82f6', clusterBkg: '#f8fafc', clusterBorder: '#cbd5e1',
  },
  dark: {
    primaryColor: '#1e293b', primaryBorderColor: '#60a5fa', primaryTextColor: '#e8ecf3',
    secondaryColor: '#142f28', tertiaryColor: '#312514', lineColor: '#94a3b8', textColor: '#e8ecf3',
    background: '#191d24', mainBkg: '#1e293b', nodeBorder: '#60a5fa', clusterBkg: '#161b23', clusterBorder: '#334155',
  },
};

async function loadMermaid(theme: MarkdownTheme): Promise<MermaidApi | null> {
  if (!mermaidPromise) {
    mermaidPromise = (async () => {
      try {
        const mod = await import('mermaid');
        return ((mod as unknown as { default?: MermaidApi }).default ?? mod) as unknown as MermaidApi;
      } catch {
        return null;
      }
    })();
  }
  const api = await mermaidPromise;
  if (api && mermaidTheme !== theme) {
    api.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: theme === 'dark' ? 'dark' : 'default',
      themeVariables: MERMAID_THEME_VARIABLES[theme],
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    });
    mermaidTheme = theme;
  }
  return api;
}

let mermaidSeq = 0;

function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.split('\n')[0].slice(0, 240) || '语法解析失败';
}

async function renderMermaidCard(card: HTMLElement, theme: MarkdownTheme, cancelled: () => boolean): Promise<void> {
  const stage = card.querySelector<HTMLElement>('[data-md-diagram-stage]');
  const sourceEl = card.querySelector<HTMLElement>('[data-md-diagram-source]');
  const errorEl = card.querySelector<HTMLElement>('[data-md-diagram-error]');
  if (!stage || !sourceEl || !errorEl) return;
  const state = card.getAttribute('data-md-diagram-state');
  const renderedTheme = card.getAttribute('data-md-diagram-theme');
  if ((state === 'rendered' || state === 'error') && renderedTheme === theme) return;

  const source = sourceEl.textContent ?? '';
  card.setAttribute('data-md-diagram-state', 'rendering');
  card.setAttribute('data-md-diagram-theme', theme);

  try {
    const mermaid = await loadMermaid(theme);
    if (cancelled()) return;
    if (!mermaid) throw new Error('Mermaid 渲染器未加载');
    await mermaid.parse(source);
    if (cancelled()) return;
    const result = await mermaid.render(`kb-md-mermaid-${++mermaidSeq}`, source);
    if (cancelled()) return;
    const clean = DOMPurify.sanitize(result.svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['href', 'xlink:href', 'onload', 'onerror', 'onclick'],
    });
    stage.innerHTML = clean;
    stage.dataset.mdDiagramReady = '1';
    stage.hidden = false;
    errorEl.hidden = true;
    errorEl.textContent = '';
    card.setAttribute('data-md-diagram-state', 'rendered');
  } catch (error) {
    if (cancelled()) return;
    stage.innerHTML = '';
    stage.hidden = true;
    sourceEl.hidden = false;
    card.querySelectorAll<HTMLElement>('[data-md-diagram-mode]').forEach(button => button.setAttribute('aria-selected', String(button.getAttribute('data-md-diagram-mode') === 'code')));
    errorEl.textContent = `⚠ 图表语法未通过，已就地保留源码供核对：${shortError(error)}`;
    errorEl.hidden = false;
    card.setAttribute('data-md-diagram-state', 'error');
  }
}

/**
 * CR-172 主线程增强层：在 DOMPurify 主文档净化之后，按需懒加载 KaTeX / Mermaid / 代码词法器。
 * 只处理带 data-md-* 槽位的节点，绝不开放任意 style 或脚本；同一节点只增强一次。
 */
export async function enhanceMarkdownRoot(root: HTMLElement, theme: MarkdownTheme, cancelled: () => boolean): Promise<void> {
  const mathNodes = Array.from(root.querySelectorAll<HTMLElement>('[data-md-math]'))
    .filter(node => !node.hasAttribute('data-md-math-ready') && !node.hasAttribute('data-md-math-failed'));
  if (mathNodes.length) {
    const katex = await loadKatex();
    if (cancelled()) return;
    for (const node of mathNodes) {
      if (node.hasAttribute('data-md-math-ready') || node.hasAttribute('data-md-math-failed')) continue;
      const tex = node.getAttribute('data-md-math-tex') ?? '';
      const display = node.getAttribute('data-md-math-display') === 'true';
      if (!katex) { node.setAttribute('data-md-math-failed', '1'); continue; }
      try {
        node.innerHTML = katex.renderToString(tex, {
          displayMode: display,
          throwOnError: true,
          strict: 'ignore',
          trust: false,
          output: 'htmlAndMathml',
          maxSize: 20,
          maxExpand: 1000,
        });
        node.setAttribute('data-md-math-ready', '1');
      } catch (error) {
        node.classList.add('kb-md-math-error');
        node.setAttribute('data-md-math-failed', '1');
        node.textContent = tex;
        node.title = `公式语法错误：${shortError(error)}`;
      }
    }
  }

  const codeBlocks = Array.from(root.querySelectorAll<HTMLElement>('[data-md-code]'))
    .filter(node => !node.hasAttribute('data-md-code-done'));
  for (const block of codeBlocks) {
    const lang = block.getAttribute('data-md-code-lang') ?? '';
    const codeEl = block.querySelector<HTMLElement>('code');
    if (codeEl && lang) {
      const html = await highlightCodeHtml(lang, codeEl.textContent ?? '');
      if (cancelled()) return;
      if (html) codeEl.innerHTML = html;
    }
    block.setAttribute('data-md-code-done', '1');
  }

  for (const card of Array.from(root.querySelectorAll<HTMLElement>('[data-md-diagram="mermaid"]'))) {
    await renderMermaidCard(card, theme, cancelled);
  }
}
