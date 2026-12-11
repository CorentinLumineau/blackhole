#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { root } from '../checks/check-utils.ts';
import { expandVcodeTableKey } from './check-common.ts';
import { readJsonFile } from './fs.ts';
import { parseFlags } from './argv-flags.ts';
import {
  KNOWN_MERCURE_TO_BLACKHOLE_ALIASES,
  computeSemanticHash,
  findUpstreamingCandidates,
  normalizeRuleSummary,
  parseBlackholeVcodeRecords,
  type VcodeSnapshotEntry,
} from './vcode-parity.ts';

// Vendors mercure's V-code severity/description tables into a committed JSON snapshot
// (documentation/audits/mercure-vcode-snapshot.json), consumed by
// scripts/checks/vcode-parity.check.ts. Run by hand against a local mercure clone — never
// invoked by `bun run verify`, since mercure is a private repo with no cross-repo CI secret.

export type MercureVcodeRow = { id: string; severity: string; description: string };

export type MercureVcodeSnapshot = {
  schema_version: 2;
  source_repo: 'mercure';
  synced_at: string;
  source_version: string;
  source_commit: string | null;
  mercure_version: string;
  mercure_commit: string | null;
  source_files: string[];
  codes: Record<string, VcodeSnapshotEntry>;
};

export const parseMercureVcodeTable = (content: string): MercureVcodeRow[] => {
  const rows: MercureVcodeRow[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 5) continue;
    const id = cells[1];
    if (!id.startsWith('V-')) continue;
    rows.push({ id, severity: cells[2], description: cells[3] });
  }
  return rows;
};

const MERCURE_VCODE_FILE_PATTERN = /^v-codes-.*\.md$/;
const EXPECTED_MERCURE_VCODE_FILE_COUNT = 8;

const loadBlackholeRuleMap = (blackholeVcodesPath?: string): Map<string, string> => {
  const map = new Map<string, string>();
  if (!blackholeVcodesPath || !fs.existsSync(blackholeVcodesPath)) return map;
  const content = fs.readFileSync(blackholeVcodesPath, 'utf-8');
  for (const [code, rec] of parseBlackholeVcodeRecords(content, expandVcodeTableKey)) {
    map.set(code, rec.rule);
  }
  return map;
};

/**
 * Verifies that a git-backed mercure checkout sits on a `v*` release tag reachable from
 * `origin/main`, returning the 40-hex commit SHA. Returns `null` when `mercureRoot` is not a git
 * work tree (non-git install).
 */
