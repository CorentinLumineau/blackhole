import { describe, expect, test } from 'bun:test';
import * as boundedProcess from './bounded-process.ts';
import {
  EXIT_POLL_MS,
  KILL_GRACE_MS,
  LOST_EXIT_GRACE_MS,
  PASS_TIMEOUT_EXIT,
  descendantPids,
  describeStall,
  readRecordedExit,
  runningRows,
  spawnBounded,
  wrapCommand,
} from './bounded-process.ts';
import * as testCi from './test-ci.ts';

describe('bounded-process direct exports', () => {
  test('exports expected timing and exit constants', () => {
    expect(PASS_TIMEOUT_EXIT).toBe(124);
    expect(KILL_GRACE_MS).toBe(5_000);
    expect(EXIT_POLL_MS).toBe(1_000);
    expect(LOST_EXIT_GRACE_MS).toBe(5_000);
  });

  test('descendantPids traverses transitive children and deduplicates rows', () => {
    const rows = [
      { pid: 100, ppid: 1 },
      { pid: 101, ppid: 100 },
      { pid: 102, ppid: 101 },
      { pid: 102, ppid: 101 },
      { pid: 103, ppid: 100 },
      { pid: 200, ppid: 1 },
      { pid: 201, ppid: 200 },
    ];
    expect(descendantPids(rows, 100)).toEqual([100, 101, 103, 102]);
    expect(descendantPids(rows, 999)).toEqual([999]);
  });

  test('runningRows filters zombies while keeping live and multi-threaded Zl processes', () => {
    const table = [
      '  PID  PPID  PGID STAT',
      '   10     1    10 Ss',
      '   11    10    10 Z',
      '   12    10    10 Z+',
      '   13    10    10 Zl',
      '   14    10    10 R+',
      '  bad   row   row S',
    ].join('\n');
    expect(runningRows(table)).toEqual([
      { pid: 10, ppid: 1, pgid: 10 },
      { pid: 13, ppid: 10, pgid: 10 },
      { pid: 14, ppid: 10, pgid: 10 },
    ]);
  });

  test('wrapCommand returns a shallow copy on win32 and sh wrapper on POSIX', () => {
    const cmd = ['bun', 'test'];
    const winWrapped = wrapCommand(cmd, 'exit-record', 'win32');
    expect(winWrapped).toEqual(cmd);
    expect(winWrapped).not.toBe(cmd);

    const posixWrapped = wrapCommand(cmd, 'exit-record', 'darwin');
    expect(posixWrapped[0]).toBe('sh');
    expect(posixWrapped[1]).toBe('-c');
    expect(posixWrapped.slice(3)).toEqual(['exit-record', 'bun', 'test']);
  });

  test('readRecordedExit parses complete numeric records and rejects truncated or invalid text', () => {
    expect(readRecordedExit('0\n')).toBe(0);
    expect(readRecordedExit('124\n')).toBe(124);
    for (const raw of ['', '0', '12', '\n', '0\n1\n', '-1\n', 'err\n']) {
      expect(readRecordedExit(raw), JSON.stringify(raw)).toBeUndefined();
    }
  });

  test.skipIf(process.platform === 'win32')('describeStall reports leader pid and includes leader in descendants', () => {
    const stall = describeStall(process.pid);
    expect(stall.pids).toContain(process.pid);
    expect(stall.report).toContain(`leader ${process.pid}`);
  });

  test.skipIf(process.platform === 'win32')('spawnBounded executes a command and resolves its exit code', async () => {
    expect(await spawnBounded(['sh', '-c', 'exit 0'], 10_000, () => {})).toBe(0);
    expect(await spawnBounded(['sh', '-c', 'exit 7'], 10_000, () => {})).toBe(7);
  });
});

describe('test-ci re-exports preserve reference identity', () => {
  test('all extracted functions and constants are identical references on test-ci', () => {
    expect(testCi.PASS_TIMEOUT_EXIT).toBe(boundedProcess.PASS_TIMEOUT_EXIT);
    expect(testCi.KILL_GRACE_MS).toBe(boundedProcess.KILL_GRACE_MS);
    expect(testCi.EXIT_POLL_MS).toBe(boundedProcess.EXIT_POLL_MS);
    expect(testCi.LOST_EXIT_GRACE_MS).toBe(boundedProcess.LOST_EXIT_GRACE_MS);
    expect(testCi.descendantPids).toBe(boundedProcess.descendantPids);
    expect(testCi.runningRows).toBe(boundedProcess.runningRows);
    expect(testCi.psRows).toBe(boundedProcess.psRows);
    expect(testCi.describeStall).toBe(boundedProcess.describeStall);
    expect(testCi.wrapCommand).toBe(boundedProcess.wrapCommand);
    expect(testCi.readRecordedExit).toBe(boundedProcess.readRecordedExit);
    expect(testCi.spawnBounded).toBe(boundedProcess.spawnBounded);
  });
});
