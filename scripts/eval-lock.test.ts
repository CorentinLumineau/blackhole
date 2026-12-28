import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './eval-lock.ts';
import { VCODES_PATH } from './lib/eval/enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, buildLock, checkLock, lockPath, readLock, serializeLock } from './lib/eval/fixture-lock.ts';
import { withTempDir } from './lib/test-fixtures.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function populateMiniRepo(dir: string): string {
  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-SEC-01 | No SQL injection | BLOCK | `src/references/audits/security.md` |',
      '| V-UX-01 | No slop values | WARN | `src/references/audits/ux.md` |',
      '',
    ].join('\n'),
  );

  writeFile(
    dir,
    'src/references/audits/security.md',
    ['---', 'section: Security Audit', 'vcodes: [V-SEC-01]', '---', '### Security Audit', 'Reject raw SQL (`V-SEC-01`).', ''].join('\n'),
  );

  writeFile(
    dir,
    'src/references/audits/ux.md',
    ['---', 'section: UX Audit', 'vcodes: [V-UX-01]', '---', '### UX Audit', 'Flag placeholder copy (`V-UX-01`).', ''].join('\n'),
  );

  writeFile(
    dir,
    'src/agents/reviewer.md',
    ['# Reviewer', '', '### Security Audit', 'Apply V-SEC-01 strictly.', '', '### UX Audit', 'Apply V-UX-01 on UI diffs.', ''].join('\n'),
  );

  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sec-case/meta.json`,
    JSON.stringify({ id: 'sec-case', kind: 'incident', expected_vcodes: ['V-SEC-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/sec-case/diff.patch`, '+db.query(raw)\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sec-case/transcript.jsonl`,
    `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{}' })}\n`,
  );

  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/ux-case/meta.json`,
    JSON.stringify({ id: 'ux-case', kind: 'incident', expected_vcodes: ['V-UX-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/ux-case/diff.patch`, '+label="TBD"\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/ux-case/transcript.jsonl`,
    `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{}' })}\n`,
  );

  return path.join(dir, DEFAULT_EVALS_REL);
}

