#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkCampaignPlanBase } from './lib/plan-base.ts';
import { planGateVerdict, routeNeedsPlanGate, type RouteFlags } from './lib/route-artifacts.ts';

// V-UI-01 decide-time plan gate. Decide runs before `record-route`, so the two route booleans it reads
// arrive as `--ui` and `--security-review-required`; no free-text route field reaches the command line. Exit 0 pass, 1 refusal (reasons on stderr), 2 usage. A missing plan for a route that
// needs a gate is a refusal, never a pass.
export const USAGE = 'Usage: bun run --cwd <plugin root> scripts/plan-gate.ts --issue <N> --campaign-dir <abs .blackhole> --ui <true|false> --security-review-required <true|false>';

const KNOWN_FLAGS = ['issue', 'campaign-dir', 'ui', 'security-review-required'];

type QueueShape = { issues?: Record<string, { size?: string | null; labels?: string[] } | undefined> };

const sizeOf = (entry: NonNullable<QueueShape['issues']>[string]): string | null => {
  if (typeof entry?.size === 'string' && entry.size !== '') return entry.size;
  return (entry?.labels ?? []).find((l) => l.startsWith('size:')) ?? null;
};

const parseBool = (value: unknown): boolean | null => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
};

const hasUnexpectedArg = (argv: string[]): boolean => {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) return true;
    if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) i++;
  }
  return false;
};

export const main = (argv: string[] = process.argv.slice(2)): number => {
  const usage = (): number => {
    console.error(USAGE);
    return 2;
  };

  if (hasUnexpectedArg(argv)) return usage();
  const flags = parseFlags(argv);
  if (unknownFlagKeys(flags, KNOWN_FLAGS).length > 0) return usage();

  const rawIssue = flags.issue;
  if (typeof rawIssue !== 'string' || !/^[1-9]\d*$/.test(rawIssue)) return usage();
  const issue = Number(rawIssue);
  if (!Number.isSafeInteger(issue)) return usage();

  const campaignDir = flags['campaign-dir'];
  if (typeof campaignDir !== 'string' || campaignDir.trim() === '' || !path.isAbsolute(campaignDir)) return usage();

  const ui = parseBool(flags.ui);
  const securityReviewRequired = parseBool(flags['security-review-required']);
  if (ui === null || securityReviewRequired === null) return usage();
  const route: RouteFlags = { ui, security_review_required: securityReviewRequired };

  const refuse = (reasons: string[]): number => {
    for (const reason of reasons) console.error(`plan-gate: issue #${issue} (V-UI-01): ${reason}`);
    return 1;
  };

  try {
    const planBase = checkCampaignPlanBase(campaignDir, issue);
    if (!planBase.ok) {
      console.error(`plan-gate: issue #${issue} (base_commit): ${planBase.reason}`);
      return 1;
    }
    if (!routeNeedsPlanGate(route)) {
      console.log(`plan-gate: issue #${issue} ok (route needs no plan gate)`);
      return 0;
    }
    const planPath = path.join(campaignDir, 'plans', `issue-${issue}.md`);
    if (!fs.existsSync(planPath)) return refuse([`plan file missing: ${planPath}`]);
    const queue = readJsonFile(path.join(campaignDir, 'queue.json'), 'queue.json') as QueueShape | null;
    const content = fs.readFileSync(planPath, 'utf-8');
    const { frontmatter, body } = parseMdFrontmatter(content);
    const verdict = planGateVerdict({
      route,
      size: sizeOf(queue?.issues?.[String(issue)]),
      frontmatter: parseFrontmatterFields(frontmatter),
      hasThreatModel: /^## Threat Model\b/m.test(body),
    });
    if (!verdict.ok) return refuse(verdict.reasons);
    console.log(`plan-gate: issue #${issue} ok`);
    return 0;
  } catch (error) {
    console.error(`plan-gate: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
