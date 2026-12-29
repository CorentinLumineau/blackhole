import { describe, expect, test } from 'bun:test';
import path from 'path';

const grants = require('../templates/hooks/pretooluse/utils/orchestrator-linked-worktree-grants.js');
const { isOrchestratorCaller } = require('../templates/hooks/pretooluse/utils/campaign-scope.js');

const stateRoot = path.join('/campaign/main', '.blackhole');

describe('isOrchestratorCaller', () => {
  test('orchestrator and coordinator are orchestrator-class', () => {
    expect(isOrchestratorCaller('orchestrator')).toBe(true);
    expect(isOrchestratorCaller('coordinator')).toBe(true);
    expect(isOrchestratorCaller('blackhole:orchestrator')).toBe(true);
  });

  test('workers and other agent types are not orchestrator-class', () => {
    expect(isOrchestratorCaller('implementer')).toBe(false);
    expect(isOrchestratorCaller('planner')).toBe(false);
    expect(isOrchestratorCaller('general-purpose')).toBe(false);
    expect(isOrchestratorCaller(undefined)).toBe(false);
  });
});

describe('orchestratorMayWriteConfigJson', () => {
  const configPath = path.join(stateRoot, 'config.json');

  test('allows orchestrator to edit config.json under the state root', () => {
    expect(grants.orchestratorMayWriteConfigJson('orchestrator', configPath, stateRoot)).toBe(true);
    expect(grants.orchestratorMayWriteConfigJson('coordinator', configPath, stateRoot)).toBe(true);
  });

  test('denies workers and other callers for config.json', () => {
    expect(grants.orchestratorMayWriteConfigJson('implementer', configPath, stateRoot)).toBe(false);
    expect(grants.orchestratorMayWriteConfigJson('planner', configPath, stateRoot)).toBe(false);
    expect(grants.orchestratorMayWriteConfigJson(undefined, configPath, stateRoot)).toBe(false);
  });

  test('denies orchestrator writes outside config.json in the state dir', () => {
    const queue = path.join(stateRoot, 'queue.json');
    expect(grants.orchestratorMayWriteConfigJson('orchestrator', queue, stateRoot)).toBe(false);
  });
});

describe('orchestratorMayGitRestoreBlackhole', () => {
  test('allows orchestrator restore of tracked campaign paths under .blackhole/', () => {
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/queue.json']),
    ).toBe(true);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/config.json']),
    ).toBe(true);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['./.blackhole/queue.json']),
    ).toBe(true);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/plans/issue-1.md']),
    ).toBe(true);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/archive/other.json']),
    ).toBe(true);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [
        '.blackhole/archive/queue-2026.json',
      ]),
    ).toBe(true);
  });

  test('denies non-orchestrator restore even for .blackhole paths', () => {
    expect(grants.orchestratorMayGitRestoreBlackhole('implementer', ['.blackhole/queue.json'])).toBe(
      false,
    );
  });

  test('denies orchestrator restore outside .blackhole or hook-events', () => {
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['src/index.ts'])).toBe(false);
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/hook-events/x'])).toBe(
      false,
    );
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['../outside'])).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [
        '.blackhole/archive/HOOK-EVENTS-2026/x',
      ]),
    ).toBe(false);
  });

  test('denies non-canonical directory targets and dot-segment bypasses', () => {
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole'])).toBe(false);
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/'])).toBe(false);
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole//'])).toBe(false);
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/.'])).toBe(false);
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/./'])).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/./hook-events/x']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [
        '.blackhole/archive/./hook-events-1',
      ]),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [
        '.blackhole/plans/../hook-events/x',
      ]),
    ).toBe(false);
  });

  test('denies bare archive directory targets that would recursively cover hook-events archives', () => {
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/archive'])).toBe(
      false,
    );
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/archive/'])).toBe(
      false,
    );
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/ARCHIVE/'])).toBe(
      false,
    );
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/archive/.'])).toBe(
      false,
    );
  });

  test('denies git glob and pathspec magic characters', () => {
    expect(grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/*'])).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/hook-events*']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/hook-event?']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/[h]ook-events']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [':(glob).blackhole/queue.json']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/:(exclude)foo']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole\\queue.json']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole\\foo']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/h\\ook-events/x']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/hook\\-events/x']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', ['.blackhole/a\\rchive']),
    ).toBe(false);
    expect(
      grants.orchestratorMayGitRestoreBlackhole('orchestrator', [
        '.blackhole/archive/h\\ook-events-1',
      ]),
    ).toBe(false);
  });
});