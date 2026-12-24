import { checkpointItems, hasCheckpointSection } from './dashboard.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { formatScopeLabel } from './scope-label.ts';
import { cappedParallelMax, scalingNote } from './budget.ts';
import { CONFIDENCE_THRESHOLD, WORKER_EFFORT_POLICY, WORKER_MODEL_POLICY } from '../config-defaults.ts';
import { readCiMode } from '../ci-watch.ts';
import { formatOrchestratorSession, readOrchestratorSession } from '../orchestrator-session.ts';
import { formatProfile } from '../profile-defaults.ts';
import { readPrSizing, resolveEffectiveMode } from '../pr-sizing.ts';
import { roadmapRow } from './roadmap-row.ts';
import type { BlockedClass, BoardItem, ConfigSummaryInput, QueueJson, StageCounts, StatusReport, Tone } from './types.ts';

// The header of the status page: the headline, what blocks the run, the quick links and the config
// the run works under. The orchestrator writes the headline and the blockers into the checkpoint
// (`checkpoint-protocol.md` § Checkpoint template); when it wrote none, both are generated from the
// same counts the page shows, and say so (`source: 'generated'`).

/** The items the orchestrator wrote under a heading, or null when it wrote no such section. */
const writtenItems = (body: string | undefined, heading: string): string[] | null => (hasCheckpointSection(body, heading) ? checkpointItems(body, heading) : null);

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The checkpoint's `## Headline`, else one sentence built from the counts: done, on you, in review, blocked most by. */
export function buildHeadline(body: string | undefined, counts: StageCounts, topBlocked: BlockedClass | null): StatusReport['headline'] {
  const written = writtenItems(body, 'Headline')?.[0];
  if (written) return { text: written, source: 'checkpoint' };
  if (counts.total === 0) return { text: 'Nothing is queued yet.', source: 'generated' };
  const open = counts.total - counts.done - counts.parked;
  if (open === 0) return { text: `The campaign is done: ${plural(counts.done, 'item', 'items')} finished.`, source: 'generated' };
  const parts = [
    counts.on_you ? `${plural(counts.on_you, 'item waits', 'items wait')} on you` : null,
    counts.in_review ? `${counts.in_review} in review` : null,
    counts.blocked ? `${counts.blocked} blocked${topBlocked ? `, most by ${topBlocked.label.toLowerCase()}` : ''}` : null,
    counts.not_started ? `${counts.not_started} not started` : null,
  ].filter(Boolean);
  return { text: `${counts.done} of ${counts.total - counts.parked} done; ${parts.join(', ')}.`, source: 'generated' };
}

const BLOCKER_CARDS = 3;
const BLOCKER_CLASSES = 3;

/**
 * The checkpoint's `## Blocking the run` lines (an empty marker such as `none` means nothing blocks);
 * without the section: the failing or conflicting PRs, the largest blocked reason classes, and a line
 * when the forge was not read.
 */
export function buildBlockers(
  body: string | undefined,
  board: BoardItem[],
  classes: BlockedClass[],
  forgeChecked: boolean,
): StatusReport['blockers'] {
  const written = writtenItems(body, 'Blocking the run');
  if (written) return written.map((text) => ({ text, tone: '' as Tone, source: 'checkpoint' as const }));
  const out: StatusReport['blockers'] = [];
  const bad = board.filter((c) => c.tone === 'bad' && c.stage !== 'done');
  for (const c of bad.slice(0, BLOCKER_CARDS)) out.push({ text: `#${c.ref} ${c.status}`, tone: 'bad', source: 'generated' });
  if (bad.length > BLOCKER_CARDS) out.push({ text: `${bad.length - BLOCKER_CARDS} more with a conflict, failing CI or a bad queue entry`, tone: 'bad', source: 'generated' });
  const real = classes.filter((c) => c.count > 0 && c.class !== 'unclassified' && c.class !== 'untracked_pr' && c.class !== 'another_lane');
  for (const c of [...real].sort((a, b) => b.count - a.count).slice(0, BLOCKER_CLASSES)) {
    out.push({ text: `${c.label}: ${plural(c.count, 'item', 'items')}`, tone: '', source: 'generated' });
  }
  if (!forgeChecked) out.push({ text: 'Forge not checked: review verdicts, CI and conflicts are not shown', tone: 'warn', source: 'generated' });
  return out;
}

