import { createHash } from 'node:crypto';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import type { ForgeAdapter, ForgeAuthor, ForgeIssue, ForgePr } from './forge-adapter/types.ts';

// Who may put work in the queue (`trusted-authors.md`). The adapters report who wrote an issue, this module
// alone judges it, and the forge sync alone writes the outcome: `awaiting_acceptance` on the queue entry. Every step that
// starts work reads that field, and the state write guard refuses a queue in which such an entry could run.

/** Author associations that are trusted: the repo's owner and its members and collaborators (a role may be read-only), never an outside account on a public repo. */
export const OWNER_ASSOCIATIONS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export const isOwnerAssociation = (association: string | null | undefined): boolean => OWNER_ASSOCIATIONS.has((association ?? '').toUpperCase());

/** The label with which the owner accepts an issue of an author who is not trusted. */
export const ACCEPT_LABEL = 'ready';
/** The id of the owner decision that does the same, as a comment. */
export const ACCEPT_DECISION = 'PD-0';

const ACCEPT_LINE = new RegExp(`^(?:[ \\t]*\\r?\\n)*Owner decision ${ACCEPT_DECISION}[ \\t]*(?:\\.[ \\t]*)?(?:\\r?\\n|$)`, 'i');

/** Whether a comment accepts the issue: the phrase alone on its first line. On a later one, what stands before it can make it code, a quote or a hidden part, and only a Markdown parser knows. */
export const isAcceptComment = (body: string): boolean => ACCEPT_LINE.test(body);

/** The hold notes. They start with `awaiting-owner:`, so every reader of an owner gate knows them. */
export const OUTSIDE_AUTHOR = `awaiting-owner: filed by an outside account, label it \`${ACCEPT_LABEL}\` to accept it`;
export const OUTSIDE_AUTHOR_NOT_ACCEPTABLE = 'awaiting-owner: filed by an outside account, list the author in `trusted_authors` or file an issue of your own for it';
export const TEXT_CHANGED = 'awaiting-owner: its text changed after the owner accepted it, comment on it with the first line Owner decision PD-0 to accept it again';
const HOLD_NOTES = [OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NOT_ACCEPTABLE, TEXT_CHANGED];

/** Also with a remark a turn added behind it, or the acceptance would leave the entry blocked. */
export const isAcceptanceNote = (notes: string | null | undefined): boolean => HOLD_NOTES.some((n) => (notes ?? '').startsWith(n));

/** Whether the entry waits for the owner to accept its issue. A queue of an earlier version has the note alone. */
export const awaitsAcceptance = (entry: Pick<QueueIssue, 'awaiting_acceptance' | 'notes'> | undefined): boolean =>
  entry?.awaiting_acceptance === true || isAcceptanceNote(entry?.notes);

/** The note of an entry the forge sync just created. */
export const INGEST_NOTE = 'auto-sync ingest';

/**
 * The entry as it waits: blocked, with no worker, and `note` on it. The hold lies over the entry: another wait or note it had
 * goes to `held_from`, and `withoutHold` gives it back, so an acceptance ends this wait and no other. A finished entry stays
 * finished and keeps only the mark: its issue can be reopened.
 */
export function asHeld<T extends QueueIssue>(entry: T, note: string): T {
  const { dispatch: _stamp, awaiting_acceptance: _waits, held_from: before, ...rest } = entry;
  if (DONE_STATUSES.includes(entry.status ?? '')) return { ...rest, awaiting_acceptance: true } as T;
  const own = isAcceptanceNote(entry.notes);
  const other = entry.status === 'blocked' || (entry.notes && entry.notes !== INGEST_NOTE);
  const from = own ? before : other ? { status: entry.status === 'blocked' ? ('blocked' as const) : ('ready' as const), notes: entry.notes ?? null } : undefined;
  return { ...rest, status: 'blocked', notes: note, awaiting_acceptance: true, ...(from ? { held_from: from } : {}) } as T;
}

/** The entry under the hold `asHeld` laid over it; an entry that does not wait is returned as it is. */
export function withoutHold<T extends QueueIssue>(entry: T): T {
  if (!awaitsAcceptance(entry)) return entry;
  const { awaiting_acceptance: _waits, held_from: before, ...rest } = entry;
  if (!isAcceptanceNote(entry.notes)) return rest as T;
  return { ...rest, status: entry.status === 'blocked' ? (before?.status ?? 'ready') : entry.status, notes: before?.notes ?? null } as T;
}

/** The hold note of an entry that waits. */
export const holdNoteOf = (entry: QueueIssue): string => (isAcceptanceNote(entry.notes) ? (entry.notes as string) : OUTSIDE_AUTHOR);

/** `change` applied to what lies under the hold. A writer of a note or a status goes through this, or its note would end up joined to the hold note. */
export const underHold = <T extends QueueIssue>(entry: T, change: (entry: T) => T): T =>
  awaitsAcceptance(entry) ? asHeld(change(withoutHold(entry)), holdNoteOf(entry)) : change(entry);

