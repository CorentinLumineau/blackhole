import type { PrLanding, PrLandingState } from './lib/forge-adapter/pr-landing.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';

/**
 * What may follow the number of a dependency line: a note in parentheses and a full stop. Any other text makes the line
 * prose, such as `After #12, the docs are out of date`.
 */
const LINE_END = String.raw`(?:\s+merges)?(?:\s*(?<note>\([^()]*(?:\([^()]*\)[^()]*)*\)))?\.?\s*$`;
const depLine = (target: string): RegExp => new RegExp(String.raw`^(?:blocked by|depends on|after)\s+${target}${LINE_END}`, 'i');

const DEP_LINE_RE = depLine(String.raw`#(\d+)`);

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

const OWNER_NAME_LINE = depLine(String.raw`(?:([A-Za-z0-9][\w.-]*\/[\w.-]+))?(#)(\d+)`);
/**
 * A dependency line per forge, with the keywords of `DEP_LINE_RE`: the repo (absent for the own one), the sigil, the
 * number, and the group `note`. GitHub and Gitea name another repo as exactly `owner/name`; a GitLab project path may nest groups, and `!N` is
 * a merge request.
 */
export const FORGE_DEP_LINE_RE: Record<ForgeType, RegExp> = {
  github: OWNER_NAME_LINE,
  gitea: OWNER_NAME_LINE,
  gitlab: depLine(String.raw`(?:([A-Za-z0-9][\w.-]*(?:\/[\w.-]+)+))?([#!])(\d+)`),
};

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

/**
 * Splits `lines` for a write-back: `kept` is every line but the dependency lines, plus the first line with a note per
 * wanted dependency; `noted` names those, which need no canonical line. `keyOf` identifies the dependency of a match.
 */
export function splitDependencyLines(
  lines: string[],
  re: RegExp,
  keyOf: (match: RegExpMatchArray) => string,
  wanted: ReadonlySet<string>,
): { kept: string[]; noted: Set<string> } {
  const noted = new Set<string>();
  const kept = lines.filter((line) => {
    const match = line.trim().match(re);
    if (!match) return true;
    const key = keyOf(match);
    if (match.groups?.note === undefined || !wanted.has(key) || noted.has(key)) return false;
    noted.add(key);
    return true;
  });
  return { kept, noted };
}

function formatDepLine(issueNum: number): string {
  return `Blocked by #${issueNum}`;
}

function findDependenciesSection(lines: string[]): { start: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+dependencies\s*$/i.test(lines[i].trim())) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^##\s+/.test(lines[j])) {
          end = j;
          break;
        }
      }
      return { start: i, end };
    }
  }
  return null;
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

/**
 * Puts `depLines` at the top of the body's `## Dependencies` section (appending the section when
 * there is none) and returns the body. `nonDepLines` is the body already stripped of the lines
 * the caller owns; everything else, prose inside the section included, is kept in order.
 */
export function placeDependencyLines(nonDepLines: string[], depLines: string[]): string {
  if (depLines.length === 0) {
    return trimTrailingBlankLines(nonDepLines).join('\n');
  }

  const section = findDependenciesSection(nonDepLines);

  if (section) {
    const before = nonDepLines.slice(0, section.start + 1);
    // Everything strictly between the header and the next section that isn't
    // a dependency line (already filtered out above) — freeform prose,
    // blank lines, etc. This must be preserved, not discarded (V-FIX-01: the
    // prior slice-and-replace approach silently dropped non-dep content).
    const preserved = nonDepLines.slice(section.start + 1, section.end);
    const after = nonDepLines.slice(section.end);
    const result = [...before, ...depLines, ...preserved, ...after];
    return trimTrailingBlankLines(result).join('\n');
  }

  const result = [...nonDepLines];
  if (result.length > 0 && result[result.length - 1] !== '') {
    result.push('');
  }
  result.push('## Dependencies', ...depLines);
  return trimTrailingBlankLines(result).join('\n');
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }
  return out;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk as Buffer));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    process.stdin.on('error', reject);
  });
}

function parseDepsArg(raw: string): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => !Number.isNaN(n));
}

if (import.meta.main) {
  const cmd = process.argv[2];

  if (cmd === 'merge-body') {
    let depsArg = '';
    for (let i = 3; i < process.argv.length; i++) {
      if (process.argv[i] === '--deps' && process.argv[i + 1]) {
        depsArg = process.argv[i + 1];
        break;
      }
    }

    const deps = parseDepsArg(depsArg);
    const body = await readStdin();
    const merged = mergeDependsIntoBody(body, deps);
    process.stdout.write(merged);
    if (!merged.endsWith('\n')) {
      process.stdout.write('\n');
    }
  } else {
    console.error('Usage: bun scripts/forge-deps.ts merge-body --deps 11,12 < body.md');
    process.exit(1);
  }
}
