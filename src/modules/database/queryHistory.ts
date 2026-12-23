export interface QueryHistoryEntry {
  id: number;
  sql: string;
  at: number;
  ok: boolean;
  rowCount: number | null;
  columnCount: number | null;
  error: string;
  favorite: boolean;
}

export const MAX_QUERY_HISTORY = 200;

export function queryHistoryEntry(
  id: number,
  sql: string,
  at: number,
  result: { ok: boolean; rowCount?: number | null; columnCount?: number | null; error?: string },
): QueryHistoryEntry {
  return {
    id,
    sql,
    at,
    ok: result.ok,
    rowCount: result.rowCount ?? null,
    columnCount: result.columnCount ?? null,
    error: result.error ?? "",
    favorite: false,
  };
}

export function addQueryHistory(history: QueryHistoryEntry[], entry: QueryHistoryEntry): QueryHistoryEntry[] {
  return [entry, ...history].slice(0, MAX_QUERY_HISTORY);
}

export function toggleQueryFavorite(history: QueryHistoryEntry[], id: number): QueryHistoryEntry[] {
  return history.map(item => item.id === id ? { ...item, favorite: !item.favorite } : item);
}

export function orderedQueryHistory(history: QueryHistoryEntry[]): QueryHistoryEntry[] {
  return [...history].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.at - a.at || b.id - a.id);
}
