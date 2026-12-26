import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './eval-inventory.ts';
import { INVENTORY_JSON_PATH, VCODES_PATH } from './lib/eval/enforcement-inventory.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function withTempRepo(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-inv-cli-'));
  try {
    const vcodesAbs = path.join(dir, VCODES_PATH);
    fs.mkdirSync(path.dirname(vcodesAbs), { recursive: true });
    fs.writeFileSync(
      vcodesAbs,
      [
        '| Code | Rule | Severity | Enforcement site |',
        '|---|---|---|---|',
        '| V-TEST-01 | Sample rule | BLOCK | `scripts/verify.ts` |',
        '',
      ].join('\n'),
      'utf-8',
    );
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('eval-inventory CLI (#3653)', () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const writeSpy = spyOn(fs, 'writeFileSync');

  afterEach(() => {
    log.mockClear();
    error.mockClear();
    writeSpy.mockClear();
  });

  afterAll(() => {
    log.mockRestore();
    error.mockRestore();
    writeSpy.mockRestore();
  });

  it.each([
    ['--check true', ['--check', 'true']],
    ['--check false', ['--check', 'false']],
    ['--check <path>', ['--check', path.join(os.tmpdir(), 'other-repo')]],
  ])('rejects %s with exit 2 and performs zero writes', (_label, argv) => {
    const inventoryAbs = path.join(REPO_ROOT, INVENTORY_JSON_PATH);
    const beforeMtime = fs.statSync(inventoryAbs).mtimeMs;

    expect(runCli(argv)).toBe(2);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(fs.statSync(inventoryAbs).mtimeMs).toBe(beforeMtime);
    const errText = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(errText).toContain('--check takes no value');
    expect(errText).toContain('Usage: bun run eval:inventory');
  });

  it('rejects --check with a value even when --repo-root is supplied, writing nothing to temp repo', () => {
    withTempRepo((dir) => {
      writeSpy.mockClear();
      expect(runCli(['--repo-root', dir, '--check', 'true'])).toBe(2);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(dir, INVENTORY_JSON_PATH))).toBe(false);
    });
  });

  it.each([
    ['valueless --repo-root', ['--repo-root']],
    ['valueless --repo-root before --check', ['--repo-root', '--check']],
    ['empty --repo-root', ['--repo-root', '']],
    ['whitespace --repo-root', ['--repo-root', '   ']],
  ])('rejects %s with exit 2 and performs zero writes', (_label, argv) => {
    const inventoryAbs = path.join(REPO_ROOT, INVENTORY_JSON_PATH);
    const beforeMtime = fs.statSync(inventoryAbs).mtimeMs;

    expect(runCli(argv)).toBe(2);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(fs.statSync(inventoryAbs).mtimeMs).toBe(beforeMtime);
    const errText = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(errText).toContain('--repo-root requires a non-empty value');
    expect(errText).toContain('Usage: bun run eval:inventory');
  });

  it('rejects unknown flags with exit 2 and performs zero writes', () => {
    expect(runCli(['--bogus'])).toBe(2);
    expect(writeSpy).not.toHaveBeenCalled();
    const errText = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(errText).toContain('Unknown flag(s): bogus');
    expect(errText).toContain('Usage: bun run eval:inventory');
  });

  it('preserves valid write and --check flows with --repo-root', () => {
    withTempRepo((dir) => {
      const dest = path.join(dir, INVENTORY_JSON_PATH);
      writeSpy.mockClear();
      expect(runCli(['--check', '--repo-root', dir])).toBe(1);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(dest)).toBe(false);

      expect(runCli(['--repo-root', dir])).toBe(0);
      expect(writeSpy).toHaveBeenCalled();
      expect(fs.existsSync(dest)).toBe(true);

      writeSpy.mockClear();
      expect(runCli(['--repo-root', dir, '--check'])).toBe(0);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain(`${INVENTORY_JSON_PATH} is up to date`);
    });
  });

  it('preserves --check against the default REPO_ROOT', () => {
    expect(runCli(['--check'])).toBe(0);
    expect(writeSpy).not.toHaveBeenCalled();
  });
});
