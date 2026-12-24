import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import {
  addDecision,
  isAffirmativeAnswer,
  addScopeEntry,
  isIsoDate,
  readDecisions,
  readScopeEntries,
  writeDecisionsFile,
  writeJsonAtomic,
} from './lib/campaign-status/record.ts';
import { ownerGateLabelOf } from './lib/campaign-status/blocked-classes.ts';
import { parseParkJson, parseResolveJson, readJsonIn, readSource } from './lib/campaign-status/record-json.ts';
import { conceptApprovalsFor, DESIGN_NEXT_STEP, designAnswerKind, isDesignApproval, isTwinAsk, questionOf, shareItem } from './lib/concept-approval.ts';
import { heldDesigns } from './lib/design-approval.ts';
import { latestRoute } from './lib/route-artifacts.ts';
import {
  addPendingDecision,
  askOrPark,
  readPendingDecisions,
  resolvePendingDecision,
  isNotedFor,
  noteShownIds,
  noteShownIdsLocked,
  readShownIds,
  sameOptions,
  retiredSleepModeWarning,
  withDecisionsLock,
  wakeBatch,
  writePendingDecisions,
  type PendingDecision,
  type PendingOption,
} from './lib/campaign-status/pending-decisions.ts';
import { SCOPE_KINDS, type OwnerDecision, type QueueIssue, type ScopeEntry, type ScopeKind } from './lib/campaign-status/types.ts';
import { readBudgetPanel } from './lib/campaign-status/budget.ts';
import { USAGE_HISTORY_FILE } from './lib/usage-history.ts';
import {
  buildDecideReport,
  DECIDE_BASELINE_FILE,
  doneIssues,
  legacySleepBaseline,
  parseDecideBaseline,
  planWakeUps,
  publishDecideState,
  publishLine,
  type DecideBaseline,
  type PublishResult,
} from './lib/campaign-status/decide-round.ts';
import { detectStateKind } from './lib/repo-state-kind.ts';
import { reconcileHold, resolvePersistentDisk, resolveStateStore, systemHoldDeps, type HoldDeps } from './lib/campaign-status/keep-awake.ts';
import {
  blockedReturnDecisions,
  ownerGateConfig,
  ownerGateDecisions,
  systemOwnerGateReader,
  type OwnerGateRead,
  type OwnerGateReader,
} from './lib/campaign-status/owner-gate.ts';
import { resolveHost } from './lib/usage-source.ts';
import { resolveUsageBudget } from './lib/usage-budget.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';

// Records what the owner said so the status page shows it without a hand-kept file
// (`status-page.md` § What the orchestrator records), the owner questions parked for the decision
// round (`decision-parking.md`), and the run's keep-awake hold (`keep-awake.md`):
//
//   scope    --kind <in|parked|deferred|blocked-upstream|out> --text "<what>" [--reason "<why>"]
//            [--refs 12,14] [--filter] [--date YYYY-MM-DD]       → config.json campaign_scope.entries
//   decision --text "<one line>" [--refs 12] [--date YYYY-MM-DD] → owner-decisions.json
//   park     --question "<q>" --options "A: why|B|C" --recommended A [--evidence "<text>"]
//            [--refs 12,14] [--gate <name>]                      → pending-decisions.json
//   park     --json-in <file|->                                  → the same, from a JSON object; prints the parked row as JSON (decision-parking.md)
//   ask [--owner-gated]                                          → prints `ask`, `park` or `recommended` (askOrPark)
//   decide                                                       → prints the report since the last round and the batched round as JSON
//                                                                  (parked decisions, owner-gated PRs, blocked owner questions);
//                                                                  records this round's baseline in decide-baseline.json
//   keep-awake --workers <n> [--wake-armed]                      → takes the local hold while n > 0 or a wake is armed, releases it otherwise
//                                                                  (.tmp/keep-awake-hold.json)
//   rearm                                                        → prints the wake-ups to keep armed as JSON (keep-awake.md § Wake-ups)
//   resolve  --id PD-1 --answer "<text>" [--date YYYY-MM-DD]     → pending-decisions.json + owner-decisions.json
//   resolve  --json-in <file|->                                  → the same, from a JSON object; prints the recorded decision as JSON
//
// All take --campaign-dir (default ./.blackhole). Re-running scope, decision or park changes nothing.

