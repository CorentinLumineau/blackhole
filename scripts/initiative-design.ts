#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { InitiativeBrief, QueueJson } from './lib/campaign-status/types.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import { readJsonFile } from './lib/fs.ts';
import { briefError } from './lib/initiative-brief.ts';
import { applyInitiative, designInitiative } from './lib/initiative-design.ts';
import { withAnsweredHolds } from './lib/owner-hold.ts';
import { PR_SIZING_DEFAULTS } from './lib/pr-sizing.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// `--initiative <id>` takes that initiative's milestones as the started set; without it every initiative's count.
// Prints the initiative design proposal (ADR-085 § Design step) for the queue's initiative-less `ready`
// issues and writes nothing. stdout JSON; exit 0 clean, 1 when the proposal has a dependency cycle or a
// milestone over a group budget (still printed), 2 on a usage error or an unreadable queue or owner-decisions file.
// `--apply --activate --initiative <id> [--topic <t>]` is the sanctioned write after owner sign-off: it installs the
// proposal as `initiatives.<id>` (active, milestones pending, issues unclaimed) through `installStateFile`; started
// milestones of an existing initiative stay verbatim. Exit 1 and nothing written for a cycle, an over-budget
// milestone, nothing to propose, a done initiative or a refused write.
// `--brief <json file>` with it sets the initiative's `{problem, goals, not_goals, success_kpi}` (`initiative-brief.ts`). On an
// existing initiative it sets that alone and leaves the milestones as they are; exit 2 when the file does not hold a brief.

const USAGE = `Usage: bun run scripts/initiative-design.ts [--initiative <id>] [--campaign-dir <dir>]
       bun run scripts/initiative-design.ts --apply --activate --initiative <id> [--topic <t>] [--brief <json file>] [--campaign-dir <dir>]`;

/** The issues with each member of another initiative's milestone marked as that initiative's, so the design never proposes it twice. */
const withoutOtherInitiatives = (queue: QueueJson, selected: string): QueueJson['issues'] => {
  const issues = { ...(queue.issues ?? {}) };
  for (const [other, initiative] of Object.entries(queue.initiatives ?? {})) {
    if (other === selected) continue;
    for (const n of initiative.milestones.flatMap((m) => m.issues)) {
      const entry = issues[String(n)];
      if (entry && entry.initiative === undefined) issues[String(n)] = { ...entry, initiative: other };
    }
  }
  return issues;
};

const fail = (message: string): never => {
  console.error(`initiative-design: ${message}`);
  return process.exit(2);
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'initiative', 'apply', 'activate', 'topic', 'brief']);
  if (unknown.length) fail(`unknown flag --${unknown[0]}. ${USAGE}`);
  try {
    const apply = flags.apply === true;
    if (apply !== (flags.activate === true) || (!apply && (flags.apply !== undefined || flags.activate !== undefined || flags.topic !== undefined || flags.brief !== undefined))) fail(`--apply and --activate go together, and --topic and --brief need them. ${USAGE}`);
    const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : path.join(process.cwd(), '.blackhole');
    const queuePath = path.join(dir, 'queue.json');
    const raw = readJsonFile(queuePath, queuePath) as QueueJson;
    // The design reads the drain-order view; the apply writes onto the raw file, so derived hold notes are never persisted.
    const queue = withAnsweredHolds(raw, readDecisions(dir, true));
    const selected = typeof flags.initiative === 'string' ? flags.initiative : null;
    if (apply && selected === null) fail(`--apply --activate needs --initiative <id>. ${USAGE}`);
    if (apply && flags.topic !== undefined && (typeof flags.topic !== 'string' || !flags.topic.trim())) fail(`--topic needs a value. ${USAGE}`);
    if (flags.brief !== undefined && typeof flags.brief !== 'string') fail(`--brief needs a file. ${USAGE}`);
    const brief = typeof flags.brief === 'string' ? (readJsonFile(flags.brief, flags.brief) as InitiativeBrief) : undefined;
    const badBrief = brief === undefined ? null : briefError(brief);
    if (badBrief) fail(`${flags.brief}: ${badBrief}`);
    if (!apply && selected !== null && !queue.initiatives?.[selected]) fail(`unknown initiative ${selected}`);
    const current = selected !== null ? queue.initiatives?.[selected] : undefined;
    if (apply && current && typeof flags.topic === 'string' && flags.topic !== current.topic) fail(`initiative ${selected} already has topic ${JSON.stringify(current.topic)}; --topic names a new initiative only`);
    const existing = selected !== null ? (current?.milestones ?? []) : Object.values(queue.initiatives ?? {}).flatMap((i) => i.milestones);
    const proposal = designInitiative(selected !== null ? withoutOtherInitiatives(queue, selected) : (queue.issues ?? {}), PR_SIZING_DEFAULTS, existing);
    const briefOnly = apply && brief !== undefined && current !== undefined;
    const clean = proposal.cycles.length === 0 && proposal.milestones.every((m) => m.budget.ok);
    if (!apply) {
      console.log(JSON.stringify(proposal, null, 2));
      process.exit(clean ? 0 : 1);
    }
    const id = selected as string;
    if (!clean && !briefOnly) {
      console.log(JSON.stringify(proposal, null, 2));
      console.error('initiative-design: the proposal has a dependency cycle or an over-budget milestone; nothing applied');
      process.exit(1);
    }
    if (current?.status === 'done') {
      console.error(`initiative-design: initiative ${id} is done; nothing applied`);
      process.exit(1);
    }
    if (proposal.milestones.length === 0 && !briefOnly) {
      console.error('initiative-design: nothing to apply: no ready issue is free to cluster');
      process.exit(1);
    }
    const topic = typeof flags.topic === 'string' ? flags.topic : id;
    const next = briefOnly ? { ...raw, initiatives: { ...raw.initiatives, [id]: { ...raw.initiatives![id], status: 'active', brief } } } : applyInitiative(raw, id, topic, proposal, brief);
    const milestones = next.initiatives![id].milestones.map((m) => m.id);
    if (current && Bun.deepEquals(current, next.initiatives![id])) {
      console.log(JSON.stringify({ applied: false, initiative: id, milestones }));
      process.exit(0);
    }
    const install = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(next, null, 2)}\n`, entityKey: 'issues' });
    if (!install.ok) {
      console.error(`initiative-design: queue write refused: ${install.reason}`);
      process.exit(1);
    }
    console.log(JSON.stringify({ applied: true, initiative: id, milestones }));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
