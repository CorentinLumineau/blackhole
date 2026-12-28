import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { listInvokedScripts } from './script-invocations.ts';

describe('listInvokedScripts', () => {
  test('collects bun, bun run, bun run --cwd and bash invocations from markdown only, never a bare citation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-invocations-'));
    try {
      fs.mkdirSync(path.join(dir, 'nested'));
      fs.writeFileSync(
        path.join(dir, 'a.md'),
        'Run `bun scripts/a.ts`, `bun run scripts/b.ts` and `bun run --cwd <wt> scripts/c.ts`. See `scripts/cited.ts`.',
      );
      fs.writeFileSync(path.join(dir, 'nested', 'b.md'), 'Then `bash scripts/d.sh` and `bun run scripts/a.ts` again.');
      fs.writeFileSync(path.join(dir, 'ignored.txt'), 'bun run scripts/not-markdown.ts');
      expect(listInvokedScripts(dir)).toEqual(['scripts/a.ts', 'scripts/b.ts', 'scripts/c.ts', 'scripts/d.sh']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('collects bun run --cwd=<dir> forms (bare, quoted, angle-bracketed, and backticked)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-invocations-cwd-eq-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'cwd-eq.md'),
        [
          'Run `bun run --cwd=/repo scripts/a.ts` and `bun run --cwd="<dir>" scripts/b.ts`.',
          'Also `bun run --cwd=<abs repo> scripts/c.ts`.',
          '```bash',
          'bun run --cwd=`git rev-parse --show-toplevel` scripts/d.ts',
          '```',
        ].join('\n'),
      );
      expect(listInvokedScripts(dir)).toEqual(['scripts/a.ts', 'scripts/b.ts', 'scripts/c.ts', 'scripts/d.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
