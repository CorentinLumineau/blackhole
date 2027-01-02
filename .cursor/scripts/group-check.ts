#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys, validateFlagShape, type Flags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkGroupPlan, type GroupFinding } from './lib/group-plan.ts';
import { readPrSizing, sizingForIssue } from './lib/pr-sizing.ts';

// Validates a group plan (`## Issues`, `## Group Size`; `plan-template.md`): every member present,
// every criterion mapped to a test, hand-written size inside the fixed
// `PR_SIZING_BUDGETS`, or the budgets of a milestone (`sizingForIssue`) when `--queue` names a lead with an `initiative`. stdout JSON; exit 0 ok, 1 findings, 2 usage or unreadable input. A group of fewer than
// two members is a singleton and is never refused; a lead issue absent from the queue is a usage error.

export type GroupCheckResult = { ok: boolean; findings: GroupFinding[]; skipped?: 'singleton' };

const KNOWN_FLAGS = ['plan-file', 'members', 'queue', 'issue', 'config'];

export function runGroupCheck(input: { planText: string; members: number[]; config: Record<string, unknown>; initiative?: string; labels?: ReadonlyMap<number, readonly string[]> }): GroupCheckResult {
  const members = [...new Set(input.members)];
  if (members.length < 2) return { ok: true, findings: [], skipped: 'singleton' };
  const findings = checkGroupPlan({ planText: input.planText, members, sizing: sizingForIssue(readPrSizing(input.config), { initiative: input.initiative }, members.length), labels: input.labels });
  return { ok: findings.length === 0, findings };
}

function usage(message?: string): never {
  if (message) console.error(`group-check: ${message}`);
  console.error(
    'Usage: bun run scripts/group-check.ts --plan-file <path> (--members <csv> | --queue <queue.json> --issue <lead>) [--config <config.json>]'
  );
  process.exit(2);
}

const fail = (error: unknown): never => {
  console.error(`group-check: ${error instanceof Error ? error.message : String(error)}`);
  return process.exit(2);
};

function parseAndValidateFlags(argv: string[]): Flags {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  const problem = validateFlagShape(argv, { valueFlags: KNOWN_FLAGS });
  if (problem) usage(problem);
  return flags;
}

function membersFrom(flags: Flags): { members: number[]; initiative?: string; labels?: Map<number, string[]> } {
  const csv = typeof flags.members === 'string' ? flags.members : null;
  const queue = typeof flags.queue === 'string' ? flags.queue : null;
  const issue = typeof flags.issue === 'string' ? flags.issue : null;
  if ((csv === null) === (queue === null)) usage();
  if (csv !== null) {
    if (issue !== null) usage('--issue cannot be combined with --members');
    const ids = csv.split(',').map((part) => Number(part.trim()));
    if (ids.some((id) => !Number.isInteger(id) || id <= 0)) fail(`--members must be a CSV of issue numbers, got "${csv}"`);
    return { members: ids };
  }
  if (issue === null) usage();
  const parsed = readJsonFile(queue!, queue!) as { issues?: Record<string, { group_members?: number[]; initiative?: string; labels?: string[] }> };
  const entry = parsed.issues?.[issue!];
  if (!entry) fail(`issue #${issue} has no entry in ${queue}`);
  const members = entry!.group_members ?? [];
  return { members, initiative: entry!.initiative, labels: new Map(members.map((n) => [n, parsed.issues?.[String(n)]?.labels ?? []])) };
}

function readConfigObject(filePath: string): Record<string, unknown> {
  const parsed = readJsonFile(filePath, filePath);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${filePath}: expected a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function loadConfig(explicitConfigPath: string | null): Record<string, unknown> {
  if (explicitConfigPath !== null) {
    return readConfigObject(explicitConfigPath);
  }
  const defaultPath = path.join(process.cwd(), '.blackhole', 'config.json');
  if (!fs.existsSync(defaultPath)) return {};
  return readConfigObject(defaultPath);
}

if (import.meta.main) {
  const flags = parseAndValidateFlags(process.argv.slice(2));
  const planFile = typeof flags['plan-file'] === 'string' ? flags['plan-file'] : null;
  if (!planFile) usage();
  try {
    const { members, initiative, labels } = membersFrom(flags);
    const explicitConfig = typeof flags.config === 'string' ? flags.config : null;
    const config = loadConfig(explicitConfig);
    const result = runGroupCheck({ planText: fs.readFileSync(planFile, 'utf-8'), members, config, initiative, labels });
    for (const finding of result.findings) console.error(`::error::group-check ${finding.code}: ${finding.message}`);
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    fail(error);
  }
}
