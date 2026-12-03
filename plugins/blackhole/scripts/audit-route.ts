import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';
import { readScope } from './forge-scope.ts';
import { dispatchRoute, resolveAuditTarget, runAudit, type AuditOps, type AuditRouteIssue } from './lib/audit-route.ts';
import type { AuditFinding, IssueDraft } from './lib/audit-findings.ts';

// Usage:
//   bun run scripts/audit-route.ts route  --issue-file <issue.json> --config-file <.blackhole/config.json>
//     -> {"route":"audit"|"feature"}: `audit` bypasses plan/implement (audit-route.md).
//   bun run scripts/audit-route.ts target --issue-file <issue.json> --config-file <config.json>
//     -> {skill, mode, repo, dimension}: the audited repo comes from the issue, never config.repo.
//   bun run scripts/audit-route.ts run --issue-file <issue.json> --config-file <config.json> --repo-dir <audited checkout>
//     --envelope-file <findings envelope> --report-file <report body.md> --run <N> --base <branch> [--ledger-file <ledger.json>]
//     -> the auditor return JSON: report + findings.json written into the checkout, one DRAFT PR, deduped remediation issues.
// `issue.json` is `{number, title, body, labels:[{name}]}`. GitHub only: the draft PR needs `gh pr create --draft`.

const sh = (cmd: string[], cwd?: string): string => {
  const r = Bun.spawnSync({ cmd, cwd, stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};

const numberOfUrl = (url: string): number => {
  const n = /\/(\d+)\s*$/.exec(url)?.[1];
  if (!n) throw new Error(`cannot read a number from ${JSON.stringify(url)}`);
  return Number(n);
};

const liveOps = (repoDir: string, ledgerFile: string | undefined): AuditOps => ({
  writeFile: (_repo, relPath, content) => {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  },
  priorFindings: (_repo, dimension) => {
    const root = path.join(repoDir, 'documentation', 'audits', dimension);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root)
      .filter((d) => /^run-\d+$/.test(d) && fs.existsSync(path.join(root, d, 'findings.json')))
      .map((d) => (readJsonFile(path.join(root, d, 'findings.json'), 'prior findings.json') as { findings?: AuditFinding[] }).findings ?? []);
  },
  openRemediationBodies: async (repo) =>
    (JSON.parse(sh(['gh', 'issue', 'list', '--repo', repo, '--label', 'audit/remediation', '--state', 'open', '--limit', '200', '--json', 'body'])) as { body: string }[]).map((i) => i.body),
  ledgerSummaries: () =>
    ledgerFile && fs.existsSync(ledgerFile)
      ? ((readJsonFile(ledgerFile, 'ledger file') as { findings?: { summary?: string }[] }).findings ?? []).map((f) => f.summary ?? '')
      : [],
  openDraftPr: async (repo, p) => {
    sh(['git', '-C', repoDir, 'checkout', '-b', p.head]);
    sh(['git', '-C', repoDir, 'add', 'documentation/audits']);
    sh(['git', '-C', repoDir, 'commit', '-m', p.title]);
    sh(['git', '-C', repoDir, 'push', 'origin', `${p.head}:${p.head}`]);
    const url = sh(['gh', 'pr', 'create', '--draft', '--repo', repo, '--head', p.head, '--base', p.base, '--title', p.title, '--body', p.body], repoDir);
    return { number: numberOfUrl(url), url };
  },
  createIssue: async (repo, d: IssueDraft) => {
    const url = sh(['gh', 'issue', 'create', '--repo', repo, '--title', d.title, '--body', d.body, ...d.labels.flatMap((l) => ['--label', l])]);
    return numberOfUrl(url);
  },
});

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const flags = parseFlags(rest);
    const issue = readJsonFile(requireFlag(flags, 'issue-file'), 'issue file') as AuditRouteIssue;
    const config = readJsonFile(requireFlag(flags, 'config-file'), 'config file') as { repo: string };
    if (cmd === 'route') {
      console.log(JSON.stringify({ route: dispatchRoute(issue, readScope(config)) }));
    } else if (cmd === 'target') {
      console.log(JSON.stringify(resolveAuditTarget(issue, config.repo)));
    } else if (cmd === 'run') {
      const ledger = typeof flags['ledger-file'] === 'string' ? flags['ledger-file'] : undefined;
      const result = await runAudit(
        {
          issue,
          configRepo: config.repo,
          envelope: readJsonFile(requireFlag(flags, 'envelope-file'), 'envelope file'),
          run: Number(requireFlag(flags, 'run')),
          base: requireFlag(flags, 'base'),
          now: new Date(),
          reportBody: fs.readFileSync(requireFlag(flags, 'report-file'), 'utf-8'),
        },
        liveOps(requireFlag(flags, 'repo-dir'), ledger),
      );
      console.log(JSON.stringify(result));
    } else {
      console.error('usage: audit-route.ts route|target|run (see the header of this file)');
      process.exit(2);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
