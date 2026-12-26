import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  FORGE_DEP_LINE_RE as reexportedForgeDepLineRe,
  placeDependencyLines as reexportedPlaceDependencyLines,
  splitDependencyLines as reexportedSplitDependencyLines,
} from '../forge-deps.ts';
import {
  DEP_LINE_RE,
  FORGE_DEP_LINE_RE,
  placeDependencyLines,
  splitDependencyLines,
} from './dep-lines.ts';

describe('dep-lines leaf module', () => {
  test('matches same-repo, cross-repo, GitLab nested MR, and noted dependency lines while ignoring prose', () => {
    expect('Blocked by #42 (needs schema)'.match(FORGE_DEP_LINE_RE.github)?.slice(1, 4)).toEqual([undefined, '#', '42']);
    expect('Depends on acme/widgets#7 merges.'.match(FORGE_DEP_LINE_RE.gitea)?.slice(1, 4)).toEqual(['acme/widgets', '#', '7']);
    expect('After org/sub/repo!99 (wait for MR)'.match(FORGE_DEP_LINE_RE.gitlab)?.slice(1, 4)).toEqual(['org/sub/repo', '!', '99']);
    expect('After #12, the docs are out of date'.match(FORGE_DEP_LINE_RE.github)).toBeNull();
    expect('Blocked by #12'.match(DEP_LINE_RE)?.[1]).toBe('12');
  });

  test('splitDependencyLines keeps first noted line for wanted deps and drops others', () => {
    const lines = [
      'Intro',
      'Blocked by #10 (first note)',
      'Blocked by #10 (duplicate note)',
      'Depends on #20',
      'After #30 (unwanted)',
      'Outro',
    ];
    const { kept, noted } = splitDependencyLines(lines, DEP_LINE_RE, (m) => m[1]!, new Set(['10', '20']));
    expect(kept).toEqual(['Intro', 'Blocked by #10 (first note)', 'Outro']);
    expect([...noted]).toEqual(['10']);
  });

  test('placeDependencyLines appends section or inserts at top of existing section preserving prose', () => {
    expect(placeDependencyLines(['Summary'], ['Blocked by #1'])).toBe('Summary\n\n## Dependencies\nBlocked by #1');
    expect(
      placeDependencyLines(['Summary', '', '## Dependencies', 'Freeform note', '', '## Next'], ['Blocked by #2']),
    ).toBe('Summary\n\n## Dependencies\nBlocked by #2\nFreeform note\n\n## Next');
    expect(placeDependencyLines(['Summary', '', ''], [])).toBe('Summary');
  });

  test('forge-deps.ts re-exports leaf helpers and forge-adapter/dependencies.ts does not import upward', () => {
    expect(reexportedForgeDepLineRe).toBe(FORGE_DEP_LINE_RE);
    expect(reexportedSplitDependencyLines).toBe(splitDependencyLines);
    expect(reexportedPlaceDependencyLines).toBe(placeDependencyLines);

    const depsSrc = fs.readFileSync(path.join(import.meta.dirname, 'forge-adapter', 'dependencies.ts'), 'utf-8');
    expect(depsSrc).not.toContain('forge-deps');
    expect(depsSrc).toContain("from '../dep-lines.ts'");
  });
});