const USAGE =
  'Usage: bun scripts/campaign-record.ts scope --kind <in|parked|deferred|blocked-upstream|out> --text <text> ' +
  '[--reason <text>] [--refs 1,2] [--filter] [--date YYYY-MM-DD] [--campaign-dir <dir>] | decision --text <text> [--refs 1,2] [--date YYYY-MM-DD] [--campaign-dir <dir>] ' +
  '| park --question <text> --options "A: consequence|B" --recommended <label> [--evidence <text>] [--refs 1,2] [--gate <name>] [--campaign-dir <dir>] | park --json-in <file|-> [--campaign-dir <dir>] ' +
  '| ask [--owner-gated] [--campaign-dir <dir>] | decide [--campaign-dir <dir>] | keep-awake --workers <n> [--wake-armed] [--campaign-dir <dir>] | rearm [--campaign-dir <dir>] | resolve --id PD-<n> --answer <text> [--date YYYY-MM-DD] [--campaign-dir <dir>] | resolve --json-in <file|-> [--campaign-dir <dir>]';

/** The subcommands whose successful run registers the session as a peer (`ensureHeartbeatForCampaign`). */
const REGISTERING_SUBCOMMANDS = ['scope', 'decision', 'park', 'resolve'];

type Flags = {
  kind?: string; text?: string; reason?: string; refs?: string; date?: string; filter: boolean; wakeArmed: boolean; ownerGated: boolean; campaignDir: string; workers?: string;
  question?: string; options?: string; recommended?: string; evidence?: string; gate?: string; id?: string; answer?: string; jsonIn?: string;
};

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { filter: false, wakeArmed: false, ownerGated: false, campaignDir: path.join(process.cwd(), '.blackhole') };
  const valued: Record<string, keyof Flags> = {
    '--kind': 'kind', '--text': 'text', '--reason': 'reason', '--refs': 'refs', '--date': 'date', '--campaign-dir': 'campaignDir',
    '--question': 'question', '--options': 'options', '--recommended': 'recommended', '--evidence': 'evidence',
    '--gate': 'gate', '--id': 'id', '--answer': 'answer', '--workers': 'workers', '--json-in': 'jsonIn',
  };
  for (let i = 0; i < argv.length; i++) {
    const key = valued[argv[i]];
    if (key) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argv[i]} needs a value. ${USAGE}`);
      (flags as Record<string, unknown>)[key] = key === 'campaignDir' ? path.resolve(value) : value;
      i++;
    } else if (argv[i] === '--filter') {
      flags.filter = true;
    } else if (argv[i] === '--owner-gated') {
      flags.ownerGated = true;
    } else if (argv[i] === '--wake-armed') {
      flags.wakeArmed = true;
    } else {
      throw new Error(`Unknown argument "${argv[i]}". ${USAGE}`);
    }
  }
  return flags;
}

function parseRefs(refs: string | undefined): number[] | undefined {
  if (refs === undefined) return undefined;
  const out = refs.split(',').map((r) => r.trim().replace(/^#/, ''));
  if (out.some((r) => !/^\d+$/.test(r) || Number(r) <= 0)) throw new Error(`--refs takes issue or PR numbers, e.g. 12,14. ${USAGE}`);
  return [...new Set(out.map(Number))];
}

function requireText(text: string | undefined, flag = '--text'): string {
  const t = (text ?? '').trim();
  if (!t) throw new Error(`${flag} is required. ${USAGE}`);
  if (t.includes('\n')) throw new Error(`${flag} is one line.`);
  return t;
}

/** `"A: consequence|B"` → options; the label is the text before the first ": ". */
function parseOptions(raw: string | undefined): PendingOption[] {
  return requireText(raw, '--options').split('|').map((o) => {
    const at = o.indexOf(': ');
    const label = (at < 0 ? o : o.slice(0, at)).trim();
    const consequence = at < 0 ? '' : o.slice(at + 2).trim();
    return consequence ? { label, consequence } : { label };
  });
}

/** Field flags a `--json-in` object replaces; mixing them is refused before any state is read. */
const JSON_IN_FIELD_FLAGS: Record<string, keyof Flags> = {
  '--question': 'question', '--options': 'options', '--recommended': 'recommended', '--evidence': 'evidence',
  '--refs': 'refs', '--gate': 'gate', '--id': 'id', '--answer': 'answer', '--date': 'date',
};

function jsonInObject(flags: Flags, readInput: (src: string) => string): Record<string, unknown> | undefined {
  if (flags.jsonIn === undefined) return undefined;
  const mixed = Object.keys(JSON_IN_FIELD_FLAGS).filter((flag) => flags[JSON_IN_FIELD_FLAGS[flag]] !== undefined);
  if (mixed.length) throw new Error(`--json-in replaces the field flags; remove ${mixed.join(', ')}.`);
  return readJsonIn(flags.jsonIn, readInput);
}

const today = (now: Date): string => now.toISOString().slice(0, 10);

function dateOf(flags: Flags, now: Date): string {
  const d = flags.date ?? today(now);
  if (!isIsoDate(d)) throw new Error(`--date must be YYYY-MM-DD, got "${d}".`);
  return d;
}

function readConfig(campaignDir: string): Record<string, unknown> {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`${configPath} is absent: the launch configuration gate writes it first.`);
  return readJsonFile(configPath, configPath) as Record<string, unknown>;
}

/** The last round's baseline; a missing file falls back once to a retired sleep baseline, a malformed one gives null and the reason. */
function readDecideBaseline(campaignDir: string, config: Record<string, unknown>): { baseline: DecideBaseline | null; warning: string | null } {
  const file = path.join(campaignDir, DECIDE_BASELINE_FILE);
  if (!fs.existsSync(file)) return { baseline: legacySleepBaseline(config), warning: null };
  const restarted = (reason: string): string => `${DECIDE_BASELINE_FILE} was not used, so this report compares with nothing and a new baseline is written: ${reason}`;
  try {
    const baseline = parseDecideBaseline(readJsonFile(file, file));
    return { baseline, warning: baseline === null ? restarted('it is not a baseline') : null };
  } catch (error) {
    return { baseline: null, warning: restarted(error instanceof Error ? error.message : String(error)) };
  }
}

/** What replaces each retired sleep-mode subcommand (ADR-059 amendment). */
const RETIRED: Record<string, string> = {
  sleep:
    '`sleep` was retired (ADR-059 amendment): parking is the default, `run` and `catchup` hold keep-awake while work is in flight ' +
    '(`keep-awake --workers <n>`), and an unattended start passes `--unattended`.',
  wake: '`wake` was retired (ADR-059 amendment): run `/blackhole decide` (`campaign-record.ts decide`) for the report and the round.',
};

function readOptionalJson(file: string): unknown {
  return fs.existsSync(file) ? readJsonFile(file, file) : null;
}

/** `queue.json`'s issues, or null when there is no queue yet. */
function readQueueIssues(campaignDir: string): Record<string, QueueIssue> | null {
  const queue = readOptionalJson(path.join(campaignDir, 'queue.json')) as { issues?: Record<string, QueueIssue> } | null;
  return queue?.issues ?? null;
}

const DESIGN_GATES = ['concept-approval', 'design-approval'];

/** The blocked issues a design gate's approval covers. A `design-approval` on no design or brainstorm issue (a plan-time UI gate) approves no concept. */
function designTargets(campaignDir: string, decision: Pick<PendingDecision, 'gate' | 'blocks'>): Array<{ issue: number; bodyHash: string }> {
  if (!DESIGN_GATES.includes(decision.gate ?? '')) return [];
  const ledger = readOptionalJson(path.join(campaignDir, 'findings-ledger.json')) as Parameters<typeof latestRoute>[0];
  const queue = readOptionalJson(path.join(campaignDir, 'queue.json')) as Parameters<typeof latestRoute>[1];
  const routes = decision.blocks.map((issue) => ({ issue, route: latestRoute(ledger, queue, issue) }));
  const flagged = routes.filter(({ route }) => route?.needs_design === true || route?.needs_brainstorm === true);
  const targets = flagged.length || decision.gate === 'design-approval' ? flagged : routes.slice(0, 1);
  return targets.map(({ issue, route }) => ({ issue, bodyHash: typeof route?.body_hash === 'string' ? route.body_hash.trim() : '' }));
}

/**
 * Parks the approval card of every blocked design that waits with no parked question, so that the
 * answer is recorded: only `resolve` writes it. An issue with no `route.body_hash` keeps its blocked-return card,
 * and a held one (`heldDesigns`) gets none.
 */
function parkWaitingDesigns(campaignDir: string, issues: Record<string, QueueIssue> | null, nowIso: string, publish: Publisher): void {
  const parked = withDecisionsLock(campaignDir, () => {
    const held = heldDesigns(campaignDir, issues);
    let file = readPendingDecisions(campaignDir);
    const ids: string[] = [];
    for (const [key, issue] of Object.entries(issues ?? {})) {
      const n = Number(key);
      if (!Number.isInteger(n) || issue.status !== 'blocked' || !issue.notes?.trim().startsWith('awaiting-design-approval')) continue;
      if (held.has(n) || file.decisions.some((d) => d.blocks.includes(n))) continue;
      const [target] = designTargets(campaignDir, { gate: 'design-approval', blocks: [n] });
      if (!target?.bodyHash || conceptApprovalsFor(campaignDir, n).some((a) => a.body_hash === target.bodyHash)) continue;
      const added = addPendingDecision(file, {
        question: `#${n}${issue.title ? ` (${issue.title.replace(/\s+/g, ' ').slice(0, 120)})` : ''}: approve the design?`,
        options: [
          { label: 'Approve', consequence: `#${n} may be built from this design` },
          { label: 'Revise', consequence: `#${n} stays blocked; the campaign revises the note with your text and asks again` },
          { label: 'Reject', consequence: `#${n} stays blocked and is not asked again: close the issue, or answer Revise later with what to change` },
        ],
        recommended: 0,
        blocks: [n],
        gate: 'design-approval',
        body_hashes: { [key]: target.bodyHash },
        created_at: nowIso,
      });
      file = added.file;
      ids.push(added.decision.id);
    }
    if (ids.length) writePendingDecisions(campaignDir, file);
    return ids;
  });
  if (parked.length) publish(campaignDir, `chore(state): park ${parked.join(', ')}`);
}

