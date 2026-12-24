import * as fs from 'fs';
import * as path from 'path';
import { aiAccountIssue, argsIssue, campaignConfig, campaignDirOf, forgeOfCli, guardForge } from './lib/boundary.ts';
import { runGh } from './lib/forge-adapter/cli.ts';
import { runGlab } from './lib/forge-adapter/glab-cli.ts';
import { runGt } from './lib/forge-adapter/gt-cli.ts';
import { readOriginUrl } from './lib/forge-detection.ts';
import { readJsonFile } from './lib/fs.ts';
import { readBoundary } from './lib/profile.ts';

export type CampaignScope = {
  milestone?: string;
  labels?: string[];
  /** Labels whose issues bypass `milestone` and `labels` at ingest; `[]` turns the bypass off. */
  auditLabels?: string[];
};

export type ForgeIssue = {
  milestone?: { title: string } | null;
  labels?: { name: string }[];
};

type CampaignConfig = {
  repo?: string;
  scope_milestone?: string;
  scope_labels?: string[];
  audit_scope_labels?: string[];
  issue_labels?: { campaign?: string };
};

const DEFAULT_CONFIG_PATH = '.blackhole/config.json';
const DEFAULT_AUDIT_LABELS = ['audit'];

export function readScope(config: CampaignConfig): CampaignScope {
  const audit = config.audit_scope_labels ?? DEFAULT_AUDIT_LABELS;
  if (!Array.isArray(audit) || audit.some((l) => typeof l !== 'string')) throw new Error('audit_scope_labels must be a string array');
  const scope: CampaignScope = { auditLabels: [...audit] };

  if (config.scope_milestone) {
    scope.milestone = config.scope_milestone;
  }

  if (config.scope_labels && config.scope_labels.length > 0) {
    scope.labels = [...config.scope_labels];
  }

  return scope;
}

export function buildListArgs(scope: CampaignScope): string[] {
  const args: string[] = [];

  if (scope.milestone) {
    args.push('--milestone', scope.milestone);
  }

  if (scope.labels) {
    for (const label of scope.labels) {
      args.push('--label', label);
    }
  }

  return args;
}

export function buildCreateArgs(scope: CampaignScope): string[] {
  return buildListArgs(scope);
}

/** True when the issue carries one of the scope's audit labels. */
export function isAuditIssue(issue: ForgeIssue, scope: CampaignScope): boolean {
  const auditLabels = scope.auditLabels ?? [];
  return auditLabels.length > 0 && (issue.labels ?? []).some((l) => auditLabels.includes(l.name));
}

export function issueMatchesScope(issue: ForgeIssue, scope: CampaignScope): boolean {
  if (isAuditIssue(issue, scope)) return true;

  if (scope.milestone) {
    const title = issue.milestone?.title;
    if (title !== scope.milestone) return false;
  }

  if (scope.labels && scope.labels.length > 0) {
    const issueLabels = new Set((issue.labels ?? []).map((l) => l.name));
    for (const required of scope.labels) {
      if (!issueLabels.has(required)) return false;
    }
  }

  return true;
}

const norm = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The identity of an audit issue, `[audit] <skill> <mode> — <repo> (run …)` as `"<skill> <mode>|<repo>"`:
 * the run-count suffix changes between runs, the audit does not. Null for any other title.
 */
export function auditKey(title: string): string | null {
  const m = /^\s*\[audit\]\s+(.+?)\s+—\s+(.+?)(?:\s*\(run\b[^)]*\))?\s*$/i.exec(title);
  return m ? `${norm(m[1])}|${norm(m[2])}` : null;
}

/** The lowest-numbered open issue holding audit key `key`: the one a creator must reuse instead of filing again. */
export function openAuditIssue(key: string, issues: { number: number; title: string; state: string }[]): number | null {
  const open = issues.filter((i) => i.state === 'OPEN' && auditKey(i.title) === key).map((i) => i.number);
  return open.length > 0 ? Math.min(...open) : null;
}

