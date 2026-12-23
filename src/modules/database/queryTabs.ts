export interface QueryTabState<T = unknown> {
  id: number;
  name: string;
  sql: string;
  baselineSql: string;
  result: T | null;
  error: string;
  running: boolean;
  requestId: number;
  resultFilter: string;
  resultSortColumn: number | null;
  resultSortDirection: "asc" | "desc";
  executedSql: string;
  executionScope: "full" | "selection" | null;
  resultPage: number;
  resultSetIndex: number;
}

export function createQueryTab<T = unknown>(id: number, name = `查询 ${id}`, sql = ""): QueryTabState<T> {
  return { id, name, sql, baselineSql: sql, result: null, error: "", running: false, requestId: 0, resultFilter: "", resultSortColumn: null, resultSortDirection: "asc", executedSql: "", executionScope: null, resultPage: 1, resultSetIndex: 0 };
}

export function replaceQueryTab<T>(tabs: QueryTabState<T>[], id: number, patch: Partial<QueryTabState<T>>): QueryTabState<T>[] {
  return tabs.map(tab => tab.id === id ? { ...tab, ...patch } : tab);
}

export function removeQueryTab<T>(tabs: QueryTabState<T>[], id: number, nextId: number): { tabs: QueryTabState<T>[]; activeId: number } {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0 || tabs[index].running) return { tabs, activeId: tabs[0]?.id ?? nextId };
  const remaining = tabs.filter(tab => tab.id !== id);
  if (remaining.length) return { tabs: remaining, activeId: remaining[Math.min(index, remaining.length - 1)].id };
  const blank = createQueryTab<T>(nextId, "查询");
  return { tabs: [blank], activeId: blank.id };
}

export function queryTabDirty(tab: QueryTabState): boolean {
  return tab.sql !== tab.baselineSql;
}

export function queryTabNeedsCloseConfirmation(tab: QueryTabState): boolean {
  return queryTabDirty(tab);
}

export function sqlToExecute(sql: string, selectionStart: number, selectionEnd: number): string | null {
  const start = Math.max(0, Math.min(selectionStart, sql.length));
  const end = Math.max(start, Math.min(selectionEnd, sql.length));
  const hasSelection = end > start;
  const statement = (hasSelection ? sql.slice(start, end) : sql).trim();
  return statement.length ? statement : null;
}

export function beginQueryTab<T>(tabs: QueryTabState<T>[], id: number, requestId: number, executedSql?: string, executionScope: "full" | "selection" = "full"): QueryTabState<T>[] {
  const current = tabs.find(tab => tab.id === id);
  if (!current || current.running) return tabs;
  return replaceQueryTab(tabs, id, { requestId, running: true, error: "", ...(executedSql === undefined ? {} : { executedSql, executionScope }) });
}

export function settleQueryTab<T>(tabs: QueryTabState<T>[], id: number, requestId: number, result: T | null, error = ""): QueryTabState<T>[] {
  const current = tabs.find(tab => tab.id === id);
  if (!current || !current.running || current.requestId !== requestId) return tabs;
  return replaceQueryTab(tabs, id, { result, error, running: false, resultPage: 1, resultSetIndex: 0 });
}
