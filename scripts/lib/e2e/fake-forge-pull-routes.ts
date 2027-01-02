import type { RestPrRow } from '../forge-adapter/github-rest.ts';
import { unscripted } from './fake-forge-argv.ts';
import type { RouteDef, RouteHandler } from './fake-forge-routes.ts';
import {
  FIXED_TIME,
  isOpenPr,
  markPrMerged,
  nextNumber,
  notFound,
  ok,
  page,
  prRow,
  shaOf,
  wantedState,
  type FakeMergeAsyncEntry,
  type FakeReview,
  type ForgeState,
} from './fake-forge-state.ts';

// REST route handlers for pull requests: list, read, create, edit, files, reviews, merge, update-branch, and merge-async.

const REVIEW_STATE_BY_EVENT: Record<string, string> = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
};

const findPrIndex = (state: ForgeState, id: string): number => state.prs.findIndex((p) => p.number === Number(id));

const listPulls: RouteHandler = ({ state, argv, params }) => {
  // GitHub's `head` filter is `owner:ref`; the fake does not know what a bare ref matches, so that stays unscripted.
  const head = params.get('head');
  if (head !== null && !head.includes(':')) return unscripted(state, argv);
  const [headOwner, headRef] = head === null ? [] : [head.slice(0, head.indexOf(':')), head.slice(head.indexOf(':') + 1)];
  const rows = state.prs
    .map((p) => prRow(p, state.repo))
    .filter((row) => wantedState(params, row.merged_at ? 'closed' : row.state))
    .filter((row) => head === null || (row.head.ref === headRef && (row.head.repo?.full_name ?? state.repo).split('/')[0] === headOwner));
  return ok(state, page(rows.map(({ mergeable: _single, ...listed }) => listed), params));
};

const createPull: RouteHandler = ({ state, input, ctx }) => {
  // `head_sha` is fake-only: the runner's `open-pr` sends it under `track_branch` (`ForgeEventStep` in runner.ts).
  const body = input();
  const number = nextNumber(state);
  const headSha = typeof body.head_sha === 'string' ? body.head_sha : (ctx.headSha?.(String(body.head)) ?? shaOf(`${body.head}`));
  const created = {
    number,
    title: String(body.title ?? ''),
    body: String(body.body ?? ''),
    head: { ref: String(body.head), sha: headSha, repo: { full_name: state.repo } },
    base: { ref: String(body.base), repo: { full_name: state.repo } },
  };
  const next = { ...state, prs: [...state.prs, created] };
  return ok(next, prRow(created, state.repo), { op: 'pr-create', number, title: created.title, head: created.head.ref, base: created.base.ref, body: created.body });
};

const getPull: RouteHandler = ({ state, segments }) => {
  const idx = findPrIndex(state, segments.id);
  return idx < 0 ? notFound(state) : ok(state, prRow(state.prs[idx], state.repo));
};

const patchPull: RouteHandler = ({ state, input, segments }) => {
  const idx = findPrIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const patch = input();
  const current = prRow(state.prs[idx], state.repo);
  const updated: Partial<RestPrRow> & { number: number; title: string } = {
    ...state.prs[idx],
    ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
    ...(typeof patch.body === 'string' ? { body: patch.body } : {}),
    ...(typeof patch.state === 'string' ? { state: patch.state } : {}),
    ...(typeof patch.base === 'string' ? { base: { ref: patch.base, repo: current.base?.repo ?? { full_name: state.repo } } } : {}),
  };
  const prs = state.prs.map((p, n) => (n === idx ? updated : p));
  return ok({ ...state, prs }, prRow(updated, state.repo), { op: 'pr-edit', number: Number(segments.id), fields: Object.keys(patch) });
};

const listPullFiles: RouteHandler = ({ state, params, segments }) => {
  if (findPrIndex(state, segments.id) < 0) return notFound(state);
  const files = (state.prFiles?.[segments.id] ?? []).map((filename) => ({ filename }));
  return ok(state, page(files, params));
};

const listPullReviews: RouteHandler = ({ state, params, segments }) =>
  findPrIndex(state, segments.id) < 0 ? notFound(state) : ok(state, page(state.reviews?.[segments.id] ?? [], params));

