/**
 * A ledger row's `id` is stored as a number (`1206`) or as `F-NNNNN`, and a reviewer names it
 * either way; both reduce to the bare unpadded digits so they compare equal. A non-numeric id
 * keeps its own text.
 */
export function ledgerIdKey(id: unknown): string | undefined {
  if (id === undefined || id === null || id === '') return undefined;
  const text = String(id).trim();
  const digits = /^(?:F-)?0*(\d+)$/i.exec(text);
  return digits ? digits[1] : text;
}

/**
 * The rows a reviewer's `id` can name. A state-branch merge gives a published id to another finding
 * and renumbers this one, so an id cited from before the merge means the renumbered row, and one cited
 * after it means the row that holds it now. More than one result cannot be told apart. A row whose
 * present id is also in `citedIds` was cited after the merge, so its old ids no longer name it.
 */
export function citedRows<T extends { id?: unknown; renumbered_from?: unknown }>(rows: T[], id: unknown, citedIds: unknown[]): T[] {
  const key = ledgerIdKey(id);
  if (key === undefined) return [];
  const cited = new Set(citedIds.map(ledgerIdKey));
  return rows.filter((row) => {
    const present = ledgerIdKey(row.id);
    const former = Array.isArray(row.renumbered_from) ? row.renumbered_from.map(ledgerIdKey) : [];
    return present === key || (former.includes(key) && !cited.has(present));
  });
}

export const ambiguousIdReason = (rows: { id?: unknown }[]): string =>
  `a state merge renumbered findings, so it can name any of ${rows.map((row) => String(row.id)).join(', ')}; cite every finding by its present id`;

/** The number behind a ledger `id` (`F-01554` or `1554`), or null for an absent or non-numeric id. */
export function ledgerIdNum(id: unknown): number | null {
  const key = ledgerIdKey(id);
  return key !== undefined && /^\d+$/.test(key) ? Number(key) : null;
}
