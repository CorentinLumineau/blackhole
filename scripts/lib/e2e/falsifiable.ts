import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir, readJsonFile } from '../fs.ts';
import type { Assertion, ScenarioCoverage } from './coverage.ts';
import { compareGolden, GOLDEN_FILES, type ScenarioOutput } from './golden.ts';
import { listScenarios, runScenario } from './runner.ts';

// Mutation pass for tagged e2e assertions (ADR-053 § Coverage / Anti-gaming, #2430).
// Runs each scenario that carries at least one `covers` tag, then perturbs each tagged
// assertion's golden (or inverts its expectation) and requires the check to fail.
// An assertion that still passes after mutation cannot fail and is reported with scenario id and tag.

export const FALSIFIABLE_PROBE_KEY = '__falsifiable_probe__';
const INVERTED_EXIT_SENTINEL = -999;

export type FalsifiabilityFailure = {
  scenarioId: string;
  assertionIndex: number;
  tag: string;
  reason: string;
};

export type FalsifiabilityReport = {
  checkedAssertions: number;
  checkedTags: number;
  failures: FalsifiabilityFailure[];
};

export type FalsifiabilityOptions = {
  runScenario?: (scenarioDir: string) => Promise<ScenarioOutput>;
  compareGolden?: (scenarioDir: string, actual: ScenarioOutput) => string[];
  evaluateExpect?: (expectSpec: unknown, actual: ScenarioOutput) => boolean;
};

type TraceEntry = { name?: string; exit?: number; stdout?: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deterministic, host-independent mutation that is guaranteed not to equal `value`. */
export const perturbGoldenValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return [...value, { [FALSIFIABLE_PROBE_KEY]: true }];
  if (isPlainObject(value)) {
    return { ...value, [FALSIFIABLE_PROBE_KEY]: value[FALSIFIABLE_PROBE_KEY] === true ? false : true };
  }
  if (typeof value === 'string') return `${value}${FALSIFIABLE_PROBE_KEY}`;
  if (typeof value === 'number') return value + 1;
  if (typeof value === 'boolean') return !value;
  return { [FALSIFIABLE_PROBE_KEY]: true };
};

/** Perturbs a golden file's serialized text without introducing host-dependent values. */
export const perturbGoldenText = (file: string, text: string): string => {
  if (file.endsWith('.jsonl')) {
    const trimmed = text.trimEnd();
    const probeLine = JSON.stringify({ [FALSIFIABLE_PROBE_KEY]: true });
    return trimmed ? `${trimmed}\n${probeLine}\n` : `${probeLine}\n`;
  }
  try {
    return `${JSON.stringify(perturbGoldenValue(JSON.parse(text)), null, 2)}\n`;
  } catch {
    return `${JSON.stringify({ [FALSIFIABLE_PROBE_KEY]: true }, null, 2)}\n`;
  }
};

const EXPECTED_TRACE_KEYS = new Set(['exit', 'step', 'stdout_has', 'forge_write']);

/** Evaluates a declarative `expect` object against a scenario's output. */
export const evaluateExpect = (expectSpec: unknown, actual: ScenarioOutput): boolean => {
  if (expectSpec === false) return false;
  if (!isPlainObject(expectSpec)) return true;

  const hasExit = typeof expectSpec.exit === 'number';
  const hasStdout = typeof expectSpec.stdout_has === 'string';
  const hasForgeWrite = typeof expectSpec.forge_write === 'string';
  if (!hasExit && !hasStdout && !hasForgeWrite) return true;

  if (hasExit || hasStdout) {
    const trace = actual['trace.json'];
    if (!Array.isArray(trace)) return false;
    const stepFilter = typeof expectSpec.step === 'string' ? expectSpec.step : null;
    const candidates = (trace as TraceEntry[]).filter((e) => (stepFilter === null ? true : e.name === stepFilter));
    if (candidates.length === 0) return false;
    const matched = candidates.some(
      (e) =>
        (!hasExit || e.exit === expectSpec.exit) &&
        (!hasStdout || (typeof e.stdout === 'string' && e.stdout.includes(expectSpec.stdout_has as string))),
    );
    if (!matched) return false;
  }

  if (hasForgeWrite) {
    const writes = actual['forge-writes.jsonl'];
    if (!Array.isArray(writes)) return false;
    const extraEntries = Object.entries(expectSpec).filter(([k]) => !EXPECTED_TRACE_KEYS.has(k));
    const matched = writes.some((row) => {
      if (!isPlainObject(row) || row.op !== expectSpec.forge_write) return false;
      return extraEntries.every(([k, v]) => JSON.stringify(row[k]) === JSON.stringify(v));
    });
    if (!matched) return false;
  }

  return true;
};

