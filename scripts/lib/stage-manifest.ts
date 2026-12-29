import { loadManifest, validateEntries, type Manifest } from './carry-staged-artifacts.ts';
import { withRefusedEntries } from './carry-manifest.ts';
import { writeJsonAtomic } from './fs.ts';

const assertIssue = (manifest: Manifest, manifestPath: string, issue: number): void => {
  if (manifest.issue !== issue) throw new Error(`${manifestPath}: manifest is for issue ${String(manifest.issue)}, not ${issue}`);
};

/** The recorded reason an entry is not carried; `undefined` when absent or blank. */
export const waiverReasonOf = (raw: unknown): string | undefined =>
  typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;

/**
 * Append one validated entry to `.blackhole/staged/<issue>/manifest.json` via `.tmp` + rename,
 * creating the manifest when absent. Rationale: blackhole-state.md § Staging.
 *
 * @throws when the entry fails validation, when an existing manifest is zero-byte or
 * unparseable, or when the existing manifest belongs to a different issue. The live file is
 * left untouched in every throwing case.
 */
export const appendManifestEntry = (manifestPath: string, issue: number, entry: unknown): Manifest => {
  const { valid, skipped } = validateEntries([entry]);
  if (skipped.length > 0) throw new Error(`${manifestPath}: refused entry: ${skipped[0].reason}`);

  // An existing zero-byte or unparseable manifest throws here: overwriting it would drop the
  // entries prior producers staged.
  const existing = loadManifest(manifestPath);
  if (existing !== null) assertIssue(existing, manifestPath, issue);

  const next: Manifest = {
    issue,
    updated_at: new Date().toISOString(),
    entries: [...(existing?.entries ?? []), valid[0]],
  };
  const entries = existing ? withRefusedEntries(existing, next.entries) : next.entries;
  writeJsonAtomic(manifestPath, { ...next, entries }, { ensureDir: true, cleanupTmpOnError: true });
  return next;
};

/**
 * Record why the staged documents of `issue` will not be carried, on every entry with no reason yet.
 * Returns how many entries changed.
 *
 * @throws when there is no readable manifest, when it belongs to a different issue, or on a blank reason.
 */
export const waiveManifestEntries = (manifestPath: string, issue: number, reason: string): { waived: number; entries: number } => {
  const waiver_reason = waiverReasonOf(reason);
  if (!waiver_reason) throw new Error(`${manifestPath}: a waiver needs a reason`);
  const existing = loadManifest(manifestPath);
  if (existing === null) throw new Error(`${manifestPath}: no manifest, so nothing is staged to waive`);
  assertIssue(existing, manifestPath, issue);
  const waived = existing.entries.filter((e) => !waiverReasonOf(e.waiver_reason)).length;
  if (waived > 0) {
    const waivedEntries = existing.entries.map((e) => (waiverReasonOf(e.waiver_reason) ? e : { ...e, waiver_reason }));
    const entries = withRefusedEntries(existing, waivedEntries);
    writeJsonAtomic(manifestPath, { ...existing, updated_at: new Date().toISOString(), entries }, { cleanupTmpOnError: true });
  }
  return { waived, entries: existing.entries.length };
};
