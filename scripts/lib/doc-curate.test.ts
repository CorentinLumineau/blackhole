import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import { renderRootIndexFile, renderSubfolderIndexFile, SUBFOLDER_DOC_INDEXES } from './doc-index-generate.ts';
import { makeTempDir } from './fs.ts';
import { applyArchive, planArchive, unreadNotice } from './doc-curate.ts';

const dirs: string[] = [];
const makeRepo = (): string => {
  const dir = makeTempDir('doc-curate-lib');
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

const write = (rootDir: string, relPath: string, content: string): void => {
  const abs = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
};

const readFile = (rootDir: string, relPath: string): string =>
  fs.readFileSync(path.join(rootDir, relPath), 'utf-8');

const exists = (rootDir: string, relPath: string): boolean =>
  fs.existsSync(path.join(rootDir, relPath));

const daysAgoIso = (now: Date, days: number): string =>
  new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

const makeDoc = (fields: Record<string, string>, body = '# Title\n\nBody.\n'): string =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n${body}`;

describe('doc-curate lib (planArchive & applyArchive)', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const window = BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days;

  test('moves stale deprecated doc at window+1 days, flips status/last_updated, updates regenerable INDEX.md', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 1);
    const today = now.toISOString().slice(0, 10);

    write(
      repo,
      'documentation/brainstorms/old.md',
      makeDoc({
        type: 'brainstorm',
        summary: '"Old brainstorm"',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    write(
      repo,
      'documentation/reference/live.md',
      makeDoc({
        type: 'reference',
        summary: '"Live ref"',
        status: 'current',
        review_trigger: '"on file change"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, path.join(repo, 'documentation')));
    expect(readFile(repo, 'documentation/INDEX.md')).toContain('brainstorms/old.md');

    const plan = planArchive(repo, now);
    expect(plan).toEqual({
      archivable: [
        {
          path: 'brainstorms/old.md',
          from: 'documentation/brainstorms/old.md',
          to: 'documentation/_archive/brainstorms/old.md',
        },
      ],
      skipped: [],
    });

    const outcome = applyArchive(repo, plan, now);
    expect(outcome.moved).toEqual(['brainstorms/old.md']);
    expect(outcome.index_regenerated).toBe(true);
    expect(outcome.index_deltas).toEqual([]);

    expect(exists(repo, 'documentation/brainstorms/old.md')).toBe(false);
    expect(exists(repo, 'documentation/_archive/brainstorms/old.md')).toBe(true);

    const movedContent = readFile(repo, 'documentation/_archive/brainstorms/old.md');
    expect(movedContent).toContain('status: archived');
    expect(movedContent).toContain(`last_updated: ${today}`);
    expect(movedContent).toContain('summary: "Old brainstorm"');

    const updatedIndex = readFile(repo, 'documentation/INDEX.md');
    expect(updatedIndex).not.toContain('brainstorms/old.md');
    expect(updatedIndex).toContain('reference/live.md');
  });

  test('respects the thresholds.deprecation_window_days boundary (at window stays, window+1 archives)', () => {
    const repo = makeRepo();
    write(
      repo,
      'documentation/notes/at-window.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: daysAgoIso(now, window),
      }),
    );
    write(
      repo,
      'documentation/notes/past-window.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: daysAgoIso(now, window + 1),
      }),
    );

    const plan = planArchive(repo, now);
    expect(plan.archivable.map((a) => a.path)).toEqual(['notes/past-window.md']);

    const outcome = applyArchive(repo, plan, now);
    expect(outcome.moved).toEqual(['notes/past-window.md']);
    expect(exists(repo, 'documentation/notes/at-window.md')).toBe(true);
    expect(exists(repo, 'documentation/_archive/notes/past-window.md')).toBe(true);
  });

  test('never archives ADRs, fresh deprecated docs, INDEX.md, or already-archived docs', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 10);
    const freshDate = daysAgoIso(now, 5);

    write(
      repo,
      'documentation/decisions/ADR-003-example.md',
      makeDoc({
        type: 'adr',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2025-01-01',
        last_updated: staleDate,
      }),
    );
    write(
      repo,
      'documentation/plans/fresh-deprecated.md',
      makeDoc({
        type: 'plan',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: freshDate,
      }),
    );
    write(
      repo,
      'documentation/_archive/old-archived.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2025-01-01',
        last_updated: staleDate,
      }),
    );

    const plan = planArchive(repo, now);
    expect(plan.archivable).toEqual([]);
    expect(plan.skipped).toEqual([]);

    const outcome = applyArchive(repo, plan, now);
    expect(outcome.moved).toEqual([]);
    expect(exists(repo, 'documentation/decisions/ADR-003-example.md')).toBe(true);
    expect(exists(repo, 'documentation/plans/fresh-deprecated.md')).toBe(true);
    expect(exists(repo, 'documentation/_archive/old-archived.md')).toBe(true);
  });

  test('skips a doc cited from a text file outside documentation/, ignoring dot-dirs, node_modules, and documentation/', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 5);

    write(
      repo,
      'documentation/notes/cited.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    write(
      repo,
      'documentation/notes/uncited.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );

    // Cited in src/ -> must skip notes/cited.md
    write(repo, 'src/runner.ts', '// see documentation/notes/cited.md\n');
    // Cited only inside dot-dir, node_modules, and documentation/ -> must NOT skip notes/uncited.md
    write(repo, '.blackhole/state.json', '{"doc":"documentation/notes/uncited.md"}\n');
    write(repo, 'node_modules/pkg/index.js', '// documentation/notes/uncited.md\n');
    write(repo, 'documentation/notes/other.md', 'See documentation/notes/uncited.md\n');

    const plan = planArchive(repo, now);
    expect(plan.archivable.map((a) => a.path)).toEqual(['notes/uncited.md']);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0].path).toBe('notes/cited.md');
    expect(plan.skipped[0].reason).toContain('src/runner.ts');
  });

  test('skips a doc when the archive destination already exists', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 5);

    write(
      repo,
      'documentation/notes/dup.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    write(
      repo,
      'documentation/_archive/notes/dup.md',
      makeDoc({
        type: 'analysis',
        status: 'archived',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: '2026-06-01',
      }),
    );

    const plan = planArchive(repo, now);
    expect(plan.archivable).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0].path).toBe('notes/dup.md');
    expect(plan.skipped[0].reason).toContain('destination');
  });

  test('rewrites supersedes: and related: pointing at moved docs, leaving decisions/** untouched', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 5);

    write(
      repo,
      'documentation/plans/old-plan.md',
      makeDoc({
        type: 'plan',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    write(
      repo,
      'documentation/plans/new-plan.md',
      makeDoc({
        type: 'plan',
        status: 'current',
        supersedes: 'documentation/plans/old-plan.md',
        related: '[plans/old-plan.md, documentation/reference/keep.md]',
        review_trigger: '"on release"',
        created: '2026-06-01',
        last_updated: '2026-06-01',
      }),
    );
    const adrContent = makeDoc({
      type: 'adr',
      status: 'accepted',
      supersedes: 'documentation/plans/old-plan.md',
      review_trigger: '"on release"',
      created: '2026-06-01',
      last_updated: '2026-06-01',
    });
    write(repo, 'documentation/decisions/ADR-010-test.md', adrContent);

    const plan = planArchive(repo, now);
    applyArchive(repo, plan, now);

    const newPlan = readFile(repo, 'documentation/plans/new-plan.md');
    expect(newPlan).toContain('supersedes: documentation/_archive/plans/old-plan.md');
    expect(newPlan).toContain('related: [_archive/plans/old-plan.md, documentation/reference/keep.md]');
    // ADRs under decisions/** are never touched
    expect(readFile(repo, 'documentation/decisions/ADR-010-test.md')).toBe(adrContent);
  });

  test('repoints relative body links of a moved doc so they resolve from the archive', () => {
    const repo = makeRepo();
    const body = [
      '# Old',
      '',
      'See [ADR-011](../decisions/ADR-011-x.md) and ![chart](./img/chart.png "Chart").',
      'Anchored [ref](../reference/keep.md#usage), [sibling](other.md), [self](#top).',
      'External [site](https://example.com/a.md), [root](/documentation/x.md), [mail](mailto:a@b.c).',
      '',
      '```md',
      '[fenced](../decisions/ADR-011-x.md)',
      '```',
      '',
      '[def]: ../decisions/ADR-012-y.md',
      '',
    ].join('\n');
    write(
      repo,
      'documentation/brainstorms/old.md',
      makeDoc(
        { type: 'brainstorm', status: 'deprecated', review_trigger: '"on release"', created: '2026-01-01', last_updated: daysAgoIso(now, window + 1) },
        body,
      ),
    );

    applyArchive(repo, planArchive(repo, now), now);

    const moved = readFile(repo, 'documentation/_archive/brainstorms/old.md');
    expect(moved).toContain('[ADR-011](../../decisions/ADR-011-x.md)');
    expect(moved).toContain('![chart](../../brainstorms/img/chart.png "Chart")');
    expect(moved).toContain('[ref](../../reference/keep.md#usage)');
    expect(moved).toContain('[sibling](../../brainstorms/other.md)');
    expect(moved).toContain('[self](#top)');
    expect(moved).toContain('[site](https://example.com/a.md)');
    expect(moved).toContain('[root](/documentation/x.md)');
    expect(moved).toContain('[mail](mailto:a@b.c)');
    expect(moved).toContain('[fenced](../decisions/ADR-011-x.md)');
    expect(moved).toContain('[def]: ../../decisions/ADR-012-y.md');
  });

  test('link rebase keeps CRLF, footnotes, code spans, spaced <targets> and mixed fences intact', () => {
    const repo = makeRepo();
    const body = [
      'Inline [a](../decisions/A.md) and `[code](../decisions/A.md)` span.',
      'Spaced [s](<../reference/my doc.md>).',
      '[^1]: See the docs.',
      '[ref]: <../decisions/B.md> "Title"',
      '````md',
      '~~~',
      '[in-fence](../decisions/A.md)',
      '````',
      '[after](../decisions/C.md)',
      '',
    ].join('\r\n');
    write(
      repo,
      'documentation/brainstorms/crlf.md',
      makeDoc(
        { type: 'brainstorm', status: 'deprecated', review_trigger: '"on release"', created: '2026-01-01', last_updated: daysAgoIso(now, window + 1) },
        body,
      ),
    );

    applyArchive(repo, planArchive(repo, now), now);

    const moved = readFile(repo, 'documentation/_archive/brainstorms/crlf.md');
    expect(moved).toContain('Inline [a](../../decisions/A.md) and `[code](../decisions/A.md)` span.\r\n');
    expect(moved).toContain('Spaced [s](<../../reference/my doc.md>).\r\n');
    expect(moved).toContain('[^1]: See the docs.\r\n');
    expect(moved).toContain('[ref]: <../../decisions/B.md> "Title"\r\n');
    expect(moved).toContain('[in-fence](../decisions/A.md)\r\n');
    expect(moved).toContain('[after](../../decisions/C.md)\r\n');
  });

  test('leaves foreign root INDEX.md byte-identical and returns non-empty index_deltas', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 5);

    write(
      repo,
      'documentation/notes/stale.md',
      makeDoc({
        type: 'analysis',
        status: 'deprecated',
        review_trigger: '"on release"',
        created: '2026-01-01',
        last_updated: staleDate,
      }),
    );
    const foreignIndex = '# Custom Docs\n\n| File | Title |\n|---|---|\n| [stale](notes/stale.md) | Stale |\n';
    write(repo, 'documentation/INDEX.md', foreignIndex);

    const plan = planArchive(repo, now);
    const outcome = applyArchive(repo, plan, now);

    expect(outcome.moved).toEqual(['notes/stale.md']);
    expect(outcome.index_regenerated).toBe(false);
    expect(outcome.index_deltas.length).toBeGreaterThan(0);
    expect(JSON.stringify(outcome.index_deltas)).toContain('notes/stale.md');
    expect(readFile(repo, 'documentation/INDEX.md')).toBe(foreignIndex);
  });

  test.each([
    ['directory', 'src', 'readdirSync'],
    ['file', 'src/app.ts', 'readFileSync'],
  ] as const)('a %s the citation scan cannot read keeps the doc in place and is named', (_kind, unreadable, method) => {
    const repo = makeRepo();
    write(
      repo,
      'documentation/plans/old.md',
      makeDoc({ type: 'plan', status: 'deprecated', review_trigger: '"on release"', created: '2026-01-01', last_updated: daysAgoIso(now, window + 5) }),
    );
    write(repo, 'src/app.ts', '// See documentation/plans/old.md\n');
    const abs = path.join(repo, unreadable);
    const real = fs[method] as (...args: unknown[]) => unknown;
    const denied = spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
      if (String(args[0]) === abs) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return real(...args);
    }) as never);
    try {
      const plan = planArchive(repo, now);
      expect(plan.archivable).toEqual([]);
      expect(plan.skipped).toEqual([{ path: 'plans/old.md', reason: `citation scan could not read ${unreadable} (EACCES)` }]);
      expect(unreadNotice(plan)).toBe(`doc-curate: 1 doc(s) past the window not archived: citation scan could not read ${unreadable} (EACCES)`);
      expect(unreadNotice({ archivable: [], skipped: [] })).toBeNull();
    } finally {
      denied.mockRestore();
    }
  });

  test('dry run (planArchive) leaves the fixture tree byte-identical', () => {
    const repo = makeRepo();
    const staleDate = daysAgoIso(now, window + 5);
    const docContent = makeDoc({
      type: 'analysis',
      status: 'deprecated',
      review_trigger: '"on release"',
      created: '2026-01-01',
      last_updated: staleDate,
    });
    write(repo, 'documentation/notes/stale.md', docContent);
    const indexContent = renderRootIndexFile(null, path.join(repo, 'documentation'));
    write(repo, 'documentation/INDEX.md', indexContent);

    const plan = planArchive(repo, now);
    expect(plan.archivable).toHaveLength(1);
    expect(exists(repo, 'documentation/notes/stale.md')).toBe(true);
    expect(exists(repo, 'documentation/_archive/notes/stale.md')).toBe(false);
    expect(readFile(repo, 'documentation/notes/stale.md')).toBe(docContent);
    expect(readFile(repo, 'documentation/INDEX.md')).toBe(indexContent);
  });
});

