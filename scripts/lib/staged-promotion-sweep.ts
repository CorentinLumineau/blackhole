import * as fs from 'fs';
import * as path from 'path';
import { isCarryTargetAllowed, normalizeCarryTargetPath } from './carry-target-allowlist.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import { appendConstraintBulletIfAbsent, appendPipeTableRowIfAbsent } from './carry-staged-artifacts.ts';
import { GENERATED_DOC_INDEX_PATHS, ROOT_DOC_INDEX_PATH, subfolderIndexSpecByRepoPath } from './doc-index-generate.ts';
import { classifySubfolderIndex } from './doc-index-subfolders.ts';
import { readJsonFile } from './fs.ts';
import { planBody } from './stage-document.ts';
import { waiverReasonOf } from './stage-manifest.ts';

/**
 * Classification of one staged manifest entry. Ledger-worthy: `unpromoted_merged`,
 * `target_outside_allowlist`. Reported only: `legacy_manifest_shape`, `manifest_unreadable`,
 * `staged_path_missing`, `pending_open_issue`, `carried`, `carried_out_of_date` (a plan staged
 * again after the carry; it never blocks, because the pull request may have edited its copy on purpose).
 */
export type SweepState =
  | 'carried'
  | 'carried_out_of_date'
  | 'waived'
  | 'pending_open_issue'
  | 'unpromoted_merged'
  | 'target_outside_allowlist'
  | 'legacy_manifest_shape'
  | 'manifest_unreadable'
  | 'staged_path_missing';

/** One sweep result row; `entry_index` is -1 for a whole-manifest state. */
export type SweepRow = {
  issue: number;
  issue_status: string | null;
  entry_index: number;
  target_path: string | null;
  state: SweepState;
  waiver_reason?: string;
};

/** Inputs injected into `sweepStaged` so it stays pure. */
export type SweepInput = {
  /** `manifest` is the parsed JSON, or null when the file would not parse. */
  manifests: { issue: number; manifest: unknown }[];
  queue: Record<string, { status?: string }>;
  /** Whether `target_path` exists on the merged trunk ref. */
  targetExists: (targetPath: string) => boolean;
  stagedPathExists: (stagedPath: string) => boolean;
  /**
   * Content of `target_path` on the trunk ref, or null when unreadable. With `readStaged`, lets an
   * `append_row` entry count as carried only when its row is actually in the target, and a plan
   * of an open issue only when the target says what the staged plan says.
   */
  readTarget?: (targetPath: string) => string | null;
  /** Content of the staged fragment, or null when it cannot be read. */
  readStaged?: (stagedPath: string) => string | null;
  packageRoot?: string;
  /** Repository root on disk used to infer safe per-entry workspace package roots when `packageRoot` is omitted. */
  repoRoot?: string;
};

/**
 * The part of `SweepInput` a campaign folder holds: the staged manifests, of one issue when `issue` is given, the queue rows
 * and the staged files. Read-only. Throws when `queue.json` is there and cannot be read.
 */
export function loadStagedInput(campaignDir: string, issue?: string): Pick<SweepInput, 'manifests' | 'queue' | 'stagedPathExists'> & Required<Pick<SweepInput, 'readStaged'>> {
  const stagedRoot = path.join(campaignDir, 'staged');
  const dirs = fs.existsSync(stagedRoot) ? fs.readdirSync(stagedRoot).filter((d) => /^\d+$/.test(d) && (issue === undefined || d === issue)) : [];
  const manifests = dirs.map((d) => {
    const file = path.join(stagedRoot, d, 'manifest.json');
    let manifest: unknown = null;
    try {
      manifest = readJsonFile(file, 'staged manifest');
    } catch {
      /* absent or unparseable: classified as manifest_unreadable */
    }
    return { issue: Number(d), manifest };
  });

  let queue: SweepInput['queue'] = {};
  const queuePath = path.join(campaignDir, 'queue.json');
  if (fs.existsSync(queuePath)) {
    try {
      queue = (readJsonFile(queuePath, 'queue.json') as { issues?: typeof queue }).issues ?? {};
    } catch (error) {
      throw new Error(`cannot read ${queuePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const repoRoot = path.dirname(path.resolve(campaignDir));
  const resolveStaged = (staged: string): string => path.resolve(repoRoot, staged);
  return {
    manifests,
    queue,
    stagedPathExists: (staged) => fs.existsSync(resolveStaged(staged)),
    readStaged: (staged) => {
      try {
        return fs.readFileSync(resolveStaged(staged), 'utf-8');
      } catch {
        return null;
      }
    },
  };
}

const BLOCKING_GATE_STATES: ReadonlySet<SweepState> = new Set([
  'unpromoted_merged',
  'pending_open_issue',
  'target_outside_allowlist',
  'staged_path_missing',
  'manifest_unreadable',
]);

export type PreMergeStagedGateResult = {
  ok: boolean;
  blocking: SweepRow[];
  messages: string[];
  /** One line per `carried_out_of_date` entry. */
  notices: string[];
};

/**
 * Evaluates sweep rows for the pre-merge / pre-closure staged-promotion gate.
 * `carried`, `carried_out_of_date` and `waived` entries pass; any uncarried, missing, unreadable, or outside-allowlist
 * entry blocks completion with a remediation message naming the missing target path.
 */
export function evaluatePreMergeStagedGate(rows: SweepRow[]): PreMergeStagedGateResult {
  const blocking = rows.filter((r) => BLOCKING_GATE_STATES.has(r.state));
  const messages = blocking.map((r) => {
    const target = r.target_path ?? '(manifest unreadable)';
    if (r.state === 'target_outside_allowlist') {
      return `issue #${r.issue} entry[${r.entry_index}]: target "${target}" is outside the carry allowlist — move target under documentation/** or ARCHITECTURE.md (or pass a verified workspace --package-root)`;
    }
    if (r.state === 'manifest_unreadable') {
      return `issue #${r.issue} entry[${r.entry_index}]: .blackhole/staged/${r.issue}/manifest.json is unreadable — repair the manifest before merge/closure`;
    }
    return `issue #${r.issue} entry[${r.entry_index}]: uncarried staged artifact "${target}" (${r.state}) — carry it via scripts/carry-staged-artifacts.ts or record a waiver_reason via scripts/stage-manifest.ts waive`;
  });
  const notices = rows
    .filter((r) => r.state === 'carried_out_of_date')
    .map((r) => `issue #${r.issue} entry[${r.entry_index}]: "${r.target_path}" differs from the plan staged since — if the pull request did not edit it on purpose, delete it there and run scripts/carry-staged-artifacts.ts again`);
  return { ok: blocking.length === 0, blocking, messages, notices };
}

