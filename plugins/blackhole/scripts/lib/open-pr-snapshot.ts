import { spawnSync } from 'child_process';
import { errorLine } from './error-line.ts';
import type { ForgeAdapter, ForgePr, ForgeStack } from './forge-adapter/types.ts';
import { readJsonFile, writeJsonAtomic } from './fs.ts';
import { gitFailureText, gitSpawnGuard } from './git-network.ts';
import type { NativeStackRef, StackApiStatus } from './native-stack.ts';

// One bounded read of every open PR in the target repo, shared by all campaign PRs in a turn
// (stack overlap, ADR-051). Files come from one `git fetch` of the open PRs' `refs/pull/N/head`
// (`fetchOpenPrRefs` says what happens when the remote lacks one); REST `prFiles` with a head-sha
// cache is the fallback. A snapshot that could not be read in full
// is `unknown`, never an empty list: "I could not look" must not certify "nothing overlaps".

/** Open PRs above this count make the snapshot unknown; 1000 is the 10-page budget at 100 a page. */
export const MAX_OPEN_PRS = 1000;

export const PR_REF_PREFIX = 'refs/blackhole/pr/';
const ORIGIN_REF_PREFIX = 'refs/remotes/origin/';

export type SnapshotPr = {
  number: number;
  headRefName: string;
  headSha: string;
  baseRefName: string;
  /** A fork head can never be a base branch. */
  isFork: boolean;
  draft: boolean;
  createdAt: string | null;
  /** Paths the PR changes against its own base; null when they could not be read (unknown, not empty). */
  files: string[] | null;
  /** Set only for a member of an open native stack whose members form one linear chain; absent or null otherwise. */
  nativeStack?: NativeStackRef | null;
};

export type OpenPrSnapshot =
  | { status: 'ok'; prs: SnapshotPr[]; filesSource: 'refs' | 'rest' | 'mixed' }
  | { status: 'unknown'; reason: string };

export type GitResult = { code: number; stdout: string; stderr: string };

export type PrFilesCache = {
  version: 1;
  entries: Record<string, { headSha: string; baseRefName: string; files: string[] }>;
};

export type SnapshotIo = {
  /** Open PRs, at most `limit` rows. One call, however many pages the forge needs. */
  listOpenPrs(limit: number): Promise<ForgePr[]>;
  prFiles(pr: number): Promise<string[]>;
  /** Open native stacks; bound only when the stack API is recorded `available`. A throw makes the snapshot unknown. */
  listNativeStacks?(): Promise<ForgeStack[]>;
  git(args: string[]): GitResult;
  readCache(): PrFilesCache | null;
  writeCache(cache: PrFilesCache): void;
};

/**
 * Position and size of each native-stack member, from the base/head chain among the members
 * (never from API order). A stack whose members are not one linear chain of open, same-repo PRs
 * (a fan-out, a fork head or a member missing from the open list) marks each member we can see
 * `unsupported`, so the guards refuse to act on it and it is left to manual handling.
 */
const nativeStackRefs = (stacks: ForgeStack[], prs: SnapshotPr[]): Map<number, NativeStackRef> => {
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const refs = new Map<number, NativeStackRef>();
  for (const stack of stacks) {
    const members = stack.members.map((m) => byNumber.get(m.number));
    const markUnsupported = () => {
      for (const m of members) if (m) refs.set(m.number, { number: stack.number, position: 0, size: 0, unsupported: true });
    };
    if (members.length === 0 || members.some((m) => m === undefined || m.isFork)) {
      markUnsupported();
      continue;
    }
    const chain = members as SnapshotPr[];
    const heads = new Set(chain.map((m) => m.headRefName));
    const bottoms = chain.filter((m) => !heads.has(m.baseRefName));
    const children = (m: SnapshotPr) => chain.filter((c) => c.baseRefName === m.headRefName);
    const ordered: SnapshotPr[] = [];
    if (heads.size === chain.length && bottoms.length === 1) {
      for (let cur: SnapshotPr | undefined = bottoms[0]; cur && ordered.length <= chain.length; cur = children(cur)[0]) {
        if (children(cur).length > 1) {
          ordered.length = 0;
          break;
        }
        ordered.push(cur);
      }
    }
    if (ordered.length !== chain.length) {
      markUnsupported();
      continue;
    }
    ordered.forEach((m, i) => refs.set(m.number, { number: stack.number, position: i + 1, size: ordered.length, bottom: ordered[0].number }));
  }
  return refs;
};

const prRef = (n: number): string => `${PR_REF_PREFIX}${n}`;

