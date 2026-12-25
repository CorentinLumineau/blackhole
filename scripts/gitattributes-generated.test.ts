/**
 * Generated build mirrors are marked linguist-generated=true (collapsed in PR diffs)
 * while staying diffable (no -diff) and tracked in git. Hand-maintained sources and
 * non-generated `.claude/` state stay unmarked.
 */
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { GENERATED_BUILD_PATHS, root } from './lib/build/paths.ts';

function attr(name: string, file: string): string {
  const out = execFileSync('git', ['check-attr', name, '--', file], { cwd: root }).toString();
  return out.trim().split(': ').pop() ?? '';
}

function samplePathFor(entry: string): string {
  return entry.endsWith('/') ? `${entry}sample.md` : entry;
}

describe('generated mirror .gitattributes', () => {
  for (const entry of GENERATED_BUILD_PATHS) {
    const sample = samplePathFor(entry);
    test(`${entry} is linguist-generated=true and still diffable`, () => {
      expect(attr('linguist-generated', sample)).toBe('true');
      expect(attr('diff', sample)).toBe('unspecified');
    });
  }

  test('source and hand-maintained files are not marked generated', () => {
    const handMaintained = [
      'src/SKILL.md',
      'src/agents/implementer.md',
      'scripts/build.ts',
      '.claude/settings.json',
      '.claude/progress.md',
      '.claude/skills/prj-create-release/SKILL.md',
      '.agents/notes.md',
    ];
    for (const file of handMaintained) {
      expect(attr('linguist-generated', file)).toBe('unspecified');
    }
  });

  test('existing binary and eol rules remain intact', () => {
    expect(attr('binary', 'skills/shadcn/example.png')).toBe('set');
    expect(attr('eol', 'scripts/cloud-agent-plugins.sh')).toBe('lf');
    expect(attr('eol', 'scripts/example.py')).toBe('lf');
    expect(attr('eol', '.githooks/pre-push')).toBe('lf');
  });

  test('generated mirrors stay tracked in git', () => {
    for (const entry of GENERATED_BUILD_PATHS) {
      const tracked = execFileSync('git', ['ls-files', '--', entry], { cwd: root }).toString().trim();
      expect(tracked).not.toBe('');
    }
  });
});
