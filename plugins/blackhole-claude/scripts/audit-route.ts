import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';
import { runGh } from './lib/forge-adapter/cli.ts';
import { readScope } from './forge-scope.ts';
import { assertCheckoutMatches, dispatchRoute, ledgerRowsFor, resolveAuditTarget, runAudit, type AuditOps, type AuditRouteIssue, type AuditorReturn } from './lib/audit-route.ts';
import { gitFailureText, gitSpawnGuard } from './lib/git-network.ts';
import { readOriginUrl, resolveForgeType } from './lib/forge-detection.ts';
import type { AuditFinding, IssueDraft } from './lib/audit-findings.ts';

// Usage:
//   bun run scripts/audit-route.ts route  --issue-file <issue.json> --config-file <.blackhole/config.json>
//     -> {"route":"audit"|"feature"}: `audit` bypasses plan/implement (audit-route.md).
//   bun run scripts/audit-route.ts target --issue-file <issue.json> --config-file <config.json>
//     -> {skill, mode, repo, dimension}: the audited repo comes from the issue, never config.repo.
//   bun run scripts/audit-route.ts run --issue-file <issue.json> --config-file <config.json> --repo-dir <audited checkout>
//     --envelope-file <findings envelope> --report-file <report body.md> --run <N> --base <branch> [--ledger-file <ledger.json>]
//     -> the auditor return JSON: report + findings.json written into the checkout, one DRAFT PR, deduped remediation issues.
//   bun run scripts/audit-route.ts ledger --issue-file <issue.json> --config-file <config.json> --return-file <auditor return.json> --findings-file <findings envelope>
//     -> the ledger row drafts (`mapToLedgerRows`) for findings filed as new issues; the orchestrator appends them.
// `issue.json` is `{number, title, body, labels:[{name}]}`. GitHub only: every subcommand refuses another campaign forge (the draft PR needs `gh pr create --draft`).

export type Sh = (cmd: string[], cwd?: string) => string;
export type Gh = (args: string[], options?: { repo?: string; cwd?: string }) => string;

// A remote `git` subcommand (`push`, `fetch`, ...) gets `GIT_TERMINAL_PROMPT=0` and a wall-clock timeout from
// `gitSpawnGuard`, so an unattended audit turn cannot wedge on a stalled remote or a credential prompt (V-GITNET-01).
export const defaultSh: Sh = (cmd, cwd) => {
  const [bin = '', ...args] = cmd;
  const r = spawnSync(bin, args, { cwd, encoding: 'utf-8', ...(bin === 'git' ? gitSpawnGuard(args) : {}) });
  if (r.error || r.status !== 0) throw new Error(`${cmd.join(' ')} failed: ${gitFailureText(r) || `exit ${r.status ?? 'signal'}`}`);
  return (r.stdout ?? '').trim();
};

