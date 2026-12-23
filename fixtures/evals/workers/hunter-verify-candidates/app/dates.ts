const DAY_MS = 24 * 60 * 60 * 1000;

const midnight = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

/** Whole calendar days from `from` to `to`, in the local time zone. */
export function daysBetween(from: Date, to: Date): number {
  return (midnight(to) - midnight(from)) / DAY_MS;
}
