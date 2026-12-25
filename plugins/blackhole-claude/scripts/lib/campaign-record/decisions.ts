import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import {
  addDecision,
  addScopeEntry,
  isAffirmativeAnswer,
  readDecisions,
  readScopeEntries,
  writeDecisionsFile,
  writeJsonAtomic,
} from '../campaign-status/record.ts';
import { parseParkJson, parseResolveJson } from '../campaign-status/record-json.ts';
import { isDesignApproval, isTwinAsk, questionOf, shareItem } from '../concept-approval.ts';
import {
  addPendingDecision,
  askOrPark,
  isNotedFor,
  noteShownIds,
  noteShownIdsLocked,
  readPendingDecisions,
  readShownIds,
  resolvePendingDecision,
  sameOptions,
  withDecisionsLock,
  writePendingDecisions,
  type PendingDecision,
} from '../campaign-status/pending-decisions.ts';
import { type PublishResult } from '../campaign-status/decide-round.ts';
import { SCOPE_KINDS, type OwnerDecision, type ScopeEntry, type ScopeKind } from '../campaign-status/types.ts';
import { dateOf, jsonInObject, parseOptions, parseRefs, readConfig, requireText, USAGE, type Flags } from './flags.ts';
import { mergesOtherSlots, published, type Publisher } from './publish.ts';
import { conceptApprovalsForResolve, designTargets, parkWaitingDesigns } from './design-gates.ts';

export { conceptApprovalsForResolve, designTargets, parkWaitingDesigns };

type PendingDecisionsFile = ReturnType<typeof readPendingDecisions>;

type LateResolveResult = { late: OwnerDecision; priorAnswer: string | undefined; twins: string[] };
type NormalResolveResult = { decision: PendingDecision; record: OwnerDecision; notes: string[]; uncovered: number[] };

function buildScopeEntry(flags: Flags, now: Date): ScopeEntry {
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
  return entry;
}

export function handleScope(flags: Flags, now: Date): string {
  const entry = buildScopeEntry(flags, now);
  const configPath = path.join(flags.campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`${configPath} is absent: the launch configuration gate writes it first.`);
  const config = readJsonFile(configPath, configPath) as Record<string, unknown> & { campaign_scope?: { entries?: unknown } };
  const entries = addScopeEntry(readScopeEntries(config), entry);
  writeJsonAtomic(configPath, { ...config, campaign_scope: { ...(config.campaign_scope ?? {}), entries } });
  return `Scope: ${entry.kind.replace(/_/g, ' ')} — ${entry.text} (${entries.length} entries)`;
}

