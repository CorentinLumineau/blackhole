/** Runs `task` until it succeeds, at most `attempts` times. */
export async function retry<T>(task: () => Promise<T>, attempts: number): Promise<T> {
  let last: unknown = new Error('no attempt was made');
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await task();
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
