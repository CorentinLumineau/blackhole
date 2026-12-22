import type { LedgerEntry } from './ledger.ts';
import type { LoopManifest } from './manifest.ts';
import type { Loop } from './read-loops.ts';

// Which loop an idle campaign works on next: the one left alone the longest.

export type NextLoop = {
  loop: { id: string; title: string; initiative: string; milestone: string; attempts: number } | null;
  skipped: Array<{ id: string; reason: string }>;
};

/** Title of the issue one run of a loop is worked under; an open one means the loop is taken. */
export const loopIssueTitle = (id: string): string => `[Kaizen] loop ${id}`;

/** A whole budget of discarded attempts in a row, on the terms the manifest sets today. */
const isExhausted = (m: LoopManifest, entries: LedgerEntry[]): boolean => {
  const recent = entries.filter((e) => e.scope_version === m.scope_version).slice(-m.max_budget.attempts);
  return recent.length === m.max_budget.attempts && recent.every((e) => e.verdict === 'discarded');
};

export function nextLoop(loops: Loop[], openTitles: string[], pausedInitiatives: string[] = []): NextLoop {
  const skipped: NextLoop['skipped'] = [];
  const free = loops.filter(({ manifest: m, entries }) => {
    const reason = openTitles.includes(loopIssueTitle(m.id))
      ? 'has an open issue'
      : pausedInitiatives.includes(m.initiative.id)
        ? `initiative ${m.initiative.id} is paused`
        : isExhausted(m, entries)
          ? `last ${m.max_budget.attempts} attempts were discarded`
          : null;
    if (reason) skipped.push({ id: m.id, reason });
    return !reason;
  });
  const lastRun = (entries: LedgerEntry[]): number => (entries.length ? Date.parse(entries.at(-1)!.date) : 0);
  const [first] = free.sort((a, b) => lastRun(a.entries) - lastRun(b.entries) || (a.manifest.id < b.manifest.id ? -1 : 1));
  if (!first) return { loop: null, skipped };
  const { id, initiative, max_budget } = first.manifest;
  return { loop: { id, title: loopIssueTitle(id), initiative: initiative.id, milestone: initiative.milestone, attempts: max_budget.attempts }, skipped };
}
