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

/** The number behind a ledger `id` (`F-01554` or `1554`), or null for an absent or non-numeric id. */
export function ledgerIdNum(id: unknown): number | null {
  const key = ledgerIdKey(id);
  return key !== undefined && /^\d+$/.test(key) ? Number(key) : null;
}
