import { spawnSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveStateStore } from './campaign-status/keep-awake.ts';
import { withDirMutex } from './file-lock.ts';
import { readTextIfPresent } from './fs.ts';
import { GIT_REPO_ENV_VARS } from './git-env-guard.ts';
import { gitFailureText, gitSpawnGuard } from './git-network.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, LANE_NAME } from './lane.ts';
import type { GitRun, GitRunner } from './merged-branch-cleanup.ts';
import { accountKey } from './worker-slots.ts';

// The claim on an issue (ADR-139 § 5): one git ref per issue on the forge. Its tip is an empty commit whose message is the
// claim record. A write is a push of a child of the tip its writer read, so of two concurrent writers the server accepts
// one; nothing is ever forced. The labels stay a sign for people and for tools that know no claim ref.

const CLAIM_REFS = 'refs/blackhole/claims/issue-';
export const claimRef = (issue: number): string => `${CLAIM_REFS}${issue}`;

/** A claim not renewed for this long is no longer proof of work going on. */
export const CLAIM_LEASE_MS = 2 * 60 * 60_000;
/** What another holder waits after the lease: with it a campaign paused for a five-hour usage window keeps its work. */
export const CLAIM_GRACE_MS = 4 * 60 * 60_000;
/** An own claim older than this is renewed by the forge sync, well inside the lease. */
export const CLAIM_RENEW_MS = 30 * 60_000;

/**
 * One campaign in one clone. `host`: a hash that the campaign folders of one account on one machine have in common, for
 * one repository. The repository is part of it, so that the public refs of two repositories cannot be linked.
 * `shared`: its state travels on the state branch, so another machine can continue its work.
 */
export type ClaimHolder = { lane: string; holder: string; host?: string; shared?: true };
/** `replaced`: the holders whose claim was taken over, latest last. `since`: when `holder` got the claim; a renewal keeps it, `at` moves. */
export type ClaimRecord = ClaimHolder & { v: 1; state: 'held' | 'free'; at: string; since?: string; replaced?: string[] };
export type ClaimTip = { oid: string; record: ClaimRecord };
/** `parent` is the tip the writer read, null when it read none. */
export type ClaimWrite = { issue: number; parent: string | null; record: ClaimRecord };
export interface ClaimStore {
  /** The tips of `issues`, or of every claimed issue. Throws when they cannot be read. */
  read(issues?: number[]): Map<number, ClaimTip>;
  /** Writes each record on the tip its writer read; `atomic` lands all or none. `reason` says why something did not land. */
  write(writes: ClaimWrite[], opts: { atomic: boolean }): { landed: number[]; reason?: string };
}

/** `lane@holder`, for notes and verdicts. */
export const holderName = (r: ClaimHolder): string => `${r.lane}@${r.holder.slice(0, 8)}`;

/** An unreadable run context counts as local: the longer wait before a takeover is the safe side. */
const isStateShared = (campaignDir: string, env: Record<string, string | undefined>): boolean => {
  try {
    return resolveStateStore(campaignDir, env) === 'branch';
  } catch {
    return false;
  }
};

/**
 * A random id of the clone `repoDir` sits in, made on first use. It lives in the git common dir, which no clone, push or state
 * branch carries over: cloud containers share a host name and a path, so only this tells two of them apart. Empty outside a
 * repository, where there is no claim ref to hold.
 */
function cloneId(repoDir: string): string {
  const common = claimGit(repoDir, ['rev-parse', '--git-common-dir']);
  if (!common.ok) return '';
  const file = path.join(path.resolve(repoDir, common.stdout.trim()), 'blackhole', 'clone-id');
  const make = (): string => {
    const id = randomUUID();
    fs.writeFileSync(`${file}.tmp`, id);
    fs.renameSync(`${file}.tmp`, file);
    return id;
  };
  try {
    return readTextIfPresent(file) || withDirMutex(`${file}.lock`, () => readTextIfPresent(file) || make());
  } catch {
    // A read-only git directory: a new identity each time holds nothing, where a constant one would match another container's.
    return randomUUID();
  }
}

const hashOf = (...parts: string[]): string => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 12);

/** The URL of `origin`, or nothing. Clones with another spelling of it do not count as one host: the longer wait is the safe side. */
const originOf = (dir: string): string => {
  const url = claimGit(dir, ['remote', 'get-url', 'origin']);
  return url.ok ? url.stdout.trim() : '';
};

