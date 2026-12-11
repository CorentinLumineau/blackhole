import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'pace-log.ts');

describe('pace-log CLI', () => {
  test('exits 2 on missing --planned/--pace or malformed JSON', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--planned', '1', '--pace', '{bad'], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--planned', '1', '--pace', '{}'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('appends pace record to log file and prints JSON on stdout', () => {
    const dir = makeTempDir('pace-log-cli');
    try {
      const logPath = path.join(dir, 'pace-log.jsonl');
      const pace = JSON.stringify({ verdict: 'HOLD', concurrency: 2, reasons: ['steady'], wake_at: null });
      const r = spawnSync(
        'bun',
        ['run', script, '--planned', '2', '--pace', pace, '--log', logPath, '--now', '1700000000'],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout.trim());
      expect(parsed).toMatchObject({ planned: 2 });
      expect(fs.readFileSync(logPath, 'utf-8').trim().split('\n')).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
