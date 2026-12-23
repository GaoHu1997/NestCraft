export interface ResultSetLike {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  extraResultSets?: ResultSetLike[];
}

export interface ResultSetView {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
}

export function resultSetsOf(result: ResultSetLike): ResultSetView[] {
  const primary: ResultSetView = { columns: result.columns, rows: result.rows, truncated: result.truncated };
  const extra = result.extraResultSets ?? [];
  return extra.length ? [primary, ...extra.map(set => ({ columns: set.columns, rows: set.rows, truncated: set.truncated }))] : [primary];
}

export function resultSetAt(result: ResultSetLike, index: number): ResultSetView {
  const sets = resultSetsOf(result);
  if (!Number.isInteger(index)) return sets[0];
  return sets[Math.min(Math.max(0, index), sets.length - 1)];
}