/** The identity a campaign claims under. Host name and paths are hashed: claim refs of a public repo are public. */
export function claimHolder(campaignDir: string, lane: string, env: Record<string, string | undefined> = process.env): ClaimHolder {
  const dir = path.resolve(campaignDir);
  const real = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  return { lane, holder: hashOf(os.hostname(), real, cloneId(path.dirname(dir))), host: hashOf(os.hostname(), os.homedir(), accountKey(env), originOf(dir)), ...(isStateShared(dir, env) ? { shared: true as const } : {}) };
}

export type ClaimStanding = 'free' | 'mine' | 'held' | 'expired';

/**
 * Whether `me` continues the line of work of `record`, and so takes its expired claim over without the grace. A session on
 * the same host may only be silent, not stopped: waiting for its usage window, it can lose its claims to a sibling. It
 * learns that from `checkClaim` only while the sibling holds the claim: a released one reads as `NONE`.
 */
const isSuccessor = (record: ClaimRecord, me: ClaimHolder): boolean =>
  record.lane === me.lane && ((record.shared === true && me.shared === true) || (record.host !== undefined && record.host === me.host));

const idleOf = (record: ClaimRecord, now: number): number => Math.abs(now - Date.parse(record.at));

/** Where `me` stands with a claim: anything but `held` may be taken. The age is absolute, so a wrong clock cannot hold for ever. */
export function standingOf(record: ClaimRecord | null, me: ClaimHolder, now: number): ClaimStanding {
  if (!record || record.state === 'free') return 'free';
  if (record.lane === me.lane && record.holder === me.holder) return 'mine';
  return idleOf(record, now) > CLAIM_LEASE_MS + (isSuccessor(record, me) ? 0 : CLAIM_GRACE_MS) ? 'expired' : 'held';
}

/**
 * Whether the lane label of an issue is that of a claim left behind: still held, past its lease and open to `me`. `mine`
 * alone does not say so, because two sessions of one campaign folder are the same holder. The label can also be a later
 * one, by something that writes no claim ref: beside a free claim, whose release takes the label off (or fails and says
 * so), and beside a claim older than the label lease, whose own label is swept by then.
 */
export const isClaimAbandoned = (record: ClaimRecord, me: ClaimHolder, now: number): boolean => {
  const idle = idleOf(record, now);
  return record.state === 'held' && idle > CLAIM_LEASE_MS && idle <= DEFAULT_CLAIM_LEASE_HOURS * 3_600_000 && standingOf(record, me, now) !== 'held';
};

const MAX_REPLACED = 20;

/** The next record on top of `before`; a holder that claims again leaves the replaced ones. */
const recordOf = (state: ClaimRecord['state'], me: ClaimHolder, now: number, before?: ClaimRecord): ClaimRecord => {
  const replaced = [...new Set([...(before?.replaced ?? []), ...(before ? [before.holder] : [])])].filter((h) => h !== me.holder).slice(-MAX_REPLACED);
  const at = new Date(now).toISOString();
  const since = before?.holder === me.holder && before.state === 'held' ? (before.since ?? before.at) : at;
  return { v: 1, state, ...me, ...(replaced.length ? { replaced } : {}), at, since };
};

export type AcquireOutcome = {
  won: number[];
  lost: Array<{ issue: number; by: ClaimRecord }>;
  /** The record each won issue had before, when it had one. */
  before: Map<number, ClaimRecord>;
  /** The forge takes no claim ref: nothing was won or lost, the caller falls back to labels. */
  refused?: string;
};

const MAX_ROUNDS = 6;

/**
 * Claims every issue of `issues` no other holder has, all in one write; an own claim is renewed. A write the server turned
 * down is judged again from fresh tips: a rival's issue moves to `lost`. Two failed writes on unmoved refs mean `refused`.
 */
export function acquireClaims(store: ClaimStore, issues: number[], me: ClaimHolder, now: number): AcquireOutcome {
  let refusals = 0;
  let last: { tips: Map<number, ClaimTip>; want: number[]; reason: string } | null = null;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const tips = store.read(issues);
    const isUnmoved = last?.want.every((n) => tips.get(n)?.oid === last?.tips.get(n)?.oid) ?? false;
    if (isUnmoved && ++refusals === 2) return { won: [], lost: [], before: new Map(), refused: last?.reason };
    const lost = issues.flatMap((issue) => {
      const by = tips.get(issue)?.record ?? null;
      return by && standingOf(by, me, now) === 'held' ? [{ issue, by }] : [];
    });
    const want = issues.filter((n) => !lost.some((l) => l.issue === n));
    const before = new Map(want.flatMap((n) => (tips.has(n) ? [[n, (tips.get(n) as ClaimTip).record] as const] : [])));
    if (!want.length) return { won: [], lost, before };
    const { landed, reason } = store.write(want.map((issue) => ({ issue, parent: tips.get(issue)?.oid ?? null, record: recordOf('held', me, now, tips.get(issue)?.record) })), { atomic: true });
    if (landed.length === want.length) return { won: want, lost, before };
    last = { tips, want, reason: reason ?? 'the push failed' };
  }
  throw new Error(`claim refs of ${issues.map((n) => `#${n}`).join(', ')} kept moving`);
}

