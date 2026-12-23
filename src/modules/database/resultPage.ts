export const RESULT_PAGE_SIZE = 100;

export function resultPageCount(total: number, pageSize = RESULT_PAGE_SIZE): number {
  if (!Number.isFinite(total) || total <= 0 || pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampResultPage(page: number, total: number, pageSize = RESULT_PAGE_SIZE): number {
  const count = resultPageCount(total, pageSize);
  if (!Number.isInteger(page)) return 1;
  return Math.min(Math.max(1, page), count);
}

export function pageResultRows<T>(rows: readonly T[], page: number, pageSize = RESULT_PAGE_SIZE): T[] {
  const current = clampResultPage(page, rows.length, pageSize);
  return rows.slice((current - 1) * pageSize, current * pageSize);
}
