import { createHash } from 'node:crypto';
import type { QueueIssue } from './campaign-status/types.ts';
import type { ForgeAuthor, ForgeIssue, ForgePr } from './forge-adapter/types.ts';

// Who may put work in the queue (`forge-sync.md` § Trusted authors). The adapters report who wrote an issue, this module
// alone judges it, and the forge sync alone writes the outcome: `awaiting_acceptance` on the queue entry. Every step that
// starts work reads that field, and the state write guard refuses a queue in which such an entry could run.

/** Author associations that are trusted: the repo's owner and its members and collaborators (a role may be read-only), never an outside account on a public repo. */
export const OWNER_ASSOCIATIONS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export const isOwnerAssociation = (association: string | null | undefined): boolean => OWNER_ASSOCIATIONS.has((association ?? '').toUpperCase());

/** The label with which the owner accepts an issue of an author who is not trusted. */
export const ACCEPT_LABEL = 'ready';
/** The id of the owner decision that does the same, as a comment. */
export const ACCEPT_DECISION = 'PD-0';

const FENCED = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1|(?![\s\S]))/gm;
const ACCEPT_LINE = new RegExp(`^[ \\t]*Owner decision ${ACCEPT_DECISION}[ \\t]*\\.?[ \\t]*\\r?$`, 'im');

/** Whether a comment accepts the issue: the phrase alone on a line, so a quote of it or a sentence about it does not. */
export const isAcceptComment = (body: string): boolean => ACCEPT_LINE.test(body.replace(FENCED, ''));

/** The hold notes. They start with `awaiting-owner:`, so every reader of an owner gate knows them. */
export const OUTSIDE_AUTHOR = `awaiting-owner: filed by an outside account, label it \`${ACCEPT_LABEL}\` to accept it`;
export const OUTSIDE_AUTHOR_NO_LABEL = 'awaiting-owner: filed by an outside account, comment `Owner decision PD-0` on it to accept it';
export const TEXT_CHANGED = `awaiting-owner: its text changed after the owner accepted it, take the label \`${ACCEPT_LABEL}\` off for one sync and add it again`;
const HOLD_NOTES = [OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NO_LABEL, TEXT_CHANGED];

/** Also with a remark a turn added behind it, or the acceptance would leave the entry blocked. */
export const isAcceptanceNote = (notes: string | null | undefined): boolean => HOLD_NOTES.some((n) => (notes ?? '').startsWith(n));

/** Whether the entry waits for the owner to accept its issue. A queue of an earlier version has the note alone. */
export const awaitsAcceptance = (entry: Pick<QueueIssue, 'awaiting_acceptance' | 'notes'> | undefined): boolean =>
  entry?.awaiting_acceptance === true || isAcceptanceNote(entry?.notes);

/** The note of an entry the forge sync just created. */
export const INGEST_NOTE = 'auto-sync ingest';

/**
 * The entry as it waits: blocked, with no worker, and `note` on it. The hold lies over the entry: another wait or note it had
 * goes to `held_from`, and `withoutHold` gives it back, so an acceptance ends this wait and no other.
 */
export function asHeld<T extends QueueIssue>(entry: T, note: string): T {
  const { dispatch: _stamp, awaiting_acceptance: _waits, held_from: before, ...rest } = entry;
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

/** `trusted_authors` of the campaign config, lowercased: exact forge logins (`renovate[bot]`). Absent is an empty list. */
export function readTrustedAuthors(config: { trusted_authors?: unknown }): ReadonlySet<string> {
  const list = config.trusted_authors ?? [];
  if (!Array.isArray(list) || list.some((a) => typeof a !== 'string' || a.trim() === '')) throw new Error('trusted_authors must be an array of logins');
  return new Set(list.map((a: string) => a.trim().toLowerCase()));
}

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

const PLAIN_LOGIN = /^[\w.-]{1,64}(?:\[bot\])?$/;

/** The issue with nothing its author wrote: what the queue holds until the owner accepts it. The title names the author, so the status page can still show it. */
export const withoutText = (issue: ForgeIssue): ForgeIssue => ({
  ...issue,
  title: `Issue by ${issue.author && PLAIN_LOGIN.test(issue.author.login) ? issue.author.login : 'an unknown author'}`,
  body: '',
});

/** Identifies the text the owner accepted. A scored `Pareto:` line, all numbers, is left out: the campaign writes it into the body itself, and the only thing it writes there (`applyScores`). */
export const textDigest = ({ title, body }: Pick<ForgeIssue, 'title' | 'body'>): string =>
  createHash('sha256')
    .update(`${title}\n${(body ?? '').replace(/^[ \t]*Pareto:[ \t]*gain=\d+[ \t]+effort=\d+[ \t]+priority=\d+[ \t]*$/gim, '')}`.replace(/\s+/g, ' ').trim())
    .digest('hex');

export type AcceptanceRules = {
  trusted: ReadonlySet<string>;
  /** Whether a label proves the owner's choice. Not on GitLab, where an author may set labels when filing the issue. */
  labelAccepts: boolean;
};

export type Acceptance = { held: false; accepted_text?: string } | { held: true; note: string; waiting_text: string };

/**
 * Whether the issue waits for the owner. An acceptance covers one text (`accepted_text`) and outlives the label, which the
 * campaign itself takes off. The label counts when it is new since the last sync and the text is still the one that sync saw
 * (`waiting_text`), so an edit beside or after it accepts nothing. An entry with no text on record takes the label as it is.
 * A closed issue is not judged: its row may state no association, and it starts no work.
 */
export function acceptanceOf(issue: ForgeIssue, entry: QueueIssue | undefined, { trusted, labelAccepts }: AcceptanceRules): Acceptance {
  if (isTrustedAuthor(issue, trusted)) return { held: false };
  const { accepted_text: accepted, waiting_text: waiting } = entry ?? {};
  if (issue.state !== 'OPEN' && accepted === undefined && !awaitsAcceptance(entry)) return { held: false };
  const text = textDigest(issue);
  const labelled = labelAccepts && issue.labels.some((l) => l.name === ACCEPT_LABEL);
  const chosen = labelled && (waiting === undefined ? accepted === undefined : waiting === text && !entry?.labels?.includes(ACCEPT_LABEL));
  if (accepted === text || chosen) return { held: false, accepted_text: text };
  return { held: true, note: labelled ? TEXT_CHANGED : labelAccepts ? OUTSIDE_AUTHOR : OUTSIDE_AUTHOR_NO_LABEL, waiting_text: text };
}
