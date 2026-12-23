import { useEffect, useMemo, useState } from "react";
import { Modal } from "@/components/ui";
import { databaseInsertRows, databaseTableColumns, type DatabaseColumn, type DatabaseTable } from "@/api";
import { CSV_IMPORT_MAX_BYTES, CSV_PREVIEW_ROW_LIMIT, parseCsv, previewCsv, type CsvPreviewResult } from "./csvImport";
import { autoMapColumns, buildImportPayload } from "./importMapping";

const errText = (error: unknown) => error instanceof Error ? error.message : String(error);
const tableKeyOf = (table: DatabaseTable) => `${table.schema}\u0000${table.name}`;
const isView = (table: DatabaseTable) => table.kind.toLowerCase().includes("view");

export function CsvImportDialog({ sourceId, tables, defaultTable, onClose, onImported }: {
  sourceId: string;
  tables: DatabaseTable[];
  defaultTable: DatabaseTable | null;
  onClose: () => void;
  onImported: (table: DatabaseTable, count: number) => void;
}) {
  const insertable = useMemo(() => tables.filter(table => !isView(table)), [tables]);
  const [text, setText] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [preview, setPreview] = useState<CsvPreviewResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [targetKey, setTargetKey] = useState(() => {
    const initial = defaultTable && insertable.some(table => tableKeyOf(table) === tableKeyOf(defaultTable)) ? defaultTable : null;
    return initial ? tableKeyOf(initial) : "";
  });
  const target = useMemo(() => insertable.find(table => tableKeyOf(table) === targetKey) ?? null, [insertable, targetKey]);
  const [targetColumns, setTargetColumns] = useState<DatabaseColumn[] | null>(null);
  const [columnsLoading, setColumnsLoading] = useState(false);
  const [columnsError, setColumnsError] = useState("");
  const [mapping, setMapping] = useState<(number | null)[]>([]);
  const [emptyAsNull, setEmptyAsNull] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    setTargetColumns(null);
    setColumnsError("");
    setMapping([]);
    setImportResult(null);
    if (!target) return;
    let alive = true;
    setColumnsLoading(true);
    void databaseTableColumns(sourceId, target.schema, target.name)
      .then(columns => { if (alive) setTargetColumns(columns); })
      .catch(error => { if (alive) setColumnsError(errText(error)); })
      .finally(() => { if (alive) setColumnsLoading(false); });
    return () => { alive = false; };
  }, [sourceId, targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const targetNames = useMemo(() => (targetColumns ?? []).map(column => column.name), [targetColumns]);

  const refreshMapping = (nextPreview: CsvPreviewResult | null, names: string[]) => {
    setMapping(nextPreview?.ok ? autoMapColumns(nextPreview.preview.headers, names) : []);
  };
  // 预览晚于目标表字段就绪（或切换了目标表）时，按新字段自动重算映射。
  useEffect(() => {
    if (preview?.ok && targetColumns) setMapping(autoMapColumns(preview.preview.headers, targetColumns.map(column => column.name)));
  }, [targetColumns]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsePreview = () => {
    const next = previewCsv(text, hasHeader);
    setPreview(next);
    setImportResult(null);
    refreshMapping(next, targetNames);
  };
  const readFile = async (file: File) => {
    setFileName(file.name);
    setFileError("");
    setPreview(null);
    setMapping([]);
    setImportResult(null);
    if (file.size > CSV_IMPORT_MAX_BYTES) {
      setText("");
      setPreview({ ok: false, error: "CSV 文件超过 1 MiB 预览上限" });
      return;
    }
    try { setText(await file.text()); }
    catch (error) { setFileError(`读取文件失败：${errText(error)}`); }
  };
  const clear = () => { setText(""); setPreview(null); setFileName(""); setFileError(""); setMapping([]); setImportResult(null); };
  const mappedCount = mapping.filter(value => value !== null).length;
  const headers = preview?.ok ? preview.preview.headers : [];
  const duplicateTarget = mapping.some((value, index) => value !== null && mapping.findIndex(other => other === value) !== index);

  const runImport = async () => {
    if (!target || !targetColumns || !preview?.ok || importing) return;
    setImportResult(null);
    const parsed = parseCsv(text, hasHeader);
    if (!parsed.ok) { setImportResult({ ok: false, message: parsed.error }); return; }
    if (!parsed.data.rows.length) { setImportResult({ ok: false, message: "CSV 只有表头，没有可写入的数据行。" }); return; }
    const built = buildImportPayload(parsed.data.headers, parsed.data.rows, mapping, targetNames, emptyAsNull);
    if (!built.ok) { setImportResult({ ok: false, message: built.error }); return; }
    setImporting(true);
    try {
      const count = await databaseInsertRows(sourceId, target.schema, target.name, built.payload.columns, built.payload.rows);
      setImportResult({ ok: true, message: `已写入 ${count} 行到 ${target.schema ? `${target.schema}.` : ""}${target.name}${built.payload.skippedCount ? `（${built.payload.skippedCount} 个 CSV 列未导入）` : ""}` });
      onImported(target, count);
    } catch (error) {
      setImportResult({ ok: false, message: `写入失败：${errText(error)}` });
    } finally { setImporting(false); }
  };

  return <Modal title="导入 CSV" onClose={onClose} width={780}
    footer={<><span className="db-import-note">写入使用参数化 INSERT，并在单一事务中提交；任何一行失败会整体回滚。</span><span className="grow" /><button className="btn" type="button" disabled={importing} onClick={onClose}>关闭</button><button className="btn primary" type="button" disabled={!preview?.ok || !target || !targetColumns || !mappedCount || duplicateTarget || importing} onClick={() => void runImport()}>{importing ? "正在写入…" : `写入数据库${preview?.ok ? `（${preview.preview.totalRows} 行）` : ""}`}</button></>}>
    <div className="db-import-body">
      <div className="db-import-section">
        <div className="db-import-section-head"><b>1. 选择数据来源</b><span className="db-import-note">{fileName}</span></div>
        <label className="db-import-field"><span>选择 CSV 文件</span><input type="file" accept=".csv,text/csv" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); }} /></label>
        <label className="db-import-check"><input type="checkbox" checked={hasHeader} onChange={event => { const next = event.target.checked; setHasHeader(next); const nextPreview = text.trim() ? previewCsv(text, next) : null; setPreview(nextPreview); refreshMapping(nextPreview, targetNames); setImportResult(null); }} /> 首行作为列名</label>
        <label className="db-import-field"><span>或粘贴 CSV 文本</span><textarea className="db-import-textarea" rows={4} spellCheck={false} value={text} onChange={event => { setText(event.target.value); setPreview(null); setMapping([]); setFileError(""); setImportResult(null); }} placeholder={"id,name\n1,示例"} /></label>
        <div className="db-import-bar"><button className="btn sm" type="button" onClick={clear}>清除</button><span className="grow" /><button className="btn primary sm" type="button" onClick={parsePreview}>解析预览</button></div>
        {fileError && <div className="db-inline-error" role="alert">{fileError}</div>}
        {preview && !preview.ok && <div className="db-inline-error" role="alert">{preview.error}</div>}
        {preview?.ok && <>
          <div className="db-import-summary" role="status">解析 {preview.preview.totalRows} 行 × {preview.preview.headers.length} 列{preview.preview.truncated ? ` · 仅预览前 ${CSV_PREVIEW_ROW_LIMIT} 行` : ""}</div>
          <div className="db-import-preview"><table className="db-result-table"><thead><tr>{preview.preview.headers.map((header, index) => <th key={index}>{header}</th>)}</tr></thead><tbody>{preview.preview.rows.length ? preview.preview.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>) : <tr><td colSpan={Math.max(1, preview.preview.headers.length)}>只有列头，没有数据行。</td></tr>}</tbody></table></div>
        </>}
      </div>
      <div className="db-import-section">
        <div className="db-import-section-head"><b>2. 目标表与列映射</b><small>{target ? (columnsLoading ? "正在读取目标表字段…" : targetColumns ? `${targetColumns.length} 个字段` : "") : "请选择要写入的表"}</small></div>
        <label className="db-import-field"><span>目标表</span>
          <select className="input" value={targetKey} onChange={event => setTargetKey(event.target.value)}>
            <option value="">{insertable.length ? "请选择目标表" : "当前数据源没有可写入的表"}</option>
            {insertable.map(table => <option key={tableKeyOf(table)} value={tableKeyOf(table)}>{table.schema ? `${table.schema}.${table.name}` : table.name}</option>)}
          </select>
        </label>
        {columnsError && <div className="db-inline-error" role="alert">读取目标表字段失败：{columnsError}</div>}
        {!preview?.ok && <div className="db-qb-note">先在上方解析 CSV 预览，再设置列映射。</div>}
        {preview?.ok && target && targetColumns && <>
          <div className="db-import-mapping">{headers.map((header, index) => <label className="db-import-map-row" key={index}>
            <span title={header}>{header}</span><span aria-hidden="true">→</span>
            <select className="input" aria-label={`CSV 列 ${header} 对应的目标字段`} value={mapping[index] === null || mapping[index] === undefined ? "" : String(mapping[index])} onChange={event => setMapping(current => {
              const next = [...current];
              while (next.length < headers.length) next.push(null);
              next[index] = event.target.value === "" ? null : Number(event.target.value);
              return next;
            })}>
              <option value="">不导入</option>
              {targetColumns.map((column, columnIndex) => <option key={column.name} value={columnIndex}>{column.name} · {column.dataType}{column.nullable ? "" : " · 非空"}</option>)}
            </select>
          </label>)}</div>
          <div className="db-import-map-foot"><span role="status">已映射 {mappedCount}/{headers.length} 个 CSV 列</span><label className="db-import-check"><input type="checkbox" checked={emptyAsNull} onChange={event => setEmptyAsNull(event.target.checked)} /> 空单元格写为 NULL（取消勾选则写入空字符串）</label></div>
          {mappedCount === 0 && <div className="db-qb-note">请至少为一个 CSV 列选择目标字段。</div>}
          {duplicateTarget && <div className="db-inline-error" role="alert">同一个目标字段被多个 CSV 列映射，请调整为每列唯一目标。</div>}
        </>}
        {importResult && <div className={importResult.ok ? "db-import-success" : "db-inline-error"} role={importResult.ok ? "status" : "alert"}>{importResult.message}</div>}
      </div>
    </div>
  </Modal>;
}
