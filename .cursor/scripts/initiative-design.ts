#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { Initiative, InitiativeMilestone, QueueJson } from './lib/campaign-status/types.ts';
import { ownerHoldLabelsOf } from './lib/campaign-status/blocked-classes.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import { readJsonFile } from './lib/fs.ts';
import { briefError } from './lib/initiative-brief.ts';
import { currentPauses } from './lib/initiative-pauses.ts';
import { applyExtension, applyInitiative, designExtension, designInitiative, reservedIssues, withoutEndedDrainClaims } from './lib/initiative-design.ts';
import { withAnsweredHolds } from './lib/owner-hold.ts';
import { drainMilestones, drainMilestonesError, openDrainIds } from './lib/pr-drain.ts';
import { readPrSizing, sizingForInitiative } from './lib/pr-sizing.ts';
import { PUBLIC_SCHEMA_VERSIONS } from './lib/public-commands.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { resumed, stopRulesError } from './lib/stop-rules.ts';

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
// `--stop-rules <json file>` does the same for its `{max_consecutive_failures, min_kpi_delta}` (`stop-rules.ts`).
// `--drain <json file>` adds drain milestones, `[{id: "D<n>", issues, drain: {prs?, stale_hours?}, touch_paths?}]` (`pr-drain.ts`): every designed
// milestone of the initiative depends on each one still open, now and on later runs. Exit 2 for an id the initiative already has.
// `--perpetual` marks the initiative as one that never becomes `done`: once its milestones are over the forge sync asks for a new design.
// `--extend --initiative <id>` keeps every milestone of the initiative and adds the free issues to the not started ones that have
// room, else to new ones (`extended`, `milestones`). With `--apply --activate` it installs that, or prints `applied: false` and
// writes nothing when there is nothing to add. A done, paused or plan-file initiative is refused either way.
// `--resume --initiative <id>` is the owner's override of a pause: it sets a `paused` initiative active again, with new rules or a new
// brief when given, and leaves its milestones as they are. Exit 1 and nothing written when it is not paused; `--apply` refuses a paused one.

const USAGE = `Usage: bun run scripts/initiative-design.ts [--initiative <id>] [--campaign-dir <dir>]
       bun run scripts/initiative-design.ts --apply --activate --initiative <id> [--topic <t>] [--perpetual] [--brief <json file>] [--stop-rules <json file>] [--drain <json file>] [--campaign-dir <dir>]
       bun run scripts/initiative-design.ts --extend --initiative <id> [--apply --activate] [--campaign-dir <dir>]
       bun run scripts/initiative-design.ts --resume --initiative <id> [--brief <json file>] [--stop-rules <json file>] [--campaign-dir <dir>]`;

