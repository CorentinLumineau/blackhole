import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('a band is scanned only when its rows were read', () => {
  const kind = read('src/references/hunt/retrospective.md');

  test('the hotspot heuristic reads the pull requests of the band by number, never the newest ones', () => {
    expect(kind).not.toContain('gh pr list --state merged');
    expect(kind).toContain('git log --first-parent --name-only');
    expect(kind).toContain('repos/{owner}/{repo}/pulls/<n>');
    expect(kind).toContain('repos/{owner}/{repo}/pulls/<n>/files');
    expect(kind.indexOf('git log --first-parent --name-only')).toBeLessThan(
      kind.indexOf('repos/{owner}/{repo}/pulls/<n>'),
    );
  });

  test('the hunter contract refuses a band whose rows were not fetched', () => {
    const row = read('src/references/worker-schemas.md').match(/^\| `territory\.bands_scanned` \|.*$/m)?.[0] ?? '';
    expect(row).toMatch(/only (a )?bands? (whose|the)/);
    expect(row).toContain('truncated');
    expect(read('src/agents/hunter.md')).toMatch(/truncated/);
  });
});
