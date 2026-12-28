import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import {
  buildGeminiPluginManifest,
} from './lib/build/manifests.ts';
import {
  detectBuildOutputDrift,
  evaluateBuildCheck,
} from './checks/build.check.ts';

describe('detectBuildOutputDrift', () => {
  test('returns [] for porcelain input with no build-output-pattern matches', () => {
    const porcelain = ' M src/agents/coordinator.md\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([]);
  });

  test('flags dirty .claude-plugin/plugin.json and .gemini-plugin/plugin.json lines', () => {
    const porcelain = ' M .claude-plugin/plugin.json\n M .gemini-plugin/plugin.json\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([
      ' M .claude-plugin/plugin.json',
      ' M .gemini-plugin/plugin.json',
    ]);
  });

  test('regression: #57 stale plugin manifest version scenario is detected', () => {
    const before = JSON.stringify(buildGeminiPluginManifest('0.4.1'));
    const after = JSON.stringify(buildGeminiPluginManifest('0.4.2'));
    expect(before).not.toEqual(after);

    const porcelain = ' M .claude-plugin/plugin.json\n M .gemini-plugin/plugin.json\n';
    const dirty = detectBuildOutputDrift(porcelain);
    expect(dirty).toContain(' M .claude-plugin/plugin.json');
    expect(dirty).toContain(' M .gemini-plugin/plugin.json');
  });

  test('flags dirty plugins/blackhole/plugin.json the same way as .gemini-plugin/ (parity)', () => {
    const porcelain = ' M plugins/blackhole/plugin.json\n M .gemini-plugin/plugin.json\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([
      ' M plugins/blackhole/plugin.json',
      ' M .gemini-plugin/plugin.json',
    ]);
  });

  test('regression: #138 stale .agents/build/ gemini workspace mirror is detected', () => {
    const porcelain = ' M .agents/build/agents/coordinator.md\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([' M .agents/build/agents/coordinator.md']);
  });

  test('flags dirty assembled templates/status-dashboard/index.html without flagging authoring src/ edits', () => {
    const porcelain = ' M templates/status-dashboard/index.html\n M templates/status-dashboard/src/styles.css\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([' M templates/status-dashboard/index.html']);
  });

  test('flags the dirty assembled workflow, not a changed part', () => {
    const porcelain = ' M workflows/campaign-chains.js\n M workflows/src/campaign-chains/plan.js\n';
    expect(detectBuildOutputDrift(porcelain)).toEqual([' M workflows/campaign-chains.js']);
  });
});

describe('evaluateBuildCheck', () => {
  test('skip always short-circuits to ok: true', () => {
    const result = evaluateBuildCheck({
      skip: true,
      buildOk: false,
      buildOutput: 'boom',
      afterPorcelain: ' M .claude-plugin/plugin.json\n',
    });
    expect(result).toEqual({ id: 'V-BUILD-01', ok: true });
  });

  test('build failure fails with detail containing build output', () => {
    const result = evaluateBuildCheck({
      skip: false,
      buildOk: false,
      buildOutput: 'boom',
      afterPorcelain: '',
    });
    expect(result.id).toBe('V-BUILD-01');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('boom');
  });

  test('dirty build-output path fails with detail listing paths and a fix hint', () => {
    const result = evaluateBuildCheck({
      skip: false,
      buildOk: true,
      buildOutput: '',
      afterPorcelain: ' M .claude-plugin/plugin.json\n',
    });
    expect(result.id).toBe('V-BUILD-01');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('.claude-plugin/plugin.json');
    expect(result.detail).toContain('bun run build');
  });

  test('clean tree (no build-output-pattern porcelain lines) passes', () => {
    const result = evaluateBuildCheck({
      skip: false,
      buildOk: true,
      buildOutput: '',
      afterPorcelain: '',
    });
    expect(result).toEqual({ id: 'V-BUILD-01', ok: true });
  });

  test('unrelated dirty files do not false-positive', () => {
    const result = evaluateBuildCheck({
      skip: false,
      buildOk: true,
      buildOutput: '',
      afterPorcelain: ' M README.md\n',
    });
    expect(result).toEqual({ id: 'V-BUILD-01', ok: true });
  });
});

describe("check-common.ts's runFullBuildOnce (ADR-007 T2/R5′)", () => {
  test('invokes plain `bun run build`, never a --all/--gemini/--no-codex flag', () => {
    const checkCommonSrc = fs.readFileSync(
      path.join(import.meta.dirname, 'lib/check-common.ts'),
      'utf-8',
    );
    expect(checkCommonSrc).toContain("spawnSync('bun', ['run', 'build'],");
    expect(checkCommonSrc).not.toMatch(/bun run build --(gemini|all|no-codex)/);
    expect(checkCommonSrc).not.toContain("['run', 'build', '--gemini']");
  });
});

describe('shipped pre-PR gate is scoped to the target repo (issue #2867)', () => {
  const root = path.join(import.meta.dir, '..');
  const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
  const gate = read('src/references/phase-implement.md').split('## Quality gate (pre-PR)')[1]!.split('\n## ')[0]!;

  test('the build/verify sequence is conditional on a self-hosted blackhole repo', () => {
    const condition = gate.indexOf('has `scripts/checks/build.check.ts`');
    expect(condition).toBeGreaterThan(-1);
    expect(condition).toBeLessThan(gate.indexOf('bun run build'));
    expect(gate).toContain('Any other repo');
  });

  test('a self-hosted fix round rebuilds before every later push', () => {
    expect(gate).toContain('`bun run build` again before every later `git push`');
  });

  test("the consumer's declared checks and CI-delegation rule bound local runs", () => {
    expect(gate).toContain('**Check scope**');
    expect(gate).toContain('`AGENTS.md` / `CLAUDE.md`');
    expect(gate).toContain('CI-delegation rule');
  });

  test('the implementer and the plan template cite Check scope instead of demanding the full suite', () => {
    const implementer = read('src/agents/implementer.md');
    const template = read('src/references/plan-template.md');
    expect(implementer).toContain('**Check scope**');
    expect(implementer).toContain('self-hosted `V-BUILD-01` sequence where it applies');
    expect(implementer).not.toContain('Before `git push`: `bun run build`');
    expect(implementer).not.toContain("run the project's test suite");
    expect(implementer).not.toContain("Run the project's test suite");
    expect(template).toContain('Check scope');
    expect(template).not.toContain("Run the project's test suite");
    expect(template).not.toContain('full suite green');
  });

  test('a repo that declares no checks gets detected ones, and CI delegation keeps TDD', () => {
    const flat = gate.replace(/\s+/g, ' ');
    expect(flat).toContain('declare none, detect them (package scripts, CI workflow) and run them');
    expect(flat).toContain('never removes TDD on the changed code');
    expect(flat).toContain('no test runner is found, the evidence says so');
  });

  test('Check scope bounds builds and typechecks in the gates that run them', () => {
    expect(gate.replace(/\s+/g, ' ')).toContain('every local build, typecheck, test, lint and coverage run');
    expect(read('src/references/gate-modules/05-conflict-resolution-gate.md')).toContain('Check scope');
    expect(read('src/references/gates/13-verification-evidence-gate.md')).toContain('Check scope');
  });

  test('a vendored copy of the build check does not make a repo self-hosted', () => {
    expect(gate.replace(/\s+/g, ' ')).toContain('at its own root (a vendored or submodule copy does not count)');
  });
});
