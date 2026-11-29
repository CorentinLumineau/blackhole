import { describe, expect, test } from 'bun:test';
import { normalize } from './normalize.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b1'.repeat(20);

describe('normalize', () => {
  test('maps ISO timestamps to <ts>', () => {
    expect(normalize('at 2026-11-29T15:00:00.123Z and 2026-01-01T00:00:00+01:00')).toBe('at <ts> and <ts>');
  });

  test('numbers 40-hex shas by first appearance and reuses the index', () => {
    expect(normalize(`${SHA_A} ${SHA_B} ${SHA_A}`)).toBe('<sha:1> <sha:2> <sha:1>');
  });

  test('a shared map keeps indices consistent across calls', () => {
    const shas = new Map<string, number>();
    normalize(SHA_A, { shas });
    expect(normalize(`${SHA_B} ${SHA_A}`, { shas })).toBe('<sha:2> <sha:1>');
  });

  test('replaces the repo path', () => {
    expect(normalize('cwd /var/folders/x/repo-1/.blackhole/queue.json', { repoPath: '/var/folders/x/repo-1' })).toBe('cwd <repo>/.blackhole/queue.json');
  });

  test('is idempotent', () => {
    const once = normalize(`2026-11-29T15:00:00Z ${SHA_A} /tmp/r/x`, { repoPath: '/tmp/r' });
    expect(normalize(once)).toBe(once);
  });

  test('leaves ordinary text, short hex and issue numbers untouched', () => {
    const text = 'Forge sync: 3 in queue, +1 new (#11), deadbeef, 2026-11-29';
    expect(normalize(text)).toBe(text);
  });
});