export const resolveVerifiedMercureCommit = (mercureRoot: string): string | null => {
  const probe = spawnSync('git', ['-C', mercureRoot, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf-8' });
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') {
    return null;
  }

  const headRes = spawnSync('git', ['-C', mercureRoot, 'rev-parse', 'HEAD'], { encoding: 'utf-8' });
  if (headRes.status !== 0) {
    throw new Error(`cannot resolve git HEAD in ${mercureRoot}: ${headRes.stderr.trim()}`);
  }
  const mercureCommit = headRes.stdout.trim();

  const tagsRes = spawnSync('git', ['-C', mercureRoot, 'tag', '--points-at', 'HEAD', 'v[0-9]*'], { encoding: 'utf-8' });
  const releaseTags = tagsRes.status === 0 ? tagsRes.stdout.split('\n').map((t) => t.trim()).filter(Boolean) : [];
  if (releaseTags.length === 0) {
    throw new Error(
      `mercure root HEAD (${mercureCommit.slice(0, 8)}) is not on a v* release tag; check out a tagged release on origin/main`,
    );
  }

  const originMainRes = spawnSync('git', ['-C', mercureRoot, 'rev-parse', '--verify', 'refs/remotes/origin/main'], { encoding: 'utf-8' });
  if (originMainRes.status !== 0) {
    throw new Error(
      `mercure root has no refs/remotes/origin/main ref to verify release ancestry for ${releaseTags[0]}; fetch origin/main first`,
    );
  }

  const ancestryRes = spawnSync('git', ['-C', mercureRoot, 'merge-base', '--is-ancestor', 'HEAD', 'refs/remotes/origin/main'], {
    encoding: 'utf-8',
  });
  if (ancestryRes.status !== 0 && ancestryRes.status !== 1) {
    throw new Error(`git merge-base --is-ancestor failed in ${mercureRoot}: ${(ancestryRes.stderr ?? '').trim()}`);
  }
  if (ancestryRes.status === 1) {
    throw new Error(
      `mercure root HEAD (${mercureCommit.slice(0, 8)}, tag ${releaseTags[0]}) is not an ancestor of origin/main`,
    );
  }

  return mercureCommit;
};

/**
 * Reads mercure's 8 `v-codes-*.md` files from `<mercureRoot>/mercure-plugin/rules/references/`,
 * computes deterministic normalized summaries and semantic hashes, and reads `mercureRoot`'s
 * plugin version and (when present) its verified git HEAD commit. Pure with respect to
 * `mercureRoot`.
 */
export const buildMercureVcodeSnapshot = (
  mercureRoot: string,
  now: Date = new Date(),
  options?: { blackholeVcodesPath?: string },
): MercureVcodeSnapshot => {
  const referencesDir = path.join(mercureRoot, 'mercure-plugin', 'rules', 'references');
  const fileNames = fs.existsSync(referencesDir)
    ? fs.readdirSync(referencesDir).filter((f) => MERCURE_VCODE_FILE_PATTERN.test(f)).sort()
    : [];

  if (fileNames.length !== EXPECTED_MERCURE_VCODE_FILE_COUNT) {
    throw new Error(
      `expected ${EXPECTED_MERCURE_VCODE_FILE_COUNT} v-codes-*.md files under ${referencesDir}, found ${fileNames.length}: ${fileNames.join(', ') || '(none)'}`,
    );
  }

  const blackholeRules = loadBlackholeRuleMap(options?.blackholeVcodesPath);
  const sourceFiles = fileNames.map((f) => path.posix.join('mercure-plugin', 'rules', 'references', f));
  const unsortedCodes: Record<string, VcodeSnapshotEntry> = {};

  for (const fileName of fileNames) {
    const content = fs.readFileSync(path.join(referencesDir, fileName), 'utf-8');
    const fileRows = parseMercureVcodeTable(content);
    if (fileRows.length === 0) {
      throw new Error(`${fileName}: no | ID | Severity | Description | rows found — table header shape may have changed`);
    }
    for (const fileRow of fileRows) {
      const summary = normalizeRuleSummary(fileRow.description);
      const entry: VcodeSnapshotEntry = {
        id: fileRow.id,
        severity: fileRow.severity,
        description: fileRow.description,
        summary,
        semantic_hash: computeSemanticHash(summary),
      };
      if (Object.hasOwn(KNOWN_MERCURE_TO_BLACKHOLE_ALIASES, fileRow.id)) {
        entry.alias_id = KNOWN_MERCURE_TO_BLACKHOLE_ALIASES[fileRow.id];
      }
      const localRule = blackholeRules.get(fileRow.id);
      if (localRule !== undefined) {
        entry.local_semantic_hash = computeSemanticHash(localRule);
      }
      unsortedCodes[fileRow.id] = entry;
    }
  }

  const codes: Record<string, VcodeSnapshotEntry> = {};
  for (const id of Object.keys(unsortedCodes).sort()) {
    codes[id] = unsortedCodes[id];
  }

  const pluginJsonPath = path.join(mercureRoot, 'mercure-plugin', '.claude-plugin', 'plugin.json');
  const pluginJson = readJsonFile(pluginJsonPath, `${mercureRoot} plugin.json`) as { version?: unknown };
  const mercureVersion = typeof pluginJson.version === 'string' ? pluginJson.version : '';

  const mercureCommit = resolveVerifiedMercureCommit(mercureRoot);

  return {
    schema_version: 2,
    source_repo: 'mercure',
    synced_at: now.toISOString(),
    source_version: mercureVersion,
    source_commit: mercureCommit,
    mercure_version: mercureVersion,
    mercure_commit: mercureCommit,
    source_files: sourceFiles,
    codes,
  };
};

/** Preserves existing `synced_at` when all content fields match so unchanged re-runs are diff-free. */
export const stabilizeSnapshotTimestamp = (
  next: MercureVcodeSnapshot,
  existingPath: string,
): MercureVcodeSnapshot => {
  if (!fs.existsSync(existingPath)) return next;
  try {
    const prev = readJsonFile(existingPath, existingPath) as Partial<MercureVcodeSnapshot>;
    const stripTime = (s: Partial<MercureVcodeSnapshot>) => JSON.stringify({ ...s, synced_at: '' });
    if (typeof prev.synced_at === 'string' && stripTime(prev) === stripTime(next)) {
      return { ...next, synced_at: prev.synced_at };
    }
  } catch {
    // Regenerate timestamp cleanly when existing file is unreadable or legacy-shaped.
  }
  return next;
};

function usage(): never {
  console.error('Usage: bun run scripts/lib/mercure-vcode-snapshot.ts --mercure-root <path>');
  process.exit(2);
}

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  if (typeof flags['mercure-root'] !== 'string') usage();

  const blackholeVcodesPath = path.join(root, 'src', 'references', 'blackhole-vcodes.md');
  let snapshot: MercureVcodeSnapshot;
  try {
    snapshot = buildMercureVcodeSnapshot(flags['mercure-root'], new Date(), { blackholeVcodesPath });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`mercure-vcode-snapshot: ${message}`);
    process.exit(1);
    return;
  }

  const outPath = path.join(root, 'documentation', 'audits', 'mercure-vcode-snapshot.json');
  const stable = stabilizeSnapshotTimestamp(snapshot, outPath);
  fs.writeFileSync(outPath, `${JSON.stringify(stable, null, 2)}\n`);

  const blackholeCodes = [...loadBlackholeRuleMap(blackholeVcodesPath).keys()];
  const upstreaming = findUpstreamingCandidates(stable.codes, blackholeCodes);
  console.log(`mercure-vcode-snapshot: wrote ${Object.keys(stable.codes).length} codes to ${path.relative(root, outPath)}`);
  console.log(`mercure-vcode-snapshot: ${upstreaming.length} blackhole-only rules eligible for upstreaming: ${upstreaming.join(', ')}`);
}

if (import.meta.main) {
  main();
}
