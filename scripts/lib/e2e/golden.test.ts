import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'node:crypto';
import { compareGolden, findHostDependent, missingGoldenLines, updateGolden, type ScenarioOutput } from './golden.ts';
import { withTempDir } from '../test-fixtures.ts';

const output = (): ScenarioOutput => ({
  'queue.json': { issues: { '11': { status: 'ready', pr: null } } },
  'forge-writes.jsonl': [{ op: 'pr-create', head: 'blackhole/issue-11' }],
  'trace.json': [{ step: 1, exit: 0, stdout: 'ok' }],
});

const hashOf = (dir: string): string => {
  const hash = createHash('sha1');
  for (const file of fs.readdirSync(dir).sort()) hash.update(file).update(fs.readFileSync(path.join(dir, file)));
  return hash.digest('hex');
};

describe('compareGolden', () => {
  test('a matching golden returns no diff', () => {
    withTempDir('golden-match', (dir) => {
      updateGolden(dir, output());
      expect(compareGolden(dir, output())).toEqual([]);
    });
  });

  test('a changed queue field names the file and the JSON path', () => {
    withTempDir('golden-diff', (dir) => {
      updateGolden(dir, output());
      const changed = output();
      (changed['queue.json'] as { issues: Record<string, { status: string }> }).issues['11'].status = 'in-flight';
      expect(compareGolden(dir, changed)).toEqual(['queue.json: $.issues.11.status: expected "ready", got "in-flight"']);
    });
  });

  test('a missing jsonl row is reported by index', () => {
    withTempDir('golden-rows', (dir) => {
      updateGolden(dir, output());
      const diffs = compareGolden(dir, { ...output(), 'forge-writes.jsonl': [] });
      expect(diffs).toEqual(['forge-writes.jsonl: $[0]: expected {"op":"pr-create","head":"blackhole/issue-11"}, got undefined']);
    });
  });

  for (const [name, leak] of [
    ['an ISO timestamp', '2026-11-29T15:00:00Z'],
    ['a 40-hex sha', 'c'.repeat(40)],
    ['a /tmp path', '/tmp/x'],
    ['a /home path', '/home/x'],
  ] as const) {
    test(`throws before comparing when the golden contains ${name}`, () => {
      withTempDir('golden-leak', (dir) => {
        updateGolden(dir, output());
        fs.writeFileSync(path.join(dir, 'golden', 'trace.json'), JSON.stringify([{ stdout: leak }]));
        expect(() => compareGolden(dir, output())).toThrow(/golden trace\.json contains/);
      });
    });
  }
});

describe('updateGolden', () => {
  test('rewrites only the named scenario', () => {
    withTempDir('golden-update', (root) => {
      const a = path.join(root, 'a');
      const b = path.join(root, 'b');
      updateGolden(a, output());
      updateGolden(b, output());
      const before = hashOf(path.join(b, 'golden'));
      const changed = output();
      changed['trace.json'] = [{ step: 1, exit: 0, stdout: 'changed' }];
      updateGolden(a, changed);
      expect(hashOf(path.join(b, 'golden'))).toBe(before);
      expect(compareGolden(a, changed)).toEqual([]);
    });
  });

  test('refuses to write output that carries a host path', () => {
    withTempDir('golden-refuse', (dir) => {
      const dirty = output();
      dirty['trace.json'] = [{ stdout: '/Users/someone/repo' }];
      expect(() => updateGolden(dir, dirty)).toThrow(/contains a host path/);
      expect(fs.existsSync(path.join(dir, 'golden'))).toBe(false);
    });
  });
});

describe('findHostDependent', () => {
  test('names the line and kind of each leak and ignores clean lines', () => {
    expect(findHostDependent('clean\n"2026-12-01T10:20:30Z"\n')).toEqual([{ line: 2, name: 'an ISO timestamp' }]);
    expect(findHostDependent('<ts> <sha:1> <repo>')).toEqual([]);
  });
});

