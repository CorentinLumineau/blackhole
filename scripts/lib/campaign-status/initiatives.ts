import { DONE_STATUSES } from './queue.ts';
import type { InitiativeReport, QueueJson } from './types.ts';

/** The queue's `initiatives` as the `--json` report: per milestone, counts from the queue entries (never the forge) and the unmerged dependencies. `[]` without the section. */
export function buildInitiativeReport(queue: QueueJson): InitiativeReport[] {
  const issues = queue.issues ?? {};
  return Object.entries(queue.initiatives ?? {}).map(([id, ini]) => ({
    id,
    topic: ini.topic,
    status: ini.status,
    ...(ini.pause_reason ? { pause_reason: ini.pause_reason } : {}),
    milestones: ini.milestones.map((m) => {
      const dropped = m.dropped ?? [];
      const done = (n: number) => DONE_STATUSES.includes(issues[String(n)]?.status ?? '');
      const left = new Set(dropped.map((d) => d.issue));
      return {
        id: m.id,
        status: m.status,
        pr: m.pr ?? null,
        issues: m.issues.length,
        merged: m.issues.filter(done).length,
        open: m.issues.filter((n) => !done(n) && !left.has(n)).length,
        dropped,
        blocked_by: (m.depends_on ?? []).filter((d) => ini.milestones.find((x) => x.id === d)?.status !== 'merged'),
      };
    }),
  }));
}
