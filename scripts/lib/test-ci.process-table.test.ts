import { describe, expect, test } from 'bun:test';
import { psRows, runningRows } from './test-ci.ts';

describe('runningRows', () => {
  test('a zombie is not a running process, unless other threads of it still run', () => {
    const table = ['  PID  PPID  PGID STAT', '    1     0     1 Ss', '11161     1 11160 Z', '11162     1 11160 Z+', '11163     1 11160 S+', '11164     1 11160 Zl'].join('\n');
    expect(runningRows(table)).toEqual([
      { pid: 1, ppid: 0, pgid: 1 },
      { pid: 11163, ppid: 1, pgid: 11160 },
      { pid: 11164, ppid: 1, pgid: 11160 },
    ]);
  });

  test.skipIf(process.platform === 'win32')('the process table is read with the state that tells a zombie', async () => {
    const parent = Bun.spawn(['perl', '-e', '$| = 1; my $pid = fork; exit unless $pid; print "$pid\n"; sleep 30'], { stdout: 'pipe' });
    try {
      const { value } = await parent.stdout.getReader().read();
      const zombie = Number(new TextDecoder().decode(value));
      const state = (): string => Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(zombie)]).stdout.toString().trim();
      const end = Date.now() + 5_000;
      while (!state().startsWith('Z') && Date.now() < end);
      expect(state()).toStartWith('Z');
      const pids = psRows().map((r) => r.pid);
      expect(pids).toContain(parent.pid);
      expect(pids).not.toContain(zombie);
    } finally {
      parent.kill('SIGKILL');
    }
  });
});
