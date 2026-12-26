import { DONE_STATUSES, isSameRepoKey } from './queue.ts';
import type { ParallelWork, QueueJson, RunPanel } from './types.ts';

// The Run panel's three rows on parallel work: how many workers and why, who holds the shared slots of an account, and
// which issues other lanes hold. Pure: `readParallelInput` (`collect.ts`) reads the log and the slot files.

export type ParallelInput = {
  /** The newest logged `decideScale` result and when; null when no wave logged one. */
  scale: ParallelWork['scale'];
  slots: ParallelWork['slots'];
  /** Why the slot files could not be read, or null. */
  slotsError: string | null;
  lane: string | null;
};

/** How many issue numbers a lane names before `+N more`. */
const ISSUES_SHOWN = 5;

/** The holder a foreign hold note names: `another lane: codex@1a2b3c4d`, `another lane: in-progress:codex`, `another session: sess_x`. */
const HOLDER = /^another (lane|session): (?:in-progress:|agent:)?(\S+)/;

export function buildParallelWork(queue: QueueJson, input: ParallelInput): ParallelWork {
  const open = Object.entries(queue.issues ?? {}).filter(([key, i]) => isSameRepoKey(key) && !DONE_STATUSES.includes(i.status ?? ''));
  const held = new Map<string, number[]>();
  for (const [key, issue] of open) {
    const match = HOLDER.exec(issue.notes ?? '');
    if (!match) continue;
    const name = match[1] === 'session' ? `session ${match[2]}` : match[2];
    held.set(name, [...(held.get(name) ?? []), Number(key)]);
  }
  return {
    running: open.filter(([, i]) => i.dispatch).length,
    scale: input.scale,
    slots: input.slots,
    slots_error: input.slotsError,
    lane: input.lane,
    others: [...held].map(([name, issues]) => ({ name, issues: issues.sort((a, b) => a - b) })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const issueList = (issues: number[]): string => {
  const more = issues.length - ISSUES_SHOWN;
  return `${issues.slice(0, ISSUES_SHOWN).map((n) => `#${n}`).join(', ')}${more > 0 ? ` +${more} more` : ''}`;
};

export function parallelRows(p: RunPanel['parallel']): Record<'Parallel workers' | 'Worker slots' | 'Lanes', string> {
  if (!p) return { 'Parallel workers': 'not read', 'Worker slots': 'not read', Lanes: 'not read' };
  const scale = p.scale ? `last wave aimed at ${p.scale.target}` : 'no wave logged yet';
  const slots = p.slots.map((s) => `account ${s.account} on ${s.host}: ${s.held} held by ${plural(s.sessions, 'session')}${s.lapsed ? `, ${s.lapsed} lapsed` : ''}`);
  return {
    'Parallel workers': [`${p.running} running`, scale, ...(p.scale ? [p.scale.reason, `${p.scale.at.slice(0, 16).replace('T', ' ')} UTC`] : [])].join(' · '),
    'Worker slots': p.slots_error ? `unreadable (${p.slots_error})` : slots.join(' · ') || 'none held in the shared pool',
    Lanes: [`this lane: ${p.lane ?? 'default'}`, ...(p.others.length ? p.others.map((o) => `${o.name} holds ${issueList(o.issues)}`) : ['no other lane holds work here'])].join(' · '),
  };
}