/**
 * The `(issue, body_hash)` approvals resolving `decision` records, for `route-artifacts.ts` to verify against the
 * issue's current `route.body_hash`, and why any is missing. The hash is the one the question was parked on.
 */
function conceptApprovalsForResolve(
  campaignDir: string,
  decision: PendingDecision,
  answer: string,
): { approvals: { issue: number; body_hash: string }[]; notes: string[]; held: number[] } {
  if (!DESIGN_GATES.includes(decision.gate ?? '')) return { approvals: [], notes: [], held: [] };
  if (decision.gate === 'concept-approval' && decision.blocks.length === 0) {
    throw new Error(`Cannot resolve concept-approval ${decision.id}: no blocked issue in blocks.`);
  }
  const targets = designTargets(campaignDir, decision);
  if (targets.length === 0) return { approvals: [], notes: [], held: [] };
  if (!isDesignApproval(answer)) {
    const held = targets.map((t) => t.issue);
    const names = held.map((n) => `#${n}`).join(', ');
    const kind = designAnswerKind(answer);
    const next = kind === 'revise'
      ? `Revise the design note of ${names} with the owner's text, then park the question again.`
      : kind === 'reject'
        ? `Nothing to build: the owner rejected the design of ${names}. ${DESIGN_NEXT_STEP.reject}.`
        : `Ask again about ${names}: the answer neither approves, revises nor rejects.`;
    return { approvals: [], notes: [`No design approval recorded: "${answer}" is not a bare approval ("Approve", "Approve option B").`, next], held };
  }
  const approvals: { issue: number; body_hash: string }[] = [];
  const notes: string[] = [];
  const held: number[] = [];
  for (const { issue, bodyHash } of targets) {
    const asked = decision.body_hashes?.[String(issue)];
    const hash = asked ?? bodyHash;
    if (!hash) notes.push(`No design approval recorded for #${issue}: it has no route.body_hash. Record its route, then park the question again.`);
    else approvals.push({ issue, body_hash: hash });
    if (!hash || (bodyHash && hash !== bodyHash)) held.push(issue);
    if (asked && bodyHash && asked !== bodyHash) notes.push(`#${issue} changed since the question was parked: this approval does not cover the new body.`);
  }
  return { approvals, notes, held };
}
/** The status page's budget panel for this host, now. */
const readBudget = (campaignDir: string, config: Record<string, unknown>, now: Date) =>
  readBudgetPanel(config, resolveHost(campaignDir, process.env), Math.floor(now.getTime() / 1000), path.join(campaignDir, USAGE_HISTORY_FILE));

