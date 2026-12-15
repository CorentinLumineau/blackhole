import * as fs from 'fs';

// Makes a scenario's output comparable across runs and hosts: clock readings, commit ids and the
// throwaway repo path are the only things that differ, and each becomes a stable placeholder.

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const SHA = /\b[0-9a-f]{40}\b/g;

/** The token for the throwaway repo's path: `normalize` writes it, and the runner expands it in a run step's args. */
export const REPO_PLACEHOLDER = '<repo>';

export type NormalizeOptions = {
  /** The throwaway repo's path; replaced with `REPO_PLACEHOLDER`, in its raw and its symlink-resolved spelling. */
  repoPath?: string;
  /** Sha placeholders by first appearance; pass one map to several calls to keep their indices consistent. */
  shas?: Map<string, number>;
};

const pathSpellings = (repoPath: string): string[] => {
  const spellings = new Set([repoPath]);
  try {
    spellings.add(fs.realpathSync(repoPath));
  } catch {
    // The path is already gone; the raw spelling is all there is.
  }
  return [...spellings].sort((a, b) => b.length - a.length);
};

export function normalize(text: string, { repoPath, shas = new Map() }: NormalizeOptions = {}): string {
  let out = text;
  if (repoPath) for (const spelling of pathSpellings(repoPath)) out = out.split(spelling).join(REPO_PLACEHOLDER);
  out = out.replace(ISO_TIMESTAMP, '<ts>');
  return out.replace(SHA, (sha) => {
    if (!shas.has(sha)) shas.set(sha, shas.size + 1);
    return `<sha:${shas.get(sha)}>`;
  });
}