/** Merge campaign label from config when not already in scope_labels. */
export function buildCreateArgsWithCampaignLabel(
  config: CampaignConfig,
): string[] {
  const scope = readScope(config);
  const args = buildCreateArgs(scope);
  const campaignLabel = config.issue_labels?.campaign;

  if (campaignLabel) {
    const inScope = scope.labels?.includes(campaignLabel);
    if (!inScope) {
      args.push('--label', campaignLabel);
    }
  }

  return args;
}

const buildListScopeArgs = (config: CampaignConfig): string[] => buildListArgs(readScope(config));

export function resolveConfigPath(): string {
  if (process.env.CAMPAIGN_CONFIG) {
    return process.env.CAMPAIGN_CONFIG;
  }
  return path.join(process.cwd(), DEFAULT_CONFIG_PATH);
}

export function loadConfig(): CampaignConfig {
  const configPath = resolveConfigPath();
  return readJsonFile(configPath, configPath) as CampaignConfig;
}

/** A `-` file argument (`-`, `--body-file=-`, `-F-`): the CLI reads stdin, which a captured spawn only gets when it is passed on. */
const readsStdin = (arg: string): boolean => /^(?:-|-F=?-|--[\w-]+=-)$/.test(arg);

/** The checkout whose origin names the instance: the campaign's. For a config kept outside a checkout `gt` picks one itself, unless the campaign lists its hosts: then the working directory names it. */
const gtCheckout = (isBounded: boolean): string => {
  const own = path.dirname(path.dirname(path.resolve(resolveConfigPath())));
  return isBounded && readOriginUrl(own) === null ? process.cwd() : own;
};

const FORGE_CLIS = {
  gh: (args: string[]) => runGh(args, args.some(readsStdin) ? { input: fs.readFileSync(0, 'utf-8') } : {}),
  glab: (args: string[]) => runGlab(args),
  gt: (args: string[], isBounded: boolean) => runGt(args, { repo: loadConfig().repo ?? '', checkout: gtCheckout(isBounded) }),
};

const USAGE = 'Usage: bun scripts/forge-scope.ts <list|create> <gh|gt|glab> <args…> | <list-args|create-args>';

/**
 * Runs `command` with the scope flags appended to its argv and returns its exit status. No shell
 * reads the scope values, so a milestone or label holding spaces or quotes stays one argument.
 */
function runScoped(scopeArgs: string[], [cli, ...args]: string[]): number {
  const campaignDir = path.dirname(path.resolve(resolveConfigPath()));
  let isBounded = false;
  try {
    const given = loadConfig() as Record<string, unknown>;
    // The CLI runs here and reads its repository from this checkout, so the boundary of the campaign here holds whatever CAMPAIGN_CONFIG names or declares.
    const here = campaignConfig(campaignDirOf(process.cwd()));
    const config = given.boundary !== undefined ? given : { ...here, ...given };
    const issue = aiAccountIssue(readBoundary(config)) ?? aiAccountIssue(readBoundary(here)) ?? argsIssue(campaignDir, config, cli, args, process.cwd());
    if (issue) throw new Error(issue);
    guardForge(campaignDir, config, process.env, { checkout: process.cwd(), forge: forgeOfCli(cli) });
    isBounded = Boolean(readBoundary(config)?.forge_hosts ?? readBoundary(here)?.forge_hosts);
  } catch (error) {
    console.error(`forge-scope: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const run = FORGE_CLIS[cli as keyof typeof FORGE_CLIS];
  if (cli !== 'gh' && args.some(readsStdin)) {
    console.error(`forge-scope: stdin is not passed to ${cli}; give the body as an argument`);
    return 1;
  }
  const result = run([...args, ...scopeArgs], isBounded);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr || (result.error ? `${result.error.message}\n` : ''));
  return result.status ?? 1;
}

if (import.meta.main) {
  const [cmd, ...command] = process.argv.slice(2);
  const builder = cmd?.startsWith('list') ? buildListScopeArgs : buildCreateArgsWithCampaignLabel;

  if ((cmd === 'list' || cmd === 'create') && Object.hasOwn(FORGE_CLIS, command[0] ?? '')) {
    process.exitCode = runScoped(builder(loadConfig()), command);
  } else if (cmd === 'list-args' || cmd === 'create-args') {
    for (const arg of builder(loadConfig())) console.log(arg);
  } else {
    console.error(USAGE);
    process.exit(1);
  }
}
