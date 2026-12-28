import { describe, expect, test } from 'bun:test';
import * as path from 'path';
import { defaultCampaignDir, parseStatusArgs, STATUS_COMMAND } from './cli.ts';

describe('parseStatusArgs — path flags', () => {
  test.each([
    ['--campaign-dir', 'directory', [], 'campaignDir'],
    ['--out', 'file', ['--html'], 'outPath'],
    ['--data', 'directory', [], 'dataDir'],
    ['--db-batch', 'directory', [], 'dbBatchDir'],
    ['--record-refresh', 'file', [], 'recordRefreshFile'],
    ['--versions', 'directory', ['--db-batch', '/abs/batch'], 'versionsDir'],
  ] as const)('%s resolves relative and absolute paths and rejects missing/flag/empty values', (flag, kind, extra, field) => {
    expect(parseStatusArgs([...extra, flag, 'rel/target'])[field]).toBe(path.join(process.cwd(), 'rel/target'));
    expect(parseStatusArgs([...extra, flag, '/abs/target'])[field]).toBe('/abs/target');

    const expected = `${flag} requires a ${kind}. Usage: ${STATUS_COMMAND}`;
    expect(() => parseStatusArgs([...extra, flag])).toThrow(expected);
    expect(() => parseStatusArgs([...extra, flag, '--no-gh'])).toThrow(expected);
    expect(() => parseStatusArgs([...extra, flag, ''])).toThrow(expected);
  });

  test('defaults campaignDir to <cwd>/.blackhole and nulls optional paths', () => {
    expect(parseStatusArgs([])).toEqual({
      mode: 'dashboard',
      campaignDir: defaultCampaignDir(),
      skipGh: false,
      includeSecurityText: false,
      outPath: null,
      dataDir: null,
      dbBatchDir: null,
      recordRefreshFile: null,
      versionsDir: null,
      usage: null,
      now: null,
      summaryJson: false,
      catchup: null,
      unattended: false,
      launchFlags: null,
    });
  });
});

describe('parseStatusArgs — value flags and subcommand dispatch', () => {
  test('--usage requires a value argument (empty string is allowed under --summary)', () => {
    expect(() => parseStatusArgs(['--summary', '--usage'])).toThrow('--usage requires a JSON value.');
    expect(parseStatusArgs(['--summary', '--usage', '']).usage).toBe('');
  });

  test('--now requires non-negative integer epoch seconds', () => {
    expect(parseStatusArgs(['--summary', '--now', '0']).now).toBe(0);
    expect(parseStatusArgs(['--summary', '--now', '1700000000']).now).toBe(1700000000);
    for (const bad of [
      ['--summary', '--now'],
      ['--summary', '--now', ''],
      ['--summary', '--now', '   '],
      ['--summary', '--now', '-1'],
      ['--summary', '--now', '1.5'],
      ['--summary', '--now', 'abc'],
      ['--summary', '--now', '1e5'],
      ['--summary', '--now', '0x10'],
      ['--summary', '--now', '99999999999999999999'],
    ]) {
      expect(() => parseStatusArgs(bad)).toThrow('--now requires epoch seconds.');
    }
  });

  test('--mode accepts only run or catchup', () => {
    expect(parseStatusArgs(['--summary', '--mode', 'run']).catchup).toBeNull();
    expect(parseStatusArgs(['--summary', '--mode', 'catchup']).catchup).not.toBeNull();
    expect(() => parseStatusArgs(['--summary', '--mode'])).toThrow('--mode must be run or catchup.');
    expect(() => parseStatusArgs(['--summary', '--mode', 'fast'])).toThrow('--mode must be run or catchup.');
  });

  test('rejects unknown subcommands, prototype-named args, and trailing unknown tokens', () => {
    expect(() => parseStatusArgs(['unknown-sub'])).toThrow('Unknown subcommand "unknown-sub".');
    expect(() => parseStatusArgs(['constructor'])).toThrow('Unknown subcommand "constructor".');
    expect(() => parseStatusArgs(['--no-gh', 'toString'])).toThrow('Unknown argument "toString"');
    expect(() => parseStatusArgs(['--summary', '--bogus', 'val'])).toThrow('Unknown argument "--bogus", "val"');
  });
});

