import * as fs from 'fs';
import * as path from 'path';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { campaignConfig, forgeHosts, loginIssue, offlineIssues, separationIssues } from './lib/boundary.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readBoundary, readProfile } from './lib/profile.ts';
import { explainProfile } from './lib/profile-defaults.ts';
import { accountKey } from './lib/worker-slots.ts';
import { resolveWorktreeRoot } from './worktree-path.ts';

// The campaign's profile and data boundary (`profiles.md`). Read-only.
//   show        what the profile sets, what the owner overrides, and the hosts and account label this session has
//   check       this session against the campaign's boundary, the forge login included
//   separation  what the perso and pro campaigns of one machine share although they must not
// Exit 0 fine, 1 outside the boundary or not separate, 2 usage error or unreadable config.

const USAGE =
  'Usage: bun run scripts/profile.ts show [--campaign-dir <dir>]\n' +
  '       bun run scripts/profile.ts check [--campaign-dir <dir>]\n' +
  '       bun run scripts/profile.ts separation --campaign-dir <dir> --campaign-dir <dir>...';

type Result = { code: number; out?: string; err?: string };
type Deps = { env: NodeJS.ProcessEnv; adapter: (campaignDir: string, config: { repo: string; forge?: string }) => Pick<ForgeAdapter, 'viewerLogin'> };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function checkSession(dir: string, { env, adapter }: Deps): Promise<string[]> {
  const config = campaignConfig(dir);
  const issues = offlineIssues(dir, config, env);
  const boundary = readBoundary(config);
  // The login is asked only of an allowed host: outside it, the request itself would cross the boundary.
  if (issues.length || !boundary?.forge_accounts) return issues;
  if (typeof config.repo !== 'string') return ['boundary.forge_accounts: the config has no "repo", so the forge login cannot be read'];
  let login: string | null = null;
  try {
    login = await adapter(dir, { repo: config.repo, ...(typeof config.forge === 'string' ? { forge: config.forge } : {}) }).viewerLogin();
  } catch (error) {
    console.error(`profile: ${messageOf(error)}`);
  }
  const issue = loginIssue(boundary, login);
  return issue ? [issue] : [];
}

export async function run(argv: string[], deps: Deps = { env: process.env, adapter: adapterForCampaign }): Promise<Result> {
  const flags = parseFlags(argv);
  const command = argv[0];
  const dirs = flagValues(argv, 'campaign-dir').map((d) => path.resolve(d));
  const several = command === 'separation';
  if (!['show', 'check', 'separation'].includes(command) || unknownFlagKeys(flags, ['campaign-dir']).length || flags['campaign-dir'] === true || (several ? dirs.length < 2 : dirs.length > 1)) return { code: 2, err: USAGE };
  const dir = dirs[0] ?? path.resolve('.blackhole');
  const missing = (several ? dirs : [dir]).find((d) => !fs.existsSync(path.join(d, 'config.json')));
  if (missing) return { code: 2, err: `profile: no config.json in ${missing}` };
  try {
    if (command === 'show') {
      const config = campaignConfig(dir);
      return {
        code: 0,
        out: JSON.stringify({
          profile: readProfile(config),
          boundary: readBoundary(config),
          session: { forge_hosts: forgeHosts(dir, config, deps.env), ai_account: deps.env.BLACKHOLE_ACCOUNT ? accountKey(deps.env) : null },
          values: explainProfile(config),
        }, null, 2),
      };
    }
    const issues = several ? separationIssues(dirs, resolveWorktreeRoot) : await checkSession(dir, deps);
    return { code: issues.length ? 1 : 0, out: JSON.stringify({ ok: issues.length === 0, issues }) };
  } catch (error) {
    return { code: 2, err: `profile: ${messageOf(error)}` };
  }
}

if (import.meta.main) {
  const { code, out, err } = await run(process.argv.slice(2));
  if (err) console.error(err);
  if (out) console.log(out);
  process.exit(code);
}