describe('doc-curate with a consumer archive segment', () => {
  test('archives into the contract segment and treats it as excluded afterwards', () => {
    const repo = makeRepo();
    const now = new Date('2026-12-01T00:00:00Z');
    write(repo, 'documentation/schema/doc-contract.json', JSON.stringify({ schema_version: 1, archive: { segment: '_old', legacy_prefixes: [] } }));
    write(repo, 'documentation/notes/stale.md', makeDoc({ type: 'reference', status: 'deprecated', last_updated: daysAgoIso(now, BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days + 5) }));
    write(repo, 'documentation/_old/already.md', makeDoc({ type: 'reference', status: 'deprecated', last_updated: '2020-01-01' }));
    const plan = planArchive(repo, now);
    expect(plan.archivable.map((a) => a.to)).toEqual(['documentation/_old/notes/stale.md']);
    applyArchive(repo, plan, now);
    expect(exists(repo, 'documentation/_old/notes/stale.md')).toBe(true);
    expect(exists(repo, 'documentation/_archive/notes/stale.md')).toBe(false);
  });
});

describe('doc-curate refusals and reference rewrites', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const stale = daysAgoIso(now, BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days + 5);

  test('a repo without documentation plans nothing', () => {
    expect(planArchive(makeRepo(), now)).toEqual({ archivable: [], skipped: [] });
  });

  test('rewrites inline, scalar and listed related references', () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/old.md', '---\ntype: reference\nstatus: deprecated\nlast_updated: ' + stale + '\n---\n# Old\n');
    write(repo, 'documentation/reference/inline.md', '---\nrelated: [notes/old.md, other.md]\n---\n# A\n');
    write(repo, 'documentation/reference/scalar.md', '---\nrelated: notes/old.md\n---\n# B\n');
    write(repo, 'documentation/reference/listed.md', '---\nrelated:\n  - notes/old.md\ntitle: C\n---\n# C\n');
    applyArchive(repo, planArchive(repo, now), now);
    expect(readFile(repo, 'documentation/reference/inline.md')).toContain('related: [_archive/notes/old.md, other.md]');
    expect(readFile(repo, 'documentation/reference/scalar.md')).toContain('related: _archive/notes/old.md');
    expect(readFile(repo, 'documentation/reference/listed.md')).toContain('related:\n  - _archive/notes/old.md\ntitle: C');
  });

  test('stamps an archived doc that had no last_updated', () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/undated.md', '---\ntype: reference\nstatus: deprecated\n---\n# Undated\n');
    const item = { path: 'notes/undated.md', from: 'documentation/notes/undated.md', to: 'documentation/_archive/notes/undated.md' };
    applyArchive(repo, { archivable: [item], skipped: [] }, now);
    expect(readFile(repo, item.to)).toContain('status: archived\nlast_updated: 2026-12-01\n---');
  });

  test('skips a stale plan entry that is excluded, missing or already at its destination', () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/taken.md', 'x');
    write(repo, 'documentation/_archive/notes/taken.md', 'y');
    const item = (path_: string) => ({ path: path_, from: `documentation/${path_}`, to: `documentation/_archive/${path_}` });
    const outcome = applyArchive(
      repo,
      { archivable: [item('_archive/a.md'), item('notes/gone.md'), item('notes/taken.md')], skipped: [] },
      now,
    );
    expect(outcome.moved).toEqual([]);
    expect(outcome.skipped).toEqual([
      { path: '_archive/a.md', reason: 'excluded path cannot be archived' },
      { path: 'notes/gone.md', reason: 'source missing: documentation/notes/gone.md' },
      { path: 'notes/taken.md', reason: 'destination already exists: documentation/_archive/notes/taken.md' },
    ]);
    expect(readFile(repo, 'documentation/_archive/notes/taken.md')).toBe('y');
  });

  test('archiving a deprecated plan updates documentation/plans/INDEX.md when present (#4047)', () => {
    const repo = makeRepo();
    write(
      repo,
      'documentation/plans/old.md',
      makeDoc({ type: 'plan', summary: '"Old plan"', status: 'deprecated', review_trigger: '"on release"', created: '2026-01-01', last_updated: stale }),
    );
    write(
      repo,
      'documentation/plans/live.md',
      makeDoc({ type: 'plan', summary: '"Live plan"', status: 'current', review_trigger: '"on release"', created: '2026-01-01', last_updated: stale }),
    );
    const docsDir = path.join(repo, 'documentation');
    const plansSpec = SUBFOLDER_DOC_INDEXES[0]!;
    write(repo, plansSpec.repoPath, renderSubfolderIndexFile(null, docsDir, plansSpec));
    write(repo, 'documentation/INDEX.md', renderRootIndexFile(null, docsDir));

    const outcome = applyArchive(repo, planArchive(repo, now), now);
    expect(outcome.moved).toEqual(['plans/old.md']);
    expect(outcome.index_regenerated).toBe(true);
    expect(readFile(repo, 'documentation/plans/INDEX.md')).not.toContain('old.md');
    expect(readFile(repo, 'documentation/plans/INDEX.md')).toContain('| live.md |');
  });
});
