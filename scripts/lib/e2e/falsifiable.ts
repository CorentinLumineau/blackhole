import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { readJsonFile } from '../fs.ts';
import { parseTag, type ScenarioCoverage, type Tag } from './coverage.ts';
import { compareGolden, GOLDEN_FILES, type ScenarioOutput } from './golden.ts';
import { listScenarios, runScenario } from './runner.ts';

// Proof that each `covers` tag is linked to the behaviour its golden records (ADR-053 § Coverage / Anti-gaming).
// Editing the golden proves nothing, since a full comparison rejects any edit. Each tag kind instead needs evidence
// an unrelated or empty golden does not hold (e2e/behaviours.md § Tagging).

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
  runScenario?: (scenarioDir: string, options?: { stub?: ReadonlySet<string> }) => Promise<ScenarioOutput>;
};

export const formatFailure = (failure: FalsifiabilityFailure): string =>
  `${failure.scenarioId} assertion ${failure.assertionIndex} (${failure.tag}): ${failure.reason}`;

type ProvableScenario = ScenarioCoverage & { outputs?: string[] };
type TraceEntry = { kind?: string; name?: string; stdout?: string; stderr?: string };
type Queue = { issues?: Record<string, { status?: string }> };

type Evidence = {
  scenarioDir: string;
  golden: (typeof GOLDEN_FILES)[number];
  content: unknown;
  /** Script names of the scenario's `run` steps. */
  runs: string[];
  /** Whether the golden differs once these scripts are stubbed out of the scenario. */
  changesWithout: (scripts: string[]) => Promise<boolean>;
};

const printed = (entry: TraceEntry): string => `${entry.stdout ?? ''}${entry.stderr ?? ''}`;

const traceRuns = (content: unknown): TraceEntry[] => (content as TraceEntry[]).filter((e) => e.kind === 'run');

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const proveVcode = ({ golden, content }: Evidence, { id, case: kase }: Tag): string | null => {
  const code = new RegExp(`(?<![A-Z0-9-])${escapeRegExp(id)}(?![A-Z0-9])`);
  const entries = golden === 'trace.json' ? traceRuns(content) : [];
  if (kase === 'trigger') {
    if (golden !== 'trace.json') return code.test(JSON.stringify(content)) ? null : `${golden} never mentions ${id}`;
    return entries.some((e) => code.test(printed(e))) ? null : `no step output in ${golden} reports ${id}`;
  }
  const reporters = new Set(entries.filter((e) => code.test(printed(e))).map((e) => e.name));
  const quiet = entries.some((e) => reporters.has(e.name) && !code.test(printed(e)));
  return quiet ? null : `no script that reports ${id} also runs without reporting it in ${golden}`;
};

const proveHook = ({ golden, content }: Evidence, { id, case: kase }: Tag): string | null => {
  const line = new RegExp(`^\\s*${escapeRegExp(id)}:.*\\b[1-9]\\d* ${kase}\\b`, 'm');
  const reported = golden === 'trace.json' && traceRuns(content).some((e) => line.test(printed(e)));
  return reported ? null : `no step output in ${golden} reports a ${id} ${kase}`;
};

const proveTransition = ({ scenarioDir, golden, content }: Evidence, { id }: Tag): string | null => {
  const [from, to] = id.split('->');
  const seedFile = path.join(scenarioDir, 'seed', '.blackhole', 'queue.json');
  const seed = fs.existsSync(seedFile) ? (readJsonFile(seedFile, seedFile) as Queue) : {};
  const moved =
    golden === 'queue.json' &&
    Object.entries((content as Queue).issues ?? {}).some(([n, issue]) => issue.status === to && seed.issues?.[n]?.status === from);
  return moved ? null : `no queue entry moves ${id} from seed to golden queue.json`;
};

/** A printing step shows in the trace itself, so only the other goldens need a stubbed rerun. */
const proveProducedBy = async ({ golden, content, changesWithout }: Evidence, scripts: string[]): Promise<string | null> => {
  const changes =
    golden === 'trace.json'
      ? traceRuns(content).some((e) => scripts.includes(e.name ?? '') && printed(e) !== '')
      : await changesWithout(scripts);
  return changes ? null : `${golden} is unchanged without ${scripts.join(', ')}`;
};