/** Inverts concrete constraints in an `expect` spec; vacuous expectations stay vacuous so they still pass and are flagged. */
export const invertExpect = (expectSpec: unknown): unknown => {
  if (!isPlainObject(expectSpec)) return expectSpec;
  const inverted: Record<string, unknown> = { ...expectSpec };
  if (typeof expectSpec.exit === 'number') {
    inverted.exit = expectSpec.exit === INVERTED_EXIT_SENTINEL ? INVERTED_EXIT_SENTINEL - 1 : INVERTED_EXIT_SENTINEL;
  }
  if (typeof expectSpec.stdout_has === 'string' && expectSpec.stdout_has.length > 0) {
    inverted.stdout_has = `${expectSpec.stdout_has}${FALSIFIABLE_PROBE_KEY}`;
  }
  if (typeof expectSpec.forge_write === 'string' && expectSpec.forge_write.length > 0) {
    inverted.forge_write = `${expectSpec.forge_write}${FALSIFIABLE_PROBE_KEY}`;
  }
  return inverted;
};

/**
 * Produces one single-clause mutation per constraint key so a vacuous or unrecognized clause
 * (e.g. `stdout_has: ""` or `always: true`) cannot hide behind a falsifiable sibling clause.
 */
export const invertExpectClauses = (expectSpec: unknown): Array<{ clause: string; inverted: unknown }> => {
  if (!isPlainObject(expectSpec)) return [{ clause: 'expect', inverted: expectSpec }];
  const keys = Object.keys(expectSpec);
  if (keys.length === 0) return [{ clause: 'expect', inverted: expectSpec }];

  const hasForgeWrite = typeof expectSpec.forge_write === 'string';
  const variants: Array<{ clause: string; inverted: unknown }> = [];
  for (const key of keys) {
    if (key === 'step' && (typeof expectSpec.exit === 'number' || typeof expectSpec.stdout_has === 'string')) continue;
    const val = expectSpec[key];
    if (key === 'exit' && typeof val === 'number') {
      variants.push({
        clause: key,
        inverted: { ...expectSpec, exit: val === INVERTED_EXIT_SENTINEL ? INVERTED_EXIT_SENTINEL - 1 : INVERTED_EXIT_SENTINEL },
      });
    } else if (key === 'stdout_has' && typeof val === 'string') {
      variants.push({
        clause: key,
        inverted: { ...expectSpec, stdout_has: val.length > 0 ? `${val}${FALSIFIABLE_PROBE_KEY}` : '' },
      });
    } else if (key === 'forge_write' && typeof val === 'string') {
      variants.push({
        clause: key,
        inverted: { ...expectSpec, forge_write: val.length > 0 ? `${val}${FALSIFIABLE_PROBE_KEY}` : '' },
      });
    } else if (hasForgeWrite || !EXPECTED_TRACE_KEYS.has(key) || key === 'step') {
      variants.push({
        clause: key,
        inverted: { ...expectSpec, [key]: perturbGoldenValue(val) },
      });
    }
  }
  return variants.length > 0 ? variants : [{ clause: 'expect', inverted: expectSpec }];
};

