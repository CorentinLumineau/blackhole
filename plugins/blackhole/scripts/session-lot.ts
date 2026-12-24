import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { QueueIssue, QueueJson } from './lib/campaign-status/types.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import {
  buildSessionHandoff,
  readOrchestratorSession,
  sessionLotsConflict,
  sessionWorktreeIssue,
  type OrchestratorSession,
} from './lib/orchestrator-session.ts';

// Resolves the per-repo orchestrator session topology (`orchestrator_session`) and the worktree
// issue number a lot should share. `handoff --write` records `.blackhole/session-handoff.json`.
// `disjoint` reports whether listed lot leads can share compute.
//
//   bun run scripts/session-lot.ts resolve [--campaign-dir <dir>]
//   bun run scripts/session-lot.ts worktree --issue <n> [--campaign-dir <dir>]
//   bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> [--campaign-dir <dir>] [--now <iso>] [--complete] [--stalled] [--write]
//   bun run scripts/session-lot.ts disjoint --leads <a,b[,c...]> [--campaign-dir <dir>]

const USAGE =
  'Usage: bun run scripts/session-lot.ts resolve [--campaign-dir <dir>]\n' +
  '       bun run scripts/session-lot.ts worktree --issue <n> [--campaign-dir <dir>]\n' +
  '       bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> [--campaign-dir <dir>] [--now <iso>] [--complete] [--stalled] [--write]\n' +
  '       bun run scripts/session-lot.ts disjoint --leads <a,b[,c...]> [--campaign-dir <dir>]';

type Result = { code: number; out?: string; err?: string };

const fail = (code: number, err: string): Result => ({ code, err });

const campaignDirOf = (flags: ReturnType<typeof parseFlags>): string =>
  path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');

const loadConfig = (dir: string): Record<string, unknown> => {
  const file = path.join(dir, 'config.json');
  return fs.existsSync(file) ? (readJsonFile(file, file) as Record<string, unknown>) : {};
};

const loadQueue = (dir: string): QueueJson => {
  const file = path.join(dir, 'queue.json');
  return fs.existsSync(file) ? (readJsonFile(file, file) as QueueJson) : { issues: {} };
};

const sessionOf = (dir: string): OrchestratorSession => readOrchestratorSession(loadConfig(dir));

const issueOf = (flags: ReturnType<typeof parseFlags>, name: string): number | null => {
  const raw = flags[name];
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  return Number(raw);
};

const leadsOf = (flags: ReturnType<typeof parseFlags>): number[] | null => {
  const raw = flags.leads;
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map((s) => s.trim());
  if (parts.length < 2 || parts.some((p) => !/^[1-9]\d*$/.test(p))) return null;
  return [...new Set(parts.map(Number))];
};

const membersOf = (issues: Record<string, QueueIssue> | undefined, lead: number): number[] => {
  const entry = issues?.[String(lead)];
  const members = entry?.group_members;
  return Array.isArray(members) && members.length ? members : [lead];
};

const boolFlag = (flags: ReturnType<typeof parseFlags>, name: string): boolean | null => {
  const raw = flags[name];
  if (raw === undefined) return false;
  if (raw === true) return true;
  return null;
};

const disjointReport = (issues: Record<string, QueueIssue> | undefined, leads: number[]): { disjoint: boolean; conflicts: number[][] } => {
  const bag = issues ?? {};
  const conflicts: number[][] = [];
  for (let i = 0; i < leads.length; i++) {
    for (let j = i + 1; j < leads.length; j++) {
      if (sessionLotsConflict(bag, membersOf(bag, leads[i]), membersOf(bag, leads[j]))) conflicts.push([leads[i], leads[j]]);
    }
  }
  return { disjoint: conflicts.length === 0, conflicts };
};

export function run(argv: string[], now: () => string = () => new Date().toISOString()): Result {
  const cmd = argv[0];
  const flags = parseFlags(argv.slice(1));
  if (cmd !== 'resolve' && cmd !== 'worktree' && cmd !== 'handoff' && cmd !== 'disjoint') return fail(2, USAGE);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', 'lead', 'started-at', 'now', 'write', 'complete', 'stalled', 'leads']);
  if (unknown.length) return fail(2, `Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
  const dir = campaignDirOf(flags);
  try {
    const session = sessionOf(dir);
    if (cmd === 'resolve') return { code: 0, out: JSON.stringify(session) };
    if (cmd === 'worktree') {
      const issue = issueOf(flags, 'issue');
      if (issue === null) return fail(2, USAGE);
      const entry = loadQueue(dir).issues?.[String(issue)];
      return { code: 0, out: String(sessionWorktreeIssue(session, issue, entry?.group_lead)) };
    }
    if (cmd === 'disjoint') {
      const leads = leadsOf(flags);
      if (leads === null) return fail(2, USAGE);
      return { code: 0, out: JSON.stringify(disjointReport(loadQueue(dir).issues, leads)) };
    }
    const lead = issueOf(flags, 'lead');
    const startedAt = flags['started-at'];
    if (lead === null || typeof startedAt !== 'string') return fail(2, USAGE);
    const complete = boolFlag(flags, 'complete');
    const stalled = boolFlag(flags, 'stalled');
    if (flags.write !== undefined && flags.write !== true) return fail(2, USAGE);
    if (complete === null || stalled === null) return fail(2, USAGE);
    const stamp = typeof flags.now === 'string' ? flags.now : now();
    const handoff = buildSessionHandoff({
      session,
      lotLead: lead,
      members: membersOf(loadQueue(dir).issues, lead),
      startedAt,
      now: stamp,
      lotComplete: complete,
      stalled,
    });
    if (flags.write === true) writeJsonAtomic(path.join(dir, 'session-handoff.json'), handoff);
    return { code: 0, out: JSON.stringify(handoff) };
  } catch (error) {
    return fail(2, `session-lot: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (import.meta.main) {
  const r = run(process.argv.slice(2));
  if (r.out) console.log(r.out);
  if (r.err) console.error(r.err);
  process.exit(r.code);
}