const toSnapshotPr = (pr: ForgePr): SnapshotPr | string => {
  if (!pr.headRefOid) return `PR #${pr.number} has no head sha`;
  if (!pr.baseRefName) return `PR #${pr.number} has no base branch`;
  if (typeof pr.headRepoIsFork !== 'boolean') return `PR #${pr.number} does not say whether its head is a fork`;
  return {
    number: pr.number,
    headRefName: pr.headRefName,
    headSha: pr.headRefOid,
    baseRefName: pr.baseRefName,
    isFork: pr.headRepoIsFork,
    draft: pr.draft === true,
    createdAt: pr.createdAt ?? null,
    files: null,
  };
};

/** Revision a PR's base resolves to locally: the fetched ref of the open PR it is stacked on, else origin's branch. */
const baseRevOf = (pr: SnapshotPr, byHeadBranch: Map<string, SnapshotPr>): string => {
  const parent = byHeadBranch.get(pr.baseRefName);
  return parent ? prRef(parent.number) : `${ORIGIN_REF_PREFIX}${pr.baseRefName}`;
};

/** A fork's head branch name is its own: it can never be the base another PR targets. */
const ownHeadBranches = (prs: SnapshotPr[]): Map<string, SnapshotPr> => new Map(prs.filter((p) => !p.isFork).map((p) => [p.headRefName, p]));

/**
 * The revisions each PR in `snapshot` is proposed onto, by number: its own base and, for a stacked PR, the bases of the
 * open PRs below it, normally down to the target branch, which a child may have merged ahead of its parent. The walk ends at
 * a base branch with no open PR of its own. None for a PR it does not hold.
 */
export const prBaseRevs = (snapshot: OpenPrSnapshot): ((pr: number) => string[]) => {
  const prs = snapshot.status === 'ok' ? snapshot.prs : [];
  const byHeadBranch = ownHeadBranches(prs);
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  return (pr) => {
    const revs = new Set<string>();
    for (let cur = byNumber.get(pr); cur && !revs.has(baseRevOf(cur, byHeadBranch)); cur = byHeadBranch.get(cur.baseRefName)) {
      revs.add(baseRevOf(cur, byHeadBranch));
    }
    return [...revs];
  };
};

const filesFromRefs = (io: SnapshotIo, pr: SnapshotPr, byHeadBranch: Map<string, SnapshotPr>): string[] | null => {
  const mergeBase = io.git(['merge-base', baseRevOf(pr, byHeadBranch), prRef(pr.number)]);
  const base = mergeBase.stdout.trim();
  if (mergeBase.code !== 0 || !base) return null;
  // --no-renames lists both sides of a rename, as the REST path does.
  const diff = io.git(['diff', '--name-only', '--no-renames', base, prRef(pr.number)]);
  if (diff.code !== 0) return null;
  return diff.stdout.split('\n').filter(Boolean);
};

const NO_PRS: ReadonlySet<number> = new Set();

/**
 * Fetches the head and the base of every open PR, and returns the numbers of the PRs whose two sides are now local.
 * Git fails a whole fetch over one ref the remote does not have, so on a failure the remote is asked which ones it has: a
 * PR with no `refs/pull/N/head` is then fetched from its branch, never a fork's. A PR with neither loses the local ref of an
 * earlier fetch, so that no later reader takes its old commit for its head.
 */
const fetchOpenPrRefs = (io: SnapshotIo, prs: SnapshotPr[], byHeadBranch: Map<string, SnapshotPr>): ReadonlySet<number> => {
  if (prs.length === 0) return NO_PRS;
  const pullHead = (p: SnapshotPr) => `refs/pull/${p.number}/head`;
  const branch = (name: string) => `refs/heads/${name}`;
  const bases = [...new Set(prs.filter((p) => !byHeadBranch.has(p.baseRefName)).map((p) => p.baseRefName))].sort();
  const fetchRefs = (heads: Map<number, string>, baseNames: string[]): boolean =>
    io.git([
      'fetch',
      '--no-tags',
      '--quiet',
      'origin',
      ...[...heads].map(([n, ref]) => `+${ref}:${prRef(n)}`),
      ...baseNames.map((b) => `+${branch(b)}:${ORIGIN_REF_PREFIX}${b}`),
    ]).code === 0;
  if (fetchRefs(new Map(prs.map((p) => [p.number, pullHead(p)])), bases)) return new Set(prs.map((p) => p.number));

  const candidates = (p: SnapshotPr) => (p.isFork ? [pullHead(p)] : [pullHead(p), branch(p.headRefName)]);
  const wanted = new Set([...prs.flatMap(candidates), ...bases.map(branch)]);
  const listed = io.git(['ls-remote', 'origin', ...wanted]);
  if (listed.code !== 0) return NO_PRS;
  const onRemote = new Set(listed.stdout.split('\n').map((line) => line.split('\t')[1]));
  const heads = new Map<number, string>();
  for (const p of prs) {
    const ref = candidates(p).find((r) => onRemote.has(r));
    if (ref) {
      heads.set(p.number, ref);
      continue;
    }
    io.git(['update-ref', '-d', prRef(p.number)]);
    console.error(`PR #${p.number} has no head ref on origin: its files come from the forge, and no overlap with it can be decided`);
  }
  const heldBases = bases.filter((b) => onRemote.has(branch(b)));
  // Every ref is there, so the fetch failed for another reason and the same one would fail again.
  if (prs.every((p) => heads.get(p.number) === pullHead(p)) && heldBases.length === bases.length) return NO_PRS;
  if (heads.size === 0 || !fetchRefs(heads, heldBases)) return NO_PRS;
  const baseIsLocal = (p: SnapshotPr): boolean => {
    const parent = byHeadBranch.get(p.baseRefName);
    return parent ? heads.has(parent.number) : heldBases.includes(p.baseRefName);
  };
  return new Set(prs.filter((p) => heads.has(p.number) && baseIsLocal(p)).map((p) => p.number));
};

