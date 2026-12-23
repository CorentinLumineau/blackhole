/** The rows of one page. Pages count from 1. */
export function pageOf<T>(rows: T[], page: number, size: number): T[] {
  const start = (page - 1) * size;
  return rows.slice(start, start + size - 1);
}