/** `usage_budget.coordination.role`; an invalid block counts as solo, so no peer is woken on a guess. */
function coordinationRole(config: Record<string, unknown>): string {
  try {
    return resolveUsageBudget(config).coordination.role;
  } catch {
    return 'solo';
  }
}

/** Publishes the decide-round state files after a write (`decision-parking.md` § Decide round); tests pass a fake. */
export type Publisher = (campaignDir: string, message: string) => PublishResult;

/** Never throws, like `publishDecideState`: a campaign file that does not say where to publish is a `failed` publish with no target. */
export const systemPublisher: Publisher = (campaignDir, message) => {
  const repoRoot = path.dirname(campaignDir);
  try {
    const config = readOptionalJson(path.join(campaignDir, 'config.json')) as { target_branch?: unknown; decide_publish?: unknown } | null;
    const configured = config?.target_branch;
    return publishDecideState({
      campaignDir,
      store: resolveStateStore(campaignDir, process.env),
      kind: detectStateKind(repoRoot),
      targetBranch: typeof configured === 'string' && configured ? configured : 'main',
      direct: config?.decide_publish === 'direct',
      message,
    });
  } catch (error) {
    return { status: 'failed', target: null, reason: error instanceof Error ? error.message : String(error) };
  }
};

/** Whether this campaign's publish merges other slots' state, and with it can renumber a parked question. An
 * unreadable run context is no: the publish fails there and says so. */
