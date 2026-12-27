import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  DEP_LINE_RE,
  FORGE_DEP_LINE_RE,
  placeDependencyLines,
  splitDependencyLines,
} from './lib/dep-lines.ts';
import type { PrLanding, PrLandingState } from './lib/forge-adapter/pr-landing.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';

export { FORGE_DEP_LINE_RE, placeDependencyLines, splitDependencyLines } from './lib/dep-lines.ts';

const EPIC_PARENT_RE = /^part of\s+#(\d+)\.?\s*$/i;

/** The epic a body names with a `Part of #N` line (`forge-sync.md` § 6), or null: a parent, not a dependency. */
export function parseEpicParentFromBody(body: string): number | null {
  for (const line of body.split('\n')) {
    const match = EPIC_PARENT_RE.exec(line.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

export function parseDependsFromBody(body: string): number[] {
  const seen = new Set<number>();
  const deps: number[] = [];

  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (EPIC_PARENT_RE.test(trimmed)) continue;

    const match = trimmed.match(DEP_LINE_RE);
    if (match) {
      const num = Number(match[1]);
      if (!seen.has(num)) {
        seen.add(num);
        deps.push(num);
      }
    }
  }

  return deps;
}

/** A dependency on pull request `number` of `repo` (`owner/repo`) on the campaign's forge. */
export type CrossRepoDep = { repo: string; number: number };

/**
 * The cross-repo dependency lines of an issue body, in order, deduped. These live only in the
 * body (no queue.json field): `mergeDependsIntoBody` never matches them, so a same-repo
 * write-back keeps them. A line that names no repo in the form of `forge` (`FORGE_DEP_LINE_RE`) is ignored.
 */
export function parseCrossRepoDepsFromBody(body: string, forge: ForgeType = 'github'): CrossRepoDep[] {
  const seen = new Set<string>();
  const deps: CrossRepoDep[] = [];
  for (const line of body.split('\n')) {
    const match = line.trim().match(FORGE_DEP_LINE_RE[forge]);
    if (!match?.[1]) continue;
    const dep = { repo: match[1], number: Number(match[3]) };
    const key = `${dep.repo}#${dep.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deps.push(dep);
  }
  return deps;
}

/** Why a cross-repo dependency is still unmet: its PR's landing, or `unreadable` when the forge read failed. */
export type CrossRepoDepState = Exclude<PrLandingState, 'merged'> | 'unreadable';

/** `foldedInto`: the PR of the same repo that took over a `folded-into` one. */
export type CrossRepoBlocker = { issue: number; dep: CrossRepoDep; state: CrossRepoDepState; foldedInto?: number };

/** Reads the landing of PR `number` in `repo`; null when it cannot be read. */
export type CrossRepoLandingReader = (repo: string, number: number) => PrLanding | null;

/**
 * The unmet cross-repo dependencies of `issues`: their body lines plus the ones declared only on
 * the forge (`forgeDeclared`, from each queue issue's `forge_deps`, forge-sync.md § 6.8), each once.
 * Only the other repo's forge merged state satisfies one; an unreadable PR (null or a throwing
 * read) stays a blocker, never satisfied.
 */
export function crossRepoBlockers(
  issues: { number: number; body: string }[],
  read: CrossRepoLandingReader,
  forgeDeclared: Map<number, CrossRepoDep[]> = new Map(),
  forge: ForgeType = 'github',
): CrossRepoBlocker[] {
  const blockers: CrossRepoBlocker[] = [];
  const landingCache = new Map<string, PrLanding | null>();
  for (const issue of issues) {
    const deps = [...parseCrossRepoDepsFromBody(issue.body, forge), ...(forgeDeclared.get(issue.number) ?? [])];
    const seen = new Set<string>();
    for (const dep of deps) {
      const key = `${dep.repo}#${dep.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let landing: PrLanding | null;
      if (landingCache.has(key)) {
        landing = landingCache.get(key)!;
      } else {
        try {
          landing = read(dep.repo, dep.number);
        } catch {
          landing = null;
        }
        landingCache.set(key, landing);
      }
      if (landing?.state === 'merged') continue;
      const foldedInto = landing?.state === 'folded-into' ? landing.foldedIntoPr : null;
      blockers.push({ issue: issue.number, dep, state: landing ? landing.state : 'unreadable', ...(foldedInto ? { foldedInto } : {}) });
    }
  }
  return blockers;
}

const BLOCKER_REASON: Record<CrossRepoDepState, (b: CrossRepoBlocker) => string> = {
  open: () => 'not merged yet',
  'closed-unmerged': () => 'closed without merging',
  'folded-into': ({ dep, foldedInto }) => `folded into ${foldedInto ? `${dep.repo}#${foldedInto}` : 'another pull request'}, point the dependency at that one`,
  unreadable: () => 'merged state unreadable, treated as unmet',
};

/** The blocker text of one unmet dependency, as a "Merge next" item names it. */
export function crossRepoBlockerText(b: CrossRepoBlocker): string {
  return `waits on ${b.dep.repo}#${b.dep.number} (cross-repo, ${BLOCKER_REASON[b.state](b)})`;
}

function isDepLine(line: string): boolean {
  return DEP_LINE_RE.test(line.trim());
}

/** A dependency line the write-back leaves as it is: the canonical form, or one with a note its author wrote. */
function isSettledDepLine(line: string): boolean {
  return /^Blocked by #\d+$/.test(line.trim()) || DEP_LINE_RE.exec(line.trim())?.groups?.note !== undefined;
}

function formatDepLine(issueNum: number): string {
  return `Blocked by #${issueNum}`;
}

export function mergeDependsIntoBody(body: string, dependsOn: number[]): string {
  const targetDeps = [...new Set(dependsOn)].sort((a, b) => a - b);
  const existingDeps = [...parseDependsFromBody(body)].sort((a, b) => a - b);

  const depsUnchanged =
    targetDeps.length === existingDeps.length &&
    targetDeps.every((d, i) => d === existingDeps[i]);

  if (depsUnchanged) {
    const hasAlias = body.split('\n').some((line) => isDepLine(line) && !isSettledDepLine(line));
    if (!hasAlias) return body;
  }

  const { kept, noted } = splitDependencyLines(body.split('\n'), DEP_LINE_RE, (m) => String(Number(m[1])), new Set(targetDeps.map(String)));
  return placeDependencyLines(kept, targetDeps.filter((d) => !noted.has(String(d))).map(formatDepLine));
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk as Buffer));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    process.stdin.on('error', reject);
  });
}