describe('parseStatusArgs — summary-mode validation', () => {
  test.each([
    [['--html']],
    [['--out', 'page.html']],
    [['--data', 'd']],
    [['--db-batch', 'b']],
    [['--versions', 'v']],
    [['--stale-check']],
    [['--record-refresh', 'w.json']],
  ])('--summary rejects combination with %j', (other) => {
    expect(() => parseStatusArgs(['--summary', ...other])).toThrow(
      '--summary cannot be combined with --html, --out, --data, --db-batch, --versions, --stale-check, --record-refresh or config-summary.',
    );
  });

  test('--summary rejects config-summary subcommand and --include-security-text', () => {
    expect(() => parseStatusArgs(['config-summary', '--summary'])).toThrow('--summary cannot be combined with');
    expect(() => parseStatusArgs(['--summary', '--include-security-text'])).toThrow('Unknown argument "--include-security-text"');
  });

  test('summary-only flags require --summary', () => {
    expect(() => parseStatusArgs(['--unattended'])).toThrow('--unattended requires --summary.');
    expect(() => parseStatusArgs(['--usage', '{}'])).toThrow('--usage and --now require --summary.');
    expect(() => parseStatusArgs(['--now', '100'])).toThrow('--usage and --now require --summary.');
    expect(() => parseStatusArgs(['--mode', 'run'])).toThrow('--mode requires --summary.');
    expect(() => parseStatusArgs(['--mode', 'catchup'])).toThrow('--mode requires --summary.');
    expect(() => parseStatusArgs(['--merge-mode', 'immediate'])).toThrow('--merge-mode require --summary --unattended (run mode).');
    expect(() => parseStatusArgs(['--floor', '80'])).toThrow('--floor require --summary --mode catchup, or --unattended in run mode.');
  });

  test('--summary defaults to run mode when --mode is omitted', () => {
    const plain = parseStatusArgs(['--summary']);
    expect(plain).toMatchObject({ mode: 'summary', catchup: null, unattended: false, launchFlags: null });
    const unattended = parseStatusArgs(['--summary', '--unattended', '--merge-mode', 'immediate']);
    expect(unattended).toMatchObject({ mode: 'summary', catchup: null, unattended: true, launchFlags: { mergeMode: 'immediate' } });
  });

  test('enforces catchup vs run-unattended flag boundaries and resolves --usage-file', () => {
    expect(parseStatusArgs(['--summary', '--mode', 'catchup', '--usage-file', 'u.json']).catchup?.usageFile).toBe(
      path.join(process.cwd(), 'u.json'),
    );
    expect(parseStatusArgs(['--summary', '--mode', 'catchup', '--stop-workers-at', '5']).catchup?.stopWorkersAt).toBe(5);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--stop-workers-at', '5'])).toThrow('--stop-workers-at must be a number in [6, 100].');
    expect(() => parseStatusArgs(['--summary', '--unattended', '--floor', '80'])).toThrow('--floor require --summary --mode catchup, or --unattended in run mode.');
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--staging', 'on'])).toThrow(
      '--staging are run-mode flags: they do not apply to --mode catchup.',
    );
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--usage', '{}'])).toThrow(
      '--usage (inline) is not accepted with --mode catchup: pass --usage-file <path>.',
    );
    expect(() => parseStatusArgs(['--summary', '--unattended', '--scope-labels', ' , '])).toThrow(
      '--scope-labels requires at least one label.',
    );
    expect(() => parseStatusArgs(['--summary', '--unattended', '--parallel-max', '2', '--parallel-max', '3'])).toThrow(
      '--parallel-max given more than once.',
    );
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--floor', '--no-gh'])).toThrow('--floor requires a value.');
  });
});

describe('parseStatusArgs — output-mode validation', () => {
  test('--json and --html produce the dedicated error message', () => {
    expect(() => parseStatusArgs(['--json', '--html'])).toThrow('Pass either --json or --html, not both.');
  });

  test('--versions requires --db-batch and --out requires --html', () => {
    expect(() => parseStatusArgs(['--versions', 'v'])).toThrow('--versions requires --db-batch.');
    expect(() => parseStatusArgs(['--versions', 'v', '--json'])).toThrow('--versions requires --db-batch.');
    expect(() => parseStatusArgs(['--out', 'p.html'])).toThrow('--out requires --html.');
    expect(() => parseStatusArgs(['--json', '--out', 'p.html'])).toThrow('--out requires --html.');
  });

  test('rejects every mutually exclusive pair of output modes', () => {
    const modes: string[][] = [
      ['--json'],
      ['--html'],
      ['--data', 'd'],
      ['--db-batch', 'b'],
      ['--stale-check'],
      ['--record-refresh', 'w.json'],
    ];
    for (let i = 0; i < modes.length; i++) {
      for (let j = i + 1; j < modes.length; j++) {
        const expected =
          i === 0 && j === 1
            ? 'Pass either --json or --html, not both.'
            : 'Pass only one of --json, --html, --data, --db-batch, --stale-check, --record-refresh or config-summary.';
        expect(() => parseStatusArgs([...modes[i], ...modes[j]])).toThrow(expected);
      }
    }
    for (const mode of modes) {
      expect(() => parseStatusArgs(['config-summary', ...mode])).toThrow(
        'Pass only one of --json, --html, --data, --db-batch, --stale-check, --record-refresh or config-summary.',
      );
    }
  });

  test('--include-security-text unlocks only dashboard and json modes', () => {
    expect(parseStatusArgs(['--include-security-text']).includeSecurityText).toBe(true);
    expect(parseStatusArgs(['--json', '--include-security-text']).includeSecurityText).toBe(true);
    for (const argv of [
      ['--html', '--include-security-text'],
      ['--data', 'd', '--include-security-text'],
      ['--db-batch', 'b', '--include-security-text'],
      ['--stale-check', '--include-security-text'],
      ['--record-refresh', 'w.json', '--include-security-text'],
      ['config-summary', '--include-security-text'],
    ]) {
      expect(parseStatusArgs(argv).includeSecurityText).toBe(false);
    }
  });
});
