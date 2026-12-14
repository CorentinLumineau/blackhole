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
const usage = (): never => {
  console.error('Usage: bun run --cwd <plugin root> scripts/plan-gate.ts --issue <N> --campaign-dir <abs .blackhole> --ui <true|false> --security-review-required <true|false>');
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
if (unknownFlagKeys(flags, ['issue', 'campaign-dir', 'ui', 'security-review-required']).length > 0) usage();
const issue = Number(flags.issue);
const campaignDir = flags['campaign-dir'];
const bool = (value: unknown): boolean => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return usage();
};
if (!Number.isInteger(issue) || issue <= 0 || typeof campaignDir !== 'string') usage();
if (!path.isAbsolute(campaignDir as string)) usage();

const route: RouteFlags = { ui: bool(flags.ui), security_review_required: bool(flags['security-review-required']) };

type QueueShape = { issues?: Record<string, { size?: string | null; labels?: string[] } | undefined> };
const sizeOf = (entry: NonNullable<QueueShape['issues']>[string]): string | null => {
  if (typeof entry?.size === 'string' && entry.size !== '') return entry.size;
  return (entry?.labels ?? []).find((l) => l.startsWith('size:')) ?? null;
};

const refuse = (reasons: string[]): never => {
  for (const reason of reasons) console.error(`plan-gate: issue #${issue} (V-UI-01): ${reason}`);
  return process.exit(1);
};

try {
  const planBase = checkCampaignPlanBase(campaignDir as string, issue);
  if (!planBase.ok) {
    console.error(`plan-gate: issue #${issue} (base_commit): ${planBase.reason}`);
    process.exit(1);
  }
  if (!routeNeedsPlanGate(route)) {
    console.log(`plan-gate: issue #${issue} ok (route needs no plan gate)`);
    process.exit(0);
  }
  const planPath = path.join(campaignDir as string, 'plans', `issue-${issue}.md`);
  if (!fs.existsSync(planPath)) refuse([`plan file missing: ${planPath}`]);
  const queue = readJsonFile(path.join(campaignDir as string, 'queue.json'), 'queue.json') as QueueShape | null;
  const content = fs.readFileSync(planPath, 'utf-8');
  const { frontmatter, body } = parseMdFrontmatter(content);
  const verdict = planGateVerdict({
    route,
    size: sizeOf(queue?.issues?.[String(issue)]),
    frontmatter: parseFrontmatterFields(frontmatter),
    hasThreatModel: /^## Threat Model\b/m.test(body),
  });
  if (!verdict.ok) refuse(verdict.reasons);
  console.log(`plan-gate: issue #${issue} ok`);
} catch (error) {
  console.error(`plan-gate: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
