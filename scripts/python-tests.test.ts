import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { walkFilesAbs } from './lib/fs.ts';

// CI starts only bun specs, so this one starts the Python tests that sit beside the Python scripts.
const specs = walkFilesAbs(import.meta.dir)
  .filter((f) => /(^test_.*|_test)\.py$/.test(path.basename(f)))
  .map((f) => path.relative(import.meta.dir, f).split(path.sep).join('/'))
  .sort();

describe('python tests', () => {
  test('the search finds them', () => {
    expect(specs).toEqual(expect.arrayContaining(['agent_claim_test.py', 'metrics/test_scan_python_silent_except.py']));
  });

  test.each(specs)('%s passes', (spec) => {
    const r = spawnSync('python3', ['-B', path.join(import.meta.dir, spec)], { encoding: 'utf8' });
    if (r.status !== 0) console.error(r.error?.message ?? r.stderr);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/Ran [1-9]\d* tests? /);
  });
});
