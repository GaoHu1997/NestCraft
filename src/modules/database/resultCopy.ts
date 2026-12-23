function tsvCell(value: string | null | undefined): string {
  const text = value === null ? "NULL" : String(value ?? "");
  return /[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function resultViewToTsv(columns: readonly string[], rows: readonly (readonly (string | null)[])[]): string {
  const body = rows.map(row => columns.map((_, index) => row[index]));
  return [columns, ...body].map(row => row.map(tsvCell).join("\t")).join("\n");
}
