import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import * as path from 'path';
import { root } from './lib/build/paths.ts';

// The Claude Code section of claude-code-native.md, in the source and in each tree that renders it.
const COPIES = [
  'src/references/claude-code-native.md',
  '.claude/skills/blackhole/references/claude-code-native.md',
  'plugins/blackhole-claude/skills/blackhole/references/claude-code-native.md',
];

describe('campaign-chains load step (claude-code-native.md § Claude Code)', () => {
  test.each(COPIES)('%s loads the shipped script inline through `script`', (rel) => {
    const text = readFileSync(path.join(root, rel), 'utf-8');
    expect(text).toContain('Read `workflows/campaign-chains.js`, then pass its text as `script`');
  });

  test.each(COPIES)('%s stops after one refused load and never retries the same `scriptPath`', (rel) => {
    const text = readFileSync(path.join(root, rel), 'utf-8');
    expect(text).toContain('Never retry a refused `scriptPath`');
    expect(text).toMatch(/After one refused load[^.]*; if the Read fails or that is refused too,\s+take the `Agent` fallback/);
  });
});