const createPullReview: RouteHandler = ({ state, input, segments }) => {
  if (findPrIndex(state, segments.id) < 0) return notFound(state);
  const body = input();
  const existing = state.reviews?.[segments.id] ?? [];
  const reviewState = REVIEW_STATE_BY_EVENT[String(body.event ?? 'COMMENT').toUpperCase()] ?? 'COMMENTED';
  const review: FakeReview = {
    id: existing.length + 1,
    state: reviewState,
    body: String(body.body ?? ''),
    user: { login: state.user?.login ?? 'e2e' },
    submitted_at: FIXED_TIME,
  };
  const next = { ...state, reviews: { ...state.reviews, [segments.id]: [...existing, review] } };
  return ok(next, review, { op: 'pr-review', number: Number(segments.id), state: reviewState, body: review.body });
};

const mergePull: RouteHandler = ({ state, input, ctx, segments }) => {
  const idx = findPrIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const body = input();
  const current = prRow(state.prs[idx], state.repo);
  if (!isOpenPr(current)) {
    return { state, status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' };
  }
  if (typeof body.sha === 'string' && body.sha !== current.head.sha) {
    return { state, status: 1, stdout: '', stderr: 'gh: Head branch was modified (HTTP 409)\n' };
  }
  const mergeMethod = String(body.merge_method ?? 'merge');
  const baseSha = ctx.headSha?.(current.base.ref);
  const onOrigin = ctx.merge?.({ number: Number(segments.id), title: current.title, base: current.base.ref, head: current.head.ref, method: mergeMethod });
  if (onOrigin && 'conflict' in onOrigin) return { state, status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' };
  if (onOrigin && 'failed' in onOrigin) {
    return { state, status: 1, stdout: '', stderr: `gh: ${onOrigin.failed} (HTTP 500)\n`, write: { op: 'pr-merge-failed', number: Number(segments.id), reason: onOrigin.failed } };
  }
  const mergeSha = onOrigin?.sha ?? shaOf(`merge-${segments.id}-${current.head.sha}`);
  const next = markPrMerged(state, idx, baseSha);
  return ok(
    next,
    { sha: mergeSha, merged: true, message: 'Pull Request successfully merged' },
    { op: 'pr-merge', number: Number(segments.id), merge_method: mergeMethod, ...(onOrigin ? { base: current.base.ref, merge_sha: mergeSha } : {}) },
  );
};

const updatePullBranch: RouteHandler = ({ state, input, segments }) => {
  const idx = findPrIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const body = input();
  const current = prRow(state.prs[idx], state.repo);
  if (typeof body.expected_head_sha === 'string' && body.expected_head_sha !== current.head.sha) {
    return { state, status: 1, stdout: '', stderr: 'gh: expected head sha does not match (HTTP 422)\n' };
  }
  const nextSha = shaOf(`${current.head.ref}:${current.head.sha}:updated`);
  const prs = state.prs.map((p, n) => (n === idx ? { ...p, head: { ...current.head, sha: nextSha }, updated_at: FIXED_TIME } : p));
  return ok(
    { ...state, prs },
    { message: 'Updating pull request branch.', url: `https://api.github.com/repos/${state.repo}/pulls/${segments.id}` },
    { op: 'pr-update-branch', number: Number(segments.id), expected_head_sha: body.expected_head_sha ?? null, head_sha: nextSha },
  );
};

const enqueueMergeAsync: RouteHandler = ({ state, input, segments }) => {
  const idx = findPrIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const body = input();
  const current = prRow(state.prs[idx], state.repo);
  if (!isOpenPr(current)) {
    return { state, status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' };
  }
  // Stricter than the synchronous merge: a request that does not name the reviewed head is a bug of the caller.
  if (body.sha !== current.head.sha) {
    return { state, status: 1, stdout: '', stderr: 'gh: Head branch was modified (HTTP 409)\n' };
  }
  const mergeMethod = String(body.merge_method ?? 'squash');
  const configured = state.mergeAsync?.[segments.id];
  if (configured?.status === 'refused') return { state, status: 1, stdout: '', stderr: 'gh: Pull request cannot be merged (HTTP 409)\n' };
  const uuid = configured?.uuid ?? `merge-async-${segments.id}`;
  const write = { op: 'pr-merge-async', number: Number(segments.id), merge_method: mergeMethod, uuid };
  if (configured?.status === 'failed' && !configured.pollFailureMessage) {
    return ok(state, { status: 'failed', details: { uuid, message: configured.message ?? 'merge-async failed' } }, write);
  }
  const baseEntry = configured ? (({ pollFailureMessage: _cleared, ...rest }) => rest)(configured) : undefined;
  if (!baseEntry || baseEntry.status === 'merged' || (baseEntry.pollsUntilMerged !== undefined && baseEntry.pollsUntilMerged <= 0)) {
    const entry: FakeMergeAsyncEntry = { ...baseEntry, uuid, status: 'merged' };
    const next = { ...markPrMerged(state, idx), mergeAsync: { ...state.mergeAsync, [segments.id]: entry } };
    return ok(next, { status: 'merged', details: { uuid, message: baseEntry?.message ?? 'Pull request was merged.' } }, write);
  }
  const entry: FakeMergeAsyncEntry = { ...baseEntry, uuid, pollCount: 0, status: 'enqueued' };
  const next = { ...state, mergeAsync: { ...state.mergeAsync, [segments.id]: entry } };
  return ok(next, { status: 'enqueued', details: { uuid, message: baseEntry.message ?? 'Merge enqueued.' } }, write);
};

const pollMergeAsync: RouteHandler = ({ state, segments }) => {
  const idx = findPrIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const entry = state.mergeAsync?.[segments.id];
  if (!entry || entry.uuid !== segments.name) return notFound(state);
  const pollCount = (entry.pollCount ?? 0) + 1;
  const polled = (status = entry.status, pollFailureMessage = entry.pollFailureMessage): ForgeState => ({
    ...state,
    mergeAsync: {
      ...state.mergeAsync,
      [segments.id]: { ...entry, pollCount, status, ...(pollFailureMessage === undefined ? {} : { pollFailureMessage }) },
    },
  });
  if (entry.status === 'failed') {
    return ok(polled(), { status: 'failed', details: { uuid: segments.name, message: entry.pollFailureMessage ?? entry.message ?? 'merge-async failed' } });
  }
  if (entry.status !== 'merged' && !isOpenPr(prRow(state.prs[idx], state.repo))) {
    const message = 'Pull Request is not mergeable';
    return ok(polled('failed', message), { status: 'failed', details: { uuid: segments.name, message } });
  }
  if (entry.status === 'merged' || (entry.pollsUntilMerged !== undefined && pollCount >= entry.pollsUntilMerged)) {
    return ok(markPrMerged(polled('merged'), idx), { status: 'merged', details: { uuid: segments.name, message: entry.message ?? 'Pull request was merged.' } });
  }
  return ok(polled('pending'), { status: 'pending', details: { uuid: segments.name, message: entry.message ?? 'Merge in progress.' } });
};

export const PULL_ROUTES: RouteDef[] = [
  { method: 'GET', pattern: ['pulls'], run: listPulls },
  { method: 'POST', pattern: ['pulls'], run: createPull },
  { method: 'GET', pattern: ['pulls', ':id'], run: getPull },
  { method: 'PATCH', pattern: ['pulls', ':id'], run: patchPull },
  { method: 'GET', pattern: ['pulls', ':id', 'files'], run: listPullFiles },
  { method: 'GET', pattern: ['pulls', ':id', 'reviews'], run: listPullReviews },
  { method: 'POST', pattern: ['pulls', ':id', 'reviews'], run: createPullReview },
  { method: 'PUT', pattern: ['pulls', ':id', 'merge'], run: mergePull },
  { method: 'PUT', pattern: ['pulls', ':id', 'update-branch'], run: updatePullBranch },
  { method: 'PUT', pattern: ['pulls', ':id', 'merge-async'], run: enqueueMergeAsync },
  { method: 'GET', pattern: ['pulls', ':id', 'merge-async', ':name'], run: pollMergeAsync },
];
