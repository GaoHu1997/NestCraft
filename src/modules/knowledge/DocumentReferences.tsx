import { useEffect, useState } from 'react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes } from 'mdast';
import { kbReadFile } from '@/api';
import { kbLinksBacklinks, type Backlink } from '@/api/knowledge-links';
import { errorText } from './knowledgeWorkspace';

const SOURCE_BYTES = 256 * 1024;
const SOURCE_COUNT = 12;
const MATCH_COUNT = 48;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const displayLinks = (text: string) => text.replace(/\[\[([^\]\n]+)\]\]/g, (_, inner: string) => {
  const [target, label] = inner.split('|', 2);
  return label?.trim() || target.replace('#', ' › ').trim();
});

const headingText = (node: Nodes): string => 'children' in node ? node.children.map(headingText).join('')
  : node.type === 'text' || node.type === 'inlineCode' ? node.value : '';

// Match the existing index's UTF-8 snippet window. Backlink.heading is the target heading,
// so it cannot supply the source location. If the current source does not prove it, omit it.
function sourceLocations(text: string, rows: Backlink[]) {
  const source = encoder.encode(text);
  const targetSet = new Set(rows.map(row => row.rawTarget));
  const matches = new Map<string, string[]>();
  let inspected = 0;
  let section = '';
  const visit = (node: Nodes) => {
    if (inspected > 160) return;
    if (node.type !== 'text') {
      if ('children' in node && node.type !== 'link' && node.type !== 'linkReference') node.children.forEach(visit);
      return;
    }
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    for (const link of text.slice(start, end).matchAll(/\[\[[^\]\n]+\]\]/g)) {
      if (!targetSet.has(link[0]) || text[start + link.index - 1] === '\\') continue;
      if (++inspected > 160) break;
      const offset = encoder.encode(text.slice(0, start + link.index)).length;
      let left = Math.max(0, offset - 80), right = Math.min(source.length, offset + 80);
      while (left > 0 && (source[left] & 0xc0) === 0x80) left--;
      while (right < source.length && (source[right] & 0xc0) === 0x80) right++;
      const from = left ? source.lastIndexOf(10, left - 1) : -1;
      const to = source.indexOf(10, right);
      const snippet = Array.from(decoder.decode(source.subarray(from + 1, to < 0 ? source.length : to)).trim()).slice(0, 160).join('');
      const key = `${link[0]}\0${snippet}`;
      const found = matches.get(key);
      if (found) found.push(section); else matches.set(key, [section]);
    }
  };
  for (const node of fromMarkdown(text).children) {
    if (node.type === 'heading') section = displayLinks(headingText(node)).replace(/\s+/g, ' ').trim();
    visit(node);
  }
  return rows.map(row => {
    const found = matches.get(`${row.rawTarget}\0${row.snippet}`);
    return inspected <= 160 && found?.length === 1 ? found[0] : '';
  });
}

/** Derived navigation belongs outside the editable document and never becomes source content. */
export function DocumentReferences({ libraryId, noteId, visible, revision, onOpen }: {
  libraryId: string; noteId: string; visible: boolean; revision: number; onOpen: (row: Backlink) => void;
}) {
  const identity = `${libraryId}:${noteId}:${revision}`;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ identity: string; rows: Backlink[]; sections?: Record<number, string>; error?: string } | null>(null);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let enrichTimer: number | null = null;
    setResult(null);
    kbLinksBacklinks(libraryId, noteId)
      .then(rows => {
        if (!alive) return;
        setResult({ identity, rows });
        const sources = new Map<string, { row: Backlink; index: number }[]>();
        rows.slice(0, MATCH_COUNT).forEach((row, index) => {
          if (!/\.(md|markdown)$/i.test(row.sourcePath)) return;
          const group = sources.get(row.sourceNoteId);
          if (group) group.push({ row, index });
          else if (sources.size < SOURCE_COUNT) sources.set(row.sourceNoteId, [{ row, index }]);
        });
        if (sources.size === 0) return;
        // CR-165：延迟 300ms 低优补全反向引用所在章节标题，并直接单次调 kbReadFile（砍掉一半冗余 kbFileInfo），
        // 避免刚点开 Markdown 时立即占满前台 I/O 信号量阻塞图片或快速切页。
        enrichTimer = window.setTimeout(() => {
          void (async () => {
            const sections: Record<number, string> = {};
            for (const [sourceId, group] of sources) {
              if (!alive) return;
              try {
                const path = group[0].row.sourcePath;
                const file = await kbReadFile(libraryId, sourceId);
                if (!alive) return;
                if (file.info.noteId !== sourceId || file.info.relativeUri !== path || file.info.kind !== 'markdown' || file.info.sizeBytes > SOURCE_BYTES || typeof file.text !== 'string') continue;
                sourceLocations(file.text, group.map(item => item.row)).forEach((section, index) => {
                  if (section) sections[group[index].index] = section;
                });
              } catch { /* The source path is still usable when optional enrichment fails. */ }
            }
            if (!alive) return;
            if (Object.keys(sections).length > 0) setResult({ identity, rows, sections });
          })();
        }, 300);
      })
      .catch(error => { if (alive) setResult({ identity, rows: [], error: errorText(error) }); });
    return () => { alive = false; if (enrichTimer !== null) window.clearTimeout(enrichTimer); };
  }, [libraryId, noteId, identity, visible, attempt]);
  const current = result?.identity === identity ? result : null;
  return <section className="kw-references-card" aria-label="引用本文" aria-busy={!current}>
    <h2>引用本文</h2><p>哪些文档引用了这篇内容</p>
    {!current ? <p role="status">正在读取引用…</p> : current.error ? <div role="alert"><p>引用暂时无法读取：{current.error}</p><button type="button" className="btn sm" onClick={() => setAttempt(value => value + 1)}>重试</button></div>
      : !current.rows.length ? <p role="status">暂无文档引用本文。</p>
        : current.rows.map((row, index) => <button type="button" className="kw-reference-row" key={`${row.sourceNoteId}:${row.rawTarget}:${index}`} onClick={() => onOpen(row)}>
          <b>{row.sourcePath.split(/[\\/]/).pop() || row.sourceTitle}</b>
          <span className="kw-reference-position">{row.sourcePath}{current.sections?.[index] && ` › ${current.sections[index]}`}</span>
          <span className="kw-reference-snippet">{displayLinks(row.snippet || row.rawTarget)}</span>
        </button>)}
  </section>;
}