/** The issues with each member of another initiative's milestone marked as that initiative's, so the design never proposes it twice. */
const withoutOtherInitiatives = (queue: QueueJson, selected: string): QueueJson['issues'] => {
  const issues = { ...(queue.issues ?? {}) };
  for (const [other, initiative] of Object.entries(queue.initiatives ?? {})) {
    if (other === selected) continue;
    for (const n of initiative.milestones.flatMap((m) => (m.drain ? reservedIssues(m) : m.issues))) {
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

type Settings = Pick<Initiative, 'brief' | 'stop_rules' | 'perpetual'>;

/** The initiative fields the `--brief` and `--stop-rules` files set, and the milestones of the `--drain` file; a missing or malformed file is a usage error. */
function filesFrom(flags: ReturnType<typeof parseFlags>): { settings: Settings; drains: InitiativeMilestone[] } {
  const read = (flag: string, errorOf: (raw: unknown) => string | null): unknown => {
    const file = flags[flag];
    if (file === undefined) return undefined;
    if (typeof file !== 'string') return fail(`--${flag} needs a file. ${USAGE}`);
    const raw = readJsonFile(file, file);
    const bad = errorOf(raw);
    return bad ? fail(`${file}: ${bad}`) : raw;
  };
  const brief = read('brief', briefError) as Initiative['brief'];
  const stop_rules = read('stop-rules', stopRulesError) as Initiative['stop_rules'];
  const drain = read('drain', drainMilestonesError) as Parameters<typeof drainMilestones>[0] | undefined;
  return { settings: { ...(brief ? { brief } : {}), ...(stop_rules ? { stop_rules } : {}) }, drains: drain ? drainMilestones(drain) : [] };
}

/** Prints why nothing was written and exits 1. */
const refuse = (message: string): never => {
  console.error(`initiative-design: ${message}`);
  return process.exit(1);
};

const report = (result: object, indent?: number): void => console.log(JSON.stringify({ schema_version: PUBLIC_SCHEMA_VERSIONS['initiative-design'], ...result }, null, indent));

function install(dir: string, livePath: string, next: QueueJson): void {
  const result = installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify({ ...next, refreshed_at: new Date().toISOString() }, null, 2)}\n`, entityKey: 'issues' });
  if (!result.ok) refuse(`queue write refused: ${result.reason}`);
}

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'initiative', 'apply', 'activate', 'topic', 'brief', 'stop-rules', 'drain', 'resume', 'perpetual', 'extend']);
  if (unknown.length) fail(`unknown flag --${unknown[0]}. ${USAGE}`);
  const apply = booleanFlag(flags, 'apply', (message) => fail(`${message}. ${USAGE}`));
  const extend = booleanFlag(flags, 'extend', (message) => fail(`${message}. ${USAGE}`));
  try {
    if ('campaign-dir' in flags && (typeof flags['campaign-dir'] !== 'string' || !flags['campaign-dir'].trim())) fail(`--campaign-dir needs a value. ${USAGE}`);
    if ('initiative' in flags && (typeof flags.initiative !== 'string' || !flags.initiative.trim())) fail(`--initiative needs a value. ${USAGE}`);
    const resume = flags.resume === true;
    const given = (...names: string[]): boolean => names.some((n) => flags[n] !== undefined);
    if (apply !== (flags.activate === true) || (!apply && given('apply', 'activate', 'topic', 'drain', 'perpetual')) || (!apply && !resume && given('brief', 'stop-rules', 'resume')) || (apply && given('resume'))) {
      fail(`--apply and --activate go together, --perpetual, --topic and --drain need them, --brief and --stop-rules need them or --resume, and --resume stands without them. ${USAGE}`);
    }
    if (extend && (!('initiative' in flags) || given('topic', 'perpetual', 'brief', 'stop-rules', 'drain', 'resume'))) {
      fail(`--extend needs --initiative <id> and goes with --apply --activate only. ${USAGE}`);
    }
    const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : path.join(process.cwd(), '.blackhole');
    const selected = typeof flags.initiative === 'string' ? flags.initiative : null;
    if ((apply || resume) && selected === null) fail(`${apply ? '--apply --activate' : '--resume'} needs --initiative <id>. ${USAGE}`);
    const queuePath = path.join(dir, 'queue.json');
    const raw = readJsonFile(queuePath, queuePath) as QueueJson;
    const decisions = readDecisions(dir, true);
    const { initiatives: liveInitiatives, loops } = currentPauses(dir, raw);
    // The design reads the drain-order view; the apply writes onto the raw file, so derived hold notes are never persisted.
    const queue = withAnsweredHolds({ ...raw, issues: withoutEndedDrainClaims(raw) }, decisions, loops);
    if (apply && flags.topic !== undefined && (typeof flags.topic !== 'string' || !flags.topic.trim())) fail(`--topic needs a value. ${USAGE}`);
    if (flags.perpetual !== undefined && flags.perpetual !== true) fail(`--perpetual takes no value. ${USAGE}`);
    const { settings: files, drains } = filesFrom(flags);
    const settings: Settings = { ...files, ...(flags.perpetual ? { perpetual: true } : {}) };
    if ((!apply || extend) && selected !== null && !queue.initiatives?.[selected]) fail(`unknown initiative ${selected}`);
    const current = selected !== null ? queue.initiatives?.[selected] : undefined;
    if (apply && current && typeof flags.topic === 'string' && flags.topic !== current.topic) fail(`initiative ${selected} already has topic ${JSON.stringify(current.topic)}; --topic names a new initiative only`);
    if (resume) {
      // The plan holds an initiative from the moment it breaks a rule; the owner may answer before a sync recorded it.
      const paused = liveInitiatives[selected!];
      if (paused.status !== 'paused') refuse(`initiative ${selected} is ${paused.status}, not paused; nothing resumed`);
      const next = { ...resumed(paused, new Date().toISOString()), ...settings };
      install(dir, queuePath, { ...raw, initiatives: { ...raw.initiatives, [selected!]: next } });
      report({ resumed: true, initiative: selected, was: paused.pause_reason });
      process.exit(0);
    }
    const existing = selected !== null ? (current?.milestones ?? []) : Object.values(queue.initiatives ?? {}).flatMap((i) => i.milestones);
    const taken = drains.find((d) => existing.some((m) => m.id === d.id));
    if (taken) fail(`initiative ${selected} already has a milestone ${taken.id}; number new drain milestones after its last one`);
    const planned = [...existing, ...drains];
    const configPath = path.join(dir, 'config.json');
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as { default_touch_paths?: string[] }) : {};
    const sizing = sizingForInitiative(readPrSizing(config), selected);
    const refuseUnchangeable = (id: string, settingsAlone: boolean): void => {
      if (current?.status === 'done') refuse(`initiative ${id} is done; nothing applied. Design under a new id, with --perpetual when it takes whatever becomes ready later`);
      const live = current ? liveInitiatives[id] : undefined;
      if (live?.status === 'paused') refuse(`initiative ${id} is paused (${live.pause_reason}); nothing applied. --resume sets it active again`);
      if (current?.plan_file !== undefined && !settingsAlone) refuse(`initiative ${id} takes its milestones from ${current.plan_file}, so it gets none from here, drains included; use initiative-plan.ts --apply`);
    };
    const isClean = (proposed: Array<{ budget: { ok: boolean } }>, cycles: string[]): boolean => cycles.length === 0 && proposed.every((m) => m.budget.ok);
    const refuseUnclean = (proposal: object): never => {
      report(proposal, 2);
      return refuse('the proposal has a dependency cycle or an over-budget milestone; nothing applied');
    };
    if (extend) {
      const id = selected as string;
      refuseUnchangeable(id, false);
      const proposal = designExtension(id, withoutOtherInitiatives(queue, id) ?? {}, sizing, existing, config.default_touch_paths, ownerHoldLabelsOf(config));
      const clean = isClean([...proposal.extended, ...proposal.milestones], proposal.cycles);
      if (!apply) {
        report(proposal, 2);
        process.exit(clean ? 0 : 1);
      }
      if (!clean) refuseUnclean(proposal);
      const applied = proposal.extended.length > 0 || proposal.milestones.length > 0;
      const next = applied ? applyExtension(raw, id, proposal) : raw;
      if (applied) install(dir, queuePath, next);
      report({
        applied,
        initiative: id,
        milestones: next.initiatives![id].milestones.map((m) => m.id),
        extended: proposal.extended.map(({ id: milestone, added }) => ({ id: milestone, added })),
        created: proposal.milestones.map((m) => m.id),
      });
      process.exit(0);
    }
    const proposal = designInitiative((selected !== null ? withoutOtherInitiatives(queue, selected) : queue.issues) ?? {}, sizing, planned, selected !== null ? openDrainIds(planned) : [], config.default_touch_paths, ownerHoldLabelsOf(config));
    const settingsOnly = apply && Object.keys(settings).length > 0 && drains.length === 0 && current !== undefined;
    const clean = isClean(proposal.milestones, proposal.cycles);
    if (!apply) {
      report(proposal, 2);
      process.exit(clean ? 0 : 1);
    }
    const id = selected as string;
    if (!clean && !settingsOnly) refuseUnclean(proposal);
    refuseUnchangeable(id, settingsOnly && !settings.perpetual);
    if (proposal.milestones.length === 0 && !settingsOnly && !drains.length) refuse('nothing to apply: no ready issue is free to cluster');
    const topic = typeof flags.topic === 'string' ? flags.topic : id;
    const next = settingsOnly ? { ...raw, initiatives: { ...raw.initiatives, [id]: { ...raw.initiatives![id], status: 'active', ...settings } } } : applyInitiative(raw, id, topic, proposal, settings, drains);
    const milestones = next.initiatives![id].milestones.map((m) => m.id);
    if (current && Bun.deepEquals(current, next.initiatives![id])) {
      report({ applied: false, initiative: id, milestones });
      process.exit(0);
    }
    install(dir, queuePath, next);
    report({ applied: true, initiative: id, milestones });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