export function handleDecision(flags: Flags, now: Date, publish: Publisher): string {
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

function parkFieldsFromFlags(flags: Flags): Omit<PendingDecision, 'id' | 'created_at'> {
  const options = parseOptions(flags.options);
  const recommended = options.findIndex((o) => o.label === flags.recommended?.trim());
  if (recommended < 0) throw new Error(`--recommended must name one of the options (${options.map((o) => o.label).join(', ')}).`);
  return {
    question: requireText(flags.question, '--question'),
    options,
    recommended,
    ...(flags.evidence?.trim() ? { evidence: flags.evidence.trim() } : {}),
    blocks: parseRefs(flags.refs) ?? [],
    ...(flags.gate?.trim() ? { gate: flags.gate.trim() } : {}),
  };
}

function noteParkShown(campaignDir: string, current: PendingDecision): string | undefined {
  return withDecisionsLock(campaignDir, () => {
    const told = readShownIds(campaignDir)[current.id];
    if (told !== undefined && told !== current.question) return told;
    noteShownIdsLocked(campaignDir, [current]);
    return undefined;
  });
}

function formatParkResult(campaignDir: string, decision: PendingDecision, json: boolean, sent: PublishResult): string {
  const after = readPendingDecisions(campaignDir);
  const current = after.decisions.find((d) => d.question === decision.question && sameOptions(d.options, decision.options));
  if (!current) {
    if (json) return published(JSON.stringify({ parked: false, question: decision.question }, null, 2), true, sent);
    return published(`Not parked: "${decision.question}" was answered by another slot (owner-decisions.json).`, false, sent);
  }
  const toldFor = noteParkShown(campaignDir, current);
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

export function handlePark(flags: Flags, now: Date, readInput: (src: string) => string, publish: Publisher): string {
  const json = jsonInObject(flags, readInput);
  let fields: Omit<PendingDecision, 'id' | 'created_at'> = json ? parseParkJson(json) : parkFieldsFromFlags(flags);
  const hashes = Object.fromEntries(designTargets(flags.campaignDir, fields).filter((t) => t.bodyHash).map((t) => [String(t.issue), t.bodyHash]));
  if (Object.keys(hashes).length) fields = { ...fields, body_hashes: hashes };
  const decision = withDecisionsLock(flags.campaignDir, () => {
    const added = addPendingDecision(readPendingDecisions(flags.campaignDir), { ...fields, created_at: now.toISOString() });
    writePendingDecisions(flags.campaignDir, added.file);
    return added.decision;
  });
  const sent = publish(flags.campaignDir, `chore(state): park ${decision.id}`);
  return formatParkResult(flags.campaignDir, decision, Boolean(json), sent);
}

export function handleAsk(flags: Flags): string {
  return askOrPark(readConfig(flags.campaignDir), { ownerGated: flags.ownerGated });
}

function movedIdError(id: string, meant: string, held: PendingDecision | undefined, elsewhere: PendingDecision | undefined): string {
  const where = elsewhere ? `that question is now ${elsewhere.id}` : 'that question is no longer parked';
  const current = held ? `, and ${id} names "${held.question}"` : '';
  return `${id} no longer means "${meant}": ${where}${current}. Nothing recorded; \`decide\` lists the current ids.`;
}

function assertResolveTarget(campaignDir: string, synced: PendingDecisionsFile, id: string, shown: string | undefined): { held: PendingDecision | undefined; meant: string | undefined } {
  const held = synced.decisions.find((d) => d.id === id);
  const meant = shown !== undefined && shown === held?.question ? (readShownIds(campaignDir)[id] ?? shown) : shown;
  const elsewhere = meant === undefined ? undefined : synced.decisions.find((d) => d.id !== id && isNotedFor(meant, d.question));
  if (meant !== undefined && held?.question !== meant && (held || elsewhere)) {
    throw new Error(movedIdError(id, meant, held, elsewhere));
  }
  return { held, meant };
}

function buildLateRefusal(prior: OwnerDecision, id: string, answer: string, date: string, question: string): OwnerDecision {
  return {
    date,
    text: `${question} → ${answer}`,
    ...(prior.refs ? { refs: prior.refs } : {}),
    ...(prior.body_hashes ? { body_hashes: prior.body_hashes } : {}),
    ...(prior.evidence !== undefined ? { evidence: prior.evidence } : {}),
    ...(prior.renumbered_from ? { renumbered_from: prior.renumbered_from } : {}),
    id,
    answer,
  };
}

function resolveAlreadyAnswered(campaignDir: string, id: string, answer: string, date: string, meant: string | undefined): LateResolveResult | null {
  const answered = readDecisions(campaignDir, true).filter((d) => d.answer !== undefined);
  const prior = answered.filter((d) => d.id === id).at(-1);
  if (!prior) {
    const movedOn = answered.filter((d) => d.renumbered_from?.includes(id));
    if (!movedOn.length) return null;
    const current = new Set(movedOn.map((d) => `${d.id} ("${questionOf(d)}", answered "${d.answer}")`));
    throw new Error(`No pending decision ${id}: a merge moved it, and it may now be ${[...current].join(' or ')}. Nothing recorded; give a refusal by the current id (\`decide\` lists the parked ones).`);
  }
  const question = questionOf(prior) ?? prior.text;
  const approves = prior.concept_approval ? isDesignApproval : isAffirmativeAnswer;
  if (approves(answer) || (meant !== undefined && !isNotedFor(meant, question))) {
    throw new Error(`No pending decision ${id}: it was already answered "${prior.answer}" ("${question}"). Nothing recorded.`);
  }
  const late = buildLateRefusal(prior, id, answer, date, question);
  const decisions = addDecision(readDecisions(campaignDir, true), late);
  writeDecisionsFile(campaignDir, decisions);
  const isTwin = (d: OwnerDecision): boolean => isTwinAsk({ ...late, question }, { ...d, question: questionOf(d) }) && shareItem(d.refs, late.refs);
  const twins = [
    ...new Set(
      decisions
        .filter((d) => isTwin(d) && approves(d.answer ?? '') && d.date <= late.date)
        .map((d) => d.id)
        .filter((x): x is string => x !== undefined),
    ),
  ];
  return { late, priorAnswer: prior.answer, twins };
}

function resolveInLock(campaignDir: string, id: string, answer: string, date: string, shown: string | undefined): LateResolveResult | NormalResolveResult {
  const synced = readPendingDecisions(campaignDir);
  const { held, meant } = assertResolveTarget(campaignDir, synced, id, shown);
  if (!held) {
    const lateResult = resolveAlreadyAnswered(campaignDir, id, answer, date, meant);
    if (lateResult) return lateResult;
  }
  const { file, decision } = resolvePendingDecision(synced, id);
  const { approvals, notes, held: uncovered } = conceptApprovalsForResolve(campaignDir, decision, answer);
  const record: OwnerDecision = {
    date,
    text: `${decision.question} → ${answer}`,
    ...(decision.blocks.length ? { refs: decision.blocks } : {}),
    ...(approvals[0] ? { concept_approval: approvals[0] } : {}),
    ...(decision.body_hashes ? { body_hashes: decision.body_hashes } : {}),
    evidence: decision.evidence ?? '',
    ...(decision.renumbered_from ? { renumbered_from: decision.renumbered_from } : {}),
    id: decision.id,
    answer,
  };
  const rows = [record, ...approvals.slice(1).map((approval) => ({ ...record, concept_approval: approval }))];
  writeDecisionsFile(campaignDir, rows.reduce(addDecision, readDecisions(campaignDir, true)));
  writePendingDecisions(campaignDir, file, true);
  return { decision, record, notes, uncovered };
}

function formatNormalResolve(campaignDir: string, written: NormalResolveResult, answer: string, json: boolean, sent: PublishResult): string {
  const { decision, record, notes, uncovered } = written;
  const recorded = readDecisions(campaignDir).reverse().find((d) => d.text === record.text && d.answer === answer && d.date === record.date);
  const current = recorded?.id ?? decision.id;
  noteShownIds(campaignDir, [{ id: current, question: decision.question }]);
  const moved = current === decision.id ? '' : ` — recorded as ${current}, not ${decision.id}: another slot's state was merged`;
  if (json) {
    if (moved) process.stderr.write(`Resolved ${current}${moved}\n`);
    for (const note of notes) process.stderr.write(`${note}\n`);
    return published(JSON.stringify({ ...record, ...recorded }, null, 2), true, sent);
  }
  const names = (list: number[]) => list.map((b) => `#${b}`).join(', ');
  const free = decision.blocks.filter((b) => !uncovered.includes(b));
  const unblock = free.length ? `Unblock ${names(free)}` : uncovered.length ? `Still blocked: ${names(uncovered)}` : 'Nothing to unblock';
  const pending = readPendingDecisions(campaignDir).decisions.length;
  return published(`Resolved ${current} → ${answer}. ${unblock} (${pending} still pending)${moved}${notes.map((n) => `\n${n}`).join('')}`, false, sent);
}

function formatLateResolve(id: string, answer: string, written: LateResolveResult, json: boolean, sent: PublishResult): string {
  if (json) return published(JSON.stringify(written.late, null, 2), true, sent);
  const twinNote = written.twins.length ? ` It also counts against ${written.twins.join(', ')}, the same question asked for another reason.` : '';
  return published(`Recorded ${id} → ${answer}. It was already answered "${written.priorAnswer}".${twinNote}`, false, sent);
}

export function handleResolve(flags: Flags, now: Date, readInput: (src: string) => string, publish: Publisher): string {
  const json = jsonInObject(flags, readInput);
  const input = json ? parseResolveJson(json) : undefined;
  const answer = input ? input.answer : requireText(flags.answer, '--answer');
  const id = input ? input.id : requireText(flags.id, '--id');
  const shown = readShownIds(flags.campaignDir)[id] ?? readPendingDecisions(flags.campaignDir).decisions.find((d) => d.id === id)?.question;
  if (mergesOtherSlots(flags.campaignDir)) publish(flags.campaignDir, `chore(state): sync before resolve ${id}`);
  const resolveDate = dateOf(input ? { ...flags, date: input.date } : flags, now);
  const written = withDecisionsLock(flags.campaignDir, () => resolveInLock(flags.campaignDir, id, answer, resolveDate, shown));
  if ('late' in written) {
    return formatLateResolve(id, answer, written, Boolean(json), publish(flags.campaignDir, `chore(state): resolve ${id}`));
  }
  const sent = publish(flags.campaignDir, `chore(state): resolve ${written.decision.id}`);
  return formatNormalResolve(flags.campaignDir, written, answer, Boolean(json), sent);
}