/** Writes `state` on each own claim that is older than `olderThan`; returns the issues it landed on. */
function rewrite(store: ClaimStore, tips: Map<number, ClaimTip>, issues: number[], me: ClaimHolder, now: number, state: ClaimRecord['state'], olderThan: number): number[] {
  const writes = issues.flatMap((issue) => {
    const tip = tips.get(issue);
    if (!tip || standingOf(tip.record, me, now) !== 'mine' || now - Date.parse(tip.record.at) < olderThan) return [];
    return [{ issue, parent: tip.oid, record: recordOf(state, me, now, tip.record) }];
  });
  return writes.length ? store.write(writes, { atomic: false }).landed : [];
}

/** Renews the own claims among `issues` last renewed at least `olderThan` ms ago. One another holder took meanwhile stays theirs. */
export const renewClaims = (store: ClaimStore, issues: number[], me: ClaimHolder, now: number, olderThan = 0, tips = store.read(issues)): number[] => rewrite(store, tips, issues, me, now, 'held', olderThan);

/** Frees the own claims among `issues`. The ref stays, with a `free` record: a late write of an old holder is still refused. */
export const releaseClaims = (store: ClaimStore, issues: number[], me: ClaimHolder, now: number, tips = store.read(issues)): number[] => rewrite(store, tips, issues, me, now, 'free', -Infinity);

export type ClaimCheck = { verdict: 'OWN' } | { verdict: 'NONE' } | { verdict: 'LOST'; by: ClaimRecord };

/**
 * Whether `me` still holds `issue`, asked before a push and before a merge; an own claim is renewed, so it cannot expire in
 * between. An expired claim it is the successor of is taken over: a PR that only waits for its merge is never dispatched
 * again, so nothing else would claim it for a new container. A holder that was itself replaced gets nothing back this way:
 * its work is the older one, and only a new dispatch may give it the issue again.
 */
export function checkClaim(store: ClaimStore, issue: number, me: ClaimHolder, now: number): ClaimCheck {
  const judge = (tips: Map<number, ClaimTip>): ClaimCheck => {
    const record = tips.get(issue)?.record ?? null;
    if (!record || record.state === 'free') return { verdict: 'NONE' };
    return standingOf(record, me, now) === 'mine' ? { verdict: 'OWN' } : { verdict: 'LOST', by: record };
  };
  const tips = store.read([issue]);
  const tip = tips.get(issue);
  if (tip && standingOf(tip.record, me, now) === 'expired' && isSuccessor(tip.record, me) && !tip.record.replaced?.includes(me.holder)) {
    const { won } = acquireClaims(store, [issue], me, now);
    return won.length ? { verdict: 'OWN' } : judge(store.read([issue]));
  }
  const first = judge(tips);
  if (first.verdict !== 'OWN' || renewClaims(store, [issue], me, now, 0, tips).length) return first;
  return judge(store.read([issue]));
}

/** `git -C <cwd> <args>` with a neutral identity, for commits that must name nobody, and messages in English. */
export const claimGit: GitRunner = (cwd, args): GitRun => {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  for (const role of ['AUTHOR', 'COMMITTER']) Object.assign(env, { [`GIT_${role}_NAME`]: 'blackhole', [`GIT_${role}_EMAIL`]: 'blackhole@localhost' });
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', input: '', ...gitSpawnGuard(args, env) });
  return { ok: res.status === 0, code: res.status ?? -1, stdout: res.stdout ?? '', stderr: gitFailureText(res) };
};

