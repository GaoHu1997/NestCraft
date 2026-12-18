import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import type { Tree } from '@lezer/common';
import { StreamLanguage } from '@codemirror/language';

/**
 * CR-172：知识库 Markdown 围栏代码块的离线语法着色。
 * 复用编码区已经打包的 CodeMirror 语言词法器（StreamLanguage / LRLanguage），
 * 仅在恰好存在围栏代码块时由 MarkdownContent 懒加载，不向首屏增加体积。
 */
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const highlighter = tagHighlighter([
  { tag: tags.comment, class: 'kd-tok-cmt' },
  { tag: tags.lineComment, class: 'kd-tok-cmt' },
  { tag: tags.blockComment, class: 'kd-tok-cmt' },
  { tag: tags.docComment, class: 'kd-tok-cmt' },
  { tag: tags.keyword, class: 'kd-tok-kw' },
  { tag: tags.controlKeyword, class: 'kd-tok-kw' },
  { tag: tags.definitionKeyword, class: 'kd-tok-kw' },
  { tag: tags.moduleKeyword, class: 'kd-tok-kw' },
  { tag: tags.operatorKeyword, class: 'kd-tok-kw' },
  { tag: tags.string, class: 'kd-tok-str' },
  { tag: tags.attributeValue, class: 'kd-tok-str' },
  { tag: tags.regexp, class: 'kd-tok-str' },
  { tag: tags.number, class: 'kd-tok-num' },
  { tag: tags.bool, class: 'kd-tok-num' },
  { tag: tags.null, class: 'kd-tok-num' },
  { tag: tags.typeName, class: 'kd-tok-ty' },
  { tag: tags.className, class: 'kd-tok-ty' },
  { tag: tags.namespace, class: 'kd-tok-ty' },
  { tag: tags.annotation, class: 'kd-tok-ann' },
  { tag: tags.meta, class: 'kd-tok-ann' },
  { tag: tags.propertyName, class: 'kd-tok-fn' },
  { tag: tags.function(tags.variableName), class: 'kd-tok-fn' },
  { tag: tags.labelName, class: 'kd-tok-fn' },
]);

type Support = { language?: { parser?: { parse(source: string): Tree } }; parser?: { parse(source: string): Tree } };
const stream = (mode: unknown) => StreamLanguage.define(mode as never) as unknown as Support;

const loaders: Readonly<Record<string, () => Promise<Support>>> = {
  javascript: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  typescript: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true }),
  python: async () => (await import('@codemirror/lang-python')).python(),
  json: async () => (await import('@codemirror/lang-json')).json(),
  markdown: async () => (await import('@codemirror/lang-markdown')).markdown(),
  java: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).java),
  csharp: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).csharp),
  c: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).c),
  cpp: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).cpp),
  kotlin: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).kotlin),
  scala: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).scala),
  go: async () => stream((await import('@codemirror/legacy-modes/mode/go')).go),
  yaml: async () => stream((await import('@codemirror/legacy-modes/mode/yaml')).yaml),
  xml: async () => stream((await import('@codemirror/legacy-modes/mode/xml')).xml),
  html: async () => stream((await import('@codemirror/legacy-modes/mode/xml')).html),
  css: async () => stream((await import('@codemirror/legacy-modes/mode/css')).css),
  scss: async () => stream((await import('@codemirror/legacy-modes/mode/css')).sCSS),
  less: async () => stream((await import('@codemirror/legacy-modes/mode/css')).less),
  rust: async () => stream((await import('@codemirror/legacy-modes/mode/rust')).rust),
  sql: async () => stream((await import('@codemirror/legacy-modes/mode/sql')).standardSQL),
  shell: async () => stream((await import('@codemirror/legacy-modes/mode/shell')).shell),
  powershell: async () => stream((await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
  toml: async () => stream((await import('@codemirror/legacy-modes/mode/toml')).toml),
  properties: async () => stream((await import('@codemirror/legacy-modes/mode/properties')).properties),
  dockerfile: async () => stream((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile),
};

const aliases: Readonly<Record<string, string>> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  py: 'python', pyi: 'python', pyw: 'python', sh: 'shell', bash: 'shell', zsh: 'shell',
  yml: 'yaml', md: 'markdown', xml: 'xml', svg: 'xml', cs: 'csharp', csx: 'csharp',
  h: 'c', hh: 'cpp', hpp: 'cpp', cc: 'cpp', cxx: 'cpp', rs: 'rust', ps1: 'powershell', psd1: 'powershell',
  ini: 'properties', conf: 'properties', env: 'properties', containerfile: 'dockerfile',
};

/** Returns highlighted HTML, or null when no local language parser is available (caller leaves plain code). */
export async function highlightCodeHtml(lang: string, code: string): Promise<string | null> {
  const id = (aliases[lang.toLowerCase()] ?? lang.toLowerCase()) || '';
  const loader = loaders[id];
  if (!loader) return null;
  try {
    const mod = await loader();
    // StreamLanguage.define(...) returns a LanguageSupport-shaped object where the parser sits at top level;
    // markdown/javascript() return a LanguageSupport whose language.parser is the one to use.
    const support = (mod as unknown as { language?: { parser?: { parse(source: string): Tree } } });
    const parser = support.language?.parser ?? (mod as unknown as Support).parser;
    if (!parser) return null;
    const tree = parser.parse(code);
    let out = '';
    let index = 0;
    highlightTree(tree as never, highlighter, (from: number, to: number, classes: string) => {
      if (from > index) out += escapeHtml(code.slice(index, from));
      out += classes ? `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>` : escapeHtml(code.slice(from, to));
      index = to;
    });
    if (index < code.length) out += escapeHtml(code.slice(index));
    return out || escapeHtml(code);
  } catch {
    return null;
  }
}
