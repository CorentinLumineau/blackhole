import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'pace-log.ts');
const validPace = JSON.stringify({ verdict: 'ok', reasons: ['steady'], wake_at: null });
const validReceipt = {
  receipt_id: 'rcpt-4',
  units: [{ id: 'o/r#1' }, { id: 'o/r#2' }, { id: 'o/r#3' }, { id: 'o/r#4' }],
  held: [],
  slots: { light_only: false },
};

const runCli = (args: string[]) => spawnSync('bun', ['run', script, ...args], { encoding: 'utf-8' });

describe('pace-log CLI', () => {
  test('importing scripts/pace-log.ts has no CLI side effects and exports main', async () => {
    const mod = await import('./pace-log.ts');
    expect(typeof mod.main).toBe('function');
  });

  test('exits 2 on missing --planned/--pace or malformed JSON', () => {
    expect(runCli([]).status).toBe(2);
    expect(runCli(['--planned', '1', '--pace', '{bad']).status).toBe(2);
    expect(runCli(['--planned', '1', '--pace', '{}']).status).toBe(2);
  });

  test('appends pace record to log file and prints JSON on stdout', () => {
    const dir = makeTempDir('pace-log-cli');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      const r = runCli(['--planned', '2', '--pace', validPace, '--log', logPath, '--now', '1700000000']);
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout.trim());
      expect(parsed).toMatchObject({ planned: 2 });
      expect(fs.readFileSync(logPath, 'utf-8').trim().split('\n')).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('defaults planned to receipt unit count and rejects valueless or malformed --planned with --receipt', () => {
    const dir = makeTempDir('pace-log-receipt');
    try {
      const receiptPath = path.join(dir, 'wave-receipt.json');
      const logPath = path.join(dir, 'pace-log.jsonl');
      fs.writeFileSync(receiptPath, JSON.stringify(validReceipt), 'utf-8');

      // Valueless --planned with --receipt must exit 2 (not coerce true -> 1).
      const valueless = runCli(['--receipt', receiptPath, '--planned', '--pace', validPace, '--log', logPath]);
      expect(valueless.status).toBe(2);
      expect(valueless.stderr).toContain('--planned');
      expect(fs.existsSync(logPath)).toBe(false);

      // Empty, whitespace, negative, fractional, and scientific notation --planned must exit 2.
      for (const bad of ['', '   ', '-1', '1.5', '1e2', '2x']) {
        const res = runCli(['--receipt', receiptPath, '--planned', bad, '--pace', validPace, '--log', logPath]);
        expect(res.status).toBe(2);
        expect(fs.existsSync(logPath)).toBe(false);
      }

      // Omitting --planned with --receipt defaults planned to receipt.units.length (4).
      const ok = runCli(['--receipt', receiptPath, '--pace', validPace, '--log', logPath, '--now', '1700000000']);
      expect(ok.status).toBe(0);
      expect(JSON.parse(ok.stdout.trim())).toMatchObject({ planned: 4, effective: 4 });

      // Explicit non-negative integer --planned (including 0) works with --receipt.
      const zero = runCli(['--receipt', receiptPath, '--planned', '0', '--pace', validPace, '--log', logPath, '--now', '1700000001']);
      expect(zero.status).toBe(0);
      expect(JSON.parse(zero.stdout.trim())).toMatchObject({ planned: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects unknown flags with exit 2 and writes nothing', () => {
    const dir = makeTempDir('pace-log-unknown');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      const typo = runCli([
        '--planned',
        '2',
        '--pace',
        validPace,
        '--gh_budget',
        JSON.stringify({ verdict: 'stop', reset: null }),
        '--log',
        logPath,
      ]);
      expect(typo.status).toBe(2);
      expect(typo.stderr).toContain('--gh_budget');
      expect(fs.existsSync(logPath)).toBe(false);

      const stray = runCli(['--planned', '2', '--pace', validPace, '--bogus', '--log', logPath]);
      expect(stray.status).toBe(2);
      expect(stray.stderr).toContain('--bogus');
      expect(fs.existsSync(logPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects valueless and empty/whitespace values on all value flags with exit 2', () => {
    const dir = makeTempDir('pace-log-valueless');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      const optionalFlags = ['resource', 'usage', 'gh-budget', 'receipt', 'now'];

      for (const flag of optionalFlags) {
        for (const extra of [[`--${flag}`], [`--${flag}`, ''], [`--${flag}`, '   ']]) {
          const res = runCli(['--planned', '2', '--pace', validPace, '--log', logPath, ...extra]);
          expect(res.status).toBe(2);
          expect(res.stderr).toContain(`--${flag}`);
          expect(fs.existsSync(logPath)).toBe(false);
        }
      }

      // --log valueless or empty/whitespace
      for (const extra of [['--log'], ['--log', ''], ['--log', '   ']]) {
        const res = runCli(['--planned', '2', '--pace', validPace, ...extra]);
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('--log');
      }

      // --pace valueless or empty/whitespace
      for (const extra of [['--pace'], ['--pace', ''], ['--pace', '   ']]) {
        const res = runCli(['--planned', '2', '--log', logPath, ...extra]);
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('--pace');
        expect(fs.existsSync(logPath)).toBe(false);
      }

      // --planned valueless or empty/whitespace (without --receipt)
      for (const extra of [['--planned'], ['--planned', ''], ['--planned', '   ']]) {
        const res = runCli([...extra, '--pace', validPace, '--log', logPath]);
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('--planned');
        expect(fs.existsSync(logPath)).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects non-finite and invalid --now values with exit 2', () => {
    const dir = makeTempDir('pace-log-now');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      for (const bad of ['NaN', 'Infinity', '-Infinity', 'not-a-number', '1e20']) {
        const res = runCli(['--planned', '1', '--pace', validPace, '--log', logPath, '--now', bad]);
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('--now');
        expect(fs.existsSync(logPath)).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exits 2 (not 1) when --receipt is missing, invalid JSON, or wrong shape', () => {
    const dir = makeTempDir('pace-log-bad-receipt');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      const missingPath = path.join(dir, 'missing.json');
      const invalidJsonPath = path.join(dir, 'broken.json');
      const wrongShapePath = path.join(dir, 'wrong.json');
      fs.writeFileSync(invalidJsonPath, '{not json', 'utf-8');
      fs.writeFileSync(wrongShapePath, JSON.stringify({ hello: 'world' }), 'utf-8');

      for (const badReceipt of [missingPath, invalidJsonPath, wrongShapePath]) {
        const res = runCli(['--receipt', badReceipt, '--pace', validPace, '--log', logPath]);
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('pace-log:');
        expect(fs.existsSync(logPath)).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