const USAGE = 'Usage: bun scripts/forge-deps.ts merge-body --deps 11,12 < body.md';
const POSITIVE_ISSUE_RE = /^[1-9]\d*$/;

export function parseDepsArg(raw: string): number[] {
  if (raw === '') return [];
  const deps: number[] = [];
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!POSITIVE_ISSUE_RE.test(token)) {
      throw new Error(`forge-deps: invalid issue number in --deps: ${JSON.stringify(part)}`);
    }
    const n = Number(token);
    if (!Number.isSafeInteger(n)) {
      throw new Error(`forge-deps: issue number out of safe integer range in --deps: ${token}`);
    }
    deps.push(n);
  }
  return deps;
}

export function parseMergeBodyArgs(argv: string[]): number[] {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['deps']);
  if (unknown.length > 0) {
    throw new Error(`forge-deps: unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  }

  let depsCount = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      throw new Error('forge-deps: unexpected argument: --');
    }
    if (arg === '--deps') {
      depsCount++;
      if (depsCount > 1) {
        throw new Error('forge-deps: duplicate flag: --deps');
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        i++;
      }
      continue;
    }
    throw new Error(`forge-deps: unexpected positional argument: ${arg}`);
  }

  if (flags.deps === undefined) {
    throw new Error('forge-deps: missing required flag --deps');
  }
  if (typeof flags.deps !== 'string') {
    throw new Error('forge-deps: --deps requires a value');
  }

  return parseDepsArg(flags.deps);
}

if (import.meta.main) {
  const cmd = process.argv[2];

  if (cmd === 'merge-body') {
    let deps: number[];
    try {
      deps = parseMergeBodyArgs(process.argv.slice(3));
    } catch (error) {
      console.error(`${(error as Error).message}\n${USAGE}`);
      process.exit(2);
    }

    const body = await readStdin();
    const merged = mergeDependsIntoBody(body, deps);
    process.stdout.write(merged);
    if (!merged.endsWith('\n')) {
      process.stdout.write('\n');
    }
  } else {
    console.error(USAGE);
    process.exit(1);
  }
}
