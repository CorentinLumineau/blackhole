import { cached, remember } from './cache.ts';
import { totalKey } from './cache-key.ts';

export interface Line {
  customer: number;
  month: number;
  cents: number;
}

/** The sum of a customer's invoice lines of one month, in cents. */
export async function invoiceTotal(customer: number, month: number, load: () => Promise<Line[]>, now = Date.now()): Promise<number> {
  const key = totalKey(customer, month);
  const hit = cached(key, now);
  if (hit !== undefined) return hit;
  const lines = await load();
  const total = lines.filter((line) => line.customer === customer && line.month === month).reduce((sum, line) => sum + line.cents, 0);
  remember(key, total, now);
  return total;
}
