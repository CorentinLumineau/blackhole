import { isOwnerAssociation, readLogins } from './author-trust.ts';
import type { IssueComment } from './forge-adapter/types.ts';
import { isPositive } from './usage-budget.ts';
import { HOST_SESSION_ENV } from '../peer-campaigns.ts';

// The per-session claim marker a host repository may post beside the lane label, `<!-- claim: lane=<lane> session=<id> -->`
// (more `name=value` fields may follow). Sessions of one lane share the label, so only the marker tells them apart: the
// oldest live one holds the issue. Blackhole reads it and never writes it.

/** How long a marker counts unless the config says otherwise: a 3 h session plus 30 min. */
export const MARKER_LIVE_MS = 3.5 * 3_600_000;
/** The characters a marker's session id may have; any other value is not a session id. */
export const SESSION_ID = /^[\w.:-]+$/;
/** A thread id is stable across a thread's subagents, whose own session ids differ, so it comes first. */
const SESSION_ENV_VARS = ['T3CODE_THREAD_ID', HOST_SESSION_ENV] as const;
/** The lane stops at `<`: anyone may comment, and a run of unfinished markers must not be scanned to its end from each start. */
const MARKER = /<!--\s*claim:\s*lane=([^\s<]+)\s+session=([\w.:-]+)(?:\s+[a-z_]+=[\w.:-]+)*\s*-->/;

/** Whether a comment body holds a claim marker, whoever wrote it and however old it is. */
export const hasClaimMarker = (body: string): boolean => MARKER.test(body);

/** This session's id from the env, or null when no variable holds a valid one. */
export const sessionFromEnv = (env: Record<string, string | undefined>): string | null =>
  SESSION_ENV_VARS.map((name) => env[name] ?? '').find((value) => SESSION_ID.test(value)) ?? null;

/** `trusted_marker_authors` of the campaign config: the logins whose markers count without write access. */
export const readMarkerAuthors = (config: { trusted_marker_authors?: unknown }): ReadonlySet<string> => readLogins(config.trusted_marker_authors, 'trusted_marker_authors');

/** `claim_marker_lease_hours` of the campaign config in milliseconds: how long the host repository keeps a marker live. */
export const readMarkerLeaseMs = ({ claim_marker_lease_hours: hours }: { claim_marker_lease_hours?: unknown }): number => {
  if (hours === undefined) return MARKER_LIVE_MS;
  if (!isPositive(hours)) throw new Error(`claim_marker_lease_hours: expected a positive number, got ${typeof hours === 'number' ? String(hours) : JSON.stringify(hours)}`);
  return (hours as number) * 3_600_000;
};

/**
 * The session other than `session` that holds the issue for `lane`, or null. With no `session` every live marker is another
 * one's. A marker of an account that has no write access and is not in `trusted` is ignored: anyone may comment on a public repository.
 * A marker counts when its author's association is unknown (null): the forge does not say it, or this account may not read it.
 * Another session may hold that issue, and the lease ends the wait.
 */
export function otherMarkerHolder(comments: IssueComment[], lane: string, session: string | null, now: number, trusted: ReadonlySet<string>, leaseMs: number): string | null {
  const live = comments.flatMap(({ id, body, createdAt, authorAssociation, authorLogin }) => {
    const [, markedLane, markedSession] = MARKER.exec(body) ?? [];
    const at = Date.parse(createdAt ?? '');
    const counts = authorAssociation === null || isOwnerAssociation(authorAssociation) || trusted.has(authorLogin?.toLowerCase() ?? '');
    return markedLane === lane && counts && now - at <= leaseMs ? [{ id, at, session: markedSession }] : [];
  });
  const [winner] = live.sort((a, b) => a.at - b.at || a.id - b.id);
  return winner && winner.session !== session ? winner.session : null;
}
