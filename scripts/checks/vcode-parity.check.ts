import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { expandVcodeTableKey } from '../lib/check-common.ts';
import { MERCURE_VCODE_SNAPSHOT_STALE_DAYS } from '../lib/build/facts.ts';
import { readJsonFile } from '../lib/fs.ts';
import {
  KNOWN_VCODE_PARITY_DIVERGENCES,
  findVcodeParityIssues,
  mapMercureSeverityToBlackholeAction,
  parseBlackholeVcodeRecords,
  type LocalVcodeRecord,
  type VcodeParityDivergence,
  type VcodeSnapshotFile,
} from '../lib/vcode-parity.ts';

// Bidirectional V-code parity check against mercure's vendored snapshot
// (documentation/audits/mercure-vcode-snapshot.json).
//
// Split into two distinct check contracts:
//   - V-MPARITY-01 (BLOCKING): local-contract check comparing tier-mapped severity, semantic
//     alignment, and ID collisions on every shared ID against the committed snapshot and
//     KNOWN_VCODE_PARITY_DIVERGENCES. Fails CI when a local edit breaks parity or introduces an
//     undocumented collision.
//   - V-MPARITY-02 (ADVISORY, ok: true always): snapshot staleness (> 90 days). Never blocks
//     feature PRs because CI cannot access the private mercure repository to self-refresh.
//
// File-absent SKIP is preserved for both codes when the snapshot file does not exist yet.

export { KNOWN_VCODE_PARITY_DIVERGENCES, mapMercureSeverityToBlackholeAction };

const SNAPSHOT_PATH = path.join(root, 'documentation', 'audits', 'mercure-vcode-snapshot.json');

/** Severity-only comparator retained for direct unit coverage and legacy callers. */
export const findVcodeParityMismatches = (
  mercureMap: Map<string, string>,
  blackholeSevMap: Map<string, string>,
  allowlist: { code: string; reason: string; kind?: string; severity_diverges?: boolean }[],
): { code: string; mercureSeverity: string; mappedAction: string; blackholeAction: string }[] => {
  const allowlisted = new Set(
    allowlist
      .filter((d) => d.kind === undefined || d.kind === 'severity' || d.severity_diverges === true)
      .map((d) => d.code),
  );
  const mismatches: { code: string; mercureSeverity: string; mappedAction: string; blackholeAction: string }[] = [];

  for (const [code, mercureSeverity] of mercureMap) {
    if (!blackholeSevMap.has(code) || allowlisted.has(code)) continue;
    const mappedAction = mapMercureSeverityToBlackholeAction(mercureSeverity);
    const blackholeAction = blackholeSevMap.get(code) as string;
    if (mappedAction !== blackholeAction) {
      mismatches.push({ code, mercureSeverity, mappedAction, blackholeAction });
    }
  }
  return mismatches;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** A `syncedAt` strictly more than `thresholdDays` before `now` is stale; boundary-equal is not. */
export const findSnapshotStaleness = (syncedAt: string, thresholdDays: number, now: Date): boolean =>
  now.getTime() - new Date(syncedAt).getTime() > thresholdDays * MS_PER_DAY;

/** Blocking severity-only wrapper (maps onto V-MPARITY-01). */
export const checkVcodeParitySeverity = (
  mercureMap: Map<string, string>,
  blackholeSevMap: Map<string, string>,
  registry: VcodeParityDivergence[] = KNOWN_VCODE_PARITY_DIVERGENCES,
): CheckResult => {
  const mismatches = findVcodeParityMismatches(mercureMap, blackholeSevMap, registry);
  if (mismatches.length === 0) return { id: 'V-MPARITY-01', ok: true };
  return {
    id: 'V-MPARITY-01',
    ok: false,
    detail: mismatches
      .map((m) => `${m.code}: mercure ${m.mercureSeverity} (maps to ${m.mappedAction}) vs blackhole ${m.blackholeAction}`)
      .join('; '),
  };
};

/** Blocking full local-contract check: severity + semantic alignment + ID collisions. */
export const checkVcodeParityContract = (
  mercureCodes: VcodeSnapshotFile['codes'],
  blackholeMap: Map<string, LocalVcodeRecord>,
  registry: VcodeParityDivergence[] = KNOWN_VCODE_PARITY_DIVERGENCES,
): CheckResult => {
  const issues = findVcodeParityIssues(mercureCodes, blackholeMap, registry);
  if (issues.length === 0) return { id: 'V-MPARITY-01', ok: true };
  return {
    id: 'V-MPARITY-01',
    ok: false,
    detail: issues.map((i) => i.detail).join('; '),
  };
};

/** Advisory staleness check — always returns ok: true so upstream releases never block PRs. */
export const checkVcodeParityStaleness = (syncedAt: string, now: Date = new Date()): CheckResult => {
  if (!findSnapshotStaleness(syncedAt, MERCURE_VCODE_SNAPSHOT_STALE_DAYS, now)) {
    return { id: 'V-MPARITY-02', ok: true };
  }
  return {
    id: 'V-MPARITY-02',
    ok: true,
    detail: `documentation/audits/mercure-vcode-snapshot.json synced_at (${syncedAt}) is older than ${MERCURE_VCODE_SNAPSHOT_STALE_DAYS} days — re-run scripts/lib/mercure-vcode-snapshot.ts`,
  };
};

const checkVcodeParity = (): CheckResult[] => {
  if (!fs.existsSync(SNAPSHOT_PATH)) {
    return [{ id: 'V-MPARITY-01', ok: true }, { id: 'V-MPARITY-02', ok: true }];
  }

  const snapshot = readJsonFile(SNAPSHOT_PATH, SNAPSHOT_PATH) as VcodeSnapshotFile;
  const vcodesContent = fs.readFileSync(path.join(root, 'src/references/blackhole-vcodes.md'), 'utf-8');
  const blackholeMap = parseBlackholeVcodeRecords(vcodesContent, expandVcodeTableKey);

  return [
    checkVcodeParityContract(snapshot.codes, blackholeMap),
    checkVcodeParityStaleness(snapshot.synced_at),
  ];
};

export const runChecks = (): CheckResult[] => checkVcodeParity();