/** The logins of one campaign config list, lowercased: exact forge logins (`renovate[bot]`). Absent is an empty list; `key` names it in the error. */
export function readLogins(value: unknown, key: string): ReadonlySet<string> {
  const list = value ?? [];
  if (!Array.isArray(list) || list.some((a) => typeof a !== 'string' || a.trim() === '')) throw new Error(`${key} must be an array of logins`);
  return new Set(list.map((a: string) => a.trim().toLowerCase()));
}

/** `trusted_authors` of the campaign config. */
export const readTrustedAuthors = (config: { trusted_authors?: unknown }): ReadonlySet<string> => readLogins(config.trusted_authors, 'trusted_authors');

type Authored = Pick<ForgeIssue, 'author' | 'authorAssociation'>;

const isListed = (author: ForgeAuthor | undefined, trusted: ReadonlySet<string>): boolean => author !== undefined && trusted.has(author.login.toLowerCase());

/** Unknown is not trusted: a row with neither a trusted association nor a listed login answers false. */
export const isTrustedAuthor = ({ author, authorAssociation }: Authored, trusted: ReadonlySet<string>): boolean =>
  isOwnerAssociation(authorAssociation) || isListed(author, trusted);

/** A pull request from a fork by an author who is not trusted: what it says holds, links and claims nothing. A head in the repo itself needed write access to push. */
export const isOutsidePr = (pr: ForgePr, trusted: ReadonlySet<string> = new Set()): boolean => pr.headRepoIsFork === true && !isTrustedAuthor(pr, trusted);

/**
 * The rows with the association of each author the forge row does not state, asked once per author who is not listed. One
 * that cannot be read after a second try is reported to `onUnread` and stays unknown (`associationUnread`).
 */
export async function withAssociations<T extends Authored>(
  rows: T[],
  lookup: ((author: ForgeAuthor) => Promise<string>) | undefined,
  trusted: ReadonlySet<string>,
  onUnread: (login: string, error: unknown) => void,
): Promise<T[]> {
  if (!lookup) return rows;
  const read = new Map<string, string | null>();
  const out: T[] = [];
  for (const row of rows) {
    const { author } = row;
    if (!author || row.authorAssociation || isListed(author, trusted)) {
      out.push(row);
      continue;
    }
    if (!read.has(author.login)) {
      const answer = await lookup(author)
        .catch(() => lookup(author))
        .catch((error: unknown) => {
          onUnread(author.login, error);
          return null;
        });
      read.set(author.login, answer);
    }
    const association = read.get(author.login);
    out.push(association ? { ...row, authorAssociation: association } : { ...row, associationUnread: true });
  }
  return out;
}

/** The pull requests with the association of each open fork author the forge row does not state, for `mayHoldClaim`. */
export async function withForkAuthors(adapter: Pick<ForgeAdapter, 'associationReader'>, prs: ForgePr[], trusted: ReadonlySet<string>): Promise<ForgePr[]> {
  const forks = prs.filter((p) => p.state === 'OPEN' && p.headRepoIsFork === true);
  const read = new Map((await withAssociations(forks, adapter.associationReader?.(), trusted, () => {})).map((p) => [p.number, p] as const));
  return prs.map((p) => read.get(p.number) ?? p);
}

/**
 * Whether an open pull request can keep a claim from being released: not an outside one (`isOutsidePr`). One whose author
 * could not be read still does, because a failed read is no reason to take a claim off.
 */
export const mayHoldClaim = (pr: ForgePr, trusted?: ReadonlySet<string>): boolean => pr.state === 'OPEN' && (pr.associationUnread === true || !isOutsidePr(pr, trusted));

const PLAIN_LOGIN = /^[\w.-]{1,64}(?:\[bot\])?$/;

/** The issue with nothing its author wrote: what the queue holds until the owner accepts it. The title names the author, so the status page can still show it. */
export const withoutText = (issue: ForgeIssue): ForgeIssue => ({
  ...issue,
  title: `Issue by ${issue.author && PLAIN_LOGIN.test(issue.author.login) ? issue.author.login : 'an unknown author'}`,
  body: '',
});

/** Identifies the text the owner accepted. Only the kind of line end and blanks at the very end are left out: a line break elsewhere can change what a text says. The campaign writes nothing into that text (`applyScores`), so another digest is an edit by somebody else. */
export const textDigest = ({ title, body }: Pick<ForgeIssue, 'title' | 'body'>): string =>
  createHash('sha256')
    .update(`${title}\n${body ?? ''}`.replace(/\r\n?/g, '\n').trimEnd())
    .digest('hex');

/** Whether the owner accepted another text than the issue has now, so nothing may read it before the next sync judged it. */
export const isUnacceptedText = (entry: Pick<QueueIssue, 'accepted_text'> | undefined, issue: Pick<ForgeIssue, 'title' | 'body'>): boolean =>
  entry?.accepted_text !== undefined && entry.accepted_text !== textDigest(issue);

