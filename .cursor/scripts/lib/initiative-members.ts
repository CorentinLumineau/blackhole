import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { loopIssueTitle } from './improvement-loop/next.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { droppedSets, isEndedDrain } from './wave-group.ts';

/**
 * Queue key → the initiative the issue works for: the one its entry names, else the one whose improvement loop it is the
 * issue of, else the one whose milestone lists it and that it has not left for good; an ended drain counts only when no other
 * milestone lists it.
 */
export function initiativeMembers(issues: Record<string, QueueIssue>, initiatives: Record<string, Initiative> = {}, loops: Loop[] = []): Map<string, string> {
  const listed = new Map<string, string>();
  const milestones = Object.entries(initiatives).flatMap(([id, ini]) => ini.milestones.map((m) => ({ id, m })));
  for (const { id, m } of [...milestones.filter(({ m }) => isEndedDrain(m)), ...milestones.filter(({ m }) => !isEndedDrain(m))]) {
    const { permanent } = droppedSets(m.dropped);
    for (const n of m.issues) if (!permanent.has(n)) listed.set(String(n), id);
  }
  const byTitle = new Map(loops.map((l) => [loopIssueTitle(l.manifest.id), l.manifest.initiative.id]));
  const members = new Map<string, string>();
  for (const [key, issue] of Object.entries(issues)) {
    const id = issue.initiative ?? byTitle.get(issue.title ?? '') ?? listed.get(key);
    if (id !== undefined) members.set(key, id);
  }
  return members;
}
