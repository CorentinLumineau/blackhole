import * as path from 'path';

/** The `bun run` command that reaches `script` (relative to `scripts/`) from any working directory.
 * For commands a script prints for an agent to run: the build rewrites prose, never script strings. */
export const scriptCommand = (script: string): string => `bun run "${path.resolve(import.meta.dir, '..', script)}"`;
