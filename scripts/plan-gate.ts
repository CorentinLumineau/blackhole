#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { readJsonFile } from './lib/fs.ts';
import { planGateVerdict, routeNeedsPlanGate, type RouteFlags } from './lib/route-artifacts.ts';

// V-UI-01 decide-time plan gate. Decide runs before `record-route`, so the route arrives as
// `--route-json`. Exit 0 pass, 1 refusal (reasons on stderr), 2 usage. A missing plan for a route that
// needs a gate is a refusal, never a pass.
const usage = (): never => {
  console.error('Usage: bun run --cwd <plugin root> scripts/plan-gate.ts --issue <N> --campaign-dir <abs .blackhole> --route-json <json>');
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
if (unknownFlagKeys(flags, ['issue', 'campaign-dir', 'route-json']).length > 0) usage();
const issue = Number(flags.issue);
const campaignDir = flags['campaign-dir'];
const routeJson = flags['route-json'];
if (!Number.isInteger(issue) || issue <= 0 || typeof campaignDir !== 'string' || typeof routeJson !== 'string') usage();
if (!path.isAbsolute(campaignDir as string)) usage();

let route: RouteFlags | null;
try {
  const parsed = JSON.parse(routeJson as string);
  route = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RouteFlags) : null;
} catch {
  console.error('plan-gate: --route-json is not valid JSON');
  process.exit(2);
}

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
