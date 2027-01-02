import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { GIT_REPO_ENV_VARS } from './git-env-guard.ts';
import { installStateFile, resolveArchiveRetention, validateStateWrite } from './state-write-guard.ts';
import { INITIATIVE_STATUSES, MILESTONE_STATUSES } from './campaign-status/queue.ts';
import { receiptId } from './wave-plan.ts';
import { syncQueue } from './forge-sync.ts';
import type { ForgeIssue, ForgePr } from './forge-adapter/types.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const scriptPath = path.join(root, 'scripts/lib/state-write-guard.ts');

async function runStateWriteGuardCli(args: string[]) {
  const proc = Bun.spawn({
    cmd: ['bun', 'run', scriptPath, ...args],
    stdout: 'pipe',
    stderr: 'pipe',
    cwd: root,
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

// Every CLI that writes state loads the guard, so what the guard imports is paid at each of their starts.
test('the guard loads no planner and no forge module', () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const loaded = new Set([scriptPath]);
  for (const file of loaded) {
    if (!file.endsWith('.ts')) continue; // a JSON import has no imports of its own and does not parse as TypeScript
    // scanImports leaves out `import type`, which costs nothing at run time.
    for (const { path: to } of transpiler.scanImports(fs.readFileSync(file, 'utf-8'))) {
      if (to.startsWith('.')) loaded.add(Bun.resolveSync(to, path.dirname(file)));
    }
  }
  const names = [...loaded].map((file) => path.relative(path.join(root, 'scripts'), file));
  expect(names).toContain('lib/wave-receipt.ts');
  expect(names.filter((name) => name.startsWith('lib/forge-adapter/') || ['lib/pareto-order.ts', 'lib/wave-plan.ts'].includes(name))).toEqual([]);
});

// Issue #489 regression: `jq empty <file>` exits 0 on a zero-byte file — it detects malformed
// JSON, not absent JSON. A heredoc-authored `jq` program that failed to compile left a 0-byte
// `.tmp` file (shell redirects truncate before the command runs); `jq empty` passed it, and the
// campaign's entire `queue.json` (98 issue entries) was atomically installed over with an empty
// file. `validateStateWrite` is the replacement guard: it rejects empty/structurally-degenerate
// output and refuses any write whose top-level entity count regresses versus the file it would
// replace, unless the caller explicitly declares the shrink.

describe('validateStateWrite', () => {
  test('rejects a zero-byte temp file — the exact incident jq empty cannot catch', () => {
    const dir = makeTempDir('state-guard-empty');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, '');

      const result = validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/empty|0 byte/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects malformed JSON (the one case jq empty does catch)', () => {
    const dir = makeTempDir('state-guard-malformed');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, '{ not valid json');

      const result = validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/JSON/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects a structurally-degenerate object missing the required entity key', () => {
    const dir = makeTempDir('state-guard-missing-key');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/issues/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('accepts a valid first write with no prior live file to compare against', () => {
    const dir = makeTempDir('state-guard-first-write');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {} }, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' });

      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects a 98-to-0 collapse against a live file (the incident\'s exact shape)', () => {
    const dir = makeTempDir('state-guard-collapse');
    try {
      const livePath = path.join(dir, 'queue.json');
      const entries: Record<string, unknown> = {};
      for (let i = 1; i <= 98; i++) entries[String(i)] = {};
      fs.writeFileSync(livePath, JSON.stringify({ issues: entries, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: {}, refreshed_at: '2026-08-10T00:05:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/collapse|zero/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects a 98-to-3 collapse against a live file — smaller regressions fail closed too', () => {
    const dir = makeTempDir('state-guard-partial-collapse');
    try {
      const livePath = path.join(dir, 'queue.json');
      const liveEntries: Record<string, unknown> = {};
      for (let i = 1; i <= 98; i++) liveEntries[String(i)] = {};
      fs.writeFileSync(livePath, JSON.stringify({ issues: liveEntries, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const tmpEntries: Record<string, unknown> = { '1': {}, '2': {}, '3': {} };
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: tmpEntries, refreshed_at: '2026-08-10T00:05:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/regress/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('accepts a non-regressing write (count grows) against a live file', () => {
    const dir = makeTempDir('state-guard-grow');
    try {
      const livePath = path.join(dir, 'queue.json');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { '1': {} }, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {}, '2': {} }, refreshed_at: '2026-08-10T00:05:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });

      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('allows an explicitly declared shrink (e.g. an issue removed) via the escape hatch', () => {
    const dir = makeTempDir('state-guard-declared-shrink');
    try {
      const livePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        livePath,
        JSON.stringify({ issues: { '1': {}, '2': {}, '3': {} }, refreshed_at: '2026-08-10T00:00:00.000Z' })
      );

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {}, '2': {} }, refreshed_at: '2026-08-10T00:05:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues', allowShrink: true });

      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('still rejects a full collapse to zero even with the escape hatch declared — a declared shrink is not a declared wipe', () => {
    const dir = makeTempDir('state-guard-declared-wipe');
    try {
      const livePath = path.join(dir, 'queue.json');
      const liveEntries: Record<string, unknown> = {};
      for (let i = 1; i <= 98; i++) liveEntries[String(i)] = {};
      fs.writeFileSync(livePath, JSON.stringify({ issues: liveEntries, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: {}, refreshed_at: '2026-08-10T00:05:00.000Z' }));

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues', allowShrink: true });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/zero|empty/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('treats a missing live file as a first write, not as a 0-entity baseline', () => {
    const dir = makeTempDir('state-guard-no-live');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {} }, refreshed_at: '2026-08-10T00:00:00.000Z' }));

      const result = validateStateWrite({
        tmpPath,
        livePath: path.join(dir, 'does-not-exist.json'),
        entityKey: 'issues',
      });

      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Issue #543 — `validateStateWrite` had zero call sites outside its own test and no CLI
// entrypoint, so `blackhole-state.md` § Write protocol could only cite a function name, not a
// runnable command. These tests pin the CLI wrapper's exit-code contract so a caller can branch
// on refusal (1) vs malformed usage (2) vs a passing validation (0).
describe('state-write-guard CLI', () => {
  test('exits 2 with a Usage message on malformed arguments (missing --entity-key)', async () => {
    const dir = makeTempDir('state-guard-cli-malformed-args');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {} } }));

      const result = await runStateWriteGuardCli(['--tmp', tmpPath]);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/Usage/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exits 1 and prints the refusal reason to stderr on a regressing write', async () => {
    const dir = makeTempDir('state-guard-cli-refusal');
    try {
      const livePath = path.join(dir, 'queue.json');
      const liveEntries: Record<string, unknown> = {};
      for (let i = 1; i <= 98; i++) liveEntries[String(i)] = {};
      fs.writeFileSync(livePath, JSON.stringify({ issues: liveEntries }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: {} }));

      const result = await runStateWriteGuardCli([
        '--tmp', tmpPath,
        '--live', livePath,
        '--entity-key', 'issues',
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/collapse|zero/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exits 0 on a passing validation with no live file to compare against', async () => {
    const dir = makeTempDir('state-guard-cli-accept');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {} } }));

      const result = await runStateWriteGuardCli(['--tmp', tmpPath, '--entity-key', 'issues']);

      expect(result.exitCode).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--allow-shrink threads through to the guard, accepting a declared shrink', async () => {
    const dir = makeTempDir('state-guard-cli-allow-shrink');
    try {
      const livePath = path.join(dir, 'queue.json');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { '1': {}, '2': {}, '3': {} } }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {}, '2': {} } }));

      const withoutFlag = await runStateWriteGuardCli([
        '--tmp', tmpPath,
        '--live', livePath,
        '--entity-key', 'issues',
      ]);
      expect(withoutFlag.exitCode).toBe(1);

      const withFlag = await runStateWriteGuardCli([
        '--tmp', tmpPath,
        '--live', livePath,
        '--entity-key', 'issues',
        '--allow-shrink',
      ]);
      expect(withFlag.exitCode).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Regression coverage: neither the hand-rolled `parseCliArgs` loop this guards against nor
  // any of its scripts/** siblings checks whether the token immediately following a flag is
  // itself another flag. `--entity-key --live <path>` silently binds `entityKey = '--live'`,
  // then resumes scanning past `<path>` without ever recognizing it as `--live`'s value — so
  // `--live` and its path are dropped entirely and the resulting error names the wrong flag.
  // Before the fix: entityKey mis-binds to the string '--live', the entity-count lookup then
  // fails on the wrong key, exit 1, stderr says `"--live" key` is missing.
  // After adopting scripts/lib/argv-flags.ts's parseFlags: a flag immediately followed by
  // another flag name binds boolean `true` instead of swallowing the next flag's name, so
  // `--entity-key` is left with no string value at all, and the CLI takes its ordinary
  // missing-required-flag path (exit 2, Usage message) rather than proceeding with a corrupted
  // key.
  test('BUG #902: --entity-key immediately followed by --live must not swallow --live as its value', async () => {
    const dir = makeTempDir('state-guard-cli-mispairing');
    try {
      const livePath = path.join(dir, 'queue.json');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { '1': {} } }));

      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': {}, '2': {} } }));

      const result = await runStateWriteGuardCli([
        '--tmp', tmpPath,
        '--entity-key', '--live', livePath,
      ]);

      // Correct behavior: `--entity-key` got no string value (its would-be value was itself a
      // flag), so the CLI must fail on the ordinary missing-required-flag path — never on a
      // downstream lookup against the wrongly-bound key `--live`.
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/Usage/);
      expect(result.stderr).not.toMatch(/"--live" key/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Both documented call sites, exercised through every fail-closed case in
// `blackhole-state.md` § Write protocol: `queue.json` keys its entities by issue number under an
// object (`issues`), while `findings-ledger.json` holds them in an array (`findings`).
// `countEntities` branches on that shape, so each refusal must hold for both.
type EntityShape = {
  entityKey: 'issues' | 'findings';
  file: string;
  build: (n: number) => Record<string, unknown>;
  buildOtherContainer: (n: number) => Record<string, unknown>;
  liveKind: 'array' | 'object';
  tmpKind: 'array' | 'object';
};

const ENTITY_SHAPES: EntityShape[] = [
  {
    entityKey: 'issues',
    file: 'queue.json',
    build: (n) => ({ issues: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), {}])) }),
    buildOtherContainer: (n) => ({ issues: Array.from({ length: n }, () => ({})) }),
    liveKind: 'object',
    tmpKind: 'array',
  },
  {
    entityKey: 'findings',
    file: 'findings-ledger.json',
    build: (n) => ({ next_id: n + 1, findings: Array.from({ length: n }, (_, i) => ({ id: `F-${i + 1}` })) }),
    buildOtherContainer: (n) => ({ findings: Object.fromEntries(Array.from({ length: n }, (_, i) => [`F-${i + 1}`, {}])) }),
    liveKind: 'array',
    tmpKind: 'object',
  },
];

describe.each(ENTITY_SHAPES)('validateStateWrite — $entityKey ($file)', ({ entityKey, file, build, buildOtherContainer, liveKind, tmpKind }) => {
  function withFiles(tmpContent: string, liveContent: string | null, fn: (tmpPath: string, livePath: string) => void) {
    const dir = makeTempDir(`state-guard-${entityKey}`);
    try {
      const livePath = path.join(dir, file);
      const tmpPath = `${livePath}.tmp`;
      fs.writeFileSync(tmpPath, tmpContent);
      if (liveContent !== null) fs.writeFileSync(livePath, liveContent);
      fn(tmpPath, livePath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test('refuses a 0-byte tmp file even when a healthy live file exists', () => {
    withFiles('', JSON.stringify(build(5)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink: true });
      expect(result).toEqual({ ok: false, reason: expect.stringMatching(/empty \(0 bytes\)/) });
    });
  });

  test('refuses malformed JSON', () => {
    withFiles(`{ "${entityKey}": [`, JSON.stringify(build(5)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey });
      expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^malformed JSON/) });
    });
  });

  test('refuses a tmp file whose entity key is absent', () => {
    withFiles(JSON.stringify({ refreshed_at: '2026-09-23T00:00:00.000Z' }), null, (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`"${entityKey}" key`) });
    });
  });

  test('refuses a tmp file whose entity key holds a scalar instead of an object/array', () => {
    withFiles(JSON.stringify({ [entityKey]: 5 }), null, (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`"${entityKey}" key`) });
    });
  });

  test('refuses a shrink (5 → 4) without allowShrink', () => {
    withFiles(JSON.stringify(build(4)), JSON.stringify(build(5)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`${entityKey} count would regress from 5 to 4`) });
    });
  });

  test('permits the same shrink (5 → 4) with allowShrink', () => {
    withFiles(JSON.stringify(build(4)), JSON.stringify(build(5)), (tmpPath, livePath) => {
      expect(validateStateWrite({ tmpPath, livePath, entityKey, allowShrink: true })).toEqual({ ok: true });
    });
  });

  test('permits an equal-count rewrite without allowShrink', () => {
    withFiles(JSON.stringify(build(5)), JSON.stringify(build(5)), (tmpPath, livePath) => {
      expect(validateStateWrite({ tmpPath, livePath, entityKey })).toEqual({ ok: true });
    });
  });

  test('refuses a collapse to zero (5 → 0) even with allowShrink — a declared shrink is not a declared wipe', () => {
    withFiles(JSON.stringify(build(0)), JSON.stringify(build(5)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink: true });
      expect(result).toEqual({
        ok: false,
        reason: `${entityKey} count would collapse to zero (was 5) — refusing even with allowShrink`,
      });
    });
  });

  test('refuses a collapse to zero from a single entity (1 → 0) with allowShrink', () => {
    withFiles(JSON.stringify(build(0)), JSON.stringify(build(1)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink: true });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining('collapse to zero (was 1)') });
    });
  });

  test('permits 0 → 0 — an already-empty live file has nothing to collapse', () => {
    withFiles(JSON.stringify(build(0)), JSON.stringify(build(0)), (tmpPath, livePath) => {
      expect(validateStateWrite({ tmpPath, livePath, entityKey })).toEqual({ ok: true });
    });
  });

  test('refuses a same-count container type swap even with allowShrink', () => {
    withFiles(JSON.stringify(buildOtherContainer(5)), JSON.stringify(build(5)), (tmpPath, livePath) => {
      const result = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink: true });
      expect(result).toEqual({
        ok: false,
        reason: expect.stringMatching(new RegExp(`container type would change from ${liveKind} to ${tmpKind}`)),
      });
    });
  });

  test('permits a first write in either container type — no live baseline to compare', () => {
    withFiles(JSON.stringify(buildOtherContainer(2)), null, (tmpPath, livePath) => {
      expect(validateStateWrite({ tmpPath, livePath, entityKey })).toEqual({ ok: true });
    });
  });

  test('permits a write when the live file lacks the entity key — no baseline to regress against', () => {
    withFiles(JSON.stringify(build(1)), JSON.stringify({ refreshed_at: '2026-09-23T00:00:00.000Z' }), (tmpPath, livePath) => {
      expect(validateStateWrite({ tmpPath, livePath, entityKey })).toEqual({ ok: true });
    });
  });
});

