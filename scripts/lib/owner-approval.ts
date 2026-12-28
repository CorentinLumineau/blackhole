import { isAffirmativeAnswer } from './campaign-status/record.ts';
import { latestAnswers } from './concept-approval.ts';
import type { OwnerDecision } from './campaign-status/types.ts';
import { headArrivalPath, headArrivalTime } from './forge-adapter/github-rest.ts';

// Re-applies the owner-approval label on a PR after its head reached the branch, as the owner (never
// the agent App), so a merge gate that wants "label newer than head" accepts it. All forge access goes through
// the injected `rest`, so the orchestration is testable without `gh` or a network.

export type RestResult = { status: number; body: unknown };
export type Rest = (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) => RestResult;

export type OwnerApprovalInput = {
  pr: number;
  expectedHead: string;
  decision: string;
  repo: string;
  label: string;
  decisions: OwnerDecision[];
  ownerToken: string;
  /** Tokens the agent itself runs with (`GH_TOKEN`, `GITHUB_TOKEN`); the owner token must differ. */
  agentTokens: string[];
  rest: Rest;
};

export type OwnerApprovalResult = { pr: number; head: string; labeled_at: string; decision: string };

const EVENT_PAGE = 100;
const EVENT_PAGES_MAX = 10;
const ok = (r: RestResult): boolean => r.status >= 200 && r.status < 300;
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' ? (v as Record<string, any>) : {});

/** The recorded decision must be this id with an approving answer; checked before any forge call.
 * A row that records `refs` must name `pr`, so an approval given for one PR never approves another;
 * a row with no `refs` predates the binding (resolved without `--refs`) and stays valid. */
function requireApprovedDecision(decisions: OwnerDecision[], id: string, pr: number): void {
  const { latest: row, refusal } = latestAnswers(decisions, id, pr, (d) => !!d.answer && isAffirmativeAnswer(d.answer));
  if (!row) {
    throw new Error(
      `decision ${id} is not recorded as resolved (rows resolved before ids were recorded carry no id; re-record it with campaign-record.ts resolve).`,
    );
  }
  if (refusal) {
    throw new Error(`decision ${id} was answered "${refusal.answer ?? ''}"${refusal.id === id ? '' : ` as ${refusal.id}, the same question asked for another reason`}, which is not an approval.`);
  }
  if (row.refs && row.refs.length > 0 && !row.refs.includes(pr)) {
    throw new Error(`decision ${id} is bound to ${row.refs.map((r) => `#${r}`).join(', ')}, not PR #${pr}.`);
  }
}

export function runOwnerApproval(input: OwnerApprovalInput): OwnerApprovalResult {
  const { pr, expectedHead, decision, repo, label, ownerToken, rest } = input;
  const scrub = (text: string): string => (ownerToken ? text.split(ownerToken).join('***') : text);
  try {
    return apply(input);
  } catch (error) {
    throw new Error(scrub(error instanceof Error ? error.message : String(error)));
  }

  function apply(i: OwnerApprovalInput): OwnerApprovalResult {
    requireApprovedDecision(i.decisions, decision, pr);
    if (!ownerToken || i.agentTokens.some((t) => t && t === ownerToken)) {
      throw new Error('the owner credential is the same as the agent token; refusing to approve as the agent.');
    }
    const base = `repos/${repo}`;
    const user = rest('GET', 'user');
    const login = String(obj(user.body).login ?? '');
    if (!ok(user) || !login || obj(user.body).type !== 'User' || /\[bot\]$/i.test(login)) {
      throw new Error('the owner credential does not belong to a user account (bot or unreadable); refusing.');
    }
    const headOf = (): Record<string, any> => {
      const res = rest('GET', `${base}/pulls/${pr}`);
      if (!ok(res)) throw new Error(`could not read PR #${pr} (HTTP ${res.status}).`);
      return obj(obj(res.body).head);
    };
    const headNow = (): string => String(headOf().sha ?? '');
    const moved = (head: string): Error => new Error(`head moved: PR #${pr} is at ${head || 'unknown'}, expected ${expectedHead}.`);

    const headRow = headOf();
    const head = String(headRow.sha ?? '');
    if (head !== expectedHead) throw moved(head);
    const ref = String(headRow.ref ?? '');
    const headRepo = String(obj(headRow.repo).full_name ?? '');

    const labelPath = `${base}/issues/${pr}/labels`;
    const removed = rest('DELETE', `${labelPath}/${encodeURIComponent(label)}`);
    if (!ok(removed) && removed.status !== 404) throw new Error(`could not remove label "${label}" (HTTP ${removed.status}).`);
    const added = rest('POST', labelPath, { labels: [label] });
    if (!ok(added)) throw new Error(`could not add label "${label}" (HTTP ${added.status}).`);

    // Every failure after the label POST must take the label back: a label left on a PR the
    // checks below rejected would read as a valid owner approval.
    const removeLabel = (): string => {
      try {
        const res = rest('DELETE', `${labelPath}/${encodeURIComponent(label)}`);
        return ok(res) || res.status === 404 ? 'label removed' : `label NOT removed (HTTP ${res.status}), remove it manually`;
      } catch (e) {
        return `label NOT removed (${e instanceof Error ? e.message : String(e)}), remove it manually`;
      }
    };
    try {
      let latest: Record<string, any> | null = null;
      for (let page = 1; page <= EVENT_PAGES_MAX; page++) {
        const res = rest('GET', `${base}/issues/${pr}/events?per_page=${EVENT_PAGE}&page=${page}`);
        if (!ok(res)) throw new Error(`could not read events for PR #${pr} page ${page} (HTTP ${res.status}).`);
        const list = Array.isArray(res.body) ? res.body : [];
        for (const e of list) if (obj(e).event === 'labeled' && obj(obj(e).label).name === label) latest = obj(e);
        if (list.length < EVENT_PAGE) break;
      }
      if (!latest) throw new Error(`no "labeled" event for "${label}" found after adding it.`);
      const labeledAt = String(latest.created_at ?? '');
      if (String(obj(latest.actor).login ?? '') !== login) throw new Error(`the labeled event actor is not the owner (${login}).`);
      const arrivalRes = rest('GET', headArrivalPath(headRepo, ref));
      if (!ok(arrivalRes)) throw new Error(`could not read head arrival for PR #${pr} (HTTP ${arrivalRes.status}).`);
      const arrivedAt = headArrivalTime(arrivalRes.body, ref, head);
      if (!(Date.parse(labeledAt) > Date.parse(arrivedAt))) {
        throw new Error(`the label time ${labeledAt} is not newer than the head's arrival on ${ref} at ${arrivedAt}.`);
      }

      const after = headNow();
      if (after !== head) throw moved(after);

      const comment = rest('POST', `${base}/issues/${pr}/comments`, {
        body: `Owner approval re-applied on head \`${head}\` at ${labeledAt}, per decision ${decision}.`,
      });
      if (!ok(comment)) throw new Error(`the approval comment failed (HTTP ${comment.status}).`);
      return { pr, head, labeled_at: labeledAt, decision };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${reason.replace(/\.$/, '')}; ${removeLabel()}.`);
    }
  }
}
