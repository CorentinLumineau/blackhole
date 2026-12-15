import * as fs from 'fs';
import * as path from 'path';

// A scenario's expected output lives in `<scenario>/golden/`. `compareGolden` names what differs;
// `updateGolden` rewrites only that scenario's directory. A golden is never edited by hand.

export type ScenarioOutput = {
  'queue.json': unknown;
  'forge-writes.jsonl': unknown[];
  'trace.json': unknown;
  /** Declared output files (`scenario.json` `outputs`), by repo-relative path; present only when a scenario declares some. */
  'outputs.json'?: Record<string, unknown>;
};
export const GOLDEN_FILES = ['queue.json', 'forge-writes.jsonl', 'trace.json', 'outputs.json'] as const;
type GoldenFile = (typeof GOLDEN_FILES)[number];

/** The golden files a run produced: the three mandatory ones, plus `outputs.json` when the scenario declared outputs. */
const producedFiles = (actual: ScenarioOutput): GoldenFile[] => GOLDEN_FILES.filter((file) => file !== 'outputs.json' || actual['outputs.json'] !== undefined);

/** What a golden may never contain: a clock reading, a commit id or a host path would make it differ per run. */
const HOST_DEPENDENT = [
  { name: 'an ISO timestamp', pattern: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/ },
  { name: 'a 40-hex sha', pattern: /\b[0-9a-f]{40}\b/ },
  { name: 'a host path', pattern: /\/(?:tmp|home|Users)\/|\/var\/folders\// },
];

/** Every line of `text` that holds a host-dependent value, as `{ line (1-based), name }`. */
export const findHostDependent = (text: string): { line: number; name: string }[] =>
  text.split('\n').flatMap((content, i) => HOST_DEPENDENT.filter(({ pattern }) => pattern.test(content)).map(({ name }) => ({ line: i + 1, name })));

const GOLDEN_PATH = /^e2e\/scenarios\/([^/]+)\/golden\//;

/** Scenario ids whose golden changed in a PR (changed file paths, repo-relative), in first-seen order. */
export const changedGoldenIds = (changedFiles: string[]): string[] => [
  ...new Set(changedFiles.flatMap((file) => GOLDEN_PATH.exec(file)?.[1] ?? [])),
];

/** Ids that changed a golden without a `Golden: <id> — <reason>` line (em dash, en dash or hyphen; reason non-empty) in the PR body. */
export const missingGoldenLines = (changedFiles: string[], body: string): string[] =>
  changedGoldenIds(changedFiles).filter((id) => {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`^Golden: ${escaped} +[—–-] +\\S`, 'm').test(body);
  });

const serialize = (file: GoldenFile, value: unknown): string =>
  file === 'forge-writes.jsonl'
    ? (value as unknown[]).map((row) => `${JSON.stringify(row)}\n`).join('')
    : `${JSON.stringify(value, null, 2)}\n`;

const assertHostIndependent = (file: string, text: string): void => {
  for (const { name, pattern } of HOST_DEPENDENT) {
    if (pattern.test(text)) throw new Error(`golden ${file} contains ${name}: extend normalize.ts instead of keeping it`);
  }
};

const parse = (file: GoldenFile, text: string): unknown =>
  file === 'forge-writes.jsonl' ? text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown) : JSON.parse(text);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Every path at which `expected` and `actual` differ, as `$.a.b[0]: expected X, got Y`. */
const diffValues = (expected: unknown, actual: unknown, at: string): string[] => {
  if (!isRecord(expected) || !isRecord(actual) || Array.isArray(expected) !== Array.isArray(actual)) {
    return JSON.stringify(expected) === JSON.stringify(actual) ? [] : [`${at}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  }
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
  return keys.flatMap((key) => diffValues(expected[key], actual[key], Array.isArray(expected) ? `${at}[${key}]` : `${at}.${key}`));
};

/** Differences between the committed golden and `actual`, one line each and naming the file; `[]` when they match. */
export function compareGolden(scenarioDir: string, actual: ScenarioOutput): string[] {
  const diffs: string[] = [];
  for (const file of producedFiles(actual)) {
    const text = fs.readFileSync(path.join(scenarioDir, 'golden', file), 'utf8');
    assertHostIndependent(file, text);
    diffs.push(...diffValues(parse(file, text), actual[file], '$').map((d) => `${file}: ${d}`));
  }
  return diffs;
}

/** Rewrites `<scenarioDir>/golden/` from `actual`, refusing output that would not be stable across hosts. */
export function updateGolden(scenarioDir: string, actual: ScenarioOutput): void {
  const goldenDir = path.join(scenarioDir, 'golden');
  const texts = producedFiles(actual).map((file) => ({ file, text: serialize(file, actual[file]) }));
  for (const { file, text } of texts) assertHostIndependent(file, text);
  fs.mkdirSync(goldenDir, { recursive: true });
  for (const { file, text } of texts) fs.writeFileSync(path.join(goldenDir, file), text);
}

// `bun run scripts/lib/e2e/golden.ts --files-file <changed paths, one per line> --body-file <PR body>`:
// exit 1 naming each scenario id whose golden changed without a `Golden:` line (called by scripts/pr-lint.sh).
if (import.meta.main) {
  const args = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const filesFile = arg('--files-file');
  const bodyFile = arg('--body-file');
  if (!filesFile || !bodyFile) {
    console.error('Usage: bun run scripts/lib/e2e/golden.ts --files-file <path> --body-file <path>');
    process.exit(2);
  }
  const missing = missingGoldenLines(fs.readFileSync(filesFile, 'utf8').split('\n').filter(Boolean), fs.readFileSync(bodyFile, 'utf8'));
  for (const id of missing) console.error(`golden for scenario '${id}' changed with no 'Golden: ${id} — <reason>' line in the PR body`);
  process.exit(missing.length ? 1 : 0);
}
