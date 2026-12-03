import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';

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

if (import.meta.main) {
  const cmd = process.argv[2];

  if (cmd === 'list-args') {
    const config = loadConfig();
    const args = buildListArgs(readScope(config));
    console.log(args.join(' '));
  } else if (cmd === 'create-args') {
    const config = loadConfig();
    const args = buildCreateArgsWithCampaignLabel(config);
    console.log(args.join(' '));
  } else {
    console.error('Usage: bun scripts/forge-scope.ts <list-args|create-args>');
    process.exit(1);
  }
}