/** Whether the text of an open issue may not be read yet: by its entry, or by its author where no sync has judged it. */
export const isTextHeld = (entry: QueueIssue | undefined, issue: ForgeIssue, trusted: ReadonlySet<string>): boolean =>
  entry ? awaitsAcceptance(entry) || isUnacceptedText(entry, issue) : !isTrustedAuthor(issue, trusted);

/** Strictly later, so an edit in the same second as the acceptance counts as one after it. */
const isAfter = (at: string | null, edited: string | null): boolean => at !== null && !Number.isNaN(Date.parse(at)) && (edited === null || Date.parse(at) > Date.parse(edited));

/**
 * Whether the owner accepted the text the row holds: with the label, or with a comment (`isAcceptComment`), after the text
 * was last edited. The times are read after the row, and the text may have changed and been accepted in between, so they
 * count only when the text read with them is the one of the row. A read that fails throws. On a forge without
 * `ForgeAdapter.textTimes` nothing accepts.
 */
export async function isAcceptedOnForge(adapter: Pick<ForgeAdapter, 'issueComments' | 'textTimes'>, issue: ForgeIssue): Promise<boolean> {
  if (!adapter.textTimes) return false;
  const labelled = issue.labels.some((l) => l.name === ACCEPT_LABEL);
  const comments = (await adapter.issueComments?.(issue.number)) ?? [];
  const said = comments.filter((c) => isOwnerAssociation(c.authorAssociation) && isAcceptComment(c.body)).map((c) => c.createdAt);
  if (!labelled && said.length === 0) return false;
  const times = await adapter.textTimes(issue.number, ACCEPT_LABEL);
  if (textDigest(times) !== textDigest(issue)) return false;
  return [...said, labelled ? times.labelled : null].some((at) => isAfter(at, times.edited));
}

/**
 * Whether an agent may get the text of a row just read, open or closed: its author is trusted, or it is the very text the
 * owner accepted, by the queue or, where no sync has read that yet, by the forge. The claim agrees (`waitsOnForge`), or it
 * would start a worker that gets no text. An entry that waits goes on waiting until a sync ends it. A failed read throws.
 */
export async function mayReadText(adapter: Pick<ForgeAdapter, 'issueComments' | 'textTimes'>, entry: QueueIssue | undefined, issue: ForgeIssue, trusted: ReadonlySet<string>): Promise<boolean> {
  if (awaitsAcceptance(entry)) return false;
  if (isTrustedAuthor(issue, trusted) || entry?.accepted_text === textDigest(issue)) return true;
  return isAcceptedOnForge(adapter, issue);
}

export type AcceptanceRules = {
  trusted: ReadonlySet<string>;
  /** Numbers of the issues whose text the owner accepted as it is (`isAcceptedOnForge`). */
  accepted?: ReadonlySet<number>;
  /** The adapter has no `textTimes`, so the note names what works there instead of an acceptance. */
  noAcceptance?: boolean;
};

export type Acceptance = { held: false; accepted_text?: string } | { held: true; note: string };

/**
 * Whether the issue waits for the owner. An acceptance covers one text (`accepted_text`) and outlives the label, which the
 * campaign itself takes off. A closed issue is not judged: its row may state no association, and it starts no work.
 */
export function acceptanceOf(issue: ForgeIssue, entry: QueueIssue | undefined, { trusted, accepted, noAcceptance }: AcceptanceRules): Acceptance {
  if (isTrustedAuthor(issue, trusted)) return { held: false };
  const before = entry?.accepted_text;
  if (issue.state !== 'OPEN' && before === undefined && !awaitsAcceptance(entry)) return { held: false };
  const text = textDigest(issue);
  if (before === text || accepted?.has(issue.number)) return { held: false, accepted_text: text };
  return { held: true, note: noAcceptance ? OUTSIDE_AUTHOR_NOT_ACCEPTABLE : before !== undefined ? TEXT_CHANGED : OUTSIDE_AUTHOR };
}

/**
 * Whether an issue about to be worked waits for the owner by what the forge says now: one no sync has judged, or one whose
 * accepted text was edited since. Any other entry is left to the sync that starts each turn; should an earlier version have
 * queued it, its worker gets no text (`mayReadText`). A number the forge does not know waits for nothing.
 */
export async function waitsOnForge(adapter: ForgeAdapter, issue: number, entry: QueueIssue | undefined, trusted: ReadonlySet<string>, onUnread: (what: string, error: unknown) => void): Promise<boolean> {
  if (awaitsAcceptance(entry)) return true;
  if (entry && entry.accepted_text === undefined) return false;
  const row = await adapter.issueView(issue);
  if (!row) return false;
  const [read] = await withAssociations([row], adapter.associationReader?.(), trusted, (login, error) => onUnread(`the access of ${login}`, error));
  if (!acceptanceOf(read, entry, { trusted }).held) return false;
  return !(await isAcceptedOnForge(adapter, read).catch((error: unknown) => {
    onUnread(`the acceptance of #${issue}`, error);
    return false;
  }));
}