export const buildOpenPrSnapshot = async (io: SnapshotIo): Promise<OpenPrSnapshot> => {
  let rows: ForgePr[];
  try {
    rows = await io.listOpenPrs(MAX_OPEN_PRS + 1);
  } catch (err) {
    return { status: 'unknown', reason: `open PR list failed: ${(err as Error).message}` };
  }
  if (rows.length > MAX_OPEN_PRS) {
    return { status: 'unknown', reason: `more than ${MAX_OPEN_PRS} open PRs; the snapshot is bounded` };
  }
  const prs: SnapshotPr[] = [];
  for (const row of rows) {
    const mapped = toSnapshotPr(row);
    if (typeof mapped === 'string') return { status: 'unknown', reason: mapped };
    prs.push(mapped);
  }

  if (io.listNativeStacks) {
    try {
      const refs = nativeStackRefs(await io.listNativeStacks(), prs);
      for (const pr of prs) pr.nativeStack = refs.get(pr.number) ?? null;
    } catch (err) {
      return { status: 'unknown', reason: `native stack list failed: ${(err as Error).message}` };
    }
  }

  const byHeadBranch = ownHeadBranches(prs);
  const fetched = fetchOpenPrRefs(io, prs, byHeadBranch);
  const cache = io.readCache();
  const next: PrFilesCache = { version: 1, entries: {} };
  let viaRefs = 0;
  let viaRest = 0;

  for (const pr of prs) {
    const local = fetched.has(pr.number) ? filesFromRefs(io, pr, byHeadBranch) : null;
    if (local) {
      pr.files = local;
      viaRefs++;
    } else {
      const hit = cache?.entries[String(pr.number)];
      if (hit && hit.headSha === pr.headSha && hit.baseRefName === pr.baseRefName) {
        pr.files = hit.files;
      } else {
        try {
          pr.files = await io.prFiles(pr.number);
        } catch (error) {
          console.error(`files of PR #${pr.number} not read: ${errorLine(error)}`);
          pr.files = null;
        }
      }
      viaRest++;
    }
    if (pr.files) next.entries[String(pr.number)] = { headSha: pr.headSha, baseRefName: pr.baseRefName, files: pr.files };
  }

  if (viaRest > 0) io.writeCache(next);
  return { status: 'ok', prs, filesSource: viaRest === 0 ? 'refs' : viaRefs === 0 ? 'rest' : 'mixed' };
};

/** The cache is orchestrator-written under `.blackhole/` (gitignored); a missing or corrupt file reads as no cache. */
export const fsPrFilesCacheIo = (file: string): Pick<SnapshotIo, 'readCache' | 'writeCache'> => ({
  readCache: () => {
    try {
      const parsed = readJsonFile(file, file) as PrFilesCache;
      return parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object' ? parsed : null;
    } catch {
      return null;
    }
  },
  writeCache: (cache) => {
    writeJsonAtomic(file, cache, { indent: 0, trailingNewline: false, ensureDir: true });
  },
});

/**
 * Binds the snapshot to a forge adapter, a git checkout and the cache file. Native stacks are read
 * only when `stackApi` is `available` (the recorded probe result) and the adapter can list them;
 * any other value leaves every PR outside a stack, as before native stacks.
 */
export const adapterSnapshotIo = (adapter: ForgeAdapter, repoRoot: string, cacheFile: string, stackApi: StackApiStatus = 'unknown'): SnapshotIo => ({
  listOpenPrs: (limit) => adapter.prList({ state: 'open', limit }),
  prFiles: (n) => adapter.prFiles(n),
  ...(stackApi === 'available' && adapter.forge === 'github' && adapter.stacks ? { listNativeStacks: () => adapter.stacks!() } : {}),
  git: (args) => {
    const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8', ...gitSpawnGuard(args) });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: gitFailureText(r) };
  },
  ...fsPrFilesCacheIo(cacheFile),
});