/** The record of a claim commit. One this code cannot read still holds, from its commit time, for the usual lease and grace. */
function parseRecord(message: string, committed: string): ClaimRecord {
  try {
    const r = JSON.parse(message) as Partial<ClaimRecord>;
    if (r.v === 1 && (r.state === 'held' || r.state === 'free') && LANE_NAME.test(r.lane ?? '') && /^[0-9a-f]{12}$/.test(r.holder ?? '') && Number.isFinite(Date.parse(r.at ?? ''))) {
      const replaced = Array.isArray(r.replaced) ? r.replaced.filter((h) => /^[0-9a-f]{12}$/.test(h)) : [];
      return { v: 1, state: r.state, lane: r.lane as string, holder: r.holder as string, ...(/^[0-9a-f]{12}$/.test(r.host ?? '') ? { host: r.host } : {}), ...(r.shared === true ? { shared: true } : {}), ...(replaced.length ? { replaced } : {}), ...(Number.isFinite(Date.parse(r.since ?? '')) ? { since: r.since } : {}), at: r.at as string };
    }
  } catch {
    // Not JSON: read as unknown below.
  }
  return { v: 1, state: 'held', lane: 'unknown', holder: 'unknown', at: new Date(Number(committed) * 1000).toISOString() };
}

const OIDS_PER_CALL = 500;

/** The claim refs of the `origin` of `repoDir`; null when there is no repository or no `origin` to keep them on. */
export function gitClaimStore(repoDir: string, git: GitRunner = claimGit): ClaimStore | null {
  if (!git(repoDir, ['remote', 'get-url', 'origin']).ok) return null;
  const must = (args: string[]): string => {
    const r = git(repoDir, args);
    if (!r.ok) throw new Error(`claim refs: git ${args[0]} failed: ${r.stderr || `exit ${r.code}`}`);
    return r.stdout;
  };
  const records = (oids: string[]): Map<string, ClaimRecord> | null => {
    const out = new Map<string, ClaimRecord>();
    for (let i = 0; i < oids.length; i += OIDS_PER_CALL) {
      const r = git(repoDir, ['log', '--no-walk=unsorted', '--format=%H%x09%ct%x09%s', ...oids.slice(i, i + OIDS_PER_CALL)]);
      if (!r.ok) return null;
      for (const line of r.stdout.split('\n').filter(Boolean)) {
        const [oid, committed, ...message] = line.split('\t');
        out.set(oid, parseRecord(message.join('\t'), committed));
      }
    }
    return out;
  };
  return {
    read(issues) {
      if (issues && !issues.length) return new Map();
      const listed = must(['ls-remote', 'origin', ...(issues ? issues.map(claimRef) : [`${CLAIM_REFS}*`])]);
      const refs = listed.split('\n').flatMap((line) => {
        const [oid, ref] = line.split('\t');
        const issue = ref?.startsWith(CLAIM_REFS) ? Number(ref.slice(CLAIM_REFS.length)) : NaN;
        return Number.isInteger(issue) ? [{ issue, oid, ref }] : [];
      });
      if (!refs.length) return new Map();
      const oids = refs.map((r) => r.oid);
      let known = records(oids);
      if (!known) {
        for (let i = 0; i < refs.length; i += OIDS_PER_CALL) must(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', ...refs.slice(i, i + OIDS_PER_CALL).map((r) => r.ref)]);
        known = records(oids);
      }
      if (!known) throw new Error('claim refs: a claim commit is missing after the fetch');
      return new Map(refs.sort((a, b) => a.issue - b.issue).map((r) => [r.issue, { oid: r.oid, record: (known as Map<string, ClaimRecord>).get(r.oid) as ClaimRecord }]));
    },
    write(writes, { atomic }) {
      const tree = must(['mktree']).trim();
      const specs = writes.map((w) => `${must(['commit-tree', tree, ...(w.parent ? ['-p', w.parent] : []), '-m', JSON.stringify(w.record)]).trim()}:${claimRef(w.issue)}`);
      const push = git(repoDir, ['push', '--porcelain', ...(atomic ? ['--atomic'] : []), 'origin', ...specs]);
      const landed = push.stdout.split('\n').flatMap((line) => {
        const [flag, spec] = line.split('\t');
        const ref = /^[ *=]$/.test(flag) ? spec?.slice(spec.indexOf(':') + 1) : undefined;
        return ref?.startsWith(CLAIM_REFS) ? [Number(ref.slice(CLAIM_REFS.length))] : [];
      });
      if (push.ok) return { landed: writes.map((w) => w.issue) };
      const reason = push.stdout.split('\n').find((l) => l.startsWith('!'))?.split('\t').slice(2).join(' ') || push.stderr.split('\n')[0] || `exit ${push.code}`;
      return { landed: atomic ? [] : landed, reason };
    },
  };
}
