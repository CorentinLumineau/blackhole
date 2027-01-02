import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { applyLifecycle, CLOSED_ISSUES_MAX_PAGES, confirmClosedIssues, type ClosedIssuePager, type ClosedIssueRow } from './doc-lifecycle-apply.ts';
import { renderRootIndexFile, renderSubfolderIndexFile, SUBFOLDER_DOC_INDEXES } from './doc-index-generate.ts';
import { makeTempDir } from './fs.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const makeRepo = (queue: Record<string, string>): string => {
  const dir = makeTempDir('doc-lifecycle-apply');
  dirs.push(dir);
  const issues = Object.fromEntries(Object.entries(queue).map(([n, status]) => [n, { status }]));
  write(dir, '.blackhole/queue.json', JSON.stringify({ issues }));
  return dir;
};

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
};
const read = (root: string, rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const plan = (issue: number, status = 'current'): string =>
  `---\ntype: plan\nstatus: ${status}\nissue: ${issue}\nreview_trigger: on release\ncreated: 2026-01-01\nlast_updated: 2026-01-01\n---\n\n# Plan - Issue #${issue}\n`;

const listFiles = (root: string): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else out.push(path.relative(root, abs));
    }
  };
  walk(root);
  return out.sort();
};
const snapshot = (root: string): Record<string, string> =>
  Object.fromEntries(listFiles(root).map((f) => [f, read(root, f)]));

const pagerOf = (rows: ClosedIssueRow[]): ClosedIssuePager & { pages: number[] } => {
  const pages: number[] = [];
  const fn = ((page: number, perPage: number) => {
    pages.push(page);
    return rows.slice((page - 1) * perPage, page * perPage);
  }) as ClosedIssuePager & { pages: number[] };
  fn.pages = pages;
  return fn;
};

describe('confirmClosedIssues', () => {
  test('crosses page boundaries and stops after a short page', () => {
    const rows: ClosedIssueRow[] = [1, 2, 3, 4, 5].map((n) => ({ number: n, state_reason: 'completed' }));
    const pager = pagerOf(rows);
    const found = confirmClosedIssues(pager, [1, 5], 2);
    expect(pager.pages).toEqual([1, 2, 3]);
    expect(found.get(1)).toBe('completed');
    expect(found.get(5)).toBe('completed');
  });

  test('stops as soon as every wanted issue is seen', () => {
    const rows: ClosedIssueRow[] = [1, 2, 3, 4].map((n) => ({ number: n, state_reason: 'completed' }));
    const pager = pagerOf(rows);
    confirmClosedIssues(pager, [1], 2);
    expect(pager.pages).toEqual([1]);
  });

  test('stops at the page cap when a wanted issue is never listed', () => {
    const rows: ClosedIssueRow[] = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ number: n, state_reason: 'completed' }));
    const pager = pagerOf(rows);
    const found = confirmClosedIssues(pager, [2, 7, 99], 2, 3);
    expect(pager.pages).toEqual([1, 2, 3]);
    expect([...found.keys()]).toEqual([2]);
  });

  test('drops pull requests and maps a missing reason to null', () => {
    const pager = pagerOf([{ number: 7, pull_request: {} }, { number: 8 }]);
    const found = confirmClosedIssues(pager, [7, 8], 10);
    expect(found.has(7)).toBe(false);
    expect(found.get(8)).toBeNull();
  });

  test('never calls the pager when nothing is wanted', () => {
    const pager = pagerOf([]);
    expect(confirmClosedIssues(pager, [], 2).size).toBe(0);
    expect(pager.pages).toEqual([]);
  });
});

