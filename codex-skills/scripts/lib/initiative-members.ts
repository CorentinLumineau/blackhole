import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { loopIssueTitle } from './improvement-loop/next.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { droppedSets } from './wave-group.ts';

/**
 * Queue key → the initiative the issue works for: the one its entry names, else the one whose milestone lists it and that it
 * has not left for good, else the one whose improvement loop it is the issue of (no milestone may list that one yet).
 */
export function initiativeMembers(issues: Record<string, QueueIssue>, initiatives: Record<string, Initiative> = {}, loops: Loop[] = []): Map<string, string> {
  const listed = new Map<string, string>();
  for (const [id, ini] of Object.entries(initiatives)) {
    for (const m of ini.milestones) {
      const { permanent } = droppedSets(m.dropped);
      for (const n of m.issues) if (!permanent.has(n)) listed.set(String(n), id);
    }
  }
  const byTitle = new Map(loops.map((l) => [loopIssueTitle(l.manifest.id), l.manifest.initiative.id]));
  const members = new Map<string, string>();
  for (const [key, issue] of Object.entries(issues)) {
    const id = issue.initiative ?? listed.get(key) ?? byTitle.get(issue.title ?? '');
    if (id !== undefined) members.set(key, id);
  }
  return members;
}
