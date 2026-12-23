import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  discoverCheckModules,
  exitCodeFromVerifyResults,
  formatVerifyResultLine,
  formatVerifySummary,
  main,
  runVerifyChecks,
  runVerifyMain,
} from './verify';
import { makeTempDir } from './lib/fs.ts';

const root = path.resolve(import.meta.dirname, '..');
const verifyScriptPath = path.join(root, 'scripts', 'verify.ts');

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
    this.name = 'ProcessExitError';
  }
}

let tempDir: string;

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = '';
  }
});

function makeChecksDir(): string {
  tempDir = makeTempDir('verify-runner-');
  return tempDir;
}

function writeStubCheck(dir: string, basename: string, body: string): void {
  fs.writeFileSync(path.join(dir, basename), body);
}

describe('discoverCheckModules', () => {
  test('returns lexicographically sorted *.check.ts basenames and ignores other files', () => {
    const dir = makeChecksDir();
    writeStubCheck(dir, 'b.check.ts', 'export function runChecks() { return []; }');
    writeStubCheck(dir, 'a.check.ts', 'export function runChecks() { return []; }');
    fs.writeFileSync(path.join(dir, 'readme.md'), '# ignore me');

    expect(discoverCheckModules(dir)).toEqual(['a.check.ts', 'b.check.ts']);
  });
});

describe('runVerifyChecks', () => {
  test('concatenates runChecks() outputs in sorted filename order', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'b.check.ts',
      'export function runChecks() { return [{ id: "B", ok: true }]; }',
    );
    writeStubCheck(
      dir,
      'a.check.ts',
      'export function runChecks() { return [{ id: "A", ok: true }]; }',
    );

    const results = await runVerifyChecks({ checksDir: dir });
    expect(results).toEqual([
      { id: 'A', ok: true },
      { id: 'B', ok: true },
    ]);
  });

  test('throws when a stub module lacks runChecks export', async () => {
    const dir = makeChecksDir();
    writeStubCheck(dir, 'broken.check.ts', 'export const value = 1;');

    await expect(runVerifyChecks({ checksDir: dir })).rejects.toThrow(
      'scripts/checks/broken.check.ts: missing runChecks() export',
    );
  });

  test('throws when the same check id repeats within a module or across modules', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'a.check.ts',
      'export function runChecks() { return [{ id: "DUP", ok: true }]; }',
    );
    writeStubCheck(
      dir,
      'b.check.ts',
      'export function runChecks() { return [{ id: "DUP", ok: true }]; }',
    );

    await expect(runVerifyChecks({ checksDir: dir })).rejects.toThrow(
      'duplicate check id DUP (first seen in a.check.ts, repeated in b.check.ts)',
    );
  });

  test('throws when a single module emits duplicate check ids', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'dup.check.ts',
      'export function runChecks() { return [{ id: "SAME", ok: true }, { id: "SAME", ok: true }]; }',
    );

    await expect(runVerifyChecks({ checksDir: dir })).rejects.toThrow(
      'duplicate check id SAME (first seen in dup.check.ts, repeated in dup.check.ts)',
    );
  });
});

describe('exitCodeFromVerifyResults', () => {
  test('returns 0 when all results are ok (including advisory warnings with detail)', () => {
    expect(
      exitCodeFromVerifyResults([
        { id: 'A', ok: true },
        { id: 'B', ok: true, detail: 'advisory warning' },
      ]),
    ).toBe(0);
  });

  test('returns 1 when any result is not ok', () => {
    expect(
      exitCodeFromVerifyResults([
        { id: 'A', ok: true },
        { id: 'B', ok: false, detail: 'failed' },
      ]),
    ).toBe(1);
  });
});

describe('formatVerifyResultLine', () => {
  test('renders pass, warning, and fail icons with optional detail', () => {
    expect(formatVerifyResultLine({ id: 'A', ok: true })).toBe('  ✓ A');
    expect(formatVerifyResultLine({ id: 'W', ok: true, detail: 'advisory' })).toBe(
      '  ⚠ W — advisory',
    );
    expect(formatVerifyResultLine({ id: 'B', ok: false, detail: 'broken' })).toBe(
      '  ✗ B — broken',
    );
  });
});

describe('formatVerifySummary', () => {
  test('counts passed checks and formats summary line without suffix when zero warnings', () => {
    expect(
      formatVerifySummary([
        { id: 'A', ok: true },
        { id: 'B', ok: false },
      ]),
    ).toBe('\n1/2 checks passed');
  });

  test('appends singular and plural warning counts for advisory warnings', () => {
    expect(
      formatVerifySummary([
        { id: 'A', ok: true },
        { id: 'W1', ok: true, detail: 'advisory 1' },
      ]),
    ).toBe('\n2/2 checks passed (1 warning)');

    expect(
      formatVerifySummary([
        { id: 'W1', ok: true, detail: 'advisory 1' },
        { id: 'W2', ok: true, detail: 'advisory 2' },
        { id: 'F1', ok: false, detail: 'failed' },
      ]),
    ).toBe('\n2/3 checks passed (2 warnings)');
  });
});

