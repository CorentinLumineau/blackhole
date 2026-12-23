/** An amount in cents as text, such as `1,204.50`. */
export function formatCents(cents: number): string {
  const units = Math.floor(cents / 100);
  const rest = Math.round(cents - units * 100);
  return `${units.toLocaleString('en-US')}.${String(rest).padStart(2, '0')}`;
}
