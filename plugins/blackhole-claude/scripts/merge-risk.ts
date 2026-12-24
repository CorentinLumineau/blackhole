#!/usr/bin/env bun
import * as fs from 'fs';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  classifyMergeRisk,
  filesFromNameStatus,
  filesWithoutPatch,
  parseMergeRiskSnapshot,
  patchesFromUnifiedDiff,
} from './lib/merge-gate/merge-risk.ts';
import { readReleaseContract } from './lib/version-bump-model.ts';

// Merge-gate low-risk classifier (merge-risk.md). Exit 0 automerge, 1 needs-chef hold, 2 usage / empty or malformed diff.

const USAGE =
  'Usage: bun run scripts/merge-risk.ts --files <json>\n' +
  '       bun run scripts/merge-risk.ts --name-status <file> [--patches <diff>] [--head-ref <branch> --head-is-fork <true|false>]\n' +
  '       (either form) [--config <abs .blackhole/config.json>]\n' +
  '  --files: JSON { files: [{path, status}], patches?, headRef?, headIsFork? } (non-empty files; headIsFork is required with headRef)\n' +
  '  --name-status: git diff --name-status origin/<target_branch>...HEAD (or tab-separated GitHub API files output)\n' +
  '  --patches: git diff of the same range; it must hold every file of --name-status (so must patches in --files)\n' +
  '  --head-is-fork: required with --head-ref; a head in a fork is never the campaign\'s own\n' +
  '  --config: the campaign config; release.version_bump decides version holds (default at-cut) and release.hold_paths adds held paths\n' +
  'Exit 0 automerge (low-risk campaign PR), 1 needs-chef hold, 2 usage or empty/malformed diff';

const KNOWN = ['files', 'name-status', 'patches', 'head-ref', 'head-is-fork', 'config'];

const main = (): number => {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN).length) {
    console.error(USAGE);
    return 2;
  }
  const bare = KNOWN.filter((key) => flags[key] === true || flags[key] === '');
  if (bare.length) {
    console.error(`--${bare.join(', --')} needs a value\n${USAGE}`);
    return 2;
  }

  let files;
  let patches;
  let headRef: string | undefined;
  let headIsFork: boolean | undefined;
  let versionBump;
  let holdPaths;
  try {
    if (typeof flags.config === 'string') {
      const config = readJsonFile(flags.config, flags.config);
      const contract = readReleaseContract(config);
      versionBump = contract.versionBump.model;
      holdPaths = contract.holdPaths;
    }
    if (typeof flags.files === 'string') {
      if (flags['name-status'] || flags.patches) {
        console.error(`--files cannot be combined with --name-status or --patches\n${USAGE}`);
        return 2;
      }
      const parsed = parseMergeRiskSnapshot(readJsonFile(flags.files, flags.files));
      files = parsed.files;
      patches = parsed.patches;
      headRef = parsed.headRef;
      headIsFork = parsed.headIsFork;
    } else if (typeof flags['name-status'] === 'string') {
      files = filesFromNameStatus(fs.readFileSync(flags['name-status'], 'utf-8'));
      if (typeof flags.patches === 'string') {
        patches = patchesFromUnifiedDiff(fs.readFileSync(flags.patches, 'utf-8'));
      }
    } else {
      console.error(USAGE);
      return 2;
    }
    if (typeof flags['head-ref'] === 'string') headRef = flags['head-ref'];
    if (flags['head-is-fork'] !== undefined) {
      if (flags['head-is-fork'] !== 'true' && flags['head-is-fork'] !== 'false') throw new Error('--head-is-fork must be true or false');
      headIsFork = flags['head-is-fork'] === 'true';
    }
    if (files.length === 0) {
      throw new Error('empty diff snapshot: at least one changed file is required');
    }
    const missing = patches ? filesWithoutPatch(files, patches) : [];
    if (missing.length) throw new Error(`the patches are cut or hold no change of ${missing.join(', ')}`);
    if (headRef !== undefined && headIsFork === undefined) throw new Error('a head ref needs --head-is-fork (or headIsFork in the snapshot)');
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }

  const result = classifyMergeRisk({ files, patches, headRef, headIsFork, versionBump, holdPaths });
  console.log(JSON.stringify(result));
  return result.automerge ? 0 : 1;
};

if (import.meta.main) process.exit(main());
