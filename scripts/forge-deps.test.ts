import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import type { PrLanding } from './lib/forge-adapter/pr-landing.ts';
import {
  crossRepoBlockers,
  crossRepoBlockerText,
  mergeDependsIntoBody,
  parseCrossRepoDepsFromBody,
  parseDependsFromBody,
  parseDepsArg,
  parseEpicParentFromBody,
  parseMergeBodyArgs,
} from './forge-deps';

describe('parseDependsFromBody', () => {
  test('parses Blocked by, Depends on, and After merges patterns', () => {
    const body = `
Some prose here.

Blocked by #11
Depends on #12
After #13 merges
Part of #298
`;
    expect(parseDependsFromBody(body)).toEqual([11, 12, 13]);
  });

  test('case-insensitive and dedupes', () => {
    const body = `blocked by #11\nBLOCKED BY #11\nDepends On #12`;
    expect(parseDependsFromBody(body)).toEqual([11, 12]);
  });
});

describe('mergeDependsIntoBody', () => {
  test('adds Blocked by lines under ## Dependencies when missing', () => {
    const body = '## Acceptance criteria\n- [ ] Do thing\n';
    const merged = mergeDependsIntoBody(body, [11]);
    expect(merged).toContain('## Dependencies');
    expect(merged).toContain('Blocked by #11');
    expect(merged).toContain('## Acceptance criteria');
  });

  test('idempotent when body already has Blocked by #11', () => {
    const body = `## Dependencies
Blocked by #11

## Acceptance criteria
- [ ] Do thing
`;
    const merged = mergeDependsIntoBody(body, [11]);
    expect(merged).toBe(body);
  });

  test('normalizes alias and adds missing deps', () => {
    const body = `## Acceptance criteria
- [ ] Do thing

## Dependencies
Depends on #11
`;
    const merged = mergeDependsIntoBody(body, [11, 12]);
    expect(merged).toContain('## Acceptance criteria');
    expect(merged).toContain('- [ ] Do thing');
    expect(merged).not.toContain('Depends on #11');
    expect(merged).toContain('Blocked by #11');
    expect(merged).toContain('Blocked by #12');
    const depLines = merged
      .split('\n')
      .filter((l) => /^Blocked by #\d+$/i.test(l.trim()));
    expect(depLines).toHaveLength(2);
  });

  test('removes dep lines when depends_on is empty', () => {
    const body = `## Acceptance criteria
- [ ] Do thing

## Dependencies
Blocked by #11
`;
    const merged = mergeDependsIntoBody(body, []);
    expect(merged).toContain('## Acceptance criteria');
    expect(merged).toContain('- [ ] Do thing');
    expect(merged).not.toMatch(/Blocked by #11/i);
    expect(merged).not.toMatch(/Depends on #/i);
  });

  test('preserves freeform prose under ## Dependencies when deps change', () => {
    const body = `## Dependencies
Blocked by #5

See tracking sheet for context.

## Acceptance criteria
- [ ] Do thing
`;
    const merged = mergeDependsIntoBody(body, [5, 9]);
    expect(merged).toContain('Blocked by #5');
    expect(merged).toContain('Blocked by #9');
    expect(merged).toContain('See tracking sheet for context.');
    expect(merged).toContain('## Acceptance criteria');
  });

  test('does not rewrite Part of #N lines', () => {
    const body = `Part of #298

## Acceptance criteria
- [ ] Do thing
`;
    const merged = mergeDependsIntoBody(body, [11]);
    expect(merged).toContain('Part of #298');
    expect(merged).toContain('Blocked by #11');
  });
});

describe('a dependency line that ends in a full stop or a note', () => {
  const body = `Depends on #2141.
Blocked by #2009 (both edit \`parse()\`, see there).
After #7 merges (the schema)
Part of #298.`;

  test('is read, for the own repo, another repo and an epic', () => {
    expect(parseDependsFromBody(body)).toEqual([2141, 2009, 7]);
    expect(parseEpicParentFromBody(body)).toBe(298);
    const cross = 'Depends on acme/lib#5.\nBlocked by acme/lib#6 (shared types)';
    for (const forge of ['github', 'gitea', 'gitlab'] as const) {
      expect(parseCrossRepoDepsFromBody(cross, forge).map((d) => d.number)).toEqual([5, 6]);
    }
  });

  test('is still prose when a sentence follows the number', () => {
    const prose = `After #1420, two reference docs are out of date
Depends on #1 (a) and #2 (b)
Depends on #2225 (PR #2226) landing.
After #2607 the hook does two things.
Blocked by #3 (never closed
Part of #298. See there`;
    expect(parseDependsFromBody(prose)).toEqual([]);
    expect(parseCrossRepoDepsFromBody(prose.replaceAll(' #', ' a/b#'))).toEqual([]);
    expect(parseEpicParentFromBody(prose)).toBeNull();
  });

  test('keeps its note through the write-back while it holds, without a second line', () => {
    expect(mergeDependsIntoBody('Depends on #11 (why)\nDepends on #12.', [11, 12, 13])).toBe(
      'Depends on #11 (why)\n\n## Dependencies\nBlocked by #12\nBlocked by #13',
    );
    expect(mergeDependsIntoBody('Depends on #11 (why)', [11])).toBe('Depends on #11 (why)');
    expect(mergeDependsIntoBody('Text\nDepends on #11 (why)', [])).toBe('Text');
  });
});

describe('round-trip', () => {
  test('parse(merge(body, deps)) equals sorted unique deps', () => {
    const body = `## Acceptance criteria
- [ ] Thing

Depends on #11
Some other prose.
`;
    const deps = [11, 12, 13];
    const merged = mergeDependsIntoBody(body, deps);
    const parsed = parseDependsFromBody(merged);
    expect(parsed).toEqual([...deps].sort((a, b) => a - b));
  });
});

describe('parseCrossRepoDepsFromBody', () => {
  test('reads several cross-repo lines, mixed with same-repo ones, ignoring malformed lines', () => {
    const body = `
Depends on #12
Depends on acme/workflows#185
blocked by Acme.Org/infra-tools#7
After acme/workflows#190 merges
Depends on acme/workflows#185
Depends on acme#185
Depends on acme/workflows/extra#3
Depends on acme/workflows#
depends on acme/workflows#9 please
Part of acme/workflows#1
  Depends on   other/repo#4
`;
    expect(parseCrossRepoDepsFromBody(body)).toEqual([
      { repo: 'acme/workflows', number: 185 },
      { repo: 'Acme.Org/infra-tools', number: 7 },
      { repo: 'acme/workflows', number: 190 },
      { repo: 'other/repo', number: 4 },
    ]);
  });

  test('on GitLab a project may nest groups, and !N names a merge request like #N', () => {
    const body = 'Depends on group/sub/app#5\nBlocked by group/app!6\nAfter group/app#6 merges\nDepends on !7\nDepends on group#8';
    expect(parseCrossRepoDepsFromBody(body, 'gitlab')).toEqual([
      { repo: 'group/sub/app', number: 5 },
      { repo: 'group/app', number: 6 },
    ]);
    expect(parseCrossRepoDepsFromBody(body, 'gitea')).toEqual([{ repo: 'group/app', number: 6 }]);
  });

  test('same-repo parsing is unchanged by cross-repo lines', () => {
    const body = 'Depends on #12\nDepends on acme/workflows#185\nBlocked by #13';
    expect(parseDependsFromBody(body)).toEqual([12, 13]);
  });

  test('a body with no cross-repo line is an empty list', () => {
    expect(parseCrossRepoDepsFromBody('Depends on #12\nprose')).toEqual([]);
  });

  test('the same-repo write-back keeps cross-repo lines', () => {
    const body = 'Intro\n\nDepends on acme/workflows#185\nDepends on #11';
    const merged = mergeDependsIntoBody(body, [11, 12]);
    expect(merged).toContain('Depends on acme/workflows#185');
    expect(parseCrossRepoDepsFromBody(merged)).toEqual([{ repo: 'acme/workflows', number: 185 }]);
    expect(parseDependsFromBody(merged)).toEqual([11, 12]);
  });
});

describe('crossRepoBlockers', () => {
  const landing = (state: PrLanding['state']): PrLanding => ({
    state,
    mergedAt: state === 'merged' ? '2026-11-16T10:00:00Z' : null,
    mergeCommitSha: state === 'merged' ? 'abc123' : null,
  });
  const issues = [
    { number: 6241, body: 'Depends on acme/workflows#185\nDepends on acme/infra#2\nDepends on acme/infra#3\nDepends on acme/infra#4' },
    { number: 6242, body: 'Depends on #6241' },
  ];

  test('only a merged PR in the other repo satisfies a dependency; unreadable is unmet', () => {
    const reads: string[] = [];
    const read = (repo: string, n: number): PrLanding | null => {
      reads.push(`${repo}#${n}`);
      if (repo === 'acme/workflows') return landing('merged');
      if (n === 2) return landing('open');
      if (n === 3) return landing('closed-unmerged');
      return null;
    };
    expect(crossRepoBlockers(issues, read)).toEqual([
      { issue: 6241, dep: { repo: 'acme/infra', number: 2 }, state: 'open' },
      { issue: 6241, dep: { repo: 'acme/infra', number: 3 }, state: 'closed-unmerged' },
      { issue: 6241, dep: { repo: 'acme/infra', number: 4 }, state: 'unreadable' },
    ]);
    expect(reads).toEqual(['acme/workflows#185', 'acme/infra#2', 'acme/infra#3', 'acme/infra#4']);
  });

  test('a reader that throws leaves the dependency unmet', () => {
    const read = (): PrLanding | null => {
      throw new Error('forge down');
    };
    expect(crossRepoBlockers([issues[0]], read).map((b) => b.state)).toEqual(['unreadable', 'unreadable', 'unreadable', 'unreadable']);
  });

  test('a dependency folded into another PR stays unmet, even when that PR merged, and names it', () => {
    const read = (): PrLanding | null => ({ ...landing('folded-into'), foldedIntoPr: 20 });
    const [blocker] = crossRepoBlockers([{ number: 7, body: 'Depends on acme/infra#2' }], read);
    expect(blocker).toEqual({ issue: 7, dep: { repo: 'acme/infra', number: 2 }, state: 'folded-into', foldedInto: 20 });
    expect(crossRepoBlockerText(blocker)).toBe('waits on acme/infra#2 (cross-repo, folded into acme/infra#20, point the dependency at that one)');
  });

  test('each blocker names the other repo PR and why it is unmet', () => {
    expect(crossRepoBlockerText({ issue: 6241, dep: { repo: 'acme/infra', number: 2 }, state: 'open' })).toBe(
      'waits on acme/infra#2 (cross-repo, not merged yet)',
    );
    expect(crossRepoBlockerText({ issue: 6241, dep: { repo: 'acme/infra', number: 3 }, state: 'closed-unmerged' })).toBe(
      'waits on acme/infra#3 (cross-repo, closed without merging)',
    );
    expect(crossRepoBlockerText({ issue: 6241, dep: { repo: 'acme/infra', number: 4 }, state: 'unreadable' })).toBe(
      'waits on acme/infra#4 (cross-repo, merged state unreadable, treated as unmet)',
    );
  });

  test('memoizes each unique cross-repo PR read across multiple issues for resolved, null, and throwing outcomes (#3249)', () => {
    const reads: string[] = [];
    const read = (repo: string, n: number): PrLanding | null => {
      reads.push(`${repo}#${n}`);
      if (n === 1) return landing('merged');
      if (n === 2) return landing('open');
      if (n === 3) return { ...landing('folded-into'), foldedIntoPr: 99 };
      if (n === 4) return null;
      throw new Error('forge down');
    };
    const sharedIssues = [
      { number: 101, body: 'Depends on acme/lib#1\nDepends on acme/lib#2\nDepends on acme/lib#3\nDepends on acme/lib#4\nDepends on acme/lib#5' },
      { number: 102, body: 'Depends on acme/lib#1\nDepends on acme/lib#2\nDepends on acme/lib#4\nDepends on acme/lib#5' },
      { number: 103, body: '' },
    ];
    const forgeDeclared = new Map([[103, [{ repo: 'acme/lib', number: 2 }, { repo: 'acme/lib', number: 3 }]]]);

    const blockers = crossRepoBlockers(sharedIssues, read, forgeDeclared);

    expect(reads).toEqual(['acme/lib#1', 'acme/lib#2', 'acme/lib#3', 'acme/lib#4', 'acme/lib#5']);
    expect(blockers).toEqual([
      { issue: 101, dep: { repo: 'acme/lib', number: 2 }, state: 'open' },
      { issue: 101, dep: { repo: 'acme/lib', number: 3 }, state: 'folded-into', foldedInto: 99 },
      { issue: 101, dep: { repo: 'acme/lib', number: 4 }, state: 'unreadable' },
      { issue: 101, dep: { repo: 'acme/lib', number: 5 }, state: 'unreadable' },
      { issue: 102, dep: { repo: 'acme/lib', number: 2 }, state: 'open' },
      { issue: 102, dep: { repo: 'acme/lib', number: 4 }, state: 'unreadable' },
      { issue: 102, dep: { repo: 'acme/lib', number: 5 }, state: 'unreadable' },
      { issue: 103, dep: { repo: 'acme/lib', number: 2 }, state: 'open' },
      { issue: 103, dep: { repo: 'acme/lib', number: 3 }, state: 'folded-into', foldedInto: 99 },
    ]);
  });
});

describe('parseDepsArg and parseMergeBodyArgs', () => {
  test('parses valid positive integer lists and explicit empty string', () => {
    expect(parseDepsArg('')).toEqual([]);
    expect(parseDepsArg('11,12')).toEqual([11, 12]);
    expect(parseDepsArg(' 11 , 12 ')).toEqual([11, 12]);
    expect(parseDepsArg('12,11,12')).toEqual([12, 11, 12]);
    expect(parseMergeBodyArgs(['--deps', '11,12'])).toEqual([11, 12]);
    expect(parseMergeBodyArgs(['--deps', ''])).toEqual([]);
  });

  test('rejects invalid issue tokens including #N, non-numeric, zero, leading zeros, negatives, floats, Infinity, unsafe ints, and empty CSV slots', () => {
    const invalidTokens = [
      '#11,#12',
      '11, x,12',
      'abc',
      '0',
      '011',
      '-5',
      '11,-5',
      '1.5',
      'Infinity',
      '1e5',
      '9007199254740992',
      ',',
      '11,,12',
      '11,',
      ',11',
      '   ',
    ];
    for (const raw of invalidTokens) {
      expect(() => parseDepsArg(raw)).toThrow();
    }
  });

  test('rejects missing, valueless, unknown, duplicate, or positional CLI arguments', () => {
    const invalidArgvs: string[][] = [
      [],
      ['--deps'],
      ['--dep', '11,12'],
      ['--deps=11,12'],
      ['--deps', '11', '--extra'],
      ['--deps', '--other', '11'],
      ['--deps', '11', '--deps', '12'],
      ['--deps', '11', '12'],
      ['11', '--deps', '12'],
      ['-d', '11,12'],
      ['--deps', '11', '--', 'extra'],
      ['--deps', '--'],
    ];
    for (const argv of invalidArgvs) {
      expect(() => parseMergeBodyArgs(argv)).toThrow();
    }
  });
});

describe('forge-deps CLI', () => {
  const scriptPath = path.join(import.meta.dirname, 'forge-deps.ts');
  const cli = (args: string[], stdin = '') =>
    Bun.spawnSync([process.execPath, 'run', scriptPath, ...args], { stdin: Buffer.from(stdin), timeout: 60_000 });

  test('merge-body writes the merged dependency lines for the body on stdin', () => {
    const run = cli(['merge-body', '--deps', '11, 12'], 'Body text');
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toBe(`${mergeDependsIntoBody('Body text', [11, 12])}\n`.replace(/\n\n$/, '\n'));
    expect(run.stdout.toString()).toContain('#12');
  });

  test('merge-body with explicit empty --deps "" clears existing dependency lines', () => {
    const body = 'Summary\n\n## Dependencies\nBlocked by #11\n';
    const run = cli(['merge-body', '--deps', ''], body);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toBe(`${mergeDependsIntoBody(body, [])}\n`.replace(/\n\n$/, '\n'));
    expect(run.stdout.toString()).not.toContain('Blocked by #11');
  });

  test.each([
    ['omitted --deps', ['merge-body']],
    ['valueless --deps', ['merge-body', '--deps']],
    ['misspelled flag --dep', ['merge-body', '--dep', '11,12']],
    ['unknown flag --extra', ['merge-body', '--deps', '11,12', '--extra']],
    ['extra positional arg', ['merge-body', '--deps', '11', '12']],
    ['short flag -d', ['merge-body', '-d', '11,12']],
    ['duplicate --deps', ['merge-body', '--deps', '11', '--deps', '12']],
    ['#N prefixed tokens', ['merge-body', '--deps', '#11,#12']],
    ['non-numeric token', ['merge-body', '--deps', '11, x,12']],
    ['zero/negative/float/Infinity tokens', ['merge-body', '--deps', '0,-5,1.5,Infinity']],
    ['negative token', ['merge-body', '--deps', '-5']],
    ['leading zero token', ['merge-body', '--deps', '011']],
    ['unsafe integer token', ['merge-body', '--deps', '9007199254740992']],
    ['empty comma slot', ['merge-body', '--deps', '11,,12']],
  ])('merge-body rejects %s with exit 2 and empty stdout', (_label, args) => {
    const body = 'Summary\n\n## Dependencies\nBlocked by #11\n';
    const run = cli(args, body);
    expect(run.exitCode).toBe(2);
    expect(run.stdout.toString()).toBe('');
    expect(run.stderr.toString()).toContain('Usage: bun scripts/forge-deps.ts merge-body');
  });

  test('merge-body exits 2 before reading stdin on invalid args', async () => {
    const proc = Bun.spawn([process.execPath, 'run', scriptPath, 'merge-body', '--dep', '11,12'], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    try {
      const exitCode = await Promise.race([
        proc.exited,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out waiting for exit without closing stdin')), 5_000)),
      ]);
      expect(exitCode).toBe(2);
      expect(await new Response(proc.stdout).text()).toBe('');
      expect(await new Response(proc.stderr).text()).toContain('unknown flag(s): --dep');
    } finally {
      proc.stdin.end();
      proc.kill();
    }
  });

  test('any other command prints usage and exits 1', () => {
    const run = cli(['nope']);
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain('Usage: bun scripts/forge-deps.ts merge-body');
  });
});
