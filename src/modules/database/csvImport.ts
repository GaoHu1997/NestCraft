export const CSV_IMPORT_MAX_BYTES = 1_048_576;
export const CSV_PREVIEW_ROW_LIMIT = 100;
export const CSV_IMPORT_MAX_ROWS = 5_000;
export const CSV_IMPORT_MAX_COLUMNS = 256;

export interface CsvPreview {
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
}

export type CsvPreviewResult = { ok: true; preview: CsvPreview } | { ok: false; error: string };

export interface CsvData {
  headers: string[];
  rows: string[][];
}

export type CsvParseResult = { ok: true; data: CsvData } | { ok: false; error: string };

type RecordsResult = { ok: true; records: string[][] } | { ok: false; error: string };

function parseRecords(text: string): RecordsResult {
  if (new TextEncoder().encode(text).length > CSV_IMPORT_MAX_BYTES) {
    return { ok: false, error: "CSV 文本超过 1 MiB 预览上限" };
  }
  if (!text.trim()) return { ok: false, error: "没有可预览的 CSV 内容" };
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  let quoteClosed = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else { inQuotes = false; quoteClosed = true; }
      } else field += char;
      continue;
    }
    if (char === ",") {
      row.push(field); field = ""; fieldStarted = false; quoteClosed = false; continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field); field = ""; records.push(row); row = [];
      if (records.length > CSV_IMPORT_MAX_ROWS) return { ok: false, error: `CSV 超过 ${CSV_IMPORT_MAX_ROWS.toLocaleString("en-US")} 行上限` };
      fieldStarted = false; quoteClosed = false; continue;
    }
    if (char === '"') {
      if (!fieldStarted && field === "") { inQuotes = true; fieldStarted = true; continue; }
      return { ok: false, error: "引号位置无效：字段内的双引号需用两个双引号转义" };
    }
    if (quoteClosed) return { ok: false, error: "引号结束后存在多余字符" };
    field += char; fieldStarted = true;
  }
  if (inQuotes) return { ok: false, error: "存在未闭合的引号，请检查 CSV 文本" };
  if (field !== "" || row.length) {
    row.push(field); records.push(row);
    if (records.length > CSV_IMPORT_MAX_ROWS) return { ok: false, error: `CSV 超过 ${CSV_IMPORT_MAX_ROWS.toLocaleString("en-US")} 行上限` };
  }
  if (!records.length) return { ok: false, error: "没有可预览的 CSV 内容" };
  const width = Math.max(...records.map(record => record.length));
  if (width > CSV_IMPORT_MAX_COLUMNS) return { ok: false, error: `CSV 超过 ${CSV_IMPORT_MAX_COLUMNS} 列上限` };
  return { ok: true, records };
}

function normalize(records: string[][], hasHeader: boolean): CsvData {
  const width = Math.max(...records.map(record => record.length));
  const headerRow = hasHeader ? records[0] : null;
  const headers = Array.from({ length: width }, (_, index) =>
    headerRow ? headerRow[index]?.trim() || `列 ${index + 1}` : `列 ${index + 1}`);
  const dataRows = hasHeader ? records.slice(1) : records;
  const rows = dataRows.map(record => Array.from({ length: width }, (_, index) => record[index] ?? ""));
  return { headers, rows };
}

export function previewCsv(text: string, hasHeader = true): CsvPreviewResult {
  const parsed = parseRecords(text);
  if (!parsed.ok) return parsed;
  const data = normalize(parsed.records, hasHeader);
  return {
    ok: true,
    preview: {
      headers: data.headers,
      rows: data.rows.slice(0, CSV_PREVIEW_ROW_LIMIT),
      totalRows: data.rows.length,
      truncated: data.rows.length > CSV_PREVIEW_ROW_LIMIT,
    },
  };
}

/** 解析全部数据行（同样受 1 MiB / 5,000 行 / 256 列限制），用于预览与真实导入写入。 */
export function parseCsv(text: string, hasHeader = true): CsvParseResult {
  const parsed = parseRecords(text);
  if (!parsed.ok) return parsed;
  return { ok: true, data: normalize(parsed.records, hasHeader) };
}