const proveTag = async (evidence: Evidence, tag: Tag): Promise<string | null> => {
  switch (tag.kind) {
    case 'vcode':
      return proveVcode(evidence, tag);
    case 'hook':
      return proveHook(evidence, tag);
    case 'transition':
      return proveTransition(evidence, tag);
    case 'script':
      return evidence.runs.includes(tag.id) ? proveProducedBy(evidence, [tag.id]) : `no step runs ${tag.id}`;
    case 'behaviour':
      return proveProducedBy(evidence, [...new Set(evidence.runs)]);
  }
};

const isEmpty = (content: unknown): boolean =>
  content === null || content === undefined || (typeof content === 'object' && Object.keys(content).length === 0);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const proveScenario = async (
  scenarioDir: string,
  scenario: ProvableScenario,
  runner: NonNullable<FalsifiabilityOptions['runScenario']>,
): Promise<(assertion: { golden?: string }, raw: string) => Promise<string | null>> => {
  let actual: ScenarioOutput;
  try {
    actual = await runner(scenarioDir);
  } catch (error) {
    return async () => `scenario failed to run: ${messageOf(error)}`;
  }
  let mismatch: string | undefined;
  try {
    const diffs = compareGolden(scenarioDir, actual);
    if (diffs.length) mismatch = `golden mismatch: ${diffs[0]}`;
  } catch (error) {
    mismatch = `golden could not be compared: ${messageOf(error)}`;
  }
  const runs = (scenario.steps ?? []).flatMap((step) => step.run ?? []);
  const stubbedRuns = new Map<string, Promise<ScenarioOutput>>();
  const goldens: readonly string[] = GOLDEN_FILES.filter((f) => actual[f] !== undefined);

  return async (assertion, raw) => {
    const tag = parseTag(raw, scenario.id);
    if (!tag) return 'malformed tag';
    if (!goldens.includes(assertion.golden ?? '')) return 'assertion names no golden file of this scenario';
    if (mismatch) return mismatch;
    const golden = assertion.golden as Evidence['golden'];
    const content = actual[golden];
    if (isEmpty(content)) return `golden "${golden}" is empty`;
    const changesWithout = async (scripts: string[]) => {
      const key = scripts.join(' ');
      const stubbed = stubbedRuns.get(key) ?? runner(scenarioDir, { stub: new Set(scripts) });
      stubbedRuns.set(key, stubbed);
      return !isDeepStrictEqual((await stubbed)[golden], content);
    };
    try {
      return await proveTag({ scenarioDir, golden, content, runs, changesWithout }, tag);
    } catch (error) {
      return `proof could not run: ${messageOf(error)}`;
    }
  };
};

/** Runs the proof across every scenario with tagged assertions under `<root>/e2e/scenarios`. */
export const proveFalsifiable = async (
  root: string,
  options: FalsifiabilityOptions = {},
): Promise<FalsifiabilityReport> => {
  const scenariosDir = path.join(root, 'e2e', 'scenarios');
  let checkedAssertions = 0;
  let checkedTags = 0;
  const failures: FalsifiabilityFailure[] = [];

  for (const id of listScenarios(scenariosDir)) {
    const scenarioDir = path.join(scenariosDir, id);
    const scenario = readJsonFile(path.join(scenarioDir, 'scenario.json'), `${id}/scenario.json`) as ProvableScenario;
    const tagged = (scenario.assert ?? [])
      .map((assertion, i) => ({ index: i + 1, assertion, tags: assertion.covers ?? [] }))
      .filter((entry) => entry.tags.length > 0);
    if (tagged.length === 0) continue;

    const prove = await proveScenario(scenarioDir, scenario, options.runScenario ?? runScenario);
    for (const { index, assertion, tags } of tagged) {
      checkedAssertions += 1;
      for (const tag of tags) {
        checkedTags += 1;
        const reason = await prove(assertion, tag);
        if (reason) failures.push({ scenarioId: scenario.id, assertionIndex: index, tag, reason });
      }
    }
  }

  return { checkedAssertions, checkedTags, failures };
};
