import { useMemo, useState } from 'react';
import Papa from 'papaparse';
import './file-view.css';

export function columnLabel(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}
export function parseTable(text: string, delimiter = '') {
  if (new TextEncoder().encode(text).length > 4 * 1024 * 1024) throw new Error('表格超过4MiB查看预算');
  if (!text.trim()) return { rows: [] as string[][], columns: 0, delimiter: delimiter || ',' };
  const parsed = Papa.parse<string[]>(text, { delimiter, dynamicTyping: false, skipEmptyLines: false, delimitersToGuess: [',', '\t', ';', '|'] });
  const error = parsed.errors.find(e => e.code !== 'UndetectableDelimiter');
  if (error) throw new Error(`第 ${(error.row ?? 0) + 1} 行：${error.message}`);
  const rows = parsed.data;
  // A terminating record separator does not add a source record.
  const last = rows[rows.length - 1];
  if (/\r?\n$/.test(text) && last?.length === 1 && last[0] === '') rows.pop();
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (rows.length > 100000 || columns > 200) throw new Error('表格超过100000行或200列查看预算');
  return { rows, columns, delimiter: parsed.meta.delimiter };
}

export function CsvPreview({ text, tsv = false }: { text: string; tsv?: boolean }) {
  const [delimiter, setDelimiter] = useState(tsv ? '\t' : '');
  const [page, setPage] = useState(0);
  const result = useMemo(() => { try { return { data: parseTable(text, delimiter), error: '' }; } catch (error) { return { data: null, error: String(error instanceof Error ? error.message : error) }; } }, [text, delimiter]);
  const rows = result.data?.rows ?? [], columns = result.data?.columns ?? 0;
  const pages = Math.max(1, Math.ceil(rows.length / 100));
  return <section className="kf-table-view" aria-label="表格查看器" data-design-version="UI-CR110-v1">
    <div className="kf-tools"><button className="btn sm" disabled={page === 0} onClick={() => setPage(n => n - 1)}>上一页</button><span>第 {page + 1} / {pages} 页</span><button className="btn sm" disabled={page + 1 >= pages} onClick={() => setPage(n => n + 1)}>下一页</button><span>{rows.length} 行 · {columns} 列 · 100 行 / 页</span><label>分隔符 <select aria-label="分隔符" value={delimiter} onChange={e => { setDelimiter(e.target.value); setPage(0); }}><option value="">自动</option><option value=",">逗号</option><option value=";">分号</option><option value={'\t'}>制表符</option><option value="|">竖线</option></select></label></div>
    {result.error ? <div className="kf-state" role="alert"><h2>无法解析表格</h2><p>{result.error}</p></div> : rows.length ? <div className="kf-table-scroll" tabIndex={0} aria-label="表格内容"><table className="kf-table"><thead><tr><th scope="col">#</th>{Array.from({ length: columns }, (_, n) => <th scope="col" key={n}>{columnLabel(n)}</th>)}</tr></thead><tbody>{rows.slice(page * 100, (page + 1) * 100).map((row, n) => <tr key={n}><th scope="row">{page * 100 + n + 1}</th>{Array.from({ length: columns }, (_, col) => <td key={col}>{row[col] ?? ''}</td>)}</tr>)}</tbody></table></div> : <div className="kf-state">表格为空</div>}
  </section>;
}