describe('applyLifecycle', () => {
  const fixture = (): string => {
    const repo = makeRepo({ '1': 'merged', '2': 'closed', '3': 'merged', '4': 'merged' });
    write(repo, 'documentation/plans/a.md', plan(1));
    write(repo, 'documentation/plans/b.md', plan(2));
    write(repo, 'documentation/plans/c.md', plan(3));
    write(repo, 'documentation/plans/d.md', plan(4));
    return repo;
  };
  const forge: ClosedIssueRow[] = [
    { number: 1, state_reason: 'completed' },
    { number: 2, state_reason: 'not_planned' },
    { number: 4, state_reason: 'reopened' },
  ];

  test('rewrites only forge-confirmed docs and lists the rest as unconfirmed', () => {
    const repo = fixture();
    const before = snapshot(repo);
    const result = applyLifecycle(repo, { pager: pagerOf(forge) });

    expect(result.applied).toEqual([
      { path: 'plans/a.md', issue: 1, outcome: 'implemented' },
      { path: 'plans/b.md', issue: 2, outcome: 'not-planned' },
    ]);
    expect(result.unconfirmed.map((u) => u.path)).toEqual(['plans/c.md', 'plans/d.md']);
    expect(read(repo, 'documentation/plans/a.md')).toContain('status: archived\noutcome: implemented\n');
    expect(read(repo, 'documentation/plans/b.md')).toContain('status: archived\noutcome: not-planned\n');
    expect(read(repo, 'documentation/plans/c.md')).toBe(before['documentation/plans/c.md']);
    expect(read(repo, 'documentation/plans/d.md')).toBe(before['documentation/plans/d.md']);
  });

  test('a closed-issue list that never ends stops at the cap, and the report says how far it was read', () => {
    const repo = makeRepo({ '1': 'merged' });
    write(repo, 'documentation/plans/a.md', plan(1));
    const pages: number[] = [];
    const result = applyLifecycle(repo, {
      perPage: 1,
      pager: (page) => {
        pages.push(page);
        return page > 200 ? [] : [{ number: 1000 + page, state_reason: 'completed' }];
      },
    });
    expect(pages).toHaveLength(CLOSED_ISSUES_MAX_PAGES);
    expect(result.unconfirmed).toEqual([{ path: 'plans/a.md', issue: 1, reason: 'not found in the forge closed-issue list (at most 50 pages read)' }]);
  });

  test('a doc whose issue key and H1 name different issues is untouched', () => {
    const repo = makeRepo({ '1': 'merged', '2': 'merged' });
    const conflicting = plan(1).replace('# Plan - Issue #1', '# Plan - Issue #2');
    write(repo, 'documentation/plans/x.md', conflicting);
    const result = applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(result.applied).toEqual([]);
    expect(read(repo, 'documentation/plans/x.md')).toBe(conflicting);
  });

  test('over the ambiguity limit an H1-sourced doc is skipped and an issue-key doc is applied', () => {
    const repo = makeRepo({ '1': 'merged', '2': 'merged' });
    write(repo, 'documentation/plans/key.md', plan(1));
    const h1Only = '---\ntype: plan\nstatus: current\ncreated: 2026-01-01\n---\n\n# Plan - Issue #2\n';
    write(repo, 'documentation/plans/h1.md', h1Only);
    for (const n of [10, 11]) {
      write(repo, `documentation/plans/amb${n}.md`, plan(n).replace(`# Plan - Issue #${n}`, '# Plan - Issue #98'));
    }
    const result = applyLifecycle(repo, {
      pager: pagerOf([
        { number: 1, state_reason: 'completed' },
        { number: 2, state_reason: 'completed' },
      ]),
    });
    expect(result.skipped).toEqual([{ path: 'plans/h1.md', issue: 2, reason: 'h1_over_ambiguity_limit' }]);
    expect(result.applied.map((a) => a.path)).toEqual(['plans/key.md']);
    expect(read(repo, 'documentation/plans/h1.md')).toBe(h1Only);
  });

  test('a second run applies nothing, writes nothing and never calls the forge', () => {
    const repo = makeRepo({ '1': 'merged', '2': 'closed' });
    write(repo, 'documentation/plans/a.md', plan(1));
    write(repo, 'documentation/plans/b.md', plan(2));
    applyLifecycle(repo, { pager: pagerOf(forge) });
    const after = snapshot(repo);
    const mtimes = listFiles(repo).map((f) => fs.statSync(path.join(repo, f)).mtimeMs);
    const pager = pagerOf(forge);
    const second = applyLifecycle(repo, { pager });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual([]);
    expect(pager.pages).toEqual([]);
    expect(snapshot(repo)).toEqual(after);
    expect(listFiles(repo).map((f) => fs.statSync(path.join(repo, f)).mtimeMs)).toEqual(mtimes);
  });

  test('moves and deletes nothing and leaves no tmp file', () => {
    const repo = fixture();
    const before = listFiles(repo);
    applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(listFiles(repo)).toEqual(before);
  });

  test('a pager that throws leaves every file byte-identical', () => {
    const repo = fixture();
    const before = snapshot(repo);
    expect(() =>
      applyLifecycle(repo, {
        pager: () => {
          throw new Error('forge down');
        },
      }),
    ).toThrow('forge down');
    expect(snapshot(repo)).toEqual(before);
  });

  test('a foreign INDEX changes one status cell per applied doc and nothing else', () => {
    const repo = fixture();
    const index = [
      '# Docs',
      '',
      '| Title | Status | Path |',
      '|-------|--------|------|',
      '| A | current | [plans/a.md](plans/a.md) |',
      '| B | current | plans/b.md |',
      '| C | current | plans/c.md |',
      '| D | current | plans/d.md |',
      '',
    ].join('\n');
    write(repo, 'documentation/INDEX.md', index);
    applyLifecycle(repo, { pager: pagerOf(forge) });
    const after = read(repo, 'documentation/INDEX.md').split('\n');
    const orig = index.split('\n');
    const changed = orig.flatMap((l, i) => (l === after[i] ? [] : [i]));
    expect(changed).toEqual([4, 5]);
    expect(after[4]).toBe('| A | archived | [plans/a.md](plans/a.md) |');
    expect(after[5]).toBe('| B | archived | plans/b.md |');
  });

  test("blackhole's own INDEX is regenerated from the post-apply tree", () => {
    const repo = fixture();
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, path.join(repo, 'documentation')));
    applyLifecycle(repo, { pager: pagerOf(forge) });
    const docsDir = path.join(repo, 'documentation');
    const expected = renderRootIndexFile('# Documentation Index\n\n', docsDir);
    expect(read(repo, 'documentation/INDEX.md')).toBe(expected);
    expect(expected).toContain('| plans/a.md |');
    expect(expected).toMatch(/plans\/a\.md \|[^\n]*\| archived \|/);
  });

  test('a regenerated INDEX leaves out the archive folder the doc contract names', () => {
    const repo = fixture();
    write(repo, 'documentation/schema/doc-contract.json', JSON.stringify({ schema_version: 1, archive: { segment: '_old', legacy_prefixes: [] } }));
    write(repo, 'documentation/plans/_old/dead.md', plan(99, 'archived'));
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, path.join(repo, 'documentation')));
    applyLifecycle(repo, { pager: pagerOf(forge) });
    const index = read(repo, 'documentation/INDEX.md');
    expect(index).toMatch(/plans\/a\.md \|[^\n]*\| archived \|/);
    expect(index).not.toContain('_old/dead.md');
  });

  test('no INDEX is created when none existed', () => {
    const repo = fixture();
    const result = applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(fs.existsSync(path.join(repo, 'documentation/INDEX.md'))).toBe(false);
    expect(result.index).toEqual({ mode: 'absent', changed: false });
  });

  test('an INDEX is byte-identical when nothing is confirmed', () => {
    const repo = fixture();
    const index = '# Docs\n\n| Title | Status | Path |\n|---|---|---|\n| A | current | plans/a.md |\n';
    write(repo, 'documentation/INDEX.md', index);
    applyLifecycle(repo, { pager: pagerOf([]) });
    expect(read(repo, 'documentation/INDEX.md')).toBe(index);
  });

  test('regenerates documentation/plans/INDEX.md when present (#4047)', () => {
    const repo = fixture();
    const docsDir = path.join(repo, 'documentation');
    const plansSpec = SUBFOLDER_DOC_INDEXES[0]!;
    write(repo, plansSpec.repoPath, renderSubfolderIndexFile(null, docsDir, plansSpec));
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, docsDir));
    const rootBefore = read(repo, 'documentation/INDEX.md');

    const result = applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(result.index).toEqual({ mode: 'regenerated', changed: true });
    expect(read(repo, 'documentation/plans/INDEX.md')).toMatch(/\| a\.md \|[^\n]*\| archived \|/);
    expect(read(repo, 'documentation/INDEX.md')).toBe(rootBefore);
  });

  test('updates status cells in a foreign plans/INDEX.md using folder-relative path and entry.path fallback (#4047)', () => {
    const repo = fixture();
    const foreignPlans = [
      '# Custom Plans',
      '',
      '| Title | Status | Path |',
      '|-------|--------|------|',
      '| A | current | [a.md](a.md) |',
      '| B | current | plans/b.md |',
      '| C | current | c.md |',
      '',
    ].join('\n');
    write(repo, 'documentation/plans/INDEX.md', foreignPlans);

    const result = applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(result.index).toEqual({ mode: 'foreign', changed: true });
    const after = read(repo, 'documentation/plans/INDEX.md').split('\n');
    const orig = foreignPlans.split('\n');
    expect(orig.flatMap((l, i) => (l === after[i] ? [] : [i]))).toEqual([4, 5]);
    expect(after[4]).toBe('| A | archived | [a.md](a.md) |');
    expect(after[5]).toBe('| B | archived | plans/b.md |');
    expect(after[6]).toBe('| C | current | c.md |');
  });

  test('when plans/INDEX.md is foreign alongside a generated root INDEX.md, root retains plans/* and foreign updates only status cells (#4047)', () => {
    const repo = fixture();
    const docsDir = path.join(repo, 'documentation');
    const foreignPlans = [
      '# Custom Plans',
      '',
      '| Title | Status | Path |',
      '|-------|--------|------|',
      '| A | current | a.md |',
      '| B | current | plans/b.md |',
      '',
    ].join('\n');
    write(repo, 'documentation/plans/INDEX.md', foreignPlans);
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, docsDir));

    const result = applyLifecycle(repo, { pager: pagerOf(forge) });
    expect(result.index).toEqual({ mode: 'regenerated', changed: true });
    expect(read(repo, 'documentation/plans/INDEX.md')).toBe(
      foreignPlans.replace('| A | current |', '| A | archived |').replace('| B | current |', '| B | archived |'),
    );
    const rootAfter = read(repo, 'documentation/INDEX.md');
    expect(rootAfter).toMatch(/\| plans\/a\.md \|[^\n]*\| archived \|/);
    expect(rootAfter).toMatch(/\| plans\/b\.md \|[^\n]*\| archived \|/);
  });

  test('a damaged plans/INDEX.md is not regenerated: a hand-written line survives the status update', () => {
    const repo = fixture();
    const docsDir = path.join(repo, 'documentation');
    const plansSpec = SUBFOLDER_DOC_INDEXES[0]!;
    const damaged = `${renderSubfolderIndexFile(null, docsDir, plansSpec)}\nKeep this hand-written line.\n`;
    write(repo, plansSpec.repoPath, damaged);
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, docsDir));

    applyLifecycle(repo, { pager: pagerOf(forge) });
    const after = read(repo, plansSpec.repoPath).split('\n');
    const orig = damaged.split('\n');
    expect(after).toHaveLength(orig.length);
    const changed = after.filter((line, i) => line !== orig[i]);
    expect(changed).toEqual([expect.stringMatching(/^\| a\.md \|.*\| archived \|/), expect.stringMatching(/^\| b\.md \|.*\| archived \|/)]);
    expect(after).toContain('Keep this hand-written line.');
  });
});