function mergesOtherSlots(campaignDir: string): boolean {
  try {
    return resolveStateStore(campaignDir, process.env) === 'branch';
  } catch {
    return false;
  }
}

/** `output` plus the publish line; a JSON output stays parseable, so its line goes to stderr. */
function published(output: string, json: boolean, result: PublishResult): string {
  const line = publishLine(result);
  if (!line) return output;
  if (json) {
    process.stderr.write(`${line}\n`);
    return output;
  }
  return `${output}\n${line}`;
}

/**
 * Runs one record command and returns the line to print. Throws on bad input; writes nothing then.
 * `hold` makes the keep-awake inhibitor's process calls (`keep-awake.ts`); tests pass a fake.
 */
export function runRecord(
  argv: string[],
  now: Date = new Date(),
  hold: HoldDeps = systemHoldDeps,
  ownerGate: OwnerGateReader = systemOwnerGateReader,
  readInput: (src: string) => string = readSource,
  publish: Publisher = systemPublisher,
): string {
  const [sub, ...rest] = argv;
  if (sub !== undefined && Object.hasOwn(RETIRED, sub)) throw new Error(RETIRED[sub]);
  const flags = parseFlags(rest);
  if (!fs.existsSync(flags.campaignDir)) throw new Error(`No campaign found at ${flags.campaignDir}.`);

  if (sub === 'scope') {
    const kind = (flags.kind ?? '').replace(/-/g, '_');
    if (!(SCOPE_KINDS as readonly string[]).includes(kind)) throw new Error(`--kind must be one of ${SCOPE_KINDS.join(', ').replace(/_/g, '-')}. ${USAGE}`);
    const entry: ScopeEntry = { kind: kind as ScopeKind, text: requireText(flags.text), set_at: dateOf(flags, now) };
    if (flags.reason?.trim()) entry.reason = flags.reason.trim();
    const refs = parseRefs(flags.refs);
    if (refs) entry.refs = refs;
    if (flags.filter) {
      if (entry.kind !== 'in') throw new Error('--filter describes the issue filter, so it goes with --kind in.');
      entry.filter = true;
    }
    const configPath = path.join(flags.campaignDir, 'config.json');
    if (!fs.existsSync(configPath)) throw new Error(`${configPath} is absent: the launch configuration gate writes it first.`);
    const config = readJsonFile(configPath, configPath) as Record<string, unknown> & { campaign_scope?: { entries?: unknown } };
    const entries = addScopeEntry(readScopeEntries(config), entry);
    writeJsonAtomic(configPath, { ...config, campaign_scope: { ...(config.campaign_scope ?? {}), entries } });
    return `Scope: ${entry.kind.replace(/_/g, ' ')} — ${entry.text} (${entries.length} entries)`;
  }

  if (sub === 'decision') {
    if (flags.kind || flags.reason || flags.filter) throw new Error(`decision takes --text, --refs and --date only. ${USAGE}`);
    const refs = parseRefs(flags.refs);
    const decision = { date: dateOf(flags, now), text: requireText(flags.text), ...(refs ? { refs } : {}) };
    const decisions = withDecisionsLock(flags.campaignDir, () => {
      const next = addDecision(readDecisions(flags.campaignDir, true), decision);
      writeDecisionsFile(flags.campaignDir, next);
      return next;
    });
    const line = `Decision ${decision.date}: ${decision.text} (${decisions.length} recorded)`;
    return published(line, false, publish(flags.campaignDir, `chore(state): decision ${decision.date}`));
  }

  if (sub === 'park') {
    const json = jsonInObject(flags, readInput);
    let fields: Omit<PendingDecision, 'id' | 'created_at'>;
    if (json) {
      fields = parseParkJson(json);
    } else {
      const options = parseOptions(flags.options);
      const recommended = options.findIndex((o) => o.label === flags.recommended?.trim());
      if (recommended < 0) throw new Error(`--recommended must name one of the options (${options.map((o) => o.label).join(', ')}).`);
      fields = {
        question: requireText(flags.question, '--question'),
        options,
        recommended,
        ...(flags.evidence?.trim() ? { evidence: flags.evidence.trim() } : {}),
        blocks: parseRefs(flags.refs) ?? [],
        ...(flags.gate?.trim() ? { gate: flags.gate.trim() } : {}),
      };
    }
    const hashes = Object.fromEntries(designTargets(flags.campaignDir, fields).filter((t) => t.bodyHash).map((t) => [String(t.issue), t.bodyHash]));
    if (Object.keys(hashes).length) fields = { ...fields, body_hashes: hashes };
    const decision = withDecisionsLock(flags.campaignDir, () => {
      const added = addPendingDecision(readPendingDecisions(flags.campaignDir), { ...fields, created_at: now.toISOString() });
      writePendingDecisions(flags.campaignDir, added.file);
      return added.decision;
    });
    const sent = publish(flags.campaignDir, `chore(state): park ${decision.id}`);
    // The publish may have merged another slot's state: print the row as it stands now.
    const after = readPendingDecisions(flags.campaignDir);
    const current = after.decisions.find((d) => d.question === decision.question && sameOptions(d.options, decision.options));
    if (!current) {
      if (json) return published(JSON.stringify({ parked: false, question: decision.question }, null, 2), true, sent);
      return published(`Not parked: "${decision.question}" was answered by another slot (owner-decisions.json).`, false, sent);
    }
    // A new id was never told, but the row's own or one a merge gave it may have been, and an answer to that question can still come.
    const toldFor = withDecisionsLock(flags.campaignDir, () => {
      const told = readShownIds(flags.campaignDir)[current.id];
      if (told !== undefined && told !== current.question) return told;
      noteShownIdsLocked(flags.campaignDir, [current]);
      return undefined;
    });
    const moved =
      (current.id === decision.id ? '' : ` — published as ${current.id}, not ${decision.id}: another slot's state was merged`) +
      (toldFor === undefined ? '' : ` — ${current.id} was last told for "${toldFor}": \`resolve\` refuses it until \`decide\` has listed the current ids`);
    if (json) {
      if (moved) process.stderr.write(`Parked ${current.id}${moved}\n`);
      return published(JSON.stringify(current, null, 2), true, sent);
    }
    const blocks = current.blocks.length ? `blocks ${current.blocks.map((b) => `#${b}`).join(', ')}` : 'blocks nothing';
    return published(`Parked ${current.id}: ${current.question} (${blocks}; ${after.decisions.length} waiting)${moved}`, false, sent);
  }

  if (sub === 'ask') return askOrPark(readConfig(flags.campaignDir), { ownerGated: flags.ownerGated });

  if (sub === 'keep-awake') {
    const workers = Number(flags.workers);
    if (flags.workers === undefined || !/^\d+$/.test(flags.workers)) throw new Error(`keep-awake needs --workers <n>, the workers in flight. ${USAGE}`);
    const persistentDisk = resolvePersistentDisk(flags.campaignDir, process.env);
    return reconcileHold(flags.campaignDir, persistentDisk, hold, now.toISOString(), { workers, wakeArmed: flags.wakeArmed });
  }

  if (sub === 'decide') {
    // The round is the answer channel, not a gate: its cards ask directly, so parking is left as it
    // was. It records its own baseline so the next round reports what ran since this one.
    // Owner-gated PRs and blocked owner questions join the parked ones in the same sort; except a
    // waiting design (`parkWaitingDesigns`) they are never parked, so their answers go to the orchestrator, not to `resolve`.
    const config = readConfig(flags.campaignDir);
    const issues = readQueueIssues(flags.campaignDir);
    parkWaitingDesigns(flags.campaignDir, issues, now.toISOString(), publish);
    const parked = readPendingDecisions(flags.campaignDir).decisions;
    // An absent `decisions.owner_gate` block is inert: no forge read, and nothing said about it.
    const gateConfig = ownerGateConfig(config);
    const usableGate = gateConfig && !('invalid' in gateConfig) ? gateConfig : null;
    const gate: OwnerGateRead | null = usableGate
      ? ownerGate(config, usableGate)
      : gateConfig
        ? { status: 'unavailable', reason: (gateConfig as { invalid: string }).invalid }
        : null;
    const gated = usableGate && gate?.status === 'ok' ? ownerGateDecisions(gate.prs, usableGate, issues, now.toISOString()) : [];
    const held = heldDesigns(flags.campaignDir, issues);
    noteShownIds(flags.campaignDir, parked);
    const asked = [...parked, ...gated];
    const batch = wakeBatch([...asked, ...blockedReturnDecisions(issues, [...asked, ...[...held.keys()].map((n) => ({ blocks: [n] }))], now.toISOString(), ownerGateLabelOf(config))], issues);
    const budget = readBudget(flags.campaignDir, config, now);
    const { baseline, warning: baselineWarning } = readDecideBaseline(flags.campaignDir, config);
    const report = buildDecideReport({
      baseline,
      issues,
      budget,
      pending: batch.total,
      held: [...held].map(([n, next]) => `#${n} — ${next}`),
      ...(gate?.status === 'unavailable' ? { ownerGateUnchecked: gate.reason } : {}),
    });
    const next: DecideBaseline = { at: now.toISOString(), done: issues ? doneIssues(issues) : null, weekly_pct: budget.weekly_pct };
    writeJsonAtomic(path.join(flags.campaignDir, DECIDE_BASELINE_FILE), next);
    const warning = [retiredSleepModeWarning(config), baselineWarning].filter(Boolean).join('\n');
    return JSON.stringify({ report, ...(warning ? { warning } : {}), ...batch }, null, 2);
  }

  if (sub === 'rearm') {
    const config = readConfig(flags.campaignDir);
    const runContext = readOptionalJson(path.join(flags.campaignDir, 'run-context.json')) as { route?: { schedule?: unknown } } | null;
    const wake_ups = planWakeUps({
      budget: readBudget(flags.campaignDir, config, now),
      issues: readQueueIssues(flags.campaignDir) ?? {},
      role: coordinationRole(config),
      nowIso: now.toISOString(),
    });
    return JSON.stringify({ schedule: runContext?.route?.schedule === 'routine' ? 'routine' : 'turn', wake_ups }, null, 2);
  }

  if (sub === 'resolve') {
    const json = jsonInObject(flags, readInput);
    const input = json ? parseResolveJson(json) : undefined;
    const answer = input ? input.answer : requireText(flags.answer, '--answer');
    const id = input ? input.id : requireText(flags.id, '--id');
    const shown = readShownIds(flags.campaignDir)[id] ?? readPendingDecisions(flags.campaignDir).decisions.find((d) => d.id === id)?.question;
    // Merge the other slots' state before writing, so an id that now names another question is refused.
    if (mergesOtherSlots(flags.campaignDir)) publish(flags.campaignDir, `chore(state): sync before resolve ${id}`);
    const written = withDecisionsLock(flags.campaignDir, () => {
      const synced = readPendingDecisions(flags.campaignDir);
      const held = synced.decisions.find((d) => d.id === id);
      // The question can be the same while the sync above changed the reason it is asked for: its note then says so.
      const meant = shown !== undefined && shown === held?.question ? (readShownIds(flags.campaignDir)[id] ?? shown) : shown;
      const elsewhere = meant === undefined ? undefined : synced.decisions.find((d) => d.id !== id && isNotedFor(meant, d.question));
      // An id that is simply gone, with its question gone too, is the ordinary "not parked" refusal below.
      if (meant !== undefined && held?.question !== meant && (held || elsewhere)) {
        throw new Error(
          `${id} no longer means "${meant}": ${elsewhere ? `that question is now ${elsewhere.id}` : 'that question is no longer parked'}` +
            `${held ? `, and ${id} names "${held.question}"` : ''}. Nothing recorded; \`decide\` lists the current ids.`,
        );
      }
      const answered = held ? [] : readDecisions(flags.campaignDir, true).filter((d) => d.answer !== undefined);
      // A merge can keep the question only under the id it moved it to: a refusal given by the old id is about that answer.
      const movedOn = answered.filter((d) => d.renumbered_from?.includes(id) && (meant === undefined || isNotedFor(meant, questionOf(d))));
      const own = answered.filter((d) => d.id === id).at(-1);
      if (!own && meant === undefined && movedOn.length) {
        // Two questions can have had the id, and this clone does not know which one it was told for.
        const now = new Map(movedOn.map((d) => [d.id, `${d.id} ("${questionOf(d)}", answered "${d.answer}")`]));
        throw new Error(`No pending decision ${id}: a merge moved it, and it may now be ${[...now.values()].join(' or ')}. Nothing recorded; give a refusal by the current id (\`decide\` lists the parked ones).`);
      }
      const prior = own ?? movedOn.at(-1);
      if (prior) {
        const question = questionOf(prior) ?? prior.text;
        const quoted = `No pending decision ${id}: it ${prior.id === id ? '' : `is now ${prior.id} and `}was already answered "${prior.answer}" ("${question}")`;
        const approves = prior.concept_approval ? isDesignApproval : isAffirmativeAnswer;
        if (approves(answer) || (meant !== undefined && !isNotedFor(meant, question))) throw new Error(`${quoted}. Nothing recorded.`);
        // A refusal given by a slot that had not seen the answer still counts: an approval of this id is refused after it.
        const late: OwnerDecision = {
          date: dateOf(input ? { ...flags, date: input.date } : flags, now),
          text: `${question} → ${answer}`,
          ...(prior.refs ? { refs: prior.refs } : {}),
          ...(prior.body_hashes ? { body_hashes: prior.body_hashes } : {}),
          ...(prior.evidence !== undefined ? { evidence: prior.evidence } : {}),
          ...(prior.renumbered_from ? { renumbered_from: prior.renumbered_from } : {}),
          id: prior.id,
          answer,
        };
        const decisions = addDecision(readDecisions(flags.campaignDir, true), late);
        writeDecisionsFile(flags.campaignDir, decisions);
        const isTwin = (d: OwnerDecision): boolean => isTwinAsk({ ...late, question }, { ...d, question: questionOf(d) }) && shareItem(d.refs, late.refs);
        const twins = [...new Set(decisions.filter((d) => isTwin(d) && approves(d.answer ?? '') && d.date <= late.date).map((d) => d.id))];
        return { late, priorAnswer: prior.answer, twins };
      }
      const { file, decision } = resolvePendingDecision(synced, id);
      const { approvals, notes, held: uncovered } = conceptApprovalsForResolve(flags.campaignDir, decision, answer);
      const record: OwnerDecision = {
        date: dateOf(input ? { ...flags, date: input.date } : flags, now),
        text: `${decision.question} → ${answer}`,
        ...(decision.blocks.length ? { refs: decision.blocks } : {}),
        ...(approvals[0] ? { concept_approval: approvals[0] } : {}),
        ...(decision.body_hashes ? { body_hashes: decision.body_hashes } : {}),
        ...(decision.evidence !== undefined ? { evidence: decision.evidence } : {}),
        ...(decision.renumbered_from ? { renumbered_from: decision.renumbered_from } : {}),
        id: decision.id,
        answer,
      };
      // A row holds one approval, so a card over several design issues takes one row for each.
      const rows = [record, ...approvals.slice(1).map((approval) => ({ ...record, concept_approval: approval }))];
      writeDecisionsFile(flags.campaignDir, rows.reduce(addDecision, readDecisions(flags.campaignDir, true)));
      writePendingDecisions(flags.campaignDir, file, true);
      return { decision, record, notes, uncovered };
    });
    if ('late' in written) {
      const { late } = written;
      const sent = publish(flags.campaignDir, `chore(state): resolve ${late?.id}`);
      if (json) {
        if (late?.id !== id) process.stderr.write(`Recorded ${late?.id}: ${id} is now ${late?.id}\n`);
        return published(JSON.stringify(late, null, 2), true, sent);
      }
      return published(`Recorded ${late?.id} → ${answer}${late?.id === id ? '' : ` (${id} is now ${late?.id})`}. It was already answered "${written.priorAnswer}".${written.twins?.length ? ` It also counts against ${written.twins.join(', ')}, the same question asked for another reason.` : ''}`, false, sent);
    }
    const { decision, record, notes, uncovered } = written;
    const sent = publish(flags.campaignDir, `chore(state): resolve ${decision.id}`);
    const recorded = readDecisions(flags.campaignDir).reverse().find((d) => d.text === record.text && d.answer === answer && d.date === record.date);
    const current = recorded?.id ?? decision.id;
    noteShownIds(flags.campaignDir, [{ id: current, question: decision.question }]);
    const moved = current === decision.id ? '' : ` — recorded as ${current}, not ${decision.id}: another slot's state was merged`;
    if (json) {
      if (moved) process.stderr.write(`Resolved ${current}${moved}\n`);
      for (const note of notes) process.stderr.write(`${note}\n`);
      return published(JSON.stringify({ ...record, ...recorded }, null, 2), true, sent);
    }
    const names = (list: number[]) => list.map((b) => `#${b}`).join(', ');
    const free = decision.blocks.filter((b) => !uncovered.includes(b));
    const unblock = free.length ? `Unblock ${names(free)}` : uncovered.length ? `Still blocked: ${names(uncovered)}` : 'Nothing to unblock';
    const pending = readPendingDecisions(flags.campaignDir).decisions.length;
    return published(`Resolved ${current} → ${answer}. ${unblock} (${pending} still pending)${moved}${notes.map((n) => `\n${n}`).join('')}`, false, sent);
  }

  throw new Error(`Unknown subcommand "${sub ?? ''}". ${USAGE}`);
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const output = runRecord(argv);
    // Only subcommands recording this session's campaign work register it: keep-awake runs after `release` at stop, and ask/decide/rearm only read or re-arm.
    if (REGISTERING_SUBCOMMANDS.includes(argv[0] ?? '')) ensureHeartbeatForCampaign(path.resolve(parseFlags(argv.slice(1)).campaignDir));
    console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
