/** CSV 列到目标表字段的映射与写入载荷构造：只接受已加载的目标表字段白名单。 */

export interface ImportPayload {
  columns: string[];
  rows: (string | null)[][];
  mappedCount: number;
  skippedCount: number;
}

export type ImportPayloadResult = { ok: true; payload: ImportPayload } | { ok: false; error: string };

/** 按字段名大小写不敏感自动匹配；同一目标字段只匹配一次。 */
export function autoMapColumns(headers: string[], targetColumns: string[]): (number | null)[] {
  const used = new Set<number>();
  return headers.map(header => {
    const normalized = header.trim().toLowerCase();
    if (!normalized) return null;
    const index = targetColumns.findIndex((column, position) => !used.has(position) && column.toLowerCase() === normalized);
    if (index < 0) return null;
    used.add(index);
    return index;
  });
}

export function buildImportPayload(
  headers: string[],
  rows: string[][],
  mapping: (number | null)[],
  targetColumns: string[],
  emptyAsNull: boolean,
): ImportPayloadResult {
  if (mapping.length !== headers.length) return { ok: false, error: "列映射数量与 CSV 表头数量不一致，请重新解析预览。" };
  const pairs: { source: number; target: number }[] = [];
  const used = new Set<number>();
  for (let source = 0; source < mapping.length; source += 1) {
    const target = mapping[source];
    if (target === null || target === undefined) continue;
    if (!Number.isInteger(target) || target < 0 || target >= targetColumns.length) return { ok: false, error: `第 ${source + 1} 个 CSV 列的映射目标无效。` };
    if (used.has(target)) return { ok: false, error: `目标字段「${targetColumns[target]}」被多个 CSV 列映射，请调整映射。` };
    used.add(target);
    pairs.push({ source, target });
  }
  if (!pairs.length) return { ok: false, error: "请至少为一个 CSV 列选择目标字段。" };
  pairs.sort((left, right) => left.target - right.target);
  const columns = pairs.map(pair => targetColumns[pair.target]);
  const output: (string | null)[][] = rows.map(row => pairs.map(pair => {
    const cell = row[pair.source] ?? "";
    return emptyAsNull && cell === "" ? null : cell;
  }));
  return { ok: true, payload: { columns, rows: output, mappedCount: pairs.length, skippedCount: headers.length - pairs.length } };
}
