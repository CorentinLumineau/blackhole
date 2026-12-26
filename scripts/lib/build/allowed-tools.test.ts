import { describe, expect, test } from 'bun:test';
import { allowedToolEntries } from './allowed-tools.ts';

const frontmatter = (body: string): string => `---\nname: test-skill\n${body}\n---\n\nBody\n`;

describe('allowedToolEntries parentheses balancing', () => {
  test.each([
    ['trailing closing paren', 'allowed-tools: Bash)'],
    ['interleaved closing before balanced parens', 'allowed-tools: Bash)(*)'],
    ['multiple entries with unmatched closing parens', 'allowed-tools: Bash), Bash)(*)'],
    ['leading closing paren', 'allowed-tools: )Read'],
    ['extra closing paren after valid entry', 'allowed-tools: Bash(git status))'],
    ['extra closing paren after nested parens', 'allowed-tools: Bash(echo (hi)))'],
    ['lone closing paren', 'allowed-tools: )'],
    ['unbalanced closing paren in later entry', 'allowed-tools: Read, Bash(git status))'],
    ['unbalanced closing paren in YAML list item', 'allowed-tools:\n  - Read\n  - Bash)(*)'],
    ['reversed parentheses', 'allowed-tools: )('],
    ['unclosed opening paren', 'allowed-tools: Bash(git status'],
  ])('throws on unbalanced parentheses: %s', (_label, body) => {
    expect(() => allowedToolEntries(frontmatter(body))).toThrow('allowed-tools: unbalanced parentheses');
  });

  test.each([
    ['scoped entry with spaces', 'allowed-tools: Bash(git status:*)', ['Bash(git status:*)']],
    [
      'comma-separated balanced entries',
      'allowed-tools: Read, Bash(git status:*), Edit',
      ['Read', 'Bash(git status:*)', 'Edit'],
    ],
    [
      'nested balanced parentheses with spaces and commas',
      'allowed-tools: Bash(echo (a, b)), Read',
      ['Bash(echo (a, b))', 'Read'],
    ],
    [
      'YAML list of balanced and nested entries',
      'allowed-tools:\n  - Read\n  - Bash(echo (a, b))',
      ['Read', 'Bash(echo (a, b))'],
    ],
  ])('parses valid balanced entries: %s', (_label, body, expected) => {
    expect(allowedToolEntries(frontmatter(body))).toEqual(expected);
  });
});
