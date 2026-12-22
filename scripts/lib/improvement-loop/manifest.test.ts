import { describe, expect, test } from 'bun:test';
import { manifestOf } from './fixture.ts';
import { parseLoopManifest } from './manifest.ts';

const errorsOf = (over: Record<string, unknown>) => parseLoopManifest({ ...manifestOf(), ...over }, 'debt').errors.join('\n');

describe('parseLoopManifest', () => {
  test('accepts a complete manifest, with and without setup_cmd and with a percentage min_delta', () => {
    for (const over of [{}, { setup_cmd: 'bun install' }, { min_delta: '5%' }]) expect(errorsOf(over)).toBe('');
  });

  test.each([
    ['direction', { direction: 'down' }],
    ['min_delta', { min_delta: 0 }],
    ['min_delta', { min_delta: '0%' }],
    ['min_delta', { min_delta: '5' }],
    ['runs', { runs: 2 }],
    ['guard_cmds', { guard_cmds: undefined }],
    ['metric_paths', { metric_paths: undefined }],
    ['max_budget', { max_budget: { attempts: 1 } }],
    ['initiative', { initiative: 'kpi' }],
    ['scope_version', { scope_version: 0 }],
    ['unknown field threshold', { threshold: 1 }],
    ['id must equal the file name', { id: 'other' }],
    ['guard_metrics names the loop itself', { guard_metrics: ['debt'] }],
  ])('refuses a bad %s', (message, over) => expect(errorsOf(over)).toContain(message));

  test('refuses a value that is not an object', () => expect(parseLoopManifest([], 'debt').manifest).toBeNull());
});
