export type ResultSortDirection = "asc" | "desc";

export function nextResultSort(currentColumn: number | null, currentDirection: ResultSortDirection, clickedColumn: number): { column: number; direction: ResultSortDirection } {
  if (!Number.isInteger(clickedColumn) || clickedColumn < 0) return { column: currentColumn ?? 0, direction: currentDirection };
  if (currentColumn === clickedColumn) return { column: clickedColumn, direction: currentDirection === "asc" ? "desc" : "asc" };
  return { column: clickedColumn, direction: "asc" };
}

export function viewResultRows(
  rows: Array<Array<string | null>>,
  filterText: string,
  sortColumn: number | null,
  sortDirection: ResultSortDirection,
): Array<Array<string | null>> {
  const needle = filterText.trim().toLocaleLowerCase();
  const matches = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !needle || row.some(value => String(value ?? "").toLocaleLowerCase().includes(needle)));
  if (sortColumn === null || !Number.isInteger(sortColumn) || sortColumn < 0 || matches.some(({ row }) => sortColumn >= row.length)) {
    return matches.map(item => item.row);
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const direction = sortDirection === "desc" ? -1 : 1;
  return matches
    .sort((left, right) => {
      const compared = collator.compare(String(left.row[sortColumn] ?? ""), String(right.row[sortColumn] ?? ""));
      return compared === 0 ? left.index - right.index : compared * direction;
    })
    .map(item => item.row);
}
