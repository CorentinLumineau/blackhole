import * as fs from 'fs';
import * as path from 'path';
import { rewritableFiles } from './bundled-templates.ts';

/** The SubagentStop hook fragments and their install guide, which a Cursor user merges by hand. */
export const CURSOR_HOOK_FRAGMENTS = [
  'templates/hooks/subagent-stop-validate.json',
  'templates/hooks/subagent-stop-resume.json',
  'templates/hooks/README.md',
] as const;

export const copyCursorHookFragments = (cursorRoot: string, repoRoot: string): void => {
  fs.mkdirSync(path.join(cursorRoot, 'templates', 'hooks'), { recursive: true });
  for (const rel of CURSOR_HOOK_FRAGMENTS) {
    const text = fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
    // The guide links to the source doc; the bundle holds its compiled copy.
    fs.writeFileSync(path.join(cursorRoot, rel), text.replaceAll('../../src/references/', '../../skills/blackhole/references/'));
  }
  for (const file of rewritableFiles(cursorRoot)) {
    const before = fs.readFileSync(file, 'utf-8');
    const after = CURSOR_HOOK_FRAGMENTS.reduce(
      // A path already under a prefix, and a markdown link target, are left as written.
      (text, rel) => text.replace(new RegExp(`(?<![\\w./}-])(?<!\\]\\()${rel.replaceAll('.', '\\.')}`, 'g'), `.cursor/${rel}`),
      before,
    );
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};