const isArchitectureTargetPath = (normalizedTarget: string): boolean =>
  normalizedTarget === 'ARCHITECTURE.md' || normalizedTarget.endsWith('/ARCHITECTURE.md');

/**
 * Whether the staged `append_row` fragment is already in the target, judged by the carry step's
 * own dedup (`appended === false`). Any throw (malformed fragment or index) means not carried.
 */
const rowIsCarried = (targetPath: string, target: string, fragment: string): boolean => {
  try {
    const normalized = normalizeCarryTargetPath(targetPath);
    const result = isArchitectureTargetPath(normalized)
      ? appendConstraintBulletIfAbsent(target, fragment)
      : appendPipeTableRowIfAbsent(target, fragment);
    return !result.appended;
  } catch {
    return false;
  }
};

/** Whether carry leaves this index's rows to regeneration, so target presence alone proves them. */
const isRegeneratedIndex = (targetPath: string, readTarget: NonNullable<SweepInput['readTarget']>): boolean => {
  const normalized = normalizeCarryTargetPath(targetPath);
  if (!GENERATED_DOC_INDEX_PATHS.includes(normalized)) return false;
  const spec = subfolderIndexSpecByRepoPath(normalized);
  return !spec || classifySubfolderIndex(spec, readTarget(targetPath), readTarget(ROOT_DOC_INDEX_PATH)) !== 'foreign';
};

const isMerged = (status: string | null): boolean => status !== null && DONE_STATUSES.includes(status);

/**
 * Post-merge counterpart of the pre-merge V-AUTO-02 audit: classifies every staged manifest
 * entry as carried, still pending, or silently unpromoted. Pure, advisory, and tolerant of the
 * legacy bare-array manifest that `loadManifest` refuses.
 */
export function sweepStaged(input: SweepInput): SweepRow[] {
  const rows: SweepRow[] = [];
  for (const { issue, manifest } of input.manifests) {
    const status = input.queue[String(issue)]?.status ?? null;
    const row = (entry_index: number, target_path: string | null, state: SweepState, waiver_reason?: string): SweepRow => ({
      issue,
      issue_status: status,
      entry_index,
      target_path,
      state,
      ...(waiver_reason !== undefined ? { waiver_reason } : {}),
    });
    if (Array.isArray(manifest)) {
      rows.push(row(-1, null, 'legacy_manifest_shape'));
      continue;
    }
    const entries = (manifest as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries)) {
      rows.push(row(-1, null, 'manifest_unreadable'));
      continue;
    }
    entries.forEach((raw, index) => {
      const e = (raw ?? {}) as { target_path?: unknown; staged_path?: unknown; target_kind?: unknown; route?: unknown; waiver_reason?: unknown };
      const waiver = waiverReasonOf(e.waiver_reason);
      if (typeof e.target_path !== 'string' || typeof e.staged_path !== 'string') {
        rows.push(row(index, null, 'manifest_unreadable'));
      } else if (!isCarryTargetAllowed(e.target_path, input.packageRoot, input.repoRoot)) {
        rows.push(row(index, e.target_path, 'target_outside_allowlist'));
      } else if (input.targetExists(e.target_path)) {
        const normalizedTarget = normalizeCarryTargetPath(e.target_path);
        const verify =
          e.target_kind === 'append_row' && input.readTarget && input.readStaged && !isRegeneratedIndex(e.target_path, input.readTarget);
        if (!verify) {
          const [staged, landed] =
            e.route === 'plan' && e.target_kind === 'new_file' && !isMerged(status) ? [input.readStaged?.(e.staged_path), input.readTarget?.(e.target_path)] : [];
          const stale = !!staged && !!landed && planBody(staged) !== planBody(landed);
          rows.push(row(index, e.target_path, stale ? 'carried_out_of_date' : 'carried'));
          return;
        }
        const fragment = input.readStaged!(e.staged_path)?.trim();
        const target = input.readTarget!(e.target_path);
        if (fragment === undefined || target === null) {
          rows.push(row(index, e.target_path, waiver ? 'waived' : 'staged_path_missing', waiver));
        } else if (rowIsCarried(normalizedTarget, target, fragment)) {
          rows.push(row(index, e.target_path, 'carried'));
        } else if (waiver) {
          rows.push(row(index, e.target_path, 'waived', waiver));
        } else {
          rows.push(row(index, e.target_path, isMerged(status) ? 'unpromoted_merged' : 'pending_open_issue'));
        }
      } else if (waiver) {
        rows.push(row(index, e.target_path, 'waived', waiver));
      } else if (!input.stagedPathExists(e.staged_path)) {
        rows.push(row(index, e.target_path, 'staged_path_missing'));
      } else {
        rows.push(row(index, e.target_path, isMerged(status) ? 'unpromoted_merged' : 'pending_open_issue'));
      }
    });
  }
  return rows;
}