const isHttp = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u);

/** Forge pages for the repo (when its URL can be built) and the configured `status_page.links`. */
export function buildLinks(repoUrl: string | null, forge: string, configured: ConfigSummaryInput['status_page']): StatusReport['links'] {
  const out: StatusReport['links'] = [];
  if (repoUrl) {
    out.push({ label: 'Open PRs', url: `${repoUrl}/pulls` }, { label: 'Issues', url: `${repoUrl}/issues` });
    if (forge === 'github' || forge === 'gitea') out.push({ label: 'CI runs', url: `${repoUrl}/actions` });
  }
  for (const l of configured?.links ?? []) {
    if (l && typeof l.label === 'string' && l.label.trim() && isHttp(l.url)) out.push({ label: l.label.trim(), url: l.url });
  }
  return out;
}

const scopeFilter = (c: ConfigSummaryInput): string => formatScopeLabel({ milestone: c.scope_milestone, labels: c.scope_labels });

const docsGovernance = (c: ConfigSummaryInput): string => (writeGovernanceActive(c.docs_governance) ? 'on · staging carry on' : 'off');

/** The rules the run works under, read from `config.json`; defaults are the ones `config-template.md` documents. */
const formatPluginRow = (pluginVersion: string | null, pluginUpdateDetail: string | null | undefined): string => {
  if (!pluginVersion) return 'version unknown';
  const base = `blackhole ${pluginVersion}`;
  return pluginUpdateDetail ? `${base} — ${pluginUpdateDetail}` : base;
};

/** The reader's message quotes a host or a login, which stay off this page. */
const profileRow = (config: Record<string, unknown>): string => {
  try {
    return formatProfile(config);
  } catch {
    return 'invalid `profile` or `boundary`, run doctor.ts';
  }
};

export function buildConfigRows(
  c: ConfigSummaryInput,
  pluginVersion: string | null,
  queue?: QueueJson,
  pluginUpdateDetail?: string | null,
  workerCap: number | null = null,
): StatusReport['config_rows'] {
  const incident = c.incident_mode?.enabled === true ? ' (incident cap)' : '';
  const concurrency = cappedParallelMax(c as Record<string, unknown>, workerCap);
  const verification = [
    'LGTM, CI green and no conflict before a merge',
    c.display_targets?.length ? `visual evidence at ${c.display_targets.join(', ')} px` : null,
  ].filter(Boolean).join('; ');
  const sizing = resolveEffectiveMode(readPrSizing(c as Record<string, unknown>));
  const orError = (read: () => string): string => {
    try {
      return read();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  return [
    { key: 'Profile', value: profileRow(c as Record<string, unknown>) },
    { key: 'Merge mode', value: c.merge_mode ?? 'unset' },
    { key: 'PR sizing', value: `declared ${sizing.declared}, effective ${sizing.effective}` },
    { key: 'Orchestrator session', value: orError(() => formatOrchestratorSession(readOrchestratorSession(c as Record<string, unknown>), c.repo)) },
    { key: 'CI mode', value: orError(() => readCiMode(c as Record<string, unknown>)) },
    { key: 'Autonomy', value: c.autonomy?.mode ?? `gates below confidence ${CONFIDENCE_THRESHOLD}` },
    { key: 'Concurrency', value: [concurrency.note ? `${plural(concurrency.workers, 'worker', 'workers')} (${concurrency.note})` : `${plural(concurrency.workers, 'worker', 'workers')}${incident}`, scalingNote(c as Record<string, unknown>)].filter(Boolean).join(', ') },
    { key: 'Verification', value: verification },
    { key: 'Issue filter', value: scopeFilter(c) },
    { key: 'Kaizen', value: c.kaizen?.enabled ? 'on' : 'off' },
    { key: 'Docs governance', value: docsGovernance(c) },
    { key: 'Roadmap', value: roadmapRow(queue, c).value },
    { key: 'Workers', value: `model ${WORKER_MODEL_POLICY} · effort ${WORKER_EFFORT_POLICY}` },
    { key: 'Plugin', value: formatPluginRow(pluginVersion, pluginUpdateDetail) },
  ];
}
