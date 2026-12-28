import { describe, expect, test } from 'bun:test';
import { entryOf, manifestOf } from './fixture.ts';
import type { LedgerEntry } from './ledger.ts';
import type { LoopManifest } from './manifest.ts';
import type { Side } from './bench.ts';
import { claimsInBody, verifyImprovementLoops, type LoopIo } from './verify.ts';

type World = {
  manifests?: LoopManifest[];
  headManifests?: LoopManifest[];
  added?: LedgerEntry[];
  values?: Record<string, [number, number]>;
  versions?: [string, string];
  guard?: number;
  nameStatus?: string;
};

const ioOf = (w: World): LoopIo & { measured: string[] } => {
  const manifests = w.manifests ?? [manifestOf()];
  const files: Record<Side, Map<string, string>> = { base: new Map(), head: new Map() };
  for (const m of manifests) files.base.set(`.blackhole/loops/${m.id}.json`, JSON.stringify(m));
  for (const m of w.headManifests ?? manifests) files.head.set(`.blackhole/loops/${m.id}.json`, JSON.stringify(m));
  for (const e of w.added ?? []) {
    const file = `.blackhole/metrics/${e.loop}.jsonl`;
    files.head.set(file, `${files.head.get(file) ?? ''}${JSON.stringify(e)}\n`);
  }
  const measured: string[] = [];
  return {
    measured,
    list: (side, dir) => [...files[side].keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
    read: (side, file) => files[side].get(file) ?? '',
    nameStatus: () => w.nameStatus ?? '',
    diff: () => '',
    measure: (side, m) => {
      measured.push(`${m.id}@${side}`);
      const at = side === 'base' ? 0 : 1;
      return { value: (w.values ?? { debt: [10, 7] })[m.id][at], method_version: (w.versions ?? ['1.0.0', '1.0.0'])[at] };
    },
    guard: () => w.guard ?? 0,
  };
};
const verify = (w: World, body: string | null = null) => verifyImprovementLoops(ioOf(w), body);

describe('verifyImprovementLoops', () => {
  test('passes a reproduced improvement and reports its numbers', () => {
    expect(verify({ added: [entryOf()] })).toEqual({
      ok: true, errors: [], gamed: [], rows: [{ loop: 'debt', before: 10, after: 7, delta: -3, verdict: 'pass' }],
    });
  });

  test('several kept changes of one loop are judged by their total gain', () => {
    const added = [entryOf({ before: 10, after: 8 }), entryOf({ verdict: 'discarded', before: 8, after: 9 }), entryOf({ before: 8, after: 5 })];
    expect(verify({ added, values: { debt: [10, 5] } }).ok).toBe(true);
    expect(verify({ added, values: { debt: [10, 7] } }).errors).toEqual(['debt: claimed 10 -> 5, re-measured 10 -> 7']);
  });

  test.each<[string, World, string]>([
    ['a gain that does not reproduce', { added: [entryOf()], values: { debt: [10, 9] } }, 're-measured gain 1 is below min_delta 2'],
    ['a kept line below min_delta', { added: [entryOf({ after: 9 })] }, 'kept with a gain of 1, below min_delta 2'],
    ['a red guard command', { manifests: [manifestOf({ guard_cmds: ['bun test'] })], added: [entryOf()], guard: 1 }, 'guard `bun test` exited 1'],
    [
      'a regressed guard metric',
      { manifests: [manifestOf({ guard_metrics: ['size'] }), manifestOf({ id: 'size' })], added: [entryOf()], values: { debt: [10, 7], size: [5, 6] } },
      'guard metric size regressed 5 -> 6',
    ],
    ['a metric whose method changed', { added: [entryOf()], versions: ['1.0.0', '2.0.0'] }, 'method_version 1.0.0 on base, 2.0.0 on head'],
    ['a line measured by another method', { added: [entryOf({ method_version: '0.9.0' })] }, 'claimed with method_version 0.9.0, re-measured with 1.0.0'],
    ['a loop with no manifest on base', { manifests: [], headManifests: [manifestOf()], added: [entryOf()] }, 'no manifest on base'],
    ['a line measured by another command', { added: [entryOf({ command_hash: 'x' })] }, 'command_hash is not that of metric_cmd'],
    ['a line of another scope_version', { added: [entryOf({ scope_version: 2 })] }, 'scope_version 2, manifest has 1'],
    ['a line of another initiative', { added: [entryOf({ initiative: 'x' })] }, 'initiative x, manifest has kpi'],
    ['an invalid manifest on head', { headManifests: [manifestOf({ runs: 2 })] }, 'runs must be an odd integer'],
  ])('fails %s', (_, world, message) => {
    const result = verify(world);
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain(message);
  });

  test('a guard that cannot run is reported with the other errors', () => {
    const io = { ...ioOf({ manifests: [manifestOf({ guard_cmds: ['x'] })], added: [entryOf()], values: { debt: [10, 9] } }), guard: () => { throw new Error('setup_cmd failed'); } };
    expect(verifyImprovementLoops(io, null).errors).toEqual(['debt: re-measured gain 1 is below min_delta 2', 'debt: guard `x` did not run: setup_cmd failed']);
  });

  test('a gamed diff fails without measuring anything', () => {
    const io = ioOf({ added: [entryOf()], nameStatus: 'M\tmetric.sh' });
    const result = verifyImprovementLoops(io, null);
    expect(result.gamed.map((g) => g.rule)).toEqual(['measure-changed']);
    expect(result.ok).toBe(false);
    expect(io.measured).toEqual([]);
  });

  test('the files that measure a guard metric are protected too', () => {
    const manifests = [manifestOf({ guard_metrics: ['size'] }), manifestOf({ id: 'size', metric_paths: ['size.sh'] })];
    expect(verify({ manifests, added: [entryOf()], nameStatus: 'M\tsize.sh' }).gamed.map((g) => g.path)).toEqual(['size.sh']);
  });

  test('a change that claims nothing may edit a manifest, and is not measured', () => {
    const io = ioOf({ headManifests: [manifestOf({ min_delta: 1, scope_version: 2 })], added: [entryOf({ verdict: 'discarded' })], nameStatus: 'M\t.blackhole/loops/debt.json' });
    expect(verifyImprovementLoops(io, 'No table.')).toEqual({ ok: true, errors: [], gamed: [], rows: [] });
    expect(io.measured).toEqual([]);
  });

  test('a repo with no loops passes', () => expect(verify({ manifests: [] }).ok).toBe(true));

  test('a missing guard metric manifest on base fails before running any measurement', () => {
    const io = ioOf({ manifests: [manifestOf({ guard_metrics: ['missing-guard'] })], added: [entryOf()] });
    const result = verifyImprovementLoops(io, null);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(['missing-guard: no manifest on base']);
    expect(io.measured).toEqual([]);
  });
});

describe('the PR body table', () => {
  const table = (...rows: string[]) => ['## KPIs', '| metric | before | after | delta | verdict |', '|---|---|---|---|---|', ...rows, '', '| debt | 1 | 0 | -1 | kept |'].join('\n');

  test('reads kept rows of the KPI table only', () => {
    expect(claimsInBody(table('| `debt` | 10 | 7 | -3 | kept |', '| debt | 7 | 7 | 0 | discarded |'))).toEqual(['debt|10|7|-3']);
  });
  test('matches a delta that carries float residue', () => {
    const added = [entryOf({ before: 0.3, after: 0.2 })];
    const manifests = [manifestOf({ min_delta: 0.1 })];
    expect(verify({ manifests, added, values: { debt: [0.3, 0.2] } }, table('| debt | 0.3 | 0.2 | -0.1 | kept |')).errors).toEqual([]);
  });
  test('must match the ledger both ways', () => {
    expect(verify({ added: [entryOf()] }, table('| debt | 10 | 7 | -3 | kept |')).ok).toBe(true);
    expect(verify({ added: [entryOf()] }, table('| debt | 10 | 1 | -9 | kept |')).errors).toEqual([
      'kept ledger line debt|10|7|-3 has no matching row in the PR body table',
      'PR body row debt|10|1|-9 has no matching kept ledger line',
    ]);
    expect(verify({}, table('| debt | 10 | 7 | -3 | kept |')).ok).toBe(false);
  });
});