describe('missingGoldenLines', () => {
  const goldens = ['e2e/scenarios/a/golden/queue.json', 'e2e/scenarios/a/golden/trace.json', 'e2e/scenarios/b-2/golden/queue.json'];

  test('no golden change needs no line', () => {
    expect(missingGoldenLines(['scripts/x.ts', 'e2e/scenarios/a/scenario.json'], 'Closes #1')).toEqual([]);
  });

  test('each changed scenario id without a line is named once', () => {
    expect(missingGoldenLines(goldens, 'Closes #1')).toEqual(['a', 'b-2']);
  });

  test('a Golden line with a reason satisfies its id only', () => {
    expect(missingGoldenLines(goldens, 'Closes #1\nGolden: a — dispatch now stacks milestone PRs')).toEqual(['b-2']);
    expect(missingGoldenLines(goldens, 'Golden: a — r1\nGolden: b-2 - r2')).toEqual([]);
  });

  test('a line without a reason, or for a different id, does not count', () => {
    expect(missingGoldenLines(['e2e/scenarios/a/golden/queue.json'], 'Golden: a —')).toEqual(['a']);
    expect(missingGoldenLines(['e2e/scenarios/a/golden/queue.json'], 'Golden: ab — reason')).toEqual(['a']);
  });
});

describe('declared outputs golden', () => {
  const withOutputs = (): ScenarioOutput => ({ ...output(), 'outputs.json': { '.blackhole/.tmp/status-data/moves.json': [{ text: 'Merge #4', ref: 4 }] } });

  test('updateGolden writes outputs.json only when the run carries outputs', () => {
    withTempDir('golden-outputs-write', (dir) => {
      updateGolden(dir, output());
      expect(fs.existsSync(path.join(dir, 'golden', 'outputs.json'))).toBe(false);
      updateGolden(dir, withOutputs());
      expect(fs.existsSync(path.join(dir, 'golden', 'outputs.json'))).toBe(true);
    });
  });

  test('a changed dataset field names outputs.json and the path of the field', () => {
    withTempDir('golden-outputs-diff', (dir) => {
      updateGolden(dir, withOutputs());
      const changed = withOutputs();
      (changed['outputs.json'] as Record<string, Array<{ ref: number }>>)['.blackhole/.tmp/status-data/moves.json'][0].ref = 5;
      expect(compareGolden(dir, changed)).toEqual(['outputs.json: $..blackhole/.tmp/status-data/moves.json[0].ref: expected 4, got 5']);
    });
  });

  test('a dataset holding a timestamp or a host path is refused', () => {
    withTempDir('golden-outputs-leak', (dir) => {
      expect(() => updateGolden(dir, { ...output(), 'outputs.json': { 'a.json': [{ at: '2026-01-01T00:00:00Z' }] } })).toThrow(/outputs\.json contains an ISO timestamp/);
      expect(() => updateGolden(dir, { ...output(), 'outputs.json': { 'a.json': [{ at: '/home/me/x' }] } })).toThrow(/outputs\.json contains a host path/);
    });
  });
});

describe('golden command line (called by pr-lint.sh)', () => {
  const run = (args: string[]) => {
    const r = Bun.spawnSync([process.execPath, path.join(import.meta.dirname, 'golden.ts'), ...args], { timeout: 60_000 });
    return { code: r.exitCode, err: r.stderr.toString() };
  };

  test('exits 1 naming each unexplained golden, 0 once explained, 2 without both files', () => {
    withTempDir('golden-cli', (dir) => {
      const files = path.join(dir, 'files');
      const body = path.join(dir, 'body');
      fs.writeFileSync(files, 'e2e/scenarios/a/golden/queue.json\n\n');
      fs.writeFileSync(body, 'Closes #1\n');
      const args = ['--files-file', files, '--body-file', body];
      expect(run(args)).toEqual({ code: 1, err: "golden for scenario 'a' changed with no 'Golden: a — <reason>' line in the PR body\n" });
      fs.writeFileSync(body, 'Golden: a — new order\n');
      expect(run(args)).toEqual({ code: 0, err: '' });
      expect(run(['--files-file', files]).code).toBe(2);
    });
  });
});
