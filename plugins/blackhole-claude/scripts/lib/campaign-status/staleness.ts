import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import type { ConfigSummaryInput, StatusAlert } from './types.ts';

/** Hours without a state write after which the campaign is reported stale. The one threshold every
 * staleness check reads: the status page banner and the `bun run status` alert line. */
export const STALE_AFTER_HOURS = 2;

const HOUR_MS = 3_600_000;

/** The newest valid ISO timestamp among the campaign's state writes, or null when none parses. */
export function newestStateWrite(...timestamps: Array<string | null | undefined>): string | null {
  let best: { iso: string; ms: number } | null = null;
  for (const iso of timestamps) {
    const ms = iso ? Date.parse(iso) : NaN;
    if (!Number.isNaN(ms) && (best === null || ms > best.ms)) best = { iso: iso as string, ms };
  }
  return best?.iso ?? null;
}

/** Hours between the last state write and `nowIso`, to one decimal; null when either is missing. */
export function stateAgeHours(lastIso: string | null, nowIso: string): number | null {
  const last = lastIso ? Date.parse(lastIso) : NaN;
  const now = Date.parse(nowIso);
  if (Number.isNaN(last) || Number.isNaN(now)) return null;
  return Math.round(Math.max(0, now - last) / HOUR_MS * 10) / 10;
}

/** An unknown age is stale: a state file that never recorded a write must not look live. */
export const isStateStale = (ageHours: number | null): boolean => ageHours === null || ageHours > STALE_AFTER_HOURS;

export type CorruptStateFile = { file: string; error: string };

type AlertInput = {
  checkpointRefreshedAt: string | null | undefined;
  queueRefreshedAt: string | null | undefined;
  nowIso: string;
  statusPageEnabled: boolean;
  artifactPublished: boolean;
  /** Whether this harness publishes the page as an artifact (Claude Code); elsewhere the marker never exists. */
  publishExpected: boolean;
  /** State files that exist on disk but failed to parse as JSON. */
  corruptFiles?: CorruptStateFile[];
  /** `queue.json` or the ledger is missing: no forge sync has run yet. */
  notSynced?: boolean;
};

/** Loud lines for a campaign whose state stopped being written, whose status page was never published,
 * or whose state files failed to parse. Same freshness inputs as the status page banner, so the two can never disagree. */
export function computeStatusAlerts(i: AlertInput): StatusAlert[] {
  const alerts: StatusAlert[] = [];
  const ageHours = stateAgeHours(newestStateWrite(i.checkpointRefreshedAt, i.queueRefreshedAt), i.nowIso);
  if (i.notSynced) {
    const forgeSync = path.resolve(import.meta.dir, '..', '..', 'forge-sync.ts');
    alerts.push({ kind: 'not_synced', message: `⚠ Not synced yet: run bun run "${forgeSync}".` });
  } else if (isStateStale(ageHours)) {
    alerts.push({
      kind: 'stale_state',
      message:
        ageHours === null
          ? `⚠ Campaign state has no write time, so it may be frozen (threshold ${STALE_AFTER_HOURS}h): the checkpoint may have stopped.`
          : `⚠ Campaign state last written ${ageHours}h ago (threshold ${STALE_AFTER_HOURS}h): the checkpoint may have stopped.`,
    });
  }
  const corruptFiles = i.corruptFiles ?? [];
  for (const entry of corruptFiles) {
    alerts.push({
      kind: 'corrupt_state',
      message: `⚠ Corrupt state file .blackhole/${entry.file}: ${entry.error}`,
    });
  }
  const artifactCorrupt = corruptFiles.some((c) => c.file === 'status-artifact.json');
  if (i.statusPageEnabled && i.publishExpected && !i.artifactPublished && !artifactCorrupt) {
    alerts.push({
      kind: 'page_never_published',
      message:
        '⚠ Status page never published: .blackhole/status-artifact.json is absent. Publish the page (status-page.md § Refresh procedure).',
    });
  }
  return alerts;
}

/** `status_page.enabled` defaults to true when the block or key is absent (`config-template.md`). */
export const statusPageEnabled = (config: ConfigSummaryInput): boolean => config.status_page?.enabled !== false;

const hasValidArtifactUrl = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const url = (value as { url?: unknown }).url;
  return typeof url === 'string' && url.trim().length > 0;
};

/** Whether the published-page marker exists with a valid `url`, whether this host publishes one at all,
 * and any state files (`run-context.json`, `status-artifact.json`) that exist but fail to parse.
 * The host is the `context.host.value` of `run-context.json`; `claude` is the artifact flow in `status-page.md`. */
export function readPublishState(campaignDir: string): {
  artifactPublished: boolean;
  publishExpected: boolean;
  corruptFiles: CorruptStateFile[];
  notSynced?: true;
} {
  const corruptFiles: CorruptStateFile[] = [];
  let host: unknown;
  const runContextPath = path.join(campaignDir, 'run-context.json');
  if (fs.existsSync(runContextPath)) {
    try {
      host = (readJsonFile(runContextPath, runContextPath) as { context?: { host?: { value?: unknown } } } | null)?.context?.host?.value;
    } catch (error) {
      corruptFiles.push({ file: 'run-context.json', error: error instanceof Error ? error.message : String(error) });
    }
  }
  let artifactPublished = false;
  const artifactPath = path.join(campaignDir, 'status-artifact.json');
  if (fs.existsSync(artifactPath)) {
    try {
      artifactPublished = hasValidArtifactUrl(readJsonFile(artifactPath, artifactPath));
    } catch (error) {
      corruptFiles.push({ file: 'status-artifact.json', error: error instanceof Error ? error.message : String(error) });
    }
  }
  return {
    artifactPublished,
    publishExpected: host === 'claude',
    corruptFiles,
    ...(['queue.json', 'findings-ledger.json'].some((f) => !fs.existsSync(path.join(campaignDir, f))) ? { notSynced: true } : {}),
  };
}

/** The alerts for a campaign directory. */
export function readStatusAlerts(
  campaignDir: string,
  state: { config: ConfigSummaryInput; checkpoint: { refreshed_at?: string }; queue: { refreshed_at?: string } },
  nowIso: string,
): StatusAlert[] {
  return computeStatusAlerts({
    checkpointRefreshedAt: state.checkpoint.refreshed_at,
    queueRefreshedAt: state.queue.refreshed_at,
    nowIso,
    statusPageEnabled: statusPageEnabled(state.config),
    ...readPublishState(campaignDir),
  });
}
