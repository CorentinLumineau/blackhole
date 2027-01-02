import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import type { ForgeIssue } from '../forge-adapter/types.ts';
import {
  PATTERN_FLAGS,
  USAGE,
  runManualBatch,
  runPatternMode,
  runPromote,
  runTagPattern,
  strayArguments,
} from './pattern-mode.ts';
import * as facade from '../../triage-deferred-findings.ts';

describe('triage-deferred/pattern-mode', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  test('strayArguments flags tokens that are neither flags nor values of flags, including bare -- and trailing tokens', () => {
    const sampleLedger = path.join(os.tmpdir(), 'a.json');
    expect(strayArguments(['--promote', '--ledger', sampleLedger])).toEqual([]);
    expect(strayArguments(['-dry-run', '--ledger', sampleLedger])).toEqual(['-dry-run']);
    expect(strayArguments(['--manual-batch', '5', 'extra'])).toEqual(['extra']);
    expect(strayArguments(['--'])).toEqual(['--']);
    expect(strayArguments(['--', '--dry-run'])).toEqual(['--', '--dry-run']);
    expect(strayArguments(['--promote', '--ledger', sampleLedger, '--', '--dry-run'])).toEqual(['--', '--dry-run']);
    expect(strayArguments(['--ledger', sampleLedger, '--', '--offline'])).toEqual(['--', '--offline']);
    expect(strayArguments(['--foo', '--', '--dry-run'])).toEqual(['--', '--dry-run']);
    expect(strayArguments(['--ledger', '--', 'extra'])).toEqual(['--', 'extra']);
    expect(strayArguments(['stray', '--', '--dry-run'])).toEqual(['stray', '--', '--dry-run']);
  });

  test('runManualBatch prints parked count and ordered batch rows', () => {
    const tmp = makeTempDir('triage-pattern-');
    dirs.push(tmp);
    const ledgerPath = path.join(tmp, 'findings-ledger.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        findings: [
          { id: 'F-00002', vcode: 'V-A', severity: 'WARN', status: 'open', reconciliation_rule: 'manual-triage' },
          { id: 'F-00001', vcode: 'V-B', severity: 'BLOCK', status: 'open', reconciliation_rule: 'manual-triage' },
        ],
      }),
    );
    const out: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((msg: string) => {
      out.push(msg);
    });
    try {
      expect(runManualBatch({ 'manual-batch': '1', ledger: ledgerPath }, ledgerPath, false)).toBe(0);
    } finally {
      logSpy.mockRestore();
    }
    const parsed = JSON.parse(out.join('\n'));
    expect(parsed.parked).toBe(2);
    expect(parsed.rows.map((r: { id: string }) => r.id)).toEqual(['F-00001']);
  });

  test('runTagPattern validates conflicting flags and tags requested ids', () => {
    const tmp = makeTempDir('triage-tag-');
    dirs.push(tmp);
    const ledgerPath = path.join(tmp, 'findings-ledger.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        findings: [
          { id: 'F-00001', vcode: 'V-X', status: 'open' },
          { id: 'F-00002', vcode: 'V-X', status: 'open' },
        ],
      }),
    );

    expect(() => runTagPattern({ 'tag-pattern': 'dup-lesson', ids: 'F-00001' }, ledgerPath, true)).toThrow(
      '--tag-pattern takes only --ids and --ledger',
    );
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(runTagPattern({ 'tag-pattern': 'dup-lesson', ids: 'F-00001, F-00002' }, ledgerPath, false)).toBe(0);
    } finally {
      logSpy.mockRestore();
    }
    const updated = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    expect(updated.findings.map((f: { pattern?: string }) => f.pattern)).toEqual(['dup-lesson', 'dup-lesson']);
  });

  test('runPromote reports when no pattern is due for promotion', async () => {
    const tmp = makeTempDir('triage-promote-');
    dirs.push(tmp);
    const campaignDir = path.join(tmp, '.blackhole');
    fs.mkdirSync(campaignDir, { recursive: true });
    const ledgerPath = path.join(campaignDir, 'findings-ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ findings: [] }));
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github' }));

    const out: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((msg: string) => {
      out.push(msg);
    });
    let seenCheckout: string | undefined;
    const stubAdapter = (target: { checkout?: string }) => {
      seenCheckout = target.checkout;
      return {
        listIssues: async (): Promise<ForgeIssue[]> => [],
        createIssue: async () => 1,
      };
    };
    const relativeLedger = path.relative(process.cwd(), ledgerPath);
    try {
      expect(await runPromote(relativeLedger, true, stubAdapter)).toBe(0);
    } finally {
      logSpy.mockRestore();
    }
    expect(seenCheckout).toBe(path.resolve(tmp));
    expect(out).toEqual(['No pattern is due for promotion.']);
  });

  test('runPatternMode rejects unknown flags and non-absolute ledger with usage', async () => {
    const errs: string[] = [];
    const errSpy = spyOn(console, 'error').mockImplementation((msg: string) => {
      errs.push(msg);
    });
    try {
      expect(await runPatternMode(['--promote', '--bogus', '--ledger', path.join(os.tmpdir(), 'l.json')])).toBe(1);
      expect(errs.at(-1)).toContain('unknown flag(s): --bogus');
      expect(errs.at(-1)).toContain(USAGE);

      expect(await runPatternMode(['--promote', '--ledger', 'relative.json'])).toBe(1);
      expect(errs.at(-1)).toContain('--ledger <absolute path> is required');
    } finally {
      errSpy.mockRestore();
    }
  });

  test('runPatternMode rejects bare -- and trailing --dry-run without invoking the forge adapter', async () => {
    const errs: string[] = [];
    const errSpy = spyOn(console, 'error').mockImplementation((msg: string) => {
      errs.push(msg);
    });
    let adapterCalled = false;
    const stubAdapter = () => {
      adapterCalled = true;
      return {
        issueList: async (): Promise<ForgeIssue[]> => [],
        issueCreate: async () => {
          throw new Error('should not be called');
        },
      };
    };
    const sampleLedger = path.join(os.tmpdir(), 'l.json');
    try {
      expect(await runPatternMode(['--promote', '--ledger', sampleLedger, '--', '--dry-run'], stubAdapter)).toBe(1);
      expect(errs.at(-1)).toContain('unexpected argument(s): --, --dry-run');
      expect(errs.at(-1)).toContain(USAGE);

      expect(await runPatternMode(['--promote', '--ledger', sampleLedger, '--'], stubAdapter)).toBe(1);
      expect(errs.at(-1)).toContain('unexpected argument(s): --');

      expect(await runPatternMode(['--promote', '--foo', '--', '--dry-run', '--ledger', sampleLedger], stubAdapter)).toBe(1);
      expect(errs.at(-1)).toContain('unknown flag(s): --foo');
    } finally {
      errSpy.mockRestore();
    }
    expect(adapterCalled).toBe(false);
  });

  test('exports expected pattern flags and facade parity for runPatternMode', () => {
    expect(PATTERN_FLAGS).toEqual(['tag-pattern', 'ids', 'promote', 'manual-batch']);
    expect(facade.runPatternMode).toBe(runPatternMode);
  });
});
