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

/** The entry as it waits: blocked, with no worker. Another note that blocks it stays, since that wait is not over either. */
export function asHeld<T extends QueueIssue>(entry: T, note: string): T {
  const { dispatch: _stamp, ...rest } = entry;
  const other = entry.status === 'blocked' && entry.notes && !isAcceptanceNote(entry.notes);
  return { ...rest, status: 'blocked', awaiting_acceptance: true, notes: other ? entry.notes : note } as T;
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
 * that cannot be read after a second try is reported to `onUnread` and stays unknown.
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
    out.push(association ? { ...row, authorAssociation: association } : row);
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

/** Identifies the text the owner accepted. A scored `Pareto:` line, all numbers, is left out: the campaign writes it into the body itself. */
export const textDigest = ({ title, body }: Pick<ForgeIssue, 'title' | 'body'>): string =>
  createHash('sha256')
    .update(`${title}\n${(body ?? '').replace(/^[ \t]*Pareto:[ \t]*gain=\d+[ \t]+effort=\d+[ \t]+priority=\d+[ \t]*$/gim, '')}`.replace(/\s+/g, ' ').trim())
    .digest('hex');

export type AcceptanceRules = {
  trusted: ReadonlySet<string>;
  /** Whether a label proves the owner's choice. Not on GitLab, where an author may set labels when filing the issue. */
  labelAccepts: boolean;
};

export type Acceptance = { held: false; accepted_text?: string } | { held: true; note: string; accepted_text?: string };

/**
 * Whether the issue waits for the owner. An acceptance covers the text the owner saw (`accepted_text`) and outlives the label,
 * which the campaign itself takes off. A label that was there before the text changed accepts nothing: it counts again once a
 * sync has seen the issue without it.
 */
export function acceptanceOf(issue: ForgeIssue, entry: Pick<QueueIssue, 'accepted_text'> | undefined, { trusted, labelAccepts }: AcceptanceRules): Acceptance {
  if (isTrustedAuthor(issue, trusted)) return { held: false };
  const text = textDigest(issue);
  const before = entry?.accepted_text;
  const labelled = labelAccepts && issue.labels.some((l) => l.name === ACCEPT_LABEL);
  if (before === text || (labelled && before === undefined)) return { held: false, accepted_text: text };
  if (labelled) return { held: true, note: TEXT_CHANGED, accepted_text: before };
  return { held: true, note: labelAccepts ? OUTSIDE_AUTHOR : OUTSIDE_AUTHOR_NO_LABEL };
}
