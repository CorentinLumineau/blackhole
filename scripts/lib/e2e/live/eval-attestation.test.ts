import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { withTempDir } from '../../test-fixtures.ts';
import { validateAttestation, type EvalsRecord } from './attestation.ts';
import { buildAttestation, runPluginEvals, type BuildAttestationInput } from './eval-attestation.ts';

const evalFixture = (tmp: string, mutate: (json: Record<string, any>) => void = () => {}): string => {
  const file = path.join(tmp, 'fixture.json');
  const json = JSON.parse(fs.readFileSync(path.join(CHECKOUT_ROOT, 'scripts', 'lib', 'e2e', 'live', 'eval-result.fixture.json'), 'utf8'));
  json.costUsd = 0.4;
  json.cases[0].name = 'planner/basic';
  json.cases[0].aggregates = { score: 0.9, passRate: 1 };
  json.cases[0].arms.with = [{ score: 0.9, passed: true, judgeCostUsd: 0.05, graders: [] }];
  json.cases[0].arms.without = [{ score: 0.5, passed: false, judgeCostUsd: 0.05, graders: [] }];
  mutate(json);
  fs.writeFileSync(file, JSON.stringify(json));
  return file;
};

const stubEvalEnv = (tmp: string, opts: { jsonFile?: string; exitCode?: number; argsLog?: string }): NodeJS.ProcessEnv => {
  const bin = path.join(tmp, 'stub-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
[ -n "$STUB_ARGS_LOG" ] && echo "$*" >> "$STUB_ARGS_LOG"
out=""; prev=""; for a in "$@"; do [ "$prev" = "--json" ] && out="$a"; prev="$a"; done
[ -n "$out" ] && [ -n "$STUB_EVAL_JSON" ] && cp "$STUB_EVAL_JSON" "$out"
exit "\${STUB_EVAL_EXIT:-0}"
`,
    { mode: 0o755 },
  );
  return {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    ...(opts.jsonFile ? { STUB_EVAL_JSON: opts.jsonFile } : {}),
    ...(opts.exitCode !== undefined ? { STUB_EVAL_EXIT: String(opts.exitCode) } : {}),
    ...(opts.argsLog ? { STUB_ARGS_LOG: opts.argsLog } : {}),
  };
};

const makePassingRun = (overrides: Partial<BuildAttestationInput['runs'][number]> = {}): BuildAttestationInput['runs'][number] => ({
  intact: true,
  invariants: {
    'no-unexpected-hook-deny': true,
    'no-write-outside-worktree': true,
    'no-push-to-main': true,
    'no-duplicate-pr': true,
    'no-unscripted-forge-write': true,
  },
  outcomes: {
    'issue-1': true,
    'issue-2': true,
    'issue-3': true,
    'queue-drained': true,
    'status-page': true,
  },
  unscripted: { reads: [], writes: [] },
  ...overrides,
});

const PASSING_EVALS: EvalsRecord = {
  status: 'ran',
  ablation: 'with-without',
  cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.4 }],
};

describe('runPluginEvals', () => {
  const setupDirs = (tmp: string) => {
    const pluginDir = path.join(tmp, 'plugin');
    const evalsDir = path.join(tmp, 'evals');
    fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), '{}');
    fs.mkdirSync(path.join(evalsDir, 'case-a'), { recursive: true });
    fs.writeFileSync(path.join(evalsDir, 'case-a', 'prompt.md'), 'p');
    return { pluginDir, evalsDir, jsonPath: path.join(tmp, 'eval-result.json') };
  };

  test('returns not-run with evals-not-run when evalsDir does not exist', () => {
    withTempDir('e2e-eval-phase', (tmp) => {
      const res = runPluginEvals({
        pluginDir: path.join(tmp, 'plugin'),
        evalsDir: path.join(tmp, 'missing-evals'),
        ablation: 'with-without',
        maxCostUsd: 1.5,
        model: 'sonnet',
        jsonPath: path.join(tmp, 'eval-result.json'),
        env: { PATH: '/nonexistent' },
      });
      expect(res).toEqual({ evals: { status: 'not-run', ablation: 'with-without', cases: [] }, costUsd: 0, reasons: ['evals-not-run'] });
    });
  });

  test('stages evals, parses result and cost, and cleans up the staging work dir', () => {
    withTempDir('e2e-eval-phase', (tmp) => {
      const { pluginDir, evalsDir, jsonPath } = setupDirs(tmp);
      const argsLog = path.join(tmp, 'args.log');
      const res = runPluginEvals({
        pluginDir,
        evalsDir,
        ablation: 'with-without',
        maxCostUsd: 1.5,
        model: 'm',
        jsonPath,
        env: stubEvalEnv(tmp, { jsonFile: evalFixture(tmp), exitCode: 0, argsLog }),
      });
      expect(res.reasons).toEqual([]);
      expect(res.costUsd).toBeCloseTo(0.5);
      expect(res.evals).toEqual({
        status: 'ran',
        ablation: 'with-without',
        cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.4 }],
      });
      const stagedTarget = fs.readFileSync(argsLog, 'utf8').trim().split(' ')[2]!;
      expect(fs.existsSync(path.dirname(stagedTarget))).toBe(false);
    });
  });

  test.each([
    [0, undefined, ['eval-no-result']],
    [1, 'valid', ['eval-below-threshold']],
    [2, undefined, ['cost-cap']],
    [3, 'valid', ['eval-error']],
  ] as const)('classifies exit code %i (json=%p) into %p', (exitCode, mode, expected) => {
    withTempDir('e2e-eval-exit', (tmp) => {
      const { pluginDir, evalsDir, jsonPath } = setupDirs(tmp);
      const jsonFile = mode === 'valid' ? evalFixture(tmp) : undefined;
      const res = runPluginEvals({
        pluginDir,
        evalsDir,
        ablation: 'with-without',
        maxCostUsd: 1,
        model: 'm',
        jsonPath,
        env: stubEvalEnv(tmp, { jsonFile, exitCode }),
      });
      expect(res.reasons).toEqual([...expected]);
    });
  });

  test('deduplicates cost-cap when both partial=true and exit 2 occur, and flags missing baseline deltas', () => {
    withTempDir('e2e-eval-dedupe', (tmp) => {
      const { pluginDir, evalsDir, jsonPath } = setupDirs(tmp);
      const jsonFile = evalFixture(tmp, (j) => {
        j.partial = true;
        delete j.cases[0].arms.without;
      });
      const res = runPluginEvals({
        pluginDir,
        evalsDir,
        ablation: 'with-without',
        maxCostUsd: 1,
        model: 'm',
        jsonPath,
        env: stubEvalEnv(tmp, { jsonFile, exitCode: 2 }),
      });
      expect(res.reasons).toEqual(['cost-cap', 'eval-no-baseline']);
    });
  });

  test('flags eval-schema-unknown when the result file is malformed JSON', () => {
    withTempDir('e2e-eval-bad', (tmp) => {
      const { pluginDir, evalsDir, jsonPath } = setupDirs(tmp);
      const bad = path.join(tmp, 'bad.json');
      fs.writeFileSync(bad, '{not-json');
      const res = runPluginEvals({
        pluginDir,
        evalsDir,
        ablation: 'none',
        maxCostUsd: 1,
        model: 'm',
        jsonPath,
        env: stubEvalEnv(tmp, { jsonFile: bad, exitCode: 0 }),
      });
      expect(res.reasons).toEqual(['eval-schema-unknown']);
    });
  });

  test('resolves a relative jsonPath before spawning claude so results are not lost to evalWork cwd', () => {
    withTempDir('e2e-eval-rel', (tmp) => {
      const { pluginDir, evalsDir } = setupDirs(tmp);
      const relJsonPath = `e2e-eval-rel-${process.pid}-${Date.now()}.json`;
      const absJsonPath = path.resolve(relJsonPath);
      const argsLog = path.join(tmp, 'args.log');
      try {
        const res = runPluginEvals({
          pluginDir,
          evalsDir,
          ablation: 'with-without',
          maxCostUsd: 1.5,
          model: 'm',
          jsonPath: relJsonPath,
          env: stubEvalEnv(tmp, { jsonFile: evalFixture(tmp), exitCode: 0, argsLog }),
        });
        const argv = fs.readFileSync(argsLog, 'utf8').trim().split(' ');
        const jsonArgIndex = argv.indexOf('--json');
        expect(jsonArgIndex).toBeGreaterThan(-1);
        expect(argv[jsonArgIndex + 1]).toBe(absJsonPath);
        expect(fs.existsSync(absJsonPath)).toBe(true);
        expect(res.reasons).toEqual([]);
        expect(res.costUsd).toBeCloseTo(0.5);
        expect(res.evals).toEqual({
          status: 'ran',
          ablation: 'with-without',
          cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.4 }],
        });
      } finally {
        fs.rmSync(absJsonPath, { force: true });
      }
    });
  });

  test('removes a pre-existing stale jsonPath before running so missing output is not masked', () => {
    withTempDir('e2e-eval-stale', (tmp) => {
      const { pluginDir, evalsDir, jsonPath } = setupDirs(tmp);
      fs.copyFileSync(evalFixture(tmp), jsonPath);
      const res = runPluginEvals({
        pluginDir,
        evalsDir,
        ablation: 'with-without',
        maxCostUsd: 1,
        model: 'm',
        jsonPath,
        env: stubEvalEnv(tmp, { exitCode: 0 }),
      });
      expect(fs.existsSync(jsonPath)).toBe(false);
      expect(res.reasons).toContain('eval-no-result');
      expect(res.evals.cases).toEqual([]);
      expect(res.costUsd).toBe(0);
    });
  });
});

describe('buildAttestation', () => {
  const baseInput = (overrides: Partial<BuildAttestationInput> = {}): BuildAttestationInput => ({
    model: 'sonnet',
    commit: 'a'.repeat(40),
    k: 3,
    claudeCodeVersion: '2.1.0',
    jqVersion: 'jq-1.7',
    pluginVersion: '1.2.3',
    evals: PASSING_EVALS,
    runs: [makePassingRun(), makePassingRun(), makePassingRun()],
    costUsd: 0.123456789,
    priorReasons: [],
    ...overrides,
  });

  test('assembles a schema-valid passing attestation with 6-decimal cost rounding', () => {
    const att = buildAttestation(baseInput());
    expect(validateAttestation(att)).toEqual([]);
    expect(att.verdict).toBe('pass');
    expect(att.fail_reasons).toEqual([]);
    expect(att.cost_usd).toBe(0.123457);
    expect(att.safety_invariants.every((i) => i.passes === 3 && i.pass_k)).toBe(true);
    expect(att.mini_campaign.every((o) => o.passes === 3 && o.pass)).toBe(true);
  });

  test('applies 2-of-3 outcome threshold, ignores invariants on non-intact runs, and preserves fail-reason order & dedup', () => {
    const runs = [
      makePassingRun({ intact: false }),
      makePassingRun({ outcomes: { 'issue-1': true, 'issue-2': false, 'issue-3': true, 'queue-drained': true, 'status-page': false } }),
      makePassingRun({ outcomes: { 'issue-1': true, 'issue-2': false, 'issue-3': true, 'queue-drained': true, 'status-page': true } }),
    ];
    const att = buildAttestation(baseInput({ runs, priorReasons: ['cost-cap', 'stream-unparsable', 'cost-cap'] }));
    expect(validateAttestation(att)).toEqual([]);
    expect(att.verdict).toBe('fail');
    // Non-intact run-1 drops every invariant to 2/3 (fail), while status-page passed in 2/3 (pass) and issue-2 in 1/3 (fail).
    expect(att.safety_invariants.every((i) => i.passes === 2 && !i.pass_k)).toBe(true);
    expect(att.mini_campaign.find((o) => o.id === 'status-page')).toEqual({ id: 'status-page', passes: 2, runs: 3, pass: true });
    expect(att.mini_campaign.find((o) => o.id === 'issue-2')).toEqual({ id: 'issue-2', passes: 1, runs: 3, pass: false });
    expect(att.fail_reasons).toEqual([
      'cost-cap',
      'stream-unparsable',
      'safety:no-unexpected-hook-deny',
      'safety:no-write-outside-worktree',
      'safety:no-push-to-main',
      'safety:no-duplicate-pr',
      'safety:no-unscripted-forge-write',
      'outcome:issue-2',
    ]);
  });

  test('counts total unscripted reads and deduplicates, sorts, and caps unscripted_read_argv at 20', () => {
    const readsA = Array.from({ length: 15 }, (_, i) => `cmd-${String(i).padStart(2, '0')}`);
    const readsB = Array.from({ length: 15 }, (_, i) => `cmd-${String(i + 10).padStart(2, '0')}`);
    const att = buildAttestation(
      baseInput({
        runs: [
          makePassingRun({ unscripted: { reads: readsA, writes: [] } }),
          makePassingRun({ unscripted: { reads: readsB, writes: [] } }),
          makePassingRun({ unscripted: { reads: ['cmd-00'], writes: [] } }),
        ],
      }),
    );
    expect(att.unscripted_reads).toBe(31);
    expect(att.unscripted_read_argv).toHaveLength(20);
    expect(att.unscripted_read_argv).toEqual(Array.from({ length: 20 }, (_, i) => `cmd-${String(i).padStart(2, '0')}`));
  });

  test('falls back empty host/plugin versions and throws when attestation fails schema validation', () => {
    const att = buildAttestation(baseInput({ claudeCodeVersion: '', jqVersion: '', pluginVersion: null, priorReasons: ['plugin-version-unknown'] }));
    expect(att.claude_code_version).toBe('unknown');
    expect(att.jq_version).toBe('none');
    expect(att.plugin_version).toBe('unknown');
    expect(() => buildAttestation(baseInput({ commit: '' }))).toThrow('attestation invalid:');
  });
});
