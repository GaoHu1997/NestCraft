function csvCell(value: string | null | undefined): string {
  const text = value === null ? "" : String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function resultViewToCsv(columns: readonly string[], rows: readonly (readonly (string | null)[])[]): string {
  const body = rows.map(row => columns.map((_, index) => row[index]));
  return [columns, ...body].map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function csvDownloadName(at: number, prefix = "query-result"): string {
  return `${prefix}-${new Date(at).toISOString().replace(/[:.]/g, "-")}.csv`;
}
