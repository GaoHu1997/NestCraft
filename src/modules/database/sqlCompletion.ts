export const SQL_COMPLETION_KEYWORDS: readonly string[] = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "LIKE",
  "ORDER BY", "GROUP BY", "HAVING", "LIMIT", "OFFSET", "JOIN", "LEFT JOIN",
  "RIGHT JOIN", "INNER JOIN", "OUTER JOIN", "ON", "AS", "DISTINCT", "UNION",
  "ALL", "INSERT", "UPDATE", "DELETE", "SET", "VALUES", "INTO", "TABLE", "VIEW",
  "INDEX", "ASC", "DESC", "BETWEEN", "CASE", "WHEN", "THEN", "ELSE", "END",
  "COUNT", "SUM", "AVG",
];

export interface SqlCompletionToken {
  start: number;
  token: string;
}

export function completionToken(sql: string, caret: number): SqlCompletionToken | null {
  const end = Math.max(0, Math.min(caret, sql.length));
  const match = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(sql.slice(0, end));
  if (!match) return null;
  return { start: match.index, token: match[1] };
}

export function completionCandidates(
  token: string,
  tables: readonly string[],
  columns: readonly string[],
  keywords: readonly string[] = SQL_COMPLETION_KEYWORDS,
  limit = 12,
): string[] {
  const needle = token.toLowerCase();
  if (!needle) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const source of [tables, columns, keywords]) {
    for (const item of source) {
      const key = item.toLowerCase();
      if (!key.startsWith(needle) || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function acceptCompletion(sql: string, start: number, caret: number, candidate: string): { sql: string; caret: number } {
  const from = Math.max(0, Math.min(start, sql.length));
  const to = Math.max(from, Math.min(caret, sql.length));
  return { sql: sql.slice(0, from) + candidate + sql.slice(to), caret: from + candidate.length };
}
