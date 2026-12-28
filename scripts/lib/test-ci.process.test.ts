import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import * as testCiProcess from './test-ci.process.ts';
import {
  EXIT_POLL_MS,
  KILL_GRACE_MS,
  LOST_EXIT_GRACE_MS,
  PASS_TIMEOUT_EXIT,
  descendantPids,
  describeStall,
  readRecordedExit,
} from './test-ci.process.ts';
import * as testCi from './test-ci.ts';

describe('test-ci.process direct exports', () => {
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

  test('readRecordedExit parses complete numeric records and rejects truncated or invalid text', () => {
    expect(readRecordedExit('0\n')).toBe(0);
    expect(readRecordedExit('124\n')).toBe(124);
    for (const raw of ['', '0', '12', '\n', '0\n1\n', '-1\n', 'err\n']) {
      expect(readRecordedExit(raw), JSON.stringify(raw)).toBeUndefined();
    }
  });

  test.skipIf(process.platform === 'win32')('describeStall lists a spawned child of the leader', () => {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      expect(describeStall(process.pid).pids).toEqual(expect.arrayContaining([process.pid, child.pid!]));
    } finally {
      child.kill();
    }
  });
});

describe('test-ci re-exports preserve reference identity', () => {
  test('all extracted functions and constants are identical references on test-ci', () => {
    expect(testCi.PASS_TIMEOUT_EXIT).toBe(testCiProcess.PASS_TIMEOUT_EXIT);
    expect(testCi.KILL_GRACE_MS).toBe(testCiProcess.KILL_GRACE_MS);
    expect(testCi.EXIT_POLL_MS).toBe(testCiProcess.EXIT_POLL_MS);
    expect(testCi.LOST_EXIT_GRACE_MS).toBe(testCiProcess.LOST_EXIT_GRACE_MS);
    expect(testCi.descendantPids).toBe(testCiProcess.descendantPids);
    expect(testCi.runningRows).toBe(testCiProcess.runningRows);
    expect(testCi.psRows).toBe(testCiProcess.psRows);
    expect(testCi.describeStall).toBe(testCiProcess.describeStall);
    expect(testCi.wrapCommand).toBe(testCiProcess.wrapCommand);
    expect(testCi.readRecordedExit).toBe(testCiProcess.readRecordedExit);
    expect(testCi.spawnBounded).toBe(testCiProcess.spawnBounded);
  });
});