describe('runVerifyMain', () => {
  test('returns 0 and prints header, discovered checks, and summary on happy path', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'a.check.ts',
      'export function runChecks() { return [{ id: "A", ok: true }]; }',
    );

    const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runVerifyMain({ checksDir: dir });

    expect(exitCode).toBe(0);
    expect(logSpy.mock.calls.map((call) => call[0])).toEqual([
      'blackhole verify\n',
      '  ✓ A',
      '\n1/1 checks passed',
    ]);

    logSpy.mockRestore();
  });

  test('returns 1 when any discovered check fails', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'fail.check.ts',
      'export function runChecks() { return [{ id: "FAIL", ok: false, detail: "boom" }]; }',
    );

    const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runVerifyMain({ checksDir: dir });

    expect(exitCode).toBe(1);
    expect(logSpy.mock.calls.map((call) => call[0])).toContain('  ✗ FAIL — boom');
    expect(logSpy.mock.calls.map((call) => call[0])).toContain('\n0/1 checks passed');

    logSpy.mockRestore();
  });

  test('discovers and runs multiple stub checks in sorted filename order', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'z.check.ts',
      'export function runChecks() { return [{ id: "Z", ok: true }]; }',
    );
    writeStubCheck(
      dir,
      'a.check.ts',
      'export function runChecks() { return [{ id: "A", ok: true }]; }',
    );

    const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);

    await runVerifyMain({ checksDir: dir });

    const resultLines = logSpy.mock.calls
      .map((call) => call[0])
      .filter((line) => typeof line === 'string' && line.startsWith('  ✓'));
    expect(resultLines).toEqual(['  ✓ A', '  ✓ Z']);

    logSpy.mockRestore();
  });
});

describe('main() CLI', () => {
  test('calls process.exit(0) when all discovered checks pass', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'a.check.ts',
      'export function runChecks() { return [{ id: "A", ok: true }]; }',
    );

    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(main({ checksDir: dir })).rejects.toMatchObject({ code: 0 });

    exitSpy.mockRestore();
    logSpy.mockRestore();
  });

  test('calls process.exit(1) when any discovered check fails', async () => {
    const dir = makeChecksDir();
    writeStubCheck(
      dir,
      'fail.check.ts',
      'export function runChecks() { return [{ id: "FAIL", ok: false }]; }',
    );

    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(main({ checksDir: dir })).rejects.toMatchObject({ code: 1 });

    exitSpy.mockRestore();
    logSpy.mockRestore();
  });
});

async function spawnVerifyCli(): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn({
    cmd: ['bun', 'run', verifyScriptPath],
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

let cliRun: ReturnType<typeof spawnVerifyCli> | undefined;
/** One run shared by the tests below: it builds, then runs every check module of this repo. */
const runVerifyCli = () => (cliRun ??= spawnVerifyCli());

describe('verify.ts CLI subprocess', () => {
  test('exits 0 and prints the verify header when run as a script', async () => {
    const result = await runVerifyCli();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toStartWith('blackhole verify');
  });
});

describe('check id uniqueness across scripts/checks/*.check.ts', () => {
  // Reads the ids only, never the pass/fail of a check.
  test('no id is emitted by two check modules, and the harness ids stay distinct', async () => {
    const { stdout, stderr } = await runVerifyCli();
    expect(stderr).not.toContain('duplicate check id');
    const ids = [...stdout.matchAll(/^ {2}[✓⚠✗] (\S+)/gm)].map((m) => m[1]);
    // The summary counts every result, so an id this pattern missed fails here.
    expect(ids).toHaveLength(Number(stdout.match(/^\d+\/(\d+) checks passed/m)?.[1]));
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);

    expect(ids).toContain('V-CLAUDELEAK-01');
    expect(ids).toContain('V-HARNESS-01');

    // No id repeats, so a module that emits one is its only owner.
    const previous = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      const emittedBy = async (file: string): Promise<string[]> => {
        const { runChecks } = await import(path.join(root, 'scripts', 'checks', file));
        return (runChecks() as { id: string }[]).map(({ id }) => id);
      };
      expect(await emittedBy('claude-leak.check.ts')).toContain('V-CLAUDELEAK-01');
      expect(await emittedBy('playbook.check.ts')).toContain('V-HARNESS-01');
    } finally {
      if (previous === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = previous;
    }
  });
});
