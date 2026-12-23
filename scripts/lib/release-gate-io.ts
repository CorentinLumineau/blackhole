import * as path from 'path';
import { spawnSync } from 'child_process';
import { COMMITTED_TARGET_TREES } from './build/paths.ts';
import { allTargetConformanceErrors } from './eval/target-conformance.ts';
import { createForgeAdapter } from './forge-adapter/index.ts';
import { repoSlugFromOrigin } from './forge-adapter/github-rest.ts';
import { readOriginUrl } from './forge-detection.ts';
import type { Corpus } from './e2e/corpus-guard.ts';
import { CORPUS_REL, gitShow, loadCorpus, loadPatterns, PATTERNS_REL, replayCorpus, type PatternFile, type ReplayResult } from './e2e/hook-replay.ts';
import { prNumbersFromSubjects, releaseHookVerdictBody, type ReleaseGateIo, type TierResult } from './release-gate.ts';

// The real reads behind the release gate (lib/release-gate.ts): git, the T2 scenarios, the T3 replay,
// the T4 load check and the forge. `bun run scripts/release.ts gate` wires them in. T2-T4 run on the checkout;
// the attestation and baseline are read at `rev`.

const git = (repoRoot: string, args: string[]): { ok: boolean; stdout: string } => {
  const result = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf-8' });
  return { ok: result.status === 0, stdout: (result.stdout ?? '').trim() };
};

const bunScript = (repoRoot: string, script: string, args: string[] = []): TierResult => {
  const result = spawnSync(process.execPath, ['run', path.join(repoRoot, script), ...args], { cwd: repoRoot, encoding: 'utf-8' });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

const parseJson = <T>(text: string | null): T | undefined => (text === null ? undefined : (JSON.parse(text) as T));
const tierOf = (result: ReplayResult): TierResult => ({ ok: result.failures.length === 0, output: result.failures.join('\n') });

/** The newest `v*` tag reachable from `rev`'s first parent, so a tagged release commit names the one before it. */
export const previousReleaseTag = (repoRoot: string, rev: string): string | null => {
  const result = git(repoRoot, ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${rev}^`]);
  return result.ok && result.stdout ? result.stdout : null;
};

export const defaultIo = (repoRoot: string): ReleaseGateIo => ({
  readFile: (rel, rev) => {
    const result = spawnSync('git', ['-C', repoRoot, 'show', `${rev}:${rel}`], { encoding: 'utf-8' });
    return result.status === 0 ? result.stdout : null;
  },
  runScenarios: () => bunScript(repoRoot, 'scripts/e2e.ts'),
  runFalsifiable: () => bunScript(repoRoot, 'scripts/e2e-inventory.ts', ['--prove-falsifiable']),
  // In-process, not scripts/e2e-hook-replay.ts: the range rule (releaseHookVerdictBody) needs the net changes first.
  runHookReplay: (previousTag, prBodies) => {
    const corpus = loadCorpus(repoRoot);
    const headPatterns = loadPatterns(repoRoot);
    if (previousTag === null) return tierOf(replayCorpus(corpus, { headPatterns }));
    const basePatterns = parseJson<PatternFile>(gitShow(repoRoot, previousTag, PATTERNS_REL))?.sensitiveFiles;
    if (!basePatterns) return { ok: false, output: `${PATTERNS_REL} is not readable at ${previousTag}` };
    const input = { headPatterns, basePatterns, baseRecords: parseJson<Corpus>(gitShow(repoRoot, previousTag, CORPUS_REL))?.records };
    const net = replayCorpus(corpus, input).changes;
    return tierOf(replayCorpus(corpus, { ...input, prBody: releaseHookVerdictBody(net, prBodies) }));
  },
  loadErrors: () => allTargetConformanceErrors(repoRoot, COMMITTED_TARGET_TREES),
  isAncestor: (ancestor, rev) => git(repoRoot, ['merge-base', '--is-ancestor', ancestor, rev]).ok,
  changedPaths: (from, rev) => {
    const result = git(repoRoot, ['diff', '--name-only', '--no-renames', from, rev]);
    if (!result.ok) throw new Error(`git diff ${from} ${rev} failed`);
    return result.stdout.split('\n').filter(Boolean);
  },
  // Squash commits keep the branch's commit messages, not the PR body, so `Hook-verdict:` lines come from the forge.
  prBodies: async (previousTag, rev) => {
    const log = git(repoRoot, ['log', '--first-parent', '--format=%s', `${previousTag}..${rev}`]);
    if (!log.ok) throw new Error(`git log ${previousTag}..${rev} failed`);
    const numbers = prNumbersFromSubjects(log.stdout);
    if (numbers.length === 0) return '';
    const repo = process.env.GITHUB_REPOSITORY || repoSlugFromOrigin(readOriginUrl(repoRoot));
    if (!repo) throw new Error('no GitHub repository: set GITHUB_REPOSITORY or a github.com origin');
    const adapter = createForgeAdapter({ forge: 'github', repo });
    const prs = await Promise.all(numbers.map((n) => adapter.prView(n)));
    return prs.map((pr) => pr.body).join('\n');
  },
});
