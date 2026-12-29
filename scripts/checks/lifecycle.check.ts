import * as fs from 'fs';
import * as path from 'path';
import { isSourceFile, walkMdFilesAbs } from '../lib/check-common.ts';
import { isDeclaredEdge, MACHINES, statesOf, type MachineName } from '../lib/lifecycle.ts';
import { staleLifecycleDocs } from '../lib/lifecycle-doc.ts';
import { readJsonFile, walkFilesAbs } from '../lib/fs.ts';
import { root, type CheckResult } from './check-utils.ts';

// V-LIFECYCLE-01: the generated lifecycle files match `lifecycle.ts`, and no script or playbook states a move or
// writes a state the lifecycle does not declare. V-LIFECYCLE-02: a live `.blackhole/queue.json` holds declared states
// only; the file is absent in CI and in a fresh checkout, where the check passes.

const STORED = (Object.keys(MACHINES) as MachineName[]).filter((name) => MACHINES[name].stored);

/** Each `a → b` or `a -> b` in `text` whose two ends are states of one stored machine and that no stored machine declares. */
export const undeclaredArrows = (text: string): string[] => {
  const words = [...new Set(STORED.flatMap(statesOf))].join('|');
  const arrow = new RegExp(`(?<![\\w-])\`?(${words})\`?\\s*(?:→|->)\\s*(?=\`?(${words})(?![\\w-]))`, 'g');
  return [...text.matchAll(arrow)]
    .map(([, from, to]) => [from, to] as const)
    .filter(([from, to]) => {
      const owners = STORED.filter((name) => statesOf(name).includes(from) && statesOf(name).includes(to));
      return owners.length > 0 && !owners.some((name) => isDeclaredEdge(name, from, to));
    })
    .map(([from, to]) => `${from} -> ${to}`);
};

/** Each status literal that a module working on queue entries spreads into one and that no stored machine declares. A module that names none of the queue types writes another record. */
export const undeclaredWrites = (text: string): string[] => {
  if (!/\b(?:QueueIssue|QueueJson|Initiative|InitiativeMilestone)\b/.test(text)) return [];
  const known = new Set(STORED.flatMap(statesOf));
  return [...text.matchAll(/\{ ?\.\.\.(?:entry|issue|ini|rest|current|m|milestone)\b[^{}]*?\bstatus: '([^']+)'/g)].map((m) => m[1]).filter((state) => !known.has(state));
};

type Entry = { status?: unknown; phase?: unknown };

/** The entries of a queue whose state no machine declares, or whose phase contradicts their status. */
export const invalidStates = (queue: { issues?: Record<string, Entry>; initiatives?: Record<string, { status?: unknown; milestones?: Array<{ id?: unknown; status?: unknown }> }> }): string[] => {
  const out: string[] = [];
  const check = (machine: MachineName, id: string, value: unknown): void => {
    if (value !== undefined && !statesOf(machine).includes(value as string)) out.push(`${id} ${machine} ${JSON.stringify(value)}`);
  };
  for (const [n, e] of Object.entries(queue.issues ?? {})) {
    check('issue', `#${n}`, e.status);
    check('phase', `#${n}`, e.phase);
    if (e.phase === 'done' && (e.status === 'ready' || e.status === 'in-flight')) out.push(`#${n} is ${e.status} in phase done`);
  }
  for (const [id, ini] of Object.entries(queue.initiatives ?? {})) {
    check('initiative', id, ini.status);
    for (const m of ini.milestones ?? []) check('milestone', `${id}/${String(m.id)}`, m.status);
  }
  return out;
};

const declaredOnly = (): CheckResult => {
  const stale = staleLifecycleDocs(root).map((rel) => `${rel} is not generated from lifecycle.ts (bun run scripts/lifecycle.ts docs --write)`);
  const scan = (files: string[], find: (text: string) => string[]): string[] =>
    files.flatMap((file) => find(fs.readFileSync(file, 'utf-8')).map((found) => `${path.relative(root, file)}: ${found} is not declared in lifecycle.ts`));
  const errors = [...stale, ...scan(walkMdFilesAbs(path.join(root, 'src')), undeclaredArrows), ...scan(walkFilesAbs(path.join(root, 'scripts')).filter((file) => isSourceFile(file)), undeclaredWrites)];
  return { id: 'V-LIFECYCLE-01', ok: errors.length === 0, ...(errors.length ? { detail: errors.join('; ') } : {}) };
};

export const checkLiveQueue = (queueFile: string): CheckResult => {
  const bad = fs.existsSync(queueFile) ? invalidStates(readJsonFile(queueFile, queueFile) as Parameters<typeof invalidStates>[0]) : [];
  return { id: 'V-LIFECYCLE-02', ok: bad.length === 0, ...(bad.length ? { detail: `invalid state in queue.json: ${bad.join(', ')}` } : {}) };
};

// Domain entrypoint: pure apart from reads, glob-discovered by scripts/verify.ts (agents.check.ts states the contract).
export const runChecks = (): CheckResult[] => [declaredOnly(), checkLiveQueue(path.join(root, '.blackhole', 'queue.json'))];
