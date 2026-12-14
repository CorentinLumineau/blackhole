/**
 * Runs `fn` over `items` with at most `concurrency` in-flight invocations, returning results in
 * input order. If `fn` throws or rejects, no further items are dispatched, already in-flight items
 * settle, and the first error is rethrown.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;

  const worker = async (): Promise<void> => {
    while (!hasError) {
      const idx = nextIndex++;
      if (idx >= items.length) break;
      try {
        results[idx] = await fn(items[idx]!, idx);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        break;
      }
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (hasError) throw firstError;
  return results;
}
