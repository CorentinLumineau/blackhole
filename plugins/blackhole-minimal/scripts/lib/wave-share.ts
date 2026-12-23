import type { QueueIssue } from './campaign-status/types.ts';
import { globsMatchFiles, narrowPaths, touchPathsOverlap } from './stack-parent.ts';

// How one wave shares its slots: between repos (`nextRepo`), and between the issues of one milestone that do
// not touch each other (`disjointParts`). Pure; `planWave` owns the slots themselves.

/** What a repo has had and could use: `running` workers, live ones included, and the units it `wants`, running ones included. */
export type RepoShare = { repo: string; running: number; wants: number; drain: boolean; lastServed: number };

/**
 * The repo whose next unit takes the next slot. A repo with nothing running goes before any other: the one served
 * longest ago, then one with a pull request to finish, then flag order. After that, the most units wanted per
 * worker it would have (highest averages), so a slot one repo cannot use goes to whoever has the most work.
 */
export function nextRepo(shares: RepoShare[]): string | null {
  const unserved = shares.filter((s) => s.running === 0);
  if (unserved.length) return unserved.reduce((a, b) => (b.lastServed !== a.lastServed ? (b.lastServed < a.lastServed ? b : a) : b.drain && !a.drain ? b : a)).repo;
  const average = (s: RepoShare): number => s.wants / (s.running + 1);
  return shares.length ? shares.reduce((a, b) => (average(b) > average(a) ? b : a)).repo : null;
}

/**
 * `members` cut into parts that can run at the same time, each ascending. Two issues stay together when their paths
 * overlap, both match a hot file, or both need the migration slot. The first part is the one that stays the milestone's
 * unit: whatever holds a `begun` issue, else the part of the lowest issue, plus every issue whose paths are not
 * known (`narrowPaths`), since those could touch anything. The others follow by lowest issue. A `begun` issue whose
 * paths are not known keeps everything together.
 */
export function disjointParts(issues: Record<string, QueueIssue>, members: number[], opts: { begun?: number[]; defaultTouchPaths?: string[]; hotFiles?: string[] } = {}): number[][] {
  const paths = (n: number): string[] => issues[String(n)]?.touch_paths ?? [];
  const known = (n: number): boolean => narrowPaths(paths(n), opts.defaultTouchPaths);
  const hot = (n: number): boolean => globsMatchFiles(paths(n), opts.hotFiles ?? []);
  const together = (a: number, b: number): boolean =>
    touchPathsOverlap(paths(a), paths(b)) || (hot(a) && hot(b)) || Boolean(issues[String(a)]?.migration_slot && issues[String(b)]?.migration_slot);
  const begun = opts.begun ?? [];
  const sorted = [...members].sort((a, b) => a - b);
  if (!begun.every(known)) return [sorted];
  let parts: number[][] = [];
  for (const n of sorted.filter(known)) {
    const joined = parts.filter((p) => p.some((m) => together(m, n)));
    parts = [...parts.filter((p) => !joined.includes(p)), [...joined.flat(), n].sort((a, b) => a - b)];
  }
  parts.sort((a, b) => a[0] - b[0]);
  const staying = begun.length ? parts.filter((p) => p.some((n) => begun.includes(n))) : parts.slice(0, 1);
  const stay = [...staying.flat(), ...sorted.filter((n) => !known(n))].sort((a, b) => a - b);
  return [stay, ...parts.filter((p) => !staying.includes(p))];
}
