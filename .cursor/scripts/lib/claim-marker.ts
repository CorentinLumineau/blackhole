import { isOwnerAssociation, readLogins } from './author-trust.ts';
import type { ForgeAdapter, IssueComment } from './forge-adapter/types.ts';
import { HOST_SESSION_ENV } from '../peer-campaigns.ts';

// The per-session claim marker a host repository may post beside the lane label, `<!-- claim: lane=<lane> session=<id> -->`
// (more `name=value` fields may follow). Sessions of one lane share the label, so only the marker tells them apart: the
// oldest live one holds the issue. Blackhole reads it and never writes it.

/** How long a marker counts when the config does not say: a 3 h session plus 30 min. */
export const DEFAULT_MARKER_LEASE_HOURS = 3.5;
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

/** The marker keys of the campaign config. */
export type MarkerConfig = { trusted_marker_authors?: unknown; marker_lease_hours?: unknown };
/** `trusted` are the logins whose markers count without write access, `leaseHours` is how long the host lets a marker hold. */
export type MarkerRules = { trusted: ReadonlySet<string>; leaseHours: number };

/** The marker rules of the campaign config; a value of the wrong type throws with the key name. */
export function readMarkerRules(config: MarkerConfig): MarkerRules {
  const leaseHours = config.marker_lease_hours === undefined ? DEFAULT_MARKER_LEASE_HOURS : config.marker_lease_hours;
  if (typeof leaseHours !== 'number' || !Number.isFinite(leaseHours) || leaseHours <= 0) throw new Error('marker_lease_hours must be a number > 0');
  return { trusted: readLogins(config.trusted_marker_authors, 'trusted_marker_authors'), leaseHours };
}

/**
 * The session other than `session` that holds the issue for `lane`, or null. With no `session` every live marker is another
 * one's. A marker of an account that has no write access and is not in `rules.trusted` is ignored: anyone may comment on a public repository.
 * A marker counts when its author's association is unknown (null): the forge does not say it, or this account may not read it.
 * Another session may hold that issue, and the lease ends the wait.
 */
export function otherMarkerHolder(comments: IssueComment[], lane: string, session: string | null, now: number, rules: MarkerRules): string | null {
  const live = comments.flatMap(({ id, body, createdAt, authorAssociation, authorLogin }) => {
    const [, markedLane, markedSession] = MARKER.exec(body) ?? [];
    const at = Date.parse(createdAt ?? '');
    const counts = authorAssociation === null || isOwnerAssociation(authorAssociation) || rules.trusted.has(authorLogin?.toLowerCase() ?? '');
    return markedLane === lane && counts && now - at <= rules.leaseHours * 3_600_000 ? [{ id, at, session: markedSession }] : [];
  });
  const [winner] = live.sort((a, b) => a.at - b.at || a.id - b.id);
  return winner && winner.session !== session ? winner.session : null;
}

/** Reads on the forge which other session holds an issue for `lane` by its markers (`otherMarkerHolder`). A failed read throws; a forge without `issueComments` has no markers. */
export function markerHolderReader(adapter: Pick<ForgeAdapter, 'issueComments'>, config: MarkerConfig, lane: string, session: string | null, now: () => number = Date.now): (issue: number) => Promise<string | null> {
  const rules = readMarkerRules(config);
  return async (issue) => (adapter.issueComments ? otherMarkerHolder(await adapter.issueComments(issue, hasClaimMarker, true), lane, session, now(), rules) : null);
}