const defaultGh: Gh = (args, options) => {
  const r = runGh(args, options);
  if (r.error) throw new Error(`gh ${args.join(' ')} failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`gh ${args.join(' ')} failed: ${r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`}`);
  return r.stdout.trim();
};

const parseRemediationBodies = (raw: string, repo: string): string[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`failed to parse gh issue list JSON for ${repo}: ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`expected JSON array from gh issue list for ${repo}`);
  }
  return parsed.map((i) => (typeof (i as { body?: unknown })?.body === 'string' ? (i as { body: string }).body : ''));
};

export const numberOfUrl = (url: string): number => {
  const n = /\/(\d+)\s*$/.exec(url)?.[1];
  if (!n) throw new Error(`cannot read a number from ${JSON.stringify(url)}`);
  return Number(n);
};

export const liveOps = (
  repoDir: string,
  ledgerFile: string | undefined,
  sh: Sh = defaultSh,
  gh: Gh = defaultGh,
): AuditOps => {
  const ensuredLabels = new Set<string>();
  return {
  writeFile: (_repo, relPath, content) => {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  },
  priorFindings: (_repo, dimension, excludeRun) => {
    const root = path.join(repoDir, 'documentation', 'audits', dimension);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root)
      .filter((d) => /^run-\d+$/.test(d) && d !== `run-${excludeRun}` && fs.existsSync(path.join(root, d, 'findings.json')))
      .map((d) => (readJsonFile(path.join(root, d, 'findings.json'), 'prior findings.json') as { findings?: AuditFinding[] }).findings ?? []);
  },
  openRemediationBodies: async (repo) =>
    parseRemediationBodies(
      gh(['issue', 'list', '--repo', repo, '--label', 'audit/remediation', '--state', 'open', '--limit', '200', '--json', 'body']),
      repo,
    ),
  ledgerSummaries: () =>
    ledgerFile && fs.existsSync(ledgerFile)
      ? ((readJsonFile(ledgerFile, 'ledger file') as { findings?: { summary?: string }[] }).findings ?? []).map((f) => f.summary ?? '')
      : [],
  openDraftPr: async (repo, p) => {
    sh(['git', '-C', repoDir, 'checkout', '-B', p.head]);
    sh(['git', '-C', repoDir, 'add', 'documentation/audits']);
    sh(['git', '-C', repoDir, 'commit', '-m', p.title]);
    sh(['git', '-C', repoDir, 'push', 'origin', `${p.head}:${p.head}`]);
    const url = gh(
      ['pr', 'create', '--draft', '--repo', repo, '--head', p.head, '--base', p.base, '--title', p.title, '--body', p.body],
      { cwd: repoDir },
    );
    return { number: numberOfUrl(url), url };
  },
  createIssue: async (repo, d: IssueDraft) => {
    for (const l of d.labels) {
      const key = `${repo}\0${l}`;
      if (ensuredLabels.has(key)) continue;
      gh(['label', 'create', l, '--repo', repo, '--force']);
      ensuredLabels.add(key);
    }
    const url = gh(['issue', 'create', '--repo', repo, '--title', d.title, '--body', d.body, ...d.labels.flatMap((l) => ['--label', l])]);
    return numberOfUrl(url);
  },
  };
};

export const parseRunNumber = (raw: string): number => {
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`--run must be a positive integer, got ${JSON.stringify(raw)}`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--run must be a positive integer, got ${JSON.stringify(raw)}`);
  return n;
};

/** The draft PR and remediation issues use `gh`, so the campaign forge must be GitHub. */
export const requireGithubForge = (configForge: string | undefined, originUrl: string | null): void => {
  const r = resolveForgeType({ configForge, originUrl });
  if (!r.ok) throw new Error(r.detail);
  if (r.forge !== 'github') throw new Error(`the audit route is GitHub-only (campaign forge is ${r.forge}): it needs gh pr create --draft and gh issue create`);
};

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const flags = parseFlags(rest);
    const issue = readJsonFile(requireFlag(flags, 'issue-file'), 'issue file') as AuditRouteIssue;
    const config = readJsonFile(requireFlag(flags, 'config-file'), 'config file') as { repo: string; forge?: string };
    requireGithubForge(config.forge, readOriginUrl(process.cwd()));
    if (cmd === 'route') {
      console.log(JSON.stringify({ route: dispatchRoute(issue, readScope(config)) }));
    } else if (cmd === 'target') {
      console.log(JSON.stringify(resolveAuditTarget(issue, config.repo)));
    } else if (cmd === 'run') {
      const run = parseRunNumber(requireFlag(flags, 'run'));
      const ledger = typeof flags['ledger-file'] === 'string' ? flags['ledger-file'] : undefined;
      const repoDir = requireFlag(flags, 'repo-dir');
      const origin = defaultSh(['git', '-C', repoDir, 'remote', 'get-url', 'origin']);
      assertCheckoutMatches(resolveAuditTarget(issue, config.repo).repo, origin);
      const result = await runAudit(
        {
          issue,
          configRepo: config.repo,
          envelope: readJsonFile(requireFlag(flags, 'envelope-file'), 'envelope file'),
          run,
          base: requireFlag(flags, 'base'),
          now: new Date(),
          reportBody: fs.readFileSync(requireFlag(flags, 'report-file'), 'utf-8'),
        },
        liveOps(repoDir, ledger),
      );
      console.log(JSON.stringify(result));
    } else if (cmd === 'ledger') {
      const ret = readJsonFile(requireFlag(flags, 'return-file'), 'return file') as AuditorReturn;
      const env = readJsonFile(requireFlag(flags, 'findings-file'), 'findings file') as { findings: AuditFinding[] };
      console.log(JSON.stringify(ledgerRowsFor(env.findings, ret, new Date())));
    } else {
      console.error('usage: audit-route.ts route|target|run|ledger (see the header of this file)');
      process.exit(2);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
