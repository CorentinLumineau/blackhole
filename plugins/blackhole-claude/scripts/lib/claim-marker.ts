import { OWNER_ASSOCIATIONS } from './forge-sync.ts';
import type { IssueComment } from './forge-adapter/types.ts';

// The per-session claim marker a host repository may post beside the lane label, `<!-- claim: lane=<lane> session=<id> -->`
// (more `name=value` fields may follow). Sessions of one lane share the label, so only the marker tells them apart: the
// oldest live one holds the issue. Blackhole reads it and never writes it.

/** How long a marker counts: a 3 h session plus 30 min. */
export const MARKER_LIVE_MS = 3.5 * 3_600_000;
export const SESSION_ID = /^[\w.:-]+$/;
/** A thread id is stable across a thread's subagents, whose own session ids differ, so it comes first. */
const SESSION_ENV_VARS = ['T3CODE_THREAD_ID', 'CLAUDE_CODE_SESSION_ID'] as const;
const MARKER = /<!--\s*claim:\s*lane=(\S+)\s+session=([\w.:-]+)(?:\s+[a-z_]+=[\w.:-]+)*\s*-->/;

export const sessionFromEnv = (env: Record<string, string | undefined>): string | null =>
  SESSION_ENV_VARS.map((name) => env[name] ?? '').find((value) => SESSION_ID.test(value)) ?? null;

/**
 * The session other than `session` that holds the issue for `lane`, or null. With no `session` every live marker is another
 * one's. A marker of an account without write access is ignored: anyone may comment on a public repository.
 */
export function otherMarkerHolder(comments: IssueComment[], lane: string, session: string | null, now: number): string | null {
  const live = comments.flatMap(({ id, body, createdAt, authorAssociation }) => {
    const [, markedLane, markedSession] = MARKER.exec(body) ?? [];
    const at = Date.parse(createdAt ?? '');
    const trusted = authorAssociation === null || OWNER_ASSOCIATIONS.has(authorAssociation.toUpperCase());
    return markedLane === lane && trusted && now - at <= MARKER_LIVE_MS ? [{ id, at, session: markedSession }] : [];
  });
  const [winner] = live.sort((a, b) => a.at - b.at || a.id - b.id);
  return winner && winner.session !== session ? winner.session : null;
}
