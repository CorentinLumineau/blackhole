import { changeGiteaPrBase, giteaApiSlug } from '../forge-adapter/gitea.ts';
import { changePrBase } from '../forge-adapter/github-rest.ts';
import { listNativeStacks as listGithubNativeStacks } from '../forge-adapter/github.ts';
import { qualifiedRepo } from '../forge-adapter/gt-cli.ts';
import { campaignSlug } from '../forge-adapter/pr-landing.ts';
import type { ForgeStack, ForgeType, PrChangeBaseResult } from '../forge-adapter/types.ts';
import type { LandingAction } from '../stack-merge.ts';

export type RetargetChildInfo = { issue: number; branch: string };

export interface StackRepairForgeOps {
  /** Execute a synchronous PR-base retarget + read-back on the forge. */
  changeBase(repoSlug: string, pr: number, base: string, checkout: string): PrChangeBaseResult;
  /**
   * Dry-run retarget PATCH and read-back commands for the forge, or `null` when this forge has no
   * retarget channel (so dry-run planning refuses with the same reason as `--apply`).
   */
  retargetCommands(repoSlug: string, pr: number, base: string): string[] | null;
  /** The slug printed in dry-run commands: qualifies host on Gitea, returns `repo` unchanged elsewhere. */
  printedSlug(repo: string, checkout: string): string;
  /** Qualifies a CLI `--repo-slug` onto the campaign instance when needed (Gitea); identity elsewhere. */
  campaignInstanceSlug(repoSlug: string, opts: { queue?: string; checkout: string }): string;
  /** Lists open native stacks on forges that support native stacks, or `null` when unsupported. */
  listNativeStacks(repoSlug: string): ForgeStack[] | null;
  /** Optional post-retarget CI re-trigger notice (Gitea push-only), or `null` when unneeded. */
  ciRetriggerNotice(child: RetargetChildInfo, base: string, action: LandingAction, pushedSha: string | null): string | null;
}

const unsupportedRetarget = (forge: string): PrChangeBaseResult => ({
  ok: false,
  base: null,
  detail: `no retarget channel for forge "${forge}"`,
});

const FORGE_OPS: Record<ForgeType, StackRepairForgeOps> = {
  github: {
    changeBase: (repoSlug, pr, base) => changePrBase(repoSlug, pr, base),
    retargetCommands: (repoSlug, pr, base) => [
      `gh api -X PATCH repos/${repoSlug}/pulls/${pr} -f base=${base}`,
      `gh api repos/${repoSlug}/pulls/${pr} --jq .base.ref`,
    ],
    printedSlug: (repo) => repo,
    campaignInstanceSlug: (repoSlug) => repoSlug,
    listNativeStacks: (repoSlug) => listGithubNativeStacks(repoSlug),
    ciRetriggerNotice: () => null,
  },
  gitea: {
    changeBase: (repoSlug, pr, base, checkout) => changeGiteaPrBase(repoSlug, pr, base, { repo: repoSlug, checkout }),
    retargetCommands: (repoSlug, pr, base) => {
      const host = repoSlug.split('/').slice(0, -2).join('/');
      const api = host ? `gt api --host ${host}` : 'gt api';
      return [
        `${api} -X PATCH repos/${giteaApiSlug(repoSlug)}/pulls/${pr} --input - (stdin ${JSON.stringify({ base })})`,
        `${api} repos/${giteaApiSlug(repoSlug)}/pulls/${pr} (compare .base.ref)`,
      ];
    },
    printedSlug: (repo, checkout) => qualifiedRepo({ repo, checkout }),
    campaignInstanceSlug: (repoSlug, opts) => campaignSlug('gitea', repoSlug, opts),
    listNativeStacks: () => null,
    ciRetriggerNotice: (child, base, action, pushedSha) =>
      pushedSha === null
        ? `ci-retrigger: #${child.issue} retargeted to ${base} with no push (${action}) — Gitea does not re-run CI on a base change; ` +
          `push ${child.branch} to re-trigger it (this script calls no re-run endpoint)`
        : `ci-retrigger: #${child.issue} retargeted to ${base} and pushed ${pushedSha} (${action}) — that push re-triggers CI; nothing else to do`,
  },
  gitlab: {
    changeBase: () => unsupportedRetarget('gitlab'),
    retargetCommands: () => null,
    printedSlug: (repo) => repo,
    campaignInstanceSlug: (repoSlug) => repoSlug,
    listNativeStacks: () => null,
    ciRetriggerNotice: () => null,
  },
};

/**
 * Resolves the synchronous stack-repair forge operations for `forge`.
 * Unknown runtime forge strings fall back to a safe unsupported-retarget implementation
 * so callers never throw on dispatch.
 */
export const stackRepairForgeOps = (forge: ForgeType): StackRepairForgeOps =>
  Object.hasOwn(FORGE_OPS, forge)
    ? FORGE_OPS[forge]
    : {
        changeBase: () => unsupportedRetarget(String(forge)),
        retargetCommands: () => null,
        printedSlug: (repo) => repo,
        campaignInstanceSlug: (repoSlug) => repoSlug,
        listNativeStacks: () => null,
        ciRetriggerNotice: () => null,
      };