describe('eval-lock CLI (#3655)', () => {
  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    while (spies.length > 0) spies.pop()?.mockRestore();
  });

  function captureCli(argv: string[]): { code: number; stdout: string; stderr: string } {
    const out: string[] = [];
    const err: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      out.push(args.map(String).join(' '));
    });
    const errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      err.push(args.map(String).join(' '));
    });
    spies.push(logSpy, errSpy);
    const code = runCli(argv);
    return { code, stdout: out.join('\n'), stderr: err.join('\n') };
  }

  it('redeclare parses positional fixture ID past preceding --repo-root and --evals-root values', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      const initialLock = buildLock(dir, evalsRoot);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(initialLock), 'utf-8');

      // Update V-SEC-01 row wording so sec-case requires redeclare
      writeFile(
        dir,
        VCODES_PATH,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SEC-01 | No SQL injection (clarified) | BLOCK | `src/references/audits/security.md` |',
          '| V-UX-01 | No slop values | WARN | `src/references/audits/ux.md` |',
          '',
        ].join('\n'),
      );
      expect(checkLock(dir, evalsRoot, readLock(evalsRoot)).fixtures['sec-case'].ok).toBe(false);

      const res = captureCli(['redeclare', '--repo-root', dir, 'sec-case']);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain('redeclared sec-case');
      expect(checkLock(dir, evalsRoot, readLock(evalsRoot)).fixtures['sec-case'].ok).toBe(true);

      // Also supports --evals-root and end-of-options -- before the positional ID
      writeFile(
        dir,
        VCODES_PATH,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SEC-01 | No SQL injection (clarified) | BLOCK | `src/references/audits/security.md` |',
          '| V-UX-01 | No slop values (clarified) | WARN | `src/references/audits/ux.md` |',
          '',
        ].join('\n'),
      );
      const resEndOfOpts = captureCli(['redeclare', '--repo-root', dir, '--evals-root', evalsRoot, '--', 'ux-case']);
      expect(resEndOfOpts.code).toBe(0);
      expect(resEndOfOpts.stdout).toContain('redeclared ux-case');
      expect(checkLock(dir, evalsRoot, readLock(evalsRoot)).ok).toBe(true);
    });
  });

  it('redeclare supports positional ID before flags and --only <id>', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(dir, evalsRoot)), 'utf-8');

      const resPosFirst = captureCli(['redeclare', 'sec-case', '--repo-root', dir]);
      expect(resPosFirst.code).toBe(0);
      expect(resPosFirst.stdout).toContain('redeclared sec-case');

      const resOnlyFlag = captureCli(['redeclare', '--repo-root', dir, '--only', 'ux-case']);
      expect(resOnlyFlag.code).toBe(0);
      expect(resOnlyFlag.stdout).toContain('redeclared ux-case');
    });
  });

  it('redeclare exits 2 with usage when fixture ID is missing after --repo-root', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(dir, evalsRoot)), 'utf-8');

      const res = captureCli(['redeclare', '--repo-root', dir]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('redeclare requires a fixture id');
      expect(res.stderr).toContain('Usage:');
    });
  });

  it('redeclare exits 2 with usage on extra positionals, both --only and positional, or blank positional', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(dir, evalsRoot)), 'utf-8');

      const extra = captureCli(['redeclare', '--repo-root', dir, 'sec-case', 'ux-case']);
      expect(extra.code).toBe(2);
      expect(extra.stderr).toContain('Usage:');

      const both = captureCli(['redeclare', '--repo-root', dir, '--only', 'sec-case', 'ux-case']);
      expect(both.code).toBe(2);
      expect(both.stderr).toContain('Usage:');

      const blank = captureCli(['redeclare', '--repo-root', dir, '   ']);
      expect(blank.code).toBe(2);
      expect(blank.stderr).toContain('redeclare requires a fixture id');
      expect(blank.stderr).toContain('Usage:');
    });
  });

  it('write --only without a value exits 2 and leaves fixtures.lock.json untouched', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      const sentinel = `${JSON.stringify({ schema: 1, sentinel: 'keep-me', fixtures: {} }, null, 2)}\n`;
      fs.writeFileSync(lockPath(evalsRoot), sentinel, 'utf-8');

      const res = captureCli(['write', '--only', '--evals-root', evalsRoot, '--repo-root', dir]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('--only requires a non-empty value');
      expect(res.stderr).toContain('Usage:');
      expect(fs.readFileSync(lockPath(evalsRoot), 'utf-8')).toBe(sentinel);

      const resEmpty = captureCli(['write', '--only', '  ', '--evals-root', evalsRoot, '--repo-root', dir]);
      expect(resEmpty.code).toBe(2);
      expect(resEmpty.stderr).toContain('--only requires a non-empty value');
      expect(fs.readFileSync(lockPath(evalsRoot), 'utf-8')).toBe(sentinel);
    });
  });

  it.each<[string, string[]]>([
    ['valueless --repo-root on check', ['check', '--repo-root']],
    ['empty --repo-root on check', ['check', '--repo-root', '']],
    ['whitespace --repo-root on write', ['write', '--repo-root', '   ']],
    ['valueless --evals-root on write', ['write', '--evals-root']],
    ['empty --evals-root on check', ['check', '--evals-root', '']],
    ['valueless --changed on stale', ['stale', '--changed']],
    ['empty --changed on stale', ['stale', '--changed', '']],
    ['whitespace --changed on stale', ['stale', '--changed', '   ']],
    ['valueless --only on redeclare', ['redeclare', '--only']],
  ])('rejects %s with exit 2 and usage', (_label, argv) => {
    const res = captureCli(argv);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('requires a non-empty value');
    expect(res.stderr).toContain('Usage:');
  });

  it('rejects unknown flags and unexpected positionals on write/check/stale with exit 2', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);
      const unknown = captureCli(['check', '--bogus', '--repo-root', dir]);
      expect(unknown.code).toBe(2);
      expect(unknown.stderr).toContain('Unknown flag(s): bogus');

      const extraPos = captureCli(['write', '--repo-root', dir, '--evals-root', evalsRoot, 'unexpected']);
      expect(extraPos.code).toBe(2);
      expect(extraPos.stderr).toContain('Unexpected positional argument(s): unexpected');
      expect(fs.existsSync(lockPath(evalsRoot))).toBe(false);
    });
  });

  it('preserves valid write (--only and full), check, and stale invocations', () => {
    withTempDir('bh-eval-lock-cli-', (dir) => {
      const evalsRoot = populateMiniRepo(dir);

      const writeFull = captureCli(['write', '--repo-root', dir, '--evals-root', evalsRoot]);
      expect(writeFull.code).toBe(0);
      expect(Object.keys(readLock(evalsRoot).fixtures).sort()).toEqual(['sec-case', 'ux-case']);

      const checkFresh = captureCli(['check', '--repo-root', dir, '--evals-root', evalsRoot]);
      expect(checkFresh.code).toBe(0);

      const staleHit = captureCli([
        'stale',
        '--changed',
        'src/references/audits/security.md',
        '--repo-root',
        dir,
        '--evals-root',
        evalsRoot,
      ]);
      expect(staleHit.code).toBe(1);
      expect(staleHit.stdout).toContain('sec-case');

      // Mutate both fixtures' V-codes, then write --only sec-case: ux-case should remain untouched (stale)
      writeFile(
        dir,
        VCODES_PATH,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SEC-01 | No SQL injection v2 | BLOCK | `src/references/audits/security.md` |',
          '| V-UX-01 | No slop values v2 | WARN | `src/references/audits/ux.md` |',
          '',
        ].join('\n'),
      );
      const writeOnly = captureCli(['write', '--only', 'sec-case', '--repo-root', dir, '--evals-root', evalsRoot]);
      expect(writeOnly.code).toBe(0);
      const afterOnly = checkLock(dir, evalsRoot, readLock(evalsRoot));
      expect(afterOnly.fixtures['sec-case'].ok).toBe(true);
      expect(afterOnly.fixtures['ux-case'].ok).toBe(false);
    });
  });
});