describe.each(ENTITY_SHAPES)('state-write-guard CLI — $entityKey ($file)', ({ entityKey, file, build, buildOtherContainer }) => {
  test('exit-code contract: 0 on pass, 1 on each refusal, 2 on malformed usage', async () => {
    const dir = makeTempDir(`state-guard-cli-${entityKey}`);
    try {
      const livePath = path.join(dir, file);
      const tmpPath = `${livePath}.tmp`;
      fs.writeFileSync(livePath, JSON.stringify(build(3)));
      const run = (content: string, ...extra: string[]) => {
        fs.writeFileSync(tmpPath, content);
        return runStateWriteGuardCli(['--tmp', tmpPath, '--live', livePath, '--entity-key', entityKey, ...extra]);
      };

      expect((await run(JSON.stringify(build(4)))).exitCode).toBe(0);
      expect((await run(JSON.stringify(build(2)), '--allow-shrink')).exitCode).toBe(0);

      const empty = await run('');
      expect(empty.exitCode).toBe(1);
      expect(empty.stderr).toMatch(/0 bytes/);

      const malformed = await run('{');
      expect(malformed.exitCode).toBe(1);
      expect(malformed.stderr).toMatch(/malformed JSON/);

      const noKey = await run('{}');
      expect(noKey.exitCode).toBe(1);
      expect(noKey.stderr).toContain(`"${entityKey}" key`);

      const shrink = await run(JSON.stringify(build(2)));
      expect(shrink.exitCode).toBe(1);
      expect(shrink.stderr).toMatch(/regress from 3 to 2/);

      const wipe = await run(JSON.stringify(build(0)), '--allow-shrink');
      expect(wipe.exitCode).toBe(1);
      expect(wipe.stderr).toMatch(/collapse to zero \(was 3\)/);

      const swapped = await run(JSON.stringify(buildOtherContainer(3)));
      expect(swapped.exitCode).toBe(1);
      expect(swapped.stderr).toMatch(/container type would change/);

      const usage = await runStateWriteGuardCli(['--entity-key', entityKey]);
      expect(usage.exitCode).toBe(2);
      expect(usage.stderr).toMatch(/Usage/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('state-write-guard CLI — --check <file> validates an existing state file', () => {
  const check = async (name: string, content: string) => {
    const dir = makeTempDir('state-guard-check-');
    try {
      const file = path.join(dir, name);
      fs.writeFileSync(file, content);
      return await runStateWriteGuardCli(['--check', file]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('queue.json: exit 0 when valid, non-zero when empty or malformed', async () => {
    expect((await check('queue.json', JSON.stringify({ issues: {} }))).exitCode).toBe(0);
    const empty = await check('queue.json', '');
    expect(empty.exitCode).toBe(1);
    expect(empty.stderr).toMatch(/0 bytes/);
    expect((await check('queue.json', '{')).exitCode).toBe(1);
  });

  test('findings-ledger.json: exit 0 when valid, non-zero when the findings key is missing', async () => {
    expect((await check('findings-ledger.json', JSON.stringify({ findings: [] }))).exitCode).toBe(0);
    const noKey = await check('findings-ledger.json', '{}');
    expect(noKey.exitCode).toBe(1);
    expect(noKey.stderr).toContain('"findings" key');
  });

  test('findings-ledger.json: a routing id held twice is named on stderr with exit 0, and a clean ledger prints nothing', async () => {
    const ledger = (...ids: string[]) => JSON.stringify({ findings: [], next_routing_id: 3, routing_decisions: ids.map((id) => ({ id })) });
    const pair = await check('findings-ledger.json', ledger('R-00001', 'R-00001', 'R-00002'));
    expect(pair.exitCode).toBe(0);
    expect(pair.stderr).toContain('warning: routing_decisions id R-00001 is held by 2 rows');
    const clean = await check('findings-ledger.json', ledger('R-00001', 'R-00002'));
    expect(clean.exitCode).toBe(0);
    expect(clean.stderr).toBe('');
    const highCounter = await check('findings-ledger.json', JSON.stringify({ findings: [], next_routing_id: 50, routing_decisions: [{ id: 'R-1' }, { id: 'R-1' }] }));
    expect(highCounter.stderr).toContain('from R-00050 on');
  });

  test('a first write whose live file does not exist yet names a routing id held twice too', async () => {
    const dir = makeTempDir('state-guard-first');
    try {
      const tmp = path.join(dir, 'findings-ledger.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify({ findings: [], routing_decisions: [{ id: 'R-1' }, { id: 'R-1' }] }));
      const r = await runStateWriteGuardCli(['--tmp', tmp, '--live', path.join(dir, 'findings-ledger.json'), '--entity-key', 'findings']);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('warning: routing_decisions id R-00001 is held by 2 rows');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exit 2 on a file name that is neither queue.json nor findings-ledger.json', async () => {
    const r = await check('other.json', '{}');
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toMatch(/Usage/);
  });
});

const gitIn = (cwd: string, args: string[]) => {
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  const r = spawnSync(
    'git',
    ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf-8', env },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
};

/** A repo on `main` whose `origin` is a local bare repo already holding the initial commit. */
const initRepoWithOrigin = (dir: string): string => {
  const origin = makeTempDir('install-origin-');
  gitIn(origin, ['init', '-q', '--bare', '-b', 'main']);
  gitIn(dir, ['init', '-q', '-b', 'main']);
  gitIn(dir, ['remote', 'add', 'origin', origin]);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'init']);
  gitIn(dir, ['push', '-q', 'origin', 'main']);
  return origin;
};

describe('installStateFile — tracked state behind origin', () => {
  const trackedRepo = () => {
    const dir = makeTempDir('install-stale-');
    const origin = initRepoWithOrigin(dir);
    const stateDir = path.join(dir, '.blackhole');
    const archiveDir = path.join(stateDir, 'archive');
    const livePath = path.join(stateDir, 'queue.json');
    fs.mkdirSync(stateDir);
    fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
    gitIn(dir, ['add', '.blackhole']);
    gitIn(dir, ['commit', '-q', '-m', 'track state']);
    gitIn(dir, ['push', '-q', 'origin', 'main']);
    return { dir, origin, archiveDir, livePath };
  };
  const content = JSON.stringify({ issues: { 1: {}, 2: {} } });

  test('refuses when origin/main has newer .blackhole commits: live file, archive and tmp untouched', () => {
    const { dir, origin, archiveDir, livePath } = trackedRepo();
    const other = makeTempDir('install-other-');
    try {
      gitIn(other, ['clone', '-q', origin, '.']);
      fs.writeFileSync(path.join(other, '.blackhole', 'queue.json'), JSON.stringify({ issues: { 1: {}, 9: {} } }));
      gitIn(other, ['commit', '-q', '-am', 'advance state']);
      gitIn(other, ['push', '-q', 'origin', 'main']);

      const before = fs.readFileSync(livePath, 'utf-8');
      const result = installStateFile({ livePath, archiveDir, content, entityKey: 'issues' });
      expect(result.ok).toBe(false);
      const reason = (result as { reason: string }).reason;
      expect(reason).toContain('Refusing to write tracked .blackhole state');
      expect(reason).toContain('behind origin/main');
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(before);
      expect(fs.existsSync(archiveDir)).toBe(false);
      expect(fs.existsSync(`${livePath}.tmp`)).toBe(false);
    } finally {
      for (const d of [dir, origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('installs when the tracked repo is up to date with origin', () => {
    const { dir, origin, archiveDir, livePath } = trackedRepo();
    try {
      expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(content);
    } finally {
      for (const d of [dir, origin]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  const advanceOrigin = (origin: string) => {
    const other = makeTempDir('install-other-');
    gitIn(other, ['clone', '-q', origin, '.']);
    fs.writeFileSync(path.join(other, '.blackhole', 'queue.json'), JSON.stringify({ issues: { 1: {}, 9: {} } }));
    gitIn(other, ['commit', '-q', '-am', 'advance state']);
    gitIn(other, ['push', '-q', 'origin', 'main']);
    return other;
  };

  test('owner-decisions.json stays local-first while behind origin; other files stay refused', () => {
    const { dir, origin, archiveDir } = trackedRepo();
    const other = advanceOrigin(origin);
    try {
      const livePath = path.join(dir, '.blackhole', 'owner-decisions.json');
      const decisions = JSON.stringify({ decisions: [] });
      expect(installStateFile({ livePath, archiveDir, content: decisions, entityKey: 'decisions' })).toEqual({ ok: true });
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(decisions);
      const queue = installStateFile({ livePath: path.join(dir, '.blackhole', 'queue.json'), archiveDir, content, entityKey: 'issues' });
      expect(queue.ok).toBe(false);
    } finally {
      for (const d of [dir, origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('pending-decisions.json stays local-first while behind origin', () => {
    const { dir, origin, archiveDir } = trackedRepo();
    const other = advanceOrigin(origin);
    try {
      const livePath = path.join(dir, '.blackhole', 'pending-decisions.json');
      const pending = JSON.stringify({ decisions: [] });
      expect(installStateFile({ livePath, archiveDir, content: pending, entityKey: 'decisions' })).toEqual({ ok: true });
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(pending);
    } finally {
      for (const d of [dir, origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('a tracked state file is not written while config.json does not parse, since its target branch is unknown', () => {
    const { dir, origin, archiveDir, livePath } = trackedRepo();
    try {
      const before = fs.readFileSync(livePath, 'utf-8');
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), '{not json');
      const result = installStateFile({ livePath, archiveDir, content, entityKey: 'issues' });
      expect(result.ok).toBe(false);
      expect((result as { reason: string }).reason).toContain('Refusing to write tracked .blackhole state');
      expect((result as { reason: string }).reason).toContain('config.json');
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(before);
    } finally {
      for (const d of [dir, origin]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('config target_branch overrides the default branch', () => {
    const { dir, origin, archiveDir, livePath } = trackedRepo();
    const other = advanceOrigin(origin);
    try {
      const cfg = path.join(dir, '.blackhole', 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ target_branch: 'main' }));
      const behind = installStateFile({ livePath, archiveDir, content, entityKey: 'issues' });
      expect(behind.ok).toBe(false);
      expect((behind as { reason: string }).reason).toContain('behind origin/main');
      fs.writeFileSync(cfg, JSON.stringify({ target_branch: 'release-x' }));
      const overridden = installStateFile({ livePath, archiveDir, content, entityKey: 'issues' });
      expect(overridden.ok).toBe(false);
      expect((overridden as { reason: string }).reason).not.toContain('behind origin/main');
      expect((overridden as { reason: string }).reason).toContain('cannot verify it against');
    } finally {
      for (const d of [dir, origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('installs for a .blackhole outside any git repo, even while its config.json does not parse', () => {
    const dir = makeTempDir('install-nogit-');
    try {
      const stateDir = path.join(dir, '.blackhole');
      fs.mkdirSync(stateDir);
      fs.writeFileSync(path.join(stateDir, 'config.json'), '{not json');
      const livePath = path.join(stateDir, 'queue.json');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
      expect(installStateFile({ livePath, archiveDir: path.join(stateDir, 'archive'), content, entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('installStateFile', () => {
  const setup = () => {
    const dir = makeTempDir('install-state-');
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    fs.writeFileSync(livePath, JSON.stringify({ findings: [1, 2] }));
    return { dir, livePath, archiveDir };
  };

  test('snapshots the live file, installs the candidate, leaves no tmp', () => {
    const { dir, livePath, archiveDir } = setup();
    try {
      const content = JSON.stringify({ findings: [1, 2, 3] });
      expect(installStateFile({ livePath, archiveDir, content, entityKey: 'findings' })).toEqual({ ok: true });
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(content);
      expect(fs.existsSync(`${livePath}.tmp`)).toBe(false);
      const snaps = fs.readdirSync(archiveDir);
      expect(snaps).toHaveLength(1);
      expect(snaps[0]).toMatch(/^findings-ledger-.*\.json$/);
      expect(fs.readFileSync(path.join(archiveDir, snaps[0]), 'utf-8')).toBe(JSON.stringify({ findings: [1, 2] }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('refused candidate leaves live file untouched and removes tmp', () => {
    const { dir, livePath, archiveDir } = setup();
    try {
      const result = installStateFile({ livePath, archiveDir, content: '{}', entityKey: 'findings' });
      expect(result.ok).toBe(false);
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(JSON.stringify({ findings: [1, 2] }));
      expect(fs.existsSync(`${livePath}.tmp`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a first write (no live file yet) installs the candidate with no snapshot', () => {
    const dir = makeTempDir('install-state-first-');
    try {
      const livePath = path.join(dir, 'pending-decisions.json');
      const archiveDir = path.join(dir, 'archive');
      const content = JSON.stringify({ decisions: [{ id: 'PD-1' }] });
      expect(installStateFile({ livePath, archiveDir, content, entityKey: 'decisions' })).toEqual({ ok: true });
      expect(fs.readFileSync(livePath, 'utf-8')).toBe(content);
      expect(fs.readdirSync(archiveDir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateStateWrite — queue entry status and phase', () => {
  const check = (issues: Record<string, unknown>, entityKey = 'issues') => {
    const dir = makeTempDir('state-guard-enum');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ [entityKey]: issues }));
      return validateStateWrite({ tmpPath, livePath: null, entityKey });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('accepts every documented status and phase, and an entry that omits them', () => {
    expect(
      check({
        '1': { status: 'ready', phase: 'handle' },
        '2': { status: 'in-flight', phase: 'review' },
        '3': { status: 'blocked', phase: 'plan' },
        '4': { status: 'merged', phase: 'done' },
        '5': { status: 'closed', phase: 'implement' },
        '6': {},
      }),
    ).toEqual({ ok: true });
  });

  test('rejects an unknown status and names the entry and the valid values', () => {
    const result = check({ '7': { status: 'ready' }, '12': { status: 'in-review', phase: 'review' } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('#12');
    expect(result.reason).toContain('"in-review"');
    expect(result.reason).toContain('blocked, ready, in-flight, merged, closed');
    expect(result.reason).toContain('scripts/queue-migrate.ts');
  });

  test('rejects an unknown phase and names the valid values', () => {
    const result = check({ '3': { status: 'in-flight', phase: 'qa' } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain('phase "qa"');
    expect(result.reason).toContain('handle, plan, implement, review, done');
  });

  test('rejects a non-string status', () => {
    expect(check({ '3': { status: 1 } }).ok).toBe(false);
  });

  test('does not apply the queue enums to the findings ledger', () => {
    expect(check({ a: { status: 'deferred', phase: 'hunt' } }, 'findings')).toEqual({ ok: true });
  });

  test('the CLI exits 1 on an unknown status', async () => {
    const dir = makeTempDir('state-guard-enum-cli');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '4': { status: 'in-review' } } }));
      const { exitCode, stderr } = await runStateWriteGuardCli(['--tmp', tmpPath, '--entity-key', 'issues']);
      expect(exitCode).toBe(1);
      expect(stderr).toContain('in-review');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateStateWrite — issues keys must be issue numbers', () => {
  const check = (issues: Record<string, unknown>) => {
    const dir = makeTempDir('state-guard-issue-keys');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues }));
      return validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test.each(['0', 'abc', '01', '-3', '1.5'])('refuses object key %p and names it', (key) => {
    const result = check({ '1': {}, [key]: {} });
    expect(result).toEqual({ ok: false, reason: expect.stringContaining(JSON.stringify(key)) });
  });

  test('permits positive-integer keys', () => {
    expect(check({ '1': {}, '1639': {} })).toEqual({ ok: true });
  });

  test('does not apply to findings', () => {
    const dir = makeTempDir('state-guard-finding-keys');
    try {
      const tmpPath = path.join(dir, 'findings-ledger.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ findings: { abc: {} } }));
      expect(validateStateWrite({ tmpPath, livePath: null, entityKey: 'findings' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('installStateFile — archive snapshot retention', () => {
  const seed = (archiveDir: string, names: string[]) => {
    fs.mkdirSync(archiveDir, { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(archiveDir, name), '{}');
  };
  const queueSnaps = (archiveDir: string) => fs.readdirSync(archiveDir).filter((n) => n.startsWith('queue-') && n.endsWith('.json')).sort();
  const run = (env: string | undefined) => {
    const dir = makeTempDir('install-retention-');
    const livePath = path.join(dir, 'queue.json');
    const archiveDir = path.join(dir, 'archive');
    fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
    seed(archiveDir, [
      'queue-2020-01-01T00-00-00-000Z.json',
      'queue-2020-01-02T00-00-00-000Z.json',
      'queue-2020-01-03T00-00-00-000Z.json',
      'queue-2020-01-04T00-00-00-000Z.json',
    ]);
    const before = process.env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION;
    if (env === undefined) delete process.env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION;
    else process.env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION = env;
    try {
      const content = JSON.stringify({ issues: { 1: {}, 2: {} } });
      expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });
      return { dir, archiveDir, snaps: queueSnaps(archiveDir) };
    } finally {
      if (before === undefined) delete process.env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION;
      else process.env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION = before;
    }
  };

  test('default keeps exactly the newest two snapshots, including the one just taken', () => {
    const { dir, snaps } = run(undefined);
    try {
      expect(snaps).toHaveLength(2);
      expect(snaps[0]).toBe('queue-2020-01-04T00-00-00-000Z.json');
      expect(snaps[1] > snaps[0]).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('env override keeps that many snapshots', () => {
    const { dir, snaps } = run('3');
    try {
      expect(snaps).toHaveLength(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(['0', '-1', 'abc', '1.5', ''])('invalid retention %p falls back to 2', (value) => {
    expect(resolveArchiveRetention({ BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION: value })).toBe(2);
  });

  test('pruning queue snapshots leaves ledger snapshots and hook-events dirs alone', () => {
    const dir = makeTempDir('install-retention-other-');
    try {
      const livePath = path.join(dir, 'queue.json');
      const archiveDir = path.join(dir, 'archive');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
      seed(archiveDir, [
        'queue-2020-01-01T00-00-00-000Z.json',
        'queue-2020-01-02T00-00-00-000Z.json',
        'findings-ledger-2020-01-01T00-00-00-000Z.json',
        'queue-notes.txt',
      ]);
      fs.mkdirSync(path.join(archiveDir, 'hook-events-x'));
      installStateFile({ livePath, archiveDir, content: JSON.stringify({ issues: { 1: {}, 2: {} } }), entityKey: 'issues' });
      const left = fs.readdirSync(archiveDir);
      expect(left).toContain('findings-ledger-2020-01-01T00-00-00-000Z.json');
      expect(left).toContain('hook-events-x');
      expect(left).toContain('queue-notes.txt');
      expect(queueSnaps(archiveDir)).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a refused install still keeps the pre-mutation snapshot', () => {
    const dir = makeTempDir('install-retention-refused-');
    try {
      const livePath = path.join(dir, 'queue.json');
      const archiveDir = path.join(dir, 'archive');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
      seed(archiveDir, ['queue-2020-01-01T00-00-00-000Z.json', 'queue-2020-01-02T00-00-00-000Z.json']);
      expect(installStateFile({ livePath, archiveDir, content: '{}', entityKey: 'issues' }).ok).toBe(false);
      const snaps = queueSnaps(archiveDir);
      expect(snaps).toHaveLength(2);
      expect(fs.readFileSync(path.join(archiveDir, snaps[1]), 'utf-8')).toBe(JSON.stringify({ issues: { 1: {} } }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('git-tracked archive rotation', () => {
    const git = (cwd: string, args: string[]) => {
      const env = { ...process.env };
      for (const name of GIT_REPO_ENV_VARS) delete env[name];
      const r = spawnSync(
        'git',
        ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf-8', env },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
      return r.stdout;
    };

    const initRepo = (prefix: string) => {
      const dir = makeTempDir(prefix);
      initRepoWithOrigin(dir);
      const stateDir = path.join(dir, '.blackhole');
      const archiveDir = path.join(stateDir, 'archive');
      const livePath = path.join(stateDir, 'queue.json');
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.writeFileSync(livePath, JSON.stringify({ issues: { 1: {} } }));
      return { dir, stateDir, archiveDir, livePath };
    };

    test('stages tracked snapshot deletion with git rm and stages the new snapshot without unstaged deletions', () => {
      const { dir, archiveDir, livePath } = initRepo('install-git-tracked-');
      try {
        const oldSnap = 'queue-2020-01-01T00-00-00-000Z.json';
        const keepSnap = 'queue-2020-01-02T00-00-00-000Z.json';
        seed(archiveDir, [oldSnap, keepSnap]);
        git(dir, ['add', '.blackhole']);
        git(dir, ['commit', '-q', '-m', 'seed tracked archive']);

        const content = JSON.stringify({ issues: { 1: {}, 2: {} } });
        expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });

        const snaps = queueSnaps(archiveDir);
        expect(snaps).toHaveLength(2);
        expect(snaps[0]).toBe(keepSnap);
        const newestSnap = snaps[1];

        const statusLines = git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        // No unstaged deletion (` D`) for rotated snapshots.
        expect(statusLines.filter((line) => line.startsWith(' D') || line.startsWith('MD'))).toEqual([]);
        expect(statusLines).toContain(`D  .blackhole/archive/${oldSnap}`);
        expect(statusLines).toContain(`A  .blackhole/archive/${newestSnap}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('leaves untracked archive snapshots unstaged when no tracked snapshot is rotated', () => {
      const { dir, archiveDir, livePath } = initRepo('install-git-untracked-');
      try {
        git(dir, ['add', '.blackhole/queue.json']);
        git(dir, ['commit', '-q', '-m', 'seed live file only']);
        seed(archiveDir, ['queue-2020-01-01T00-00-00-000Z.json', 'queue-2020-01-02T00-00-00-000Z.json']);

        const content = JSON.stringify({ issues: { 1: {}, 2: {} } });
        expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });

        expect(queueSnaps(archiveDir)).toHaveLength(2);
        const statusLines = git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        expect(statusLines.some((line) => line.startsWith('A ') || line.startsWith('D '))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('handles mixed tracked and untracked rotated snapshots in one rotation', () => {
      const { dir, archiveDir, livePath } = initRepo('install-git-mixed-');
      try {
        const trackedOld = 'queue-2020-01-01T00-00-00-000Z.json';
        const untrackedOld = 'queue-2020-01-02T00-00-00-000Z.json';
        const trackedKeep = 'queue-2020-01-03T00-00-00-000Z.json';
        seed(archiveDir, [trackedOld, trackedKeep]);
        git(dir, ['add', '.blackhole']);
        git(dir, ['commit', '-q', '-m', 'seed tracked snapshots']);
        seed(archiveDir, [untrackedOld]);

        const content = JSON.stringify({ issues: { 1: {}, 2: {} } });
        expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });

        const snaps = queueSnaps(archiveDir);
        expect(snaps).toHaveLength(2);
        expect(snaps[0]).toBe(trackedKeep);
        expect(fs.existsSync(path.join(archiveDir, trackedOld))).toBe(false);
        expect(fs.existsSync(path.join(archiveDir, untrackedOld))).toBe(false);

        const statusLines = git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        expect(statusLines.filter((line) => line.startsWith(' D'))).toEqual([]);
        expect(statusLines).toContain(`D  .blackhole/archive/${trackedOld}`);
        expect(statusLines).toContain(`A  .blackhole/archive/${snaps[1]}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('ignores inherited GIT_DIR/GIT_WORK_TREE pointing elsewhere during tracked rotation', () => {
      const { dir, archiveDir, livePath } = initRepo('install-git-env-');
      const decoy = makeTempDir('install-git-decoy-');
      const prev = {
        GIT_DIR: process.env.GIT_DIR,
        GIT_WORK_TREE: process.env.GIT_WORK_TREE,
        GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
      };
      try {
        const oldSnap = 'queue-2020-01-01T00-00-00-000Z.json';
        const keepSnap = 'queue-2020-01-02T00-00-00-000Z.json';
        seed(archiveDir, [oldSnap, keepSnap]);
        git(dir, ['add', '.blackhole']);
        git(dir, ['commit', '-q', '-m', 'seed tracked archive']);

        process.env.GIT_DIR = path.join(decoy, 'nonexistent.git');
        process.env.GIT_WORK_TREE = decoy;
        process.env.GIT_INDEX_FILE = path.join(decoy, 'index');

        const content = JSON.stringify({ issues: { 1: {}, 2: {} } });
        expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });

        delete process.env.GIT_DIR;
        delete process.env.GIT_WORK_TREE;
        delete process.env.GIT_INDEX_FILE;

        const snaps = queueSnaps(archiveDir);
        const statusLines = git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        expect(statusLines.filter((line) => line.startsWith(' D'))).toEqual([]);
        expect(statusLines).toContain(`D  .blackhole/archive/${oldSnap}`);
        expect(statusLines).toContain(`A  .blackhole/archive/${snaps[1]}`);
      } finally {
        for (const [k, v] of Object.entries(prev)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(decoy, { recursive: true, force: true });
      }
    });

    test('consecutive uncommitted rotations and ignored archives leave no unstaged deletions or force-adds', () => {
      const { dir, archiveDir, livePath } = initRepo('install-git-consec-');
      try {
        const snap1 = 'queue-2020-01-01T00-00-00-000Z.json';
        const snap2 = 'queue-2020-01-02T00-00-00-000Z.json';
        seed(archiveDir, [snap1, snap2]);
        git(dir, ['add', '.blackhole']);
        git(dir, ['commit', '-q', '-m', 'seed tracked archive']);

        // Two consecutive writes without committing in between (second rotates a tracked+committed snap2)
        let tick = 0;
        const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
        expect(installStateFile({ livePath, archiveDir, content: JSON.stringify({ issues: { 1: {}, 2: {} } }), entityKey: 'issues', now: clock })).toEqual({ ok: true });
        const afterFirst = queueSnaps(archiveDir);
        const futureLive = JSON.stringify({ issues: { 1: {}, 2: {}, 3: {} } });
        expect(installStateFile({ livePath, archiveDir, content: futureLive, entityKey: 'issues', now: clock })).toEqual({ ok: true });
        const afterSecond = queueSnaps(archiveDir);
        expect(afterSecond).toEqual([
          'queue-2026-01-01T00-00-00-000Z.json',
          'queue-2026-01-01T00-00-01-000Z.json',
        ]);

        const statusLines = git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        expect(statusLines.filter((line) => line.startsWith(' D') || line.startsWith('AD'))).toEqual([]);
        expect(statusLines).toContain(`D  .blackhole/archive/${snap1}`);
        expect(statusLines).toContain(`D  .blackhole/archive/${snap2}`);
        expect(afterFirst).toHaveLength(2);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }

      // Ignored archive directory: never force-added even when git repo exists
      const ignored = initRepo('install-git-ignored-');
      try {
        fs.writeFileSync(path.join(ignored.dir, '.gitignore'), '.blackhole/archive/\n');
        git(ignored.dir, ['add', '.gitignore', '.blackhole/queue.json']);
        git(ignored.dir, ['commit', '-q', '-m', 'seed with ignored archive']);
        seed(ignored.archiveDir, ['queue-2020-01-01T00-00-00-000Z.json', 'queue-2020-01-02T00-00-00-000Z.json']);
        expect(
          installStateFile({
            livePath: ignored.livePath,
            archiveDir: ignored.archiveDir,
            content: JSON.stringify({ issues: { 1: {}, 2: {} } }),
            entityKey: 'issues',
          }),
        ).toEqual({ ok: true });
        const statusLines = git(ignored.dir, ['status', '--porcelain']).split('\n').filter(Boolean);
        expect(statusLines.some((line) => line.includes('.blackhole/archive/'))).toBe(false);
      } finally {
        fs.rmSync(ignored.dir, { recursive: true, force: true });
      }
    });
  });
});

describe('installStateFile with grouping fields', () => {
  const groupFields = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };

  test('a coherent group on every member, with milestone_plan_id, installs', () => {
    const dir = makeTempDir('install-group-fields-');
    try {
      const livePath = path.join(dir, 'queue.json');
      const archiveDir = path.join(dir, 'archive');
      fs.writeFileSync(livePath, JSON.stringify({ issues: { '11': { status: 'ready', phase: 'handle' }, '12': { status: 'ready', phase: 'handle' } } }));
      const entry = { status: 'ready', phase: 'handle', ...groupFields, milestone_plan_id: 'plan-10-m1' };
      const content = JSON.stringify({ issues: { '11': entry, '12': { ...entry } } });
      expect(installStateFile({ livePath, archiveDir, content, entityKey: 'issues' })).toEqual({ ok: true });
      expect(JSON.parse(fs.readFileSync(livePath, 'utf-8')).issues['11']).toEqual(entry);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateStateWrite — queue group coherence', () => {
  const groupFields = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };
  const check = (issues: Record<string, unknown>, live: Record<string, unknown> | null = null) => {
    const dir = makeTempDir('state-guard-group-');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues }));
      let livePath: string | null = null;
      if (live) {
        livePath = path.join(dir, 'queue.json');
        fs.writeFileSync(livePath, JSON.stringify({ issues: live }));
      }
      return validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const refusal = (issues: Record<string, unknown>, live: Record<string, unknown> | null = null): string => {
    const r = check(issues, live);
    return r.ok ? '' : r.reason;
  };

  test('a coherent group installs', () => {
    expect(check({ '11': { ...groupFields }, '12': { ...groupFields } })).toEqual({ ok: true });
  });

  test('a lead outside the members is refused', () => {
    const bad = { ...groupFields, group_lead: 13 };
    expect(refusal({ '11': bad, '12': bad })).toContain('group_lead 13 is not in group_members');
  });

  test('a one-member group is refused', () => {
    const solo = { group_id: 'grp-11', group_lead: 11, group_members: [11] };
    expect(refusal({ '11': solo })).toContain('2 or more members');
  });

  test('a mismatched group_id across members is refused', () => {
    expect(refusal({ '11': { ...groupFields }, '12': { ...groupFields, group_id: 'grp-other' } })).toContain('member #12 carries group_id "grp-other"');
  });

  test('a member missing from the queue, or without the group, is refused', () => {
    expect(refusal({ '11': { ...groupFields } })).toContain('member #12 is not in the queue');
    expect(refusal({ '11': { ...groupFields }, '12': {} })).toContain('member #12 carries group_id undefined');
  });

  test('a partial triple is refused naming what is absent', () => {
    expect(refusal({ '11': { group_id: 'grp-11' } })).toContain('group_lead, group_members absent');
  });

  test('a duplicate member is refused', () => {
    const dup = { ...groupFields, group_members: [11, 12, 12] };
    expect(refusal({ '11': dup, '12': dup })).toContain('duplicate');
  });

  test('an unchanged incoherent entry is refused too, the rule judges the written queue', () => {
    const lone = { group_id: 'grp-old' };
    expect(refusal({ '11': lone }, { '11': lone })).toContain('incoherent group');
  });

  test('a member that lost its group fields is refused, as is a dissolve of one member', () => {
    expect(refusal({ '11': { ...groupFields }, '12': {} })).toContain('member #12 carries group_id undefined');
    expect(refusal({ '11': { ...groupFields }, '12': { status: 'ready' } })).toContain('member #12 carries group_id undefined');
  });

  test('a coherent group identical to live still installs', () => {
    const grouped = { '11': { ...groupFields }, '12': { ...groupFields } };
    expect(refusal(grouped, grouped)).toBe('');
  });

  test('a member carrying another lead or another member list is refused naming the field and the member', () => {
    expect(refusal({ '11': { ...groupFields }, '12': { ...groupFields, group_lead: 12 } })).toMatch(/member #12 carries group_lead 12 .*differ from #11's/);
    expect(refusal({ '11': { ...groupFields }, '12': { ...groupFields, group_members: [11, 12, 13] } })).toMatch(/member #12 carries .*group_members.*differ from #11's/);
  });

  test('an entry carrying group fields without listing itself in group_members is refused', () => {
    expect(
      refusal({
        '11': { ...groupFields },
        '12': { ...groupFields },
        '13': { ...groupFields },
      }),
    ).toContain('entry #13 is not in group_members');
  });
});

describe('validateStateWrite ledger status enum', () => {
  const check = (candidate: unknown[], live: unknown[] | null) => {
    const dir = makeTempDir('state-guard-ledger-status-');
    try {
      const tmpPath = path.join(dir, 'findings-ledger.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ findings: candidate }));
      let livePath: string | null = null;
      if (live !== null) {
        livePath = path.join(dir, 'findings-ledger.json');
        fs.writeFileSync(livePath, JSON.stringify({ findings: live }));
      }
      return validateStateWrite({ tmpPath, livePath, entityKey: 'findings' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('regression for #1734: a new row with status "fixed" is refused with the valid values and --ledger remedy', () => {
    const result = check([{ id: 'F-1', status: 'fixed' }], [{ id: 'F-0', status: 'open' }]);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('"fixed"');
    expect(result.reason).toContain('valid values');
    expect(result.reason).toContain('F-1');
    expect(result.reason).toContain('--ledger');
  });

  test('null and non-string statuses are refused', () => {
    expect(check([{ id: 'F-1', status: null }], null).ok).toBe(false);
    expect(check([{ id: 'F-1', status: 5 }], null).ok).toBe(false);
  });

  test('an absent status passes', () => {
    expect(check([{ id: 'F-1' }], null).ok).toBe(true);
  });

  test.each(['open', 'fixed-in-pr', 'deferred', 'resolved', 'wrong', 'intentional', 'not-worth'])(
    'status %s is accepted',
    (status) => {
      expect(check([{ id: 'F-1', status, reason: 'one line' }], null).ok).toBe(true);
    },
  );

  test('a new row with verification_mode "static" is refused with the valid values and --ledger remedy', () => {
    const result = check([{ id: 'F-1', status: 'open', verification_mode: 'static' }], [{ id: 'F-0', status: 'open' }]);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('F-1');
    expect(result.reason).toContain('"static"');
    expect(result.reason).toContain('executed');
    expect(result.reason).toContain('--ledger');
  });

  test.each(['executed', 'reasoned'])('verification_mode %s is accepted', (verification_mode) => {
    expect(check([{ id: 'F-1', status: 'open', verification_mode }], null).ok).toBe(true);
  });

  test('an absent verification_mode passes', () => {
    expect(check([{ id: 'F-1', status: 'open' }], null).ok).toBe(true);
  });

  test('an unchanged legacy "static" verification_mode row passes', () => {
    const row = { id: 'F-1', status: 'open', verification_mode: 'static' };
    expect(check([row], [{ ...row }]).ok).toBe(true);
  });

  test('a changed row moving to an invalid verification_mode is refused', () => {
    const result = check(
      [{ id: 'F-1', status: 'open', verification_mode: 'static' }],
      [{ id: 'F-1', status: 'open', verification_mode: 'executed' }],
    );
    expect(result.ok).toBe(false);
  });

  test('null and non-string verification_mode values are refused', () => {
    expect(check([{ id: 'F-1', status: 'open', verification_mode: null }], null).ok).toBe(false);
    expect(check([{ id: 'F-1', status: 'open', verification_mode: 5 }], null).ok).toBe(false);
  });

  test('a new outcome row without a reason is refused, naming the row id', () => {
    const result = check([{ id: 'F-7', status: 'intentional' }], null);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('F-7');
    expect(result.reason).toContain('requires a non-empty single-line reason');
  });

  test('a new outcome row with a single-line reason is accepted', () => {
    expect(check([{ id: 'F-7', status: 'intentional', reason: 'by design' }], null).ok).toBe(true);
  });

  test('an untouched legacy reasonless outcome row passes', () => {
    const row = { id: 'F-7', status: 'wrong' };
    expect(check([row], [{ ...row }]).ok).toBe(true);
  });

  test('resolution or notes without a reason is still refused', () => {
    expect(check([{ id: 'F-7', status: 'not-worth', resolution: 'x' }], null).ok).toBe(false);
    expect(check([{ id: 'F-8', status: 'wrong', notes: 'x' }], null).ok).toBe(false);
  });

  test.each(['', '   ', 'two\nlines', 5])('an outcome row with reason %j is refused', (reason) => {
    expect(check([{ id: 'F-7', status: 'wrong', reason }], null).ok).toBe(false);
  });

  test('an existing row changing to an outcome status without a reason is refused', () => {
    expect(check([{ id: 'F-7', status: 'wrong' }], [{ id: 'F-7', status: 'open' }]).ok).toBe(false);
  });

  test('a legacy status identical to the live row with the same id passes', () => {
    expect(check([{ id: 'F-1', status: 'archived' }], [{ id: 'F-1', status: 'archived' }]).ok).toBe(true);
    expect(check([{ id: 'F-1', status: 'fixed' }], [{ id: 'F-1', status: 'fixed' }]).ok).toBe(true);
  });

  test('a legacy status changed to a different out-of-enum value, or without a live row, is refused', () => {
    expect(check([{ id: 'F-1', status: 'retracted' }], [{ id: 'F-1', status: 'archived' }]).ok).toBe(false);
    expect(check([{ id: 'F-2', status: 'archived' }], [{ id: 'F-1', status: 'archived' }]).ok).toBe(false);
  });

  test('queue entity behavior is unchanged', () => {
    const dir = makeTempDir('state-guard-queue-unchanged-');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '1': { status: 'ready', phase: 'handle' } } }));
      expect(validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' }).ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI exits 1 on a new fixed status and 0 on an unchanged legacy one', async () => {
    const dir = makeTempDir('state-guard-ledger-cli-');
    try {
      const tmp = path.join(dir, 'tmp.json');
      const live = path.join(dir, 'live.json');
      fs.writeFileSync(live, JSON.stringify({ findings: [{ id: 'F-1', status: 'archived' }] }));
      fs.writeFileSync(tmp, JSON.stringify({ findings: [{ id: 'F-1', status: 'archived' }, { id: 'F-2', status: 'fixed' }] }));
      const bad = await runStateWriteGuardCli(['--tmp', tmp, '--live', live, '--entity-key', 'findings']);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain('"fixed"');
      fs.writeFileSync(tmp, JSON.stringify({ findings: [{ id: 'F-1', status: 'archived' }] }));
      const ok = await runStateWriteGuardCli(['--tmp', tmp, '--live', live, '--entity-key', 'findings']);
      expect(ok.exitCode).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateStateWrite — ledger ids and next_id', () => {
  type Ledger = { next_id?: number; findings: Array<{ id?: unknown; status?: string }>; next_routing_id?: number; routing_decisions?: Array<{ id?: unknown }> };
  const check = (candidate: Ledger, live: Ledger | null) => {
    const dir = makeTempDir('state-guard-ledger-ids-');
    try {
      const tmpPath = path.join(dir, 'findings-ledger.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify(candidate));
      let livePath: string | null = null;
      if (live !== null) {
        livePath = path.join(dir, 'findings-ledger.json');
        fs.writeFileSync(livePath, JSON.stringify(live));
      }
      return validateStateWrite({ tmpPath, livePath, entityKey: 'findings', allowShrink: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const rows = (...ids: unknown[]) => ids.map((id) => ({ id, status: 'open' }));

  test('an append that bumps next_id passes', () => {
    expect(check({ next_id: 3, findings: rows('F-00001', 'F-00002') }, { next_id: 2, findings: rows('F-00001') })).toEqual({ ok: true });
  });

  test('regression for #2403: a new row at or above next_id is refused with the next_id remedy', () => {
    const result = check({ next_id: 2, findings: rows('F-00001', 'F-00002') }, { next_id: 2, findings: rows('F-00001') });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('F-00002');
    expect(result.reason).toContain('next_id 2');
    expect(result.reason).toContain('(3)');
  });

  test('regression for #2403: a new row reusing a live id is refused even when the id is below next_id', () => {
    const result = check({ next_id: 5, findings: rows('F-00001', 'F-00002', 'F-00002') }, { next_id: 5, findings: rows('F-00001', 'F-00002') });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('ledger id 2 is held by 2 rows');
  });

  test('numeric and F-NNNNN spellings of one id count as a duplicate', () => {
    expect(check({ next_id: 9, findings: rows('F-00007', 7) }, { next_id: 8, findings: rows('F-00007') }).ok).toBe(false);
  });

  test('legacy duplicates and a lagging next_id already in the live ledger stay writable', () => {
    const legacy = { next_id: 2, findings: rows('F-00001', 'F-00001', 'F-00005') };
    const edited = { ...legacy, findings: legacy.findings.map((r) => ({ ...r, status: 'deferred' })) };
    expect(check(edited, legacy)).toEqual({ ok: true });
  });

  test('without a live file, or without next_id, the id checks are skipped', () => {
    expect(check({ next_id: 1, findings: rows('F-00001', 'F-00001') }, null)).toEqual({ ok: true });
    expect(check({ findings: rows('F-00001', 'F-00009') }, { findings: rows('F-00001') })).toEqual({ ok: true });
  });

  test('rows without an id or with a non-numeric id are never refused for next_id', () => {
    expect(check({ next_id: 2, findings: [...rows('F-00001'), { status: 'open' }, ...rows('legacy-x')] }, { next_id: 2, findings: rows('F-00001') })).toEqual({ ok: true });
  });

  const routed = (...ids: unknown[]): Ledger => ({ next_id: 1, next_routing_id: 9, findings: [], routing_decisions: ids.map((id) => ({ id })) });

  test('a routing decision that reuses a live id is refused, whatever the spelling of the id', () => {
    for (const reused of ['R-00002', 'R-2', 2]) {
      const result = check(routed('R-00001', 'R-00002', reused), routed('R-00001', 'R-00002'));
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('routing_decisions id R-00002 is held by 2 rows');
      expect(result.reason).toContain('next_routing_id');
    }
  });

  test('a routing decision with its own id passes, and so does a write to a ledger that already holds a pair', () => {
    expect(check(routed('R-00001', 'R-00002'), routed('R-00001'))).toEqual({ ok: true });
    expect(check(routed('R-00001', 'R-00001', 'R-00002'), routed('R-00001', 'R-00001'))).toEqual({ ok: true });
    expect(check(routed('R-00001', 'R-00001', 'R-00001'), routed('R-00001', 'R-00001')).ok).toBe(false);
    expect(check(routed('R-00001', undefined, undefined), routed('R-00001'))).toEqual({ ok: true });
  });
});

describe('validateStateWrite — wave receipt binding (V-WAVE-02)', () => {
  type Unit = { id: string; step: string; chain: string[]; members?: number[] };
  const IMPLEMENT: Unit = { id: 'acme#42', step: 'implement', chain: ['plan', 'implement', 'review'] };
  const REVIEW_77: Unit = { id: 'acme#77', step: 'review', chain: ['review'] };

  const receiptOf = (units: Unit[]) => {
    const body = { inputs_digest: 'digest', units, actions: [], held: [] };
    return { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
  };

  type Setup = { live: Record<string, unknown>; candidate: Record<string, unknown>; receipt?: ReturnType<typeof receiptOf> };
  const withQueue = <T,>({ live, candidate, receipt }: Setup, fn: (paths: { tmpPath: string; livePath: string }) => T): T => {
    const dir = makeTempDir('state-guard-receipt');
    try {
      const livePath = path.join(dir, 'queue.json');
      const tmpPath = `${livePath}.tmp`;
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme' }));
      fs.writeFileSync(livePath, JSON.stringify({ issues: live }));
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: candidate }));
      if (receipt) fs.writeFileSync(path.join(dir, 'wave-receipt.json'), JSON.stringify(receipt));
      const out = fn({ tmpPath, livePath });
      // An async body keeps its fixture until it settles.
      if (out instanceof Promise) return out.finally(() => fs.rmSync(dir, { recursive: true, force: true })) as T;
      fs.rmSync(dir, { recursive: true, force: true });
      return out;
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  };
  const verdict = (setup: Setup) => withQueue(setup, ({ tmpPath, livePath }) => validateStateWrite({ tmpPath, livePath, entityKey: 'issues' }));
  const reasonOf = (setup: Setup): string => {
    const result = verdict(setup);
    return result.ok ? '' : result.reason;
  };

  const ready = { '42': { status: 'ready', phase: 'implement' } };
  const flying = { '42': { status: 'in-flight', phase: 'implement' } };
  const stamp = (receipt_id: string) => ({ receipt_id, role: 'implementer', step: 'implement', at: '2026-12-04T00:00:01.000Z' });

  test('turning in-flight with no receipt file is refused naming the remedy, and the CLI exits 1', async () => {
    const setup: Setup = { live: ready, candidate: flying };
    expect(verdict(setup).ok).toBe(false);
    expect(reasonOf(setup)).toContain('wave-plan.ts check');
    const exitCode = await withQueue(setup, async ({ tmpPath, livePath }) => (await runStateWriteGuardCli(['--tmp', tmpPath, '--live', livePath, '--entity-key', 'issues'])).exitCode);
    expect(exitCode).toBe(1);
  });

  test('a config.json that does not parse refuses a bound transition by name instead of throwing', () => {
    const result = withQueue({ live: ready, candidate: flying, receipt: receiptOf([IMPLEMENT]) }, ({ tmpPath, livePath }) => {
      fs.writeFileSync(path.join(path.dirname(livePath), 'config.json'), '{not json');
      return validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });
    });
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toContain('config.json');
  });

  test('turning in-flight is accepted when the receipt holds the unit, and refused when it holds another', () => {
    expect(verdict({ live: ready, candidate: flying, receipt: receiptOf([IMPLEMENT]) })).toEqual({ ok: true });
    expect(reasonOf({ live: ready, candidate: flying, receipt: receiptOf([REVIEW_77]) })).toContain('holds no unit acme#42');
  });

  test('a non-lead group member turns in-flight on the lead unit receipt, and is refused when absent from its members', () => {
    const group = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };
    const queue = (status: string) => ({ '11': { status: 'ready', phase: 'implement', ...group }, '12': { status, phase: 'implement', ...group } });
    const lead = (members: number[]): Unit => ({ id: 'acme#11', step: 'implement', chain: ['plan', 'implement', 'review'], members });
    expect(verdict({ live: queue('ready'), candidate: queue('in-flight'), receipt: receiptOf([lead([11, 12])]) })).toEqual({ ok: true });
    expect(reasonOf({ live: queue('ready'), candidate: queue('in-flight'), receipt: receiptOf([lead([11, 13])]) })).toContain('turns in-flight without the wave receipt');
    expect(reasonOf({ live: queue('ready'), candidate: queue('in-flight'), receipt: receiptOf([lead([11, 12, 13])]) })).toContain('turns in-flight without the wave receipt');
  });

  describe('grouped non-lead members', () => {
    const group = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };
    const queue = (status: string, extra: Record<string, unknown> = {}) => ({
      '11': { status: 'ready', phase: 'implement', ...group },
      '12': { status, phase: 'implement', ...group, ...extra },
    });
    const lead = (members: number[]): Unit => ({ id: 'acme#11', step: 'implement', chain: ['plan', 'implement', 'review'], members });

    test('a non-lead gaining a dispatch stamp is refused, the stamp binds the member own unit only', () => {
      const receipt = receiptOf([lead([11, 12])]);
      const candidate = queue('in-flight', { dispatch: stamp(receipt.receipt_id) });
      expect(reasonOf({ live: queue('in-flight'), candidate, receipt })).toContain('gains a dispatch stamp without the wave receipt');
    });

    test('a non-lead turning in-flight is refused when the receipt has no unit for its lead', () => {
      expect(reasonOf({ live: queue('ready'), candidate: queue('in-flight'), receipt: receiptOf([REVIEW_77]) })).toContain('turns in-flight without the wave receipt');
    });

    test('a member naming itself as lead holds nothing on the lead unit', () => {
      const selfLed = { group_id: 'grp-11', group_lead: 12, group_members: [11, 12] };
      const at = (status: string) => ({ '11': { status: 'ready', phase: 'implement', ...selfLed }, '12': { status, phase: 'implement', ...selfLed } });
      expect(reasonOf({ live: at('ready'), candidate: at('in-flight'), receipt: receiptOf([lead([11, 12])]) })).toContain('turns in-flight without the wave receipt');
    });

    test('a receipt listing members out of order still authorizes the sorted group', () => {
      expect(verdict({ live: queue('ready'), candidate: queue('in-flight'), receipt: receiptOf([lead([12, 11])]) })).toEqual({ ok: true });
    });
  });

  test('a stamp the receipt does not hold, or with another receipt_id, is refused; a matching one passes', () => {
    const receipt = receiptOf([REVIEW_77]);
    const gained = (r: typeof receipt, id: string): Setup => ({ live: flying, candidate: { '42': { ...flying['42'], dispatch: stamp(id) } }, receipt: r });
    expect(reasonOf(gained(receipt, receipt.receipt_id))).toContain('role implementer step implement');
    const matching = receiptOf([IMPLEMENT]);
    expect(verdict(gained(matching, matching.receipt_id))).toEqual({ ok: true });
    expect(reasonOf(gained(matching, 'someone-else'))).toContain('is not the receipt');
  });

  test('#2941 rewriting an existing dispatch stamp without a matching receipt is refused', () => {
    const stamped = { '42': { ...flying['42'], dispatch: stamp('earlier-wave') } };
    const candidate = { '42': { ...flying['42'], dispatch: stamp('forged') } };
    expect(reasonOf({ live: stamped, candidate, receipt: receiptOf([IMPLEMENT]) })).toContain('is not the receipt');
    expect(reasonOf({ live: stamped, candidate })).toContain('gains a dispatch stamp without the wave receipt');
  });

  test('a stamp for a role the unit step does not allow is refused', () => {
    const receipt = receiptOf([IMPLEMENT]);
    const candidate = { '42': { ...flying['42'], dispatch: { ...stamp(receipt.receipt_id), role: 'reviewer' } } };
    expect(reasonOf({ live: flying, candidate, receipt })).toContain('role reviewer');
  });

  test('a phase change while in-flight needs the receipt or a live stamp', () => {
    const toReview = { '42': { status: 'in-flight', phase: 'review' } };
    expect(reasonOf({ live: flying, candidate: toReview, receipt: receiptOf([REVIEW_77]) })).toContain('changes phase implement to review');
    expect(reasonOf({ live: flying, candidate: toReview })).toContain('wave-plan.ts check');
    const stamped = { '42': { ...flying['42'], dispatch: stamp('earlier-wave') } };
    expect(verdict({ live: stamped, candidate: { '42': { ...stamped['42'], phase: 'review' } } })).toEqual({ ok: true });
    expect(verdict({ live: flying, candidate: toReview, receipt: receiptOf([IMPLEMENT]) })).toEqual({ ok: true });
  });

  test('an edited receipt (approved set changed, id kept) is refused', () => {
    const receipt = receiptOf([REVIEW_77]);
    const edited = { ...receipt, units: [...receipt.units, IMPLEMENT] };
    expect(reasonOf({ live: ready, candidate: flying, receipt: edited })).toContain('receipt_id does not match');
  });

  test('a live in-flight entry that is unchanged passes with no receipt', () => {
    expect(verdict({ live: flying, candidate: flying })).toEqual({ ok: true });
  });

  test('a legacy status remapped to in-flight is not a bound transition', () => {
    expect(verdict({ live: { '42': { status: 'in-review', phase: 'review' } }, candidate: { '42': { status: 'in-flight', phase: 'review' } } })).toEqual({ ok: true });
  });

  test('clearing a stamp and leaving in-flight are never bound', () => {
    const stamped = { '42': { ...flying['42'], dispatch: stamp('earlier-wave') } };
    expect(verdict({ live: stamped, candidate: { '42': { status: 'merged', phase: 'done' } } })).toEqual({ ok: true });
    expect(verdict({ live: stamped, candidate: flying })).toEqual({ ok: true });
  });

  test('a first write with no live file needs no receipt, even for an in-flight entry or a stamp', () => {
    const dir = makeTempDir('state-guard-first-write');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: { '42': { ...flying['42'], dispatch: stamp('any') } } }));
      expect(validateStateWrite({ tmpPath, livePath: path.join(dir, 'queue.json'), entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a forge-sync advance (unstamped in-flight implement to review, gaining only its own pr) passes with no receipt', () => {
    expect(verdict({ live: { '42': { ...flying['42'], title: 't', pr: null } }, candidate: { '42': { status: 'in-flight', phase: 'review', title: 't', pr: 7 } } })).toEqual({ ok: true });
    expect(verdict({ live: flying, candidate: { '42': { status: 'in-flight', phase: 'review', pr: 7 } } })).toEqual({ ok: true });
    expect(verdict({ live: flying, candidate: { '42': { status: 'in-flight', phase: 'review', pr: 7, pr_facts: { state: 'OPEN' } } } })).toEqual({ ok: true });
  });

  test('a forge-sync advance may bring the review state of the pull request, or reset the one of an earlier pull request', () => {
    const last_review = { status: 'approved', head_sha: 'abc', at: '2026-12-04T00:00:00.000Z' };
    const linked = { status: 'in-flight', phase: 'review', pr: 7 };
    expect(verdict({ live: flying, candidate: { '42': { ...linked, last_review, review_iteration: 1 } } })).toEqual({ ok: true });
    expect(verdict({ live: { '42': { ...flying['42'], last_review, review_iteration: 2 } }, candidate: { '42': { ...linked, review_iteration: 0 } } })).toEqual({ ok: true });
    expect(verdict({ live: { '42': { ...flying['42'], ci_watch: { pr: 3, head: 'abc' } } }, candidate: { '42': linked } })).toEqual({ ok: true });
    // Without the link it is no advance.
    expect(verdict({ live: flying, candidate: { '42': { status: 'in-flight', phase: 'review', last_review } } }).ok).toBe(false);
  });

  test('#2956 a forge-sync advance tolerates landed_deps recorded in the same write', () => {
    expect(verdict({ live: flying, candidate: { '42': { status: 'in-flight', phase: 'review', pr: 7, landed_deps: [5] } } })).toEqual({ ok: true });
  });

  test('a forge-sync advance also tolerates reconcile field rewrites (e.g. labels) in the same write', () => {
    expect(
      verdict({
        live: { '42': { ...flying['42'], labels: ['kind/bug'] } },
        candidate: { '42': { status: 'in-flight', phase: 'review', pr: 7, labels: ['kind/bug', 'pareto:P2'] } },
      }),
    ).toEqual({ ok: true });
    expect(
      verdict({
        live: { '42': { ...flying['42'], title: 'old', milestone: null, size: 'xs', ac_count: 0, depends_on: [] } },
        candidate: {
          '42': {
            status: 'in-flight',
            phase: 'review',
            pr: 7,
            title: 'new title',
            milestone: 'v1.0',
            size: 's',
            ac_count: 2,
            depends_on: [41],
          },
        },
      }),
    ).toEqual({ ok: true });
  });

  test('a sync that links the pull request and finds every forge-derived field changed passes the guard', () => {
    const issue = (over: Partial<ForgeIssue>): ForgeIssue => ({ number: 42, title: 'old', body: 'See src/a.ts', labels: [], milestone: null, state: 'OPEN', authorAssociation: 'OWNER', ...over });
    const pr: ForgePr = { number: 7, title: 'fix', body: 'Closes #42', headRefName: 'blackhole/issue-42', labels: ['needs-chef'], state: 'OPEN', mergedAt: null };
    const sync = (queue: Parameters<typeof syncQueue>[0]['queue'], issues: ForgeIssue[], prs: ForgePr[]) =>
      syncQueue({ queue, issues, prs, scope: { auditLabels: ['audit'] }, config: {}, now: '2026-12-04T00:00:00.000Z' }).queue;

    const queued = sync(null, [issue({})], []);
    const live = { '42': { ...queued.issues['42'], ...flying['42'], notes: null } };
    const edited = issue({
      title: 'new',
      body: 'Edit src/b.ts\n\n- [ ] works\n\nDepends on #41\nPart of #40\n\nPareto: gain=5 effort=2 priority=45',
      labels: [{ name: 'audit' }, { name: 'size:s' }],
      milestone: { title: 'v1' },
    });
    const dependency = issue({ number: 41, state: 'CLOSED' });
    const candidate = sync({ ...queued, issues: live }, [edited, dependency], [pr]).issues;

    const [before, after] = [live['42'], candidate['42']] as Record<string, unknown>[];
    const changed = Object.keys(after).filter((key) => !Bun.deepEquals(after[key], before[key]));
    expect(changed.sort()).toEqual(
      ['ac_count', 'depends_on', 'epic_parent', 'kind', 'labels', 'landed_deps', 'milestone', 'notes', 'pareto', 'phase', 'pr', 'pr_facts', 'size', 'title', 'touch_paths', 'touch_paths_stamp'],
    );
    expect(verdict({ live, candidate, receipt: receiptOf([REVIEW_77]) })).toEqual({ ok: true });
  });

  test('a sync that accepts an issue already in flight, holds it when its text changes and takes it back passes the guard', () => {
    const row = (body: string): ForgeIssue => ({ number: 42, title: 'old', body, labels: [], milestone: null, state: 'OPEN', author: { login: 'someone' }, authorAssociation: 'NONE' });
    const pr: ForgePr = { number: 7, title: 'fix', body: 'Closes #42', headRefName: 'blackhole/issue-42', state: 'OPEN', mergedAt: null };
    const steps: Array<[string, number[]]> = [['text', [42]], ['other text', []], ['other text', [42]]];
    let live: Record<string, unknown> = { '42': { ...flying['42'], notes: null } };
    const seen = steps.map(([body, accepted]) => {
      const queue = { issues: live } as Parameters<typeof syncQueue>[0]['queue'];
      const candidate = syncQueue({ queue, issues: [row(body)], prs: [pr], scope: {}, config: {}, now: '2026-12-04T00:00:00.000Z', accepted: new Set(accepted) }).queue.issues;
      expect(verdict({ live, candidate, receipt: receiptOf([REVIEW_77]) })).toEqual({ ok: true });
      live = candidate;
      return [candidate['42'].awaiting_acceptance === true, candidate['42'].pr];
    });
    expect(seen).toEqual([[false, 7], [true, 7], [false, 7]]);
  });

  test('an entry that waits for the owner to accept its issue may not be ready, in flight or dispatched', () => {
    const held = { status: 'blocked', phase: 'handle', awaiting_acceptance: true };
    expect(verdict({ live: { '42': held }, candidate: { '42': held } })).toEqual({ ok: true });
    for (const runs of [{ status: 'ready' }, { status: 'in-flight' }, { dispatch: { role: 'implementer' } }]) {
      const refused = verdict({ live: { '42': held }, candidate: { '42': { ...held, ...runs } } });
      expect(refused.ok).toBe(false);
      expect((refused as { reason: string }).reason).toContain('#42');
      expect((refused as { reason: string }).reason).toContain('awaiting_acceptance');
    }
  });

  test('of the notes, an advance may only set or clear the bare needs-chef hold', () => {
    const from = (notes: string | null) => ({ '42': { ...flying['42'], notes } });
    const to = (notes: string | null) => ({ '42': { status: 'in-flight', phase: 'review', pr: 7, notes } });
    expect(verdict({ live: from('auto-sync ingest'), candidate: to('needs-chef') })).toEqual({ ok: true });
    expect(verdict({ live: from('needs-chef'), candidate: to(null) })).toEqual({ ok: true });
    expect(verdict({ live: from(null), candidate: to('needs-chef: migrations') }).ok).toBe(false);
    expect(verdict({ live: from('waiting-on-trunk-fix'), candidate: to(null) }).ok).toBe(false);
    expect(verdict({ live: from('waiting-on-trunk-fix'), candidate: to('needs-chef') }).ok).toBe(false);
  });

  test('the same advance is bound when it changes anything outside advance and reconcile keys, or when pr was already set', () => {
    const toReview = { status: 'in-flight', phase: 'review', pr: 7 };
    expect(reasonOf({ live: flying, candidate: { '42': { ...toReview, notes: 'also edited' } } })).toContain('changes phase implement to review');
    expect(reasonOf({ live: { '42': { ...flying['42'], pr: 3 } }, candidate: { '42': toReview } })).toContain('changes phase implement to review');
    expect(reasonOf({ live: flying, candidate: { '42': { status: 'in-flight', phase: 'review' } } })).toContain('changes phase implement to review');
    expect(reasonOf({ live: flying, candidate: { '42': { ...toReview, route: { ui: true } } } })).toContain('changes phase implement to review');
  });

  test('a write with no bound transition needs no receipt', () => {
    expect(verdict({ live: ready, candidate: { '42': { ...ready['42'], notes: 'edited' }, '43': { status: 'ready', phase: 'handle' } } })).toEqual({ ok: true });
  });
});

describe('validateStateWrite — initiatives', () => {
  const ms = (over: Record<string, unknown> = {}) => ({ id: 'M1', issues: [11], status: 'pending', ...over });
  const ini = (over: Record<string, unknown> = {}, milestones: unknown = [ms()]) => ({
    topic: 'backlog',
    status: 'active',
    milestones,
    ...over,
  });
  const claimed = { status: 'ready', milestone: 'v1', initiative: 'burn', milestone_id: 'M1' };
  const valid = () => ({ issues: { '11': { ...claimed } }, initiatives: { burn: ini() } });

  const check = (doc: Record<string, unknown>, live: Record<string, unknown> | null = null) => {
    const dir = makeTempDir('state-guard-initiatives-');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify(doc));
      let livePath: string | null = null;
      if (live) {
        livePath = path.join(dir, 'queue.json');
        fs.writeFileSync(livePath, JSON.stringify(live));
      }
      return validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const refusal = (doc: Record<string, unknown>, live: Record<string, unknown> | null = null): string => {
    const r = check(doc, live);
    return r.ok ? '' : r.reason;
  };
  const withInitiatives = (initiatives: unknown, issues: Record<string, unknown> = { '11': { status: 'ready' } }) => ({ issues, initiatives });

  test('exports the status enums', () => {
    expect(INITIATIVE_STATUSES).toEqual(['proposed', 'active', 'paused', 'done']);
    expect(MILESTONE_STATUSES).toEqual(['pending', 'in-flight', 'merged', 'closed']);
  });

  test('a legacy queue with forge milestone titles and no initiatives is accepted', () => {
    expect(check({ issues: { '11': { status: 'ready', milestone: 'v1' }, '12': { status: 'ready', milestone: null } } })).toEqual({ ok: true });
  });

  test('a coherent section with matching entries is accepted on a first write and on a rewrite', () => {
    expect(check(valid())).toEqual({ ok: true });
    expect(check(valid(), valid())).toEqual({ ok: true });
  });

  test.each([
    ['not an object', withInitiatives([]), 'initiatives is not an object'],
    ['initiative not an object', withInitiatives({ burn: 'x' }), 'initiative "burn" is not an object'],
    ['missing topic', withInitiatives({ burn: ini({ topic: '' }) }), 'initiative "burn" topic is not a non-empty string'],
    ['bad initiative status', withInitiatives({ burn: ini({ status: 'weird' }) }), 'initiative "burn" status "weird"'],
    ['malformed brief', withInitiatives({ burn: ini({ brief: { non_goals: ['x'] } }) }), 'initiative "burn" brief has unknown field "non_goals"'],
    ['unknown stop rule', withInitiatives({ burn: ini({ stop_rules: { max_failures: 2 } }) }), 'initiative "burn" stop_rules has unknown rule "max_failures"'],
    ['paused without a reason', withInitiatives({ burn: ini({ status: 'paused' }) }), 'initiative "burn" pause_reason'],
    ['a pause reason while active', withInitiatives({ burn: ini({ pause_reason: 'x' }) }), 'initiative "burn" pause_reason'],
    ['bad resumed_at', withInitiatives({ burn: ini({ resumed_at: 'soon' }) }), 'initiative "burn" resumed_at is not a timestamp'],
    ['bad failed_prs', withInitiatives({ burn: ini({ failed_prs: [{ pr: 0, at: '2026-12-01T00:00:00Z' }] }) }), 'initiative "burn" failed_prs is not a list'],
    ['milestones not an array', withInitiatives({ burn: ini({}, {}) }), 'initiative "burn" milestones is not a non-empty array'],
    ['milestones empty', withInitiatives({ burn: ini({}, []) }), 'initiative "burn" milestones is not a non-empty array'],
    ['milestone not an object', withInitiatives({ burn: ini({}, ['x']) }), 'initiative "burn" milestone #1 is not an object'],
    ['empty milestone id', withInitiatives({ burn: ini({}, [ms({ id: '' })]) }), 'initiative "burn" milestone #1 id is not a non-empty string'],
    ['duplicate milestone id', withInitiatives({ burn: ini({}, [ms(), ms()]) }), 'initiative "burn" milestone "M1" id is duplicated'],
    ['bad milestone status', withInitiatives({ burn: ini({}, [ms({ status: 'x' })]) }), 'initiative "burn" milestone "M1" status "x"'],
    ['issues empty', withInitiatives({ burn: ini({}, [ms({ issues: [] })]) }), 'initiative "burn" milestone "M1" issues is not a non-empty array'],
    ['issues non-integer', withInitiatives({ burn: ini({}, [ms({ issues: [1.5] })]) }), 'initiative "burn" milestone "M1" issues has a non-positive-integer entry'],
    ['issues non-positive', withInitiatives({ burn: ini({}, [ms({ issues: [0] })]) }), 'initiative "burn" milestone "M1" issues has a non-positive-integer entry'],
    ['issues duplicated', withInitiatives({ burn: ini({}, [ms({ issues: [11, 11] })]) }), 'initiative "burn" milestone "M1" issues has a duplicate'],
    ['touch_paths not strings', withInitiatives({ burn: ini({}, [ms({ touch_paths: [1] })]) }), 'initiative "burn" milestone "M1" touch_paths is not an array of strings'],
    ['pr not a positive integer', withInitiatives({ burn: ini({}, [ms({ pr: -3 })]) }), 'initiative "burn" milestone "M1" pr is not a positive integer or null'],
    ['malformed drain', withInitiatives({ burn: ini({}, [ms({ drain: { hours: 24 } })]) }), 'initiative "burn" milestone "M1" drain has unknown field "hours"'],
  ])('a malformed section is refused: %s', (_name, doc, reason) => {
    expect(refusal(doc)).toContain(reason);
  });

  test('a null pr and a positive pr are accepted', () => {
    expect(check(withInitiatives({ burn: ini({}, [ms({ pr: null }), ms({ id: 'M2', pr: 7 })]) }))).toEqual({ ok: true });
  });

  test('depends_on naming a missing milestone, itself, or closing a cycle is refused', () => {
    const two = (a: unknown, b: unknown) => withInitiatives({ burn: ini({}, [ms({ depends_on: a }), ms({ id: 'M2', depends_on: b })]) });
    expect(refusal(two(['M9'], []))).toContain('initiative "burn" milestone "M1" depends_on names unknown milestone "M9"');
    expect(refusal(two(['M1'], []))).toContain('initiative "burn" milestone "M1" depends_on names itself');
    expect(refusal(two(['M2'], ['M1']))).toContain('initiative "burn" has a depends_on cycle');
    expect(check(two([], ['M1']))).toEqual({ ok: true });
  });

  test('an entry with exactly one initiative field is refused', () => {
    const only = (e: Record<string, unknown>) => ({ issues: { '11': { status: 'ready', ...e } }, initiatives: { burn: ini() } });
    expect(refusal(only({ initiative: 'burn' }))).toContain('queue entry #11 has initiative without milestone_id');
    expect(refusal(only({ milestone_id: 'M1' }))).toContain('queue entry #11 has milestone_id without initiative');
  });

  test('an entry naming a missing initiative, a missing milestone, or a milestone that omits it is refused', () => {
    const entry = (e: Record<string, unknown>) => ({ issues: { '11': { status: 'ready', ...e } }, initiatives: { burn: ini() } });
    expect(refusal(entry({ initiative: 'nope', milestone_id: 'M1' }))).toContain('queue entry #11 names unknown initiative "nope"');
    expect(refusal(entry({ initiative: 'burn', milestone_id: 'M9' }))).toContain('queue entry #11 names unknown milestone "M9" of initiative "burn"');
    expect(refusal({ issues: { '12': { status: 'ready', initiative: 'burn', milestone_id: 'M1' } }, initiatives: { burn: ini() } })).toContain(
      'queue entry #12 is not listed by milestone "M1" of initiative "burn"',
    );
  });

  test('an initiative field while the queue has no initiatives section is refused', () => {
    expect(refusal({ issues: { '11': { status: 'ready', initiative: 'burn', milestone_id: 'M1' } } })).toContain('queue entry #11 names initiative "burn" but the queue has no initiatives section');
  });

  test('a milestone listing an absent or unclaimed issue is accepted', () => {
    const doc = (issues: Record<string, unknown>) => ({ issues, initiatives: { burn: ini({}, [ms({ issues: [11, 12, 13] })]) } });
    expect(check(doc({ '11': { status: 'ready' } }))).toEqual({ ok: true });
    expect(check(doc({}))).toEqual({ ok: true });
  });

  test('an issue listed by two milestones of one initiative is accepted when the entry names either', () => {
    const initiatives = { burn: ini({}, [ms(), ms({ id: 'M2' })]) };
    for (const id of ['M1', 'M2']) {
      expect(check({ issues: { '11': { status: 'ready', initiative: 'burn', milestone_id: id } }, initiatives })).toEqual({ ok: true });
    }
  });

  test('an incoherent initiative identical to live is still refused', () => {
    const bad = withInitiatives({ burn: ini({ status: 'weird' }) });
    expect(refusal(bad, bad)).toContain('initiative "burn" status "weird"');
  });

  test('the CLI exits 1 with the reason on stderr for an incoherent initiative', async () => {
    const dir = makeTempDir('state-guard-cli-initiative');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify(withInitiatives({ burn: ini({ topic: '' }) })));
      const result = await runStateWriteGuardCli(['--tmp', tmpPath, '--entity-key', 'issues']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('initiative "burn" topic');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('state write guard — lifecycle moves', () => {
  const at = new Date('2026-12-23T08:00:00.000Z');
  const install = (live: Record<string, unknown>, candidate: Record<string, unknown>) => {
    const dir = makeTempDir('state-guard-lifecycle');
    try {
      const livePath = path.join(dir, 'queue.json');
      fs.writeFileSync(livePath, JSON.stringify(live));
      const result = installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: JSON.stringify(candidate), entityKey: 'issues', now: () => at });
      const log = path.join(dir, 'decisions.jsonl');
      return { result, after: JSON.parse(fs.readFileSync(livePath, 'utf-8')), log: fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('finished work cannot start again: the write is refused, the live file stays and the refusal is logged', () => {
    const live = { issues: { '42': { status: 'merged', phase: 'done' } } };
    const { result, after, log } = install(live, { issues: { '42': { status: 'ready', phase: 'handle' } } });
    expect(result).toMatchObject({ ok: false, reason: 'queue entry #42: status merged cannot become ready: merged is final' });
    expect(after).toEqual(live);
    expect(log).toMatchObject([{ ts: at.toISOString(), action: 'refuse', initiative_id: null, refs: { issues: [42] } }]);
  });

  test('a milestone goes back to pending when it is released, never once it merged', () => {
    const queue = (status: string) => ({ issues: { '42': { status: 'ready' } }, initiatives: { I: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [42], status }] } } });
    expect(install(queue('in-flight'), queue('pending')).result).toEqual({ ok: true });
    const { result, log } = install(queue('merged'), queue('pending'));
    expect(result.ok).toBe(false);
    expect(log).toMatchObject([{ action: 'refuse', initiative_id: 'I', refs: { issues: [42] } }]);
  });
});

test('a tracked snapshot is still deleted when git cannot record the removal', () => {
  const dir = makeTempDir('state-write-guard-locked-index');
  const origin = makeTempDir('state-write-guard-locked-origin');
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { env, encoding: 'utf-8' });
  try {
    const archiveDir = path.join(dir, '.blackhole', 'archive');
    const livePath = path.join(dir, '.blackhole', 'queue.json');
    const old = ['queue-2020-01-01T00-00-00-000Z.json', 'queue-2020-01-02T00-00-00-000Z.json'];
    fs.mkdirSync(archiveDir, { recursive: true });
    for (const name of old) fs.writeFileSync(path.join(archiveDir, name), '{}');
    fs.writeFileSync(livePath, JSON.stringify({ issues: { '1': {} } }));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'seed');
    git('init', '-q', '--bare', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(dir, '.git', 'index.lock'), '');

    const result = installStateFile({ livePath, archiveDir, content: JSON.stringify({ issues: { '1': {}, '2': {} } }), entityKey: 'issues' });

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(path.join(archiveDir, old[0]))).toBe(false);
    expect(fs.readdirSync(archiveDir).filter((n) => n.startsWith('queue-'))).toHaveLength(2);
  } finally {
    fs.rmSync(origin, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