export const formatFailure = (failure: FalsifiabilityFailure): string =>
  `${failure.scenarioId} assertion ${failure.assertionIndex} (${failure.tag}): ${failure.reason}`;

const isSafeGoldenName = (goldenDir: string, name: string): boolean => {
  if (!name || path.isAbsolute(name)) return false;
  const resolved = path.resolve(goldenDir, name);
  const rel = path.relative(goldenDir, resolved);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

export const needsUncheckedRun = (scenario: ScenarioCoverage & { outputs?: string[] }): boolean => {
  const validGoldens = new Set<string>(GOLDEN_FILES.filter((f) => f !== 'outputs.json' || Boolean(scenario.outputs?.length)));
  return (scenario.assert ?? []).some(
    (entry) => 'expect' in entry || typeof entry.golden !== 'string' || !validGoldens.has(entry.golden),
  );
};

const runScenarioForProof = async (
  scenarioDir: string,
  scenario: ScenarioCoverage & { outputs?: string[] },
  runner: (dir: string) => Promise<ScenarioOutput>,
  useDefaultRunner: boolean,
): Promise<ScenarioOutput> => {
  if (!useDefaultRunner || !needsUncheckedRun(scenario)) return runner(scenarioDir);
  const tmpRoot = makeTempDir('e2e-falsifiable-run-');
  try {
    const copyDir = path.join(tmpRoot, path.basename(scenarioDir));
    fs.cpSync(scenarioDir, copyDir, { recursive: true });
    const scenarioFile = path.join(copyDir, 'scenario.json');
    const raw = readJsonFile(scenarioFile, scenarioFile) as Record<string, unknown>;
    delete raw.assert;
    fs.writeFileSync(scenarioFile, `${JSON.stringify(raw, null, 2)}\n`);
    return await runner(copyDir);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
};

const pushTagFailures = (
  failures: FalsifiabilityFailure[],
  scenarioId: string,
  assertionIndex: number,
  tags: string[],
  reason: string,
): void => {
  for (const tag of tags) failures.push({ scenarioId, assertionIndex, tag, reason });
};

const proveGoldenAssertion = (
  scenarioDir: string,
  goldenName: string,
  actual: ScenarioOutput,
  baselineDiffs: string[] | null,
  compare: (dir: string, actual: ScenarioOutput) => string[],
): string | null => {
  const goldenDir = path.join(scenarioDir, 'golden');
  if (!isSafeGoldenName(goldenDir, goldenName)) {
    return `golden path "${goldenName}" is invalid or escapes golden/`;
  }
  if (baselineDiffs && baselineDiffs.length > 0) {
    return `baseline golden mismatch before perturbation: ${baselineDiffs[0]}`;
  }
  const tmpDir = makeTempDir('e2e-falsifiable-golden-');
  try {
    const tmpGoldenDir = path.join(tmpDir, 'golden');
    if (fs.existsSync(goldenDir)) fs.cpSync(goldenDir, tmpGoldenDir, { recursive: true });
    else fs.mkdirSync(tmpGoldenDir, { recursive: true });

    const targetPath = path.join(tmpGoldenDir, goldenName);
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      return `golden path "${goldenName}" points to a directory`;
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
    fs.writeFileSync(targetPath, perturbGoldenText(goldenName, existing));

    const perturbedDiffs = compare(tmpDir, actual);
    return perturbedDiffs.length === 0 ? `perturbed golden "${goldenName}" still passed` : null;
  } catch (error) {
    return `perturbed golden "${goldenName}" could not be compared: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

const proveTaggedAssertionsForScenario = async (
  scenarioDir: string,
  scenario: ScenarioCoverage & { outputs?: string[] },
  tagged: Array<{ index: number; assertion: Assertion; tags: string[] }>,
  options: FalsifiabilityOptions,
): Promise<FalsifiabilityFailure[]> => {
  const failures: FalsifiabilityFailure[] = [];
  const runner = options.runScenario ?? runScenario;
  const compare = options.compareGolden ?? compareGolden;
  const evalExpect = options.evaluateExpect ?? evaluateExpect;

  const backed: Array<{ index: number; assertion: Assertion; tags: string[] }> = [];
  for (const item of tagged) {
    const hasGolden = typeof item.assertion.golden === 'string' && item.assertion.golden.length > 0;
    const hasExpect = item.assertion.expect !== undefined;
    if (!hasGolden && !hasExpect) {
      pushTagFailures(failures, scenario.id, item.index, item.tags, 'assertion has neither golden nor expect and cannot fail');
      continue;
    }
    backed.push(item);
  }
  if (backed.length === 0) return failures;

  let actual: ScenarioOutput;
  try {
    actual = await runScenarioForProof(scenarioDir, scenario, runner, options.runScenario === undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const item of backed) {
      pushTagFailures(failures, scenario.id, item.index, item.tags, `scenario failed to run: ${message}`);
    }
    return failures;
  }

  let baselineDiffs: string[] | null = null;
  let baselineError: string | null = null;
  const needsGolden = backed.some((item) => typeof item.assertion.golden === 'string' && item.assertion.golden.length > 0);
  if (needsGolden) {
    try {
      baselineDiffs = compare(scenarioDir, actual);
    } catch (error) {
      baselineError = error instanceof Error ? error.message : String(error);
    }
  }

  for (const item of backed) {
    const { assertion, index, tags } = item;
    if (typeof assertion.golden === 'string' && assertion.golden.length > 0) {
      if (baselineError !== null) {
        pushTagFailures(failures, scenario.id, index, tags, `baseline golden could not be compared: ${baselineError}`);
      } else {
        const reason = proveGoldenAssertion(scenarioDir, assertion.golden, actual, baselineDiffs, compare);
        if (reason) pushTagFailures(failures, scenario.id, index, tags, reason);
      }
    }
    if (assertion.expect !== undefined) {
      if (!evalExpect(assertion.expect, actual)) {
        pushTagFailures(failures, scenario.id, index, tags, 'baseline expectation already fails before inversion');
      } else {
        const survived = invertExpectClauses(assertion.expect).filter(({ inverted }) => evalExpect(inverted, actual));
        if (survived.length > 0) {
          const clauses = survived.map((s) => s.clause).join(', ');
          const detail = clauses === 'expect' ? 'inverted expectation still passed' : `inverted expectation clause(s) [${clauses}] still passed`;
          pushTagFailures(failures, scenario.id, index, tags, detail);
        }
      }
    }
  }

  return failures;
};

/** Runs the falsifiability mutation pass across every scenario with tagged assertions under `<root>/e2e/scenarios`. */
export const proveFalsifiable = async (
  root: string,
  options: FalsifiabilityOptions = {},
): Promise<FalsifiabilityReport> => {
  const scenariosDir = path.join(root, 'e2e', 'scenarios');
  const ids = listScenarios(scenariosDir);
  let checkedAssertions = 0;
  let checkedTags = 0;
  const failures: FalsifiabilityFailure[] = [];

  for (const id of ids) {
    const scenarioDir = path.join(scenariosDir, id);
    const scenarioFile = path.join(scenarioDir, 'scenario.json');
    const scenario = readJsonFile(scenarioFile, `${id}/scenario.json`) as ScenarioCoverage & { outputs?: string[] };
    const tagged = (scenario.assert ?? [])
      .map((assertion, i) => ({ index: i + 1, assertion, tags: assertion.covers ?? [] }))
      .filter((entry) => entry.tags.length > 0);
    if (tagged.length === 0) continue;

    checkedAssertions += tagged.length;
    checkedTags += tagged.reduce((sum, entry) => sum + entry.tags.length, 0);
    const scenarioFailures = await proveTaggedAssertionsForScenario(scenarioDir, scenario, tagged, options);
    failures.push(...scenarioFailures);
  }

  return { checkedAssertions, checkedTags, failures };
};
