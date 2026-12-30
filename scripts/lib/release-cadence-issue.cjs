'use strict';

// Shared tracking-issue helper invoked by `.github/workflows/release-cadence.yml`
// (`actions/github-script@v9` in Node) and unit-tested under Bun. Zero dependencies.

const TRACKING_ISSUE_TITLE = 'release-cadence cut is failing on main';
const TRACKING_ISSUE_LABEL = 'blackhole/backlog';

function buildRunUrl(context) {
  return `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
}

function buildFailureBody({ runUrl, publishResult, dispatchVerifyResult, tag }) {
  const publishFailed = ['failure', 'cancelled'].includes(publishResult);
  const dispatchVerifyFailed = ['failure', 'cancelled'].includes(dispatchVerifyResult);
  const summary = publishFailed && dispatchVerifyFailed
    ? `The publish and dispatch-verify jobs of the release cadence failed: ${tag} is tagged with no GitHub Release, and Verify was not dispatched on main.`
    : publishFailed
      ? `The publish job of the release cadence failed: ${tag} is tagged and has no GitHub Release.`
      : dispatchVerifyFailed
        ? `The dispatch-verify job of the release cadence failed: ${tag || 'the release commit'} was pushed to main with GITHUB_TOKEN and Verify was not dispatched, leaving main's tip without check runs.`
        : `The release-cadence cut job failed. No release will be cut until this is fixed.`;
  return [
    summary,
    ``,
    `Failing run: ${runUrl}`,
    ``,
    `See documentation/runbooks/release-cadence.md.`,
    ``,
    `Pareto: gain=8 effort=3 priority=64`,
  ].join('\n');
}

async function findOpenTrackingIssue({ github, context }) {
  const open = await github.paginate(github.rest.issues.listForRepo, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    state: 'open',
    labels: TRACKING_ISSUE_LABEL,
    per_page: 100,
  });
  return open.find(
    (issue) => !issue.pull_request && issue.title === TRACKING_ISSUE_TITLE,
  );
}

async function closeTrackingIssue({ github, context, core }) {
  const existing = await findOpenTrackingIssue({ github, context });
  if (!existing) return null;
  const runUrl = buildRunUrl(context);
  await github.rest.issues.createComment({
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: existing.number,
    body: `A later cut succeeded: ${runUrl}. Closing.`,
  });
  await github.rest.issues.update({
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: existing.number,
    state: 'closed',
    state_reason: 'completed',
  });
  core.notice(`Closed tracking issue #${existing.number}`);
  return existing.number;
}

async function reportFailureIssue({ github, context, core, publishResult, dispatchVerifyResult, tag }) {
  const runUrl = buildRunUrl(context);
  const body = buildFailureBody({ runUrl, publishResult, dispatchVerifyResult, tag });
  const existing = await findOpenTrackingIssue({ github, context });
  if (existing) {
    await github.rest.issues.createComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      issue_number: existing.number,
      body,
    });
    core.notice(`Commented on existing tracking issue #${existing.number}`);
    return { action: 'commented', issueNumber: existing.number };
  }
  const created = await github.rest.issues.create({
    owner: context.repo.owner,
    repo: context.repo.repo,
    title: TRACKING_ISSUE_TITLE,
    body,
    labels: [TRACKING_ISSUE_LABEL],
  });
  core.notice(`Opened tracking issue #${created.data.number}`);
  return { action: 'created', issueNumber: created.data.number };
}

module.exports = {
  TRACKING_ISSUE_TITLE,
  TRACKING_ISSUE_LABEL,
  buildRunUrl,
  buildFailureBody,
  findOpenTrackingIssue,
  closeTrackingIssue,
  reportFailureIssue,
};
