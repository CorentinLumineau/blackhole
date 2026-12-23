const MAX = 200;

/** The message of a caught error on one line, cut to `MAX` characters, for a report that names the cause of a failed read. */
export const errorLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, MAX);
