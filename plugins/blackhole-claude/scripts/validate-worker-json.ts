import * as fs from 'fs';
import * as path from 'path';
import {
  ENUM_SOURCE_MISSING_VALUE_ERROR,
  resolveValidateWorker,
  type ValidateWorkerFn,
} from './lib/worker-json/enum-source.ts';
import { evaluateCampaignDispatch } from './lib/route-artifacts.ts';
import { extractWorkerJson, parseJsonObject } from './lib/worker-json/extract.ts';
import { resolveRole } from './lib/worker-json/resolve-role.ts';
import {
  extractLastAssistantText,
  extractLastHandbackMessage,
  readTranscriptTail,
  transcriptReturnCandidates,
} from './lib/worker-json/transcript.ts';
import type { HookInput, Role } from './lib/worker-json/types.ts';
import { extractFromHookInput, validateWorker } from './lib/worker-json/validate.ts';
import { buildPartialBrief, buildPartialFlushNotes, partialFlushStatus } from './lib/worker-json/partial-ingest.ts';
import { formatReformulationComment, postsReformulation, type Reformulation } from './lib/reformulation-surface.ts';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { criticReturnErrors } from './lib/plan-critic.ts';
import { readReceiptFile, receiptBindsRole, receiptHolds, roleMayBeBound, unitKeys } from './lib/wave-receipt.ts';

export type { HookInput, Role } from './lib/worker-json/types.ts';
export type { ValidateWorkerFn } from './lib/worker-json/enum-source.ts';
export {
  extractFromHookInput,
  extractLastAssistantText,
  extractLastHandbackMessage,
  extractWorkerJson,
  readTranscriptTail,
  resolveRole,
  resolveValidateWorker,
  validateWorker,
};

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function printValidationErrors(errors: string[]) {
  for (const error of errors) {
    console.error(error);
  }
}

/** A `planner` return is either a plan or a critic's return, which has a contract of its own. */
export const returnErrors = (validate: ValidateWorkerFn, role: Role, payload: unknown): string[] =>
  (role === 'planner' ? criticReturnErrors(payload) : null) ?? validate(role, payload);

async function runHook(validate: ValidateWorkerFn): Promise<number> {
  let raw: string;
  try {
    raw = await readStdin();
  } catch (error) {
    console.error(`hook stdin read failed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  if (!raw.trim()) {
    console.error('hook stdin: empty payload');
    return 2;
  }

  let input: HookInput;
  try {
    input = JSON.parse(raw) as HookInput;
  } catch (error) {
    console.error(`hook stdin JSON parse failed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  if (input.status === 'error' || input.status === 'aborted') {
    return 0;
  }

  const role = resolveRole(input);
  if (!role) {
    return 0;
  }

  let workerJson: unknown;
  try {
    workerJson = extractFromHookInput(input);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const errors = returnErrors(validate, role, workerJson);
  if (errors.length > 0) {
    printValidationErrors(errors);
    return 1;
  }

  return 0;
}

type PartialReturn = { phase_reached: string; partial_result: { branch: string | null; worktree_disposition: string; work_done: string; work_remaining: string } };

/** What `--print <name>` writes for a valid return: the text a playbook step posts or records as it is. Null when the return has no such part. */
const PRINTS: Record<string, (payload: Record<string, unknown>) => string | null> = {
  'reformulation-comment': (payload) =>
    postsReformulation(payload) ? `<!-- blackhole:reformulation -->\n${formatReformulationComment(payload.reformulation as Reformulation)}` : null,
  'partial-notes': (payload) => {
    if (payload.status !== 'partial') return null;
    const { phase_reached, partial_result: result } = payload as PartialReturn;
    return buildPartialFlushNotes(phase_reached, result.branch, result.worktree_disposition);
  },
  'partial-brief': (payload) => {
    if (payload.status !== 'partial') return null;
    const { work_done, work_remaining } = (payload as PartialReturn).partial_result;
    return buildPartialBrief(work_done, work_remaining);
  },
  'partial-status': (payload) => (payload.status === 'partial' ? partialFlushStatus((payload as PartialReturn).partial_result.worktree_disposition) : null),
};

function parseCliArgs(argv: string[]) {
  const flags = parseFlags(argv);

  // A flag whose value never arrived (bare trailing `--enum-source`, or immediately followed by
  // another flag name) must not be indistinguishable from a run that never named a tree at all
  // — falling through to the local enums would accept-or-reject against the wrong tree while
  // reporting nothing about the unusable flag. An explicit empty string (`''`) is rejected the
  // same way.
  const enumSourceRaw = flags['enum-source'];
  if (enumSourceRaw === true || enumSourceRaw === '') {
    throw new Error(ENUM_SOURCE_MISSING_VALUE_ERROR);
  }

  const hasCampaignDir = 'campaign-dir' in flags;
  const hasIssue = 'issue' in flags;
  const hasReceipt = 'receipt' in flags;
  if (hasReceipt && !hasIssue) {
    throw new Error('--receipt requires --issue');
  }
  // `--issue` alone is a receipt check; otherwise the dispatch re-verification needs both.
  if (hasCampaignDir !== hasIssue && !(hasReceipt && hasIssue)) {
    throw new Error('--campaign-dir and --issue must be passed together');
  }
  let campaignDir: string | null = null;
  let issue: number | null = null;
  let receipt: string | null = null;
  if (hasCampaignDir) {
    const rawDir = flags['campaign-dir'];
    if (typeof rawDir !== 'string' || rawDir.trim() === '') {
      throw new Error('--campaign-dir requires an absolute directory containing config.json');
    }
    if (!path.isAbsolute(rawDir) || !fs.existsSync(path.join(rawDir, 'config.json'))) {
      throw new Error(`--campaign-dir must be an absolute directory containing config.json: ${rawDir}`);
    }
    campaignDir = rawDir;
  }
  if (hasIssue) {
    const rawIssue = flags.issue;
    const parsedIssue = typeof rawIssue === 'string' && /^\d+$/.test(rawIssue) ? Number(rawIssue) : NaN;
    if (!Number.isInteger(parsedIssue) || parsedIssue <= 0) {
      throw new Error(`--issue must be a positive integer, got ${JSON.stringify(rawIssue)}`);
    }
    issue = parsedIssue;
  }
  if (hasReceipt) {
    const rawReceipt = flags.receipt;
    if (typeof rawReceipt !== 'string' || !path.isAbsolute(rawReceipt)) {
      throw new Error('--receipt requires the absolute path of a campaign dir wave-receipt.json');
    }
    receipt = rawReceipt;
  }

  const print = flags.print;
  if (print !== undefined && (typeof print !== 'string' || !Object.hasOwn(PRINTS, print))) {
    throw new Error(`--print must be one of ${Object.keys(PRINTS).join(', ')}`);
  }
  if (print !== undefined && !('file' in flags) && !('json' in flags)) {
    throw new Error('--print requires --file or --json');
  }

  return {
    print: print ?? null,
    hook: flags.hook === true,
    role: typeof flags.role === 'string' ? (flags.role as Role) : null,
    file: typeof flags.file === 'string' ? flags.file : null,
    json: typeof flags.json === 'string' ? flags.json : null,
    recoverTranscript: typeof flags['recover-transcript'] === 'string' ? flags['recover-transcript'] : null,
    enumSource: typeof enumSourceRaw === 'string' ? enumSourceRaw : null,
    campaignDir,
    issue,
    receipt,
  };
}

/**
 * Re-evaluates `dispatchVerdict` independently from campaign state on `implementer` returns
 * that claim completion or a PR, refusing unapproved dispatches (V-AUTO-03).
 */
export function reverifyDispatch(campaignDir: string, issue: number, payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return [];
  const data = payload as Record<string, unknown>;
  const claimsCompletion = data.status === 'complete' || (data.pr_number !== undefined && data.pr_number !== null);
  if (!claimsCompletion) return [];

  const verdict = evaluateCampaignDispatch(campaignDir, issue);
  return verdict.ok ? [] : verdict.reasons.map((r) => `V-AUTO-03: issue #${issue} dispatch refused: ${r}`);
}

type DispatchCheck = { campaignDir: string | null; issue: number | null; receipt: string | null };

/** Whether `<campaign dir>/queue.json` entry `issue` carries a `dispatch` stamp for `role`: a worker spawned under an earlier wave. */
function readLiveStamp(campaignDir: string | null, issue: number, role: Role): { held: boolean; unread: string | null } {
  if (campaignDir === null) return { held: false, unread: null };
  try {
    const queuePath = path.join(campaignDir, 'queue.json');
    const entry = (readJsonFile(queuePath, queuePath) as { issues?: Record<string, { dispatch?: { role?: unknown } }> }).issues?.[String(issue)];
    return { held: entry?.dispatch?.role === role, unread: null };
  } catch (error) {
    return { held: false, unread: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Refuses a return whose `(role, issue)` the wave receipt does not hold (V-WAVE-02), unless the queue entry still carries a
 * live stamp for that role. Judged for integrity and membership only; the receipt sits in the campaign dir whose keys it names.
 * Only roles `receiptBindsRole` names are bound: router, hunter and an escalation investigator pass untouched.
 */
export function receiptErrors(role: Role, receiptPath: string, issue: number, campaignDir: string | null): string[] {
  if (!roleMayBeBound(role)) return [];
  const result = readReceiptFile(receiptPath);
  const refused = (reason: string): string[] => (role === 'investigator' ? [] : [`V-WAVE-02: issue #${issue} return refused: ${reason}`]);
  if (!result.ok) return refused(result.reason);
  let keys: string[];
  try {
    keys = unitKeys(path.dirname(receiptPath), issue, result.receipt);
  } catch (error) {
    return refused(error instanceof Error ? error.message : String(error));
  }
  if (!receiptBindsRole(result.receipt, keys, role)) return [];
  if (receiptHolds(result.receipt, keys, role)) return [];
  const stamp = readLiveStamp(campaignDir, issue, role);
  if (stamp.held) return [];
  const unread = stamp.unread === null ? '' : `, and a live stamp could not be looked up: ${stamp.unread}`;
  return [`V-WAVE-02: issue #${issue} ${role} return refused: the wave receipt ${receiptPath} holds no ${role} unit for it${unread}`];
}

/** Dispatch re-verification applies to `implementer` returns when a campaign dir and issue were passed; the receipt check to the roles `receiptBindsRole` names when `--receipt` was. */
function dispatchErrors(role: Role, dispatch: DispatchCheck, payload: unknown): string[] {
  const errors: string[] = [];
  if (dispatch.receipt !== null && dispatch.issue !== null) {
    errors.push(...receiptErrors(role, dispatch.receipt, dispatch.issue, dispatch.campaignDir));
  }
  if (role === 'implementer' && dispatch.campaignDir !== null && dispatch.issue !== null) {
    errors.push(...reverifyDispatch(dispatch.campaignDir, dispatch.issue, payload));
  }
  return errors;
}

function runCli(validate: ValidateWorkerFn, role: Role, payload: unknown, dispatch: DispatchCheck, print: string | null): number {
  const errors = returnErrors(validate, role, payload);
  errors.push(...dispatchErrors(role, dispatch, payload));
  if (errors.length > 0) {
    printValidationErrors(errors);
    return 1;
  }
  if (print !== null) {
    const text = PRINTS[print]!(payload as Record<string, unknown>);
    if (text === null) {
      console.error(`--print ${print}: the ${role} return has none`);
      return 1;
    }
    console.log(text);
  }
  return 0;
}

/**
 * Recovers a worker's return JSON from its own persisted Claude Code subagent
 * transcript when the return never reached the orchestrator (`recovery-protocol.md`
 * §10). Fails loudly at every step — a missing transcript, a final turn with
 * neither text nor a `SubagentHandback` call, an unparsable extraction, or a
 * schema-invalid recovered payload are all reported to stderr and exit
 * non-zero, never silently treated as "worker produced nothing".
 */
function runRecoverTranscript(
  validate: ValidateWorkerFn,
  role: Role,
  transcriptPath: string,
  dispatch: DispatchCheck,
): number {
  const tail = readTranscriptTail(transcriptPath);
  if (tail === null) {
    console.error(`transcript not found or unreadable: ${transcriptPath}`);
    return 1;
  }

  // A `SubagentHandback` input in the last assistant turn first (Claude desktop), then that
  // turn's text (Claude Code CLI), then the last handback input of an earlier turn.
  const sources = transcriptReturnCandidates(tail);
  if (sources.length === 0) {
    console.error('no assistant message or SubagentHandback tool call found in transcript');
    return 1;
  }

  let workerJson: unknown = null;
  let lastError = '';
  for (const text of sources) {
    try {
      workerJson = extractWorkerJson(text);
      break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  if (workerJson === null) {
    console.error(lastError);
    return 1;
  }

  const errors = returnErrors(validate, role, workerJson);
  errors.push(...dispatchErrors(role, dispatch, workerJson));
  if (errors.length > 0) {
    printValidationErrors(errors);
    return 1;
  }

  console.log(JSON.stringify(workerJson));
  return 0;
}

async function main() {
  const argv = process.argv.slice(2);

  let args: ReturnType<typeof parseCliArgs>;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const { hook, role, file, json, recoverTranscript, enumSource, campaignDir, issue, receipt, print } = args;
  const dispatch: DispatchCheck = { campaignDir, issue, receipt };

  let validate: ValidateWorkerFn;
  try {
    validate = await resolveValidateWorker(enumSource);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  if (hook || (argv.length === 0 && !process.stdin.isTTY)) {
    process.exit(await runHook(validate));
  }

  if (!role) {
    console.error(
      'Usage: bun run scripts/validate-worker-json.ts --hook\n' +
        '       bun run scripts/validate-worker-json.ts --role <planner|implementer|reviewer|router|investigator|hunter|auditor> (--file <path> | --json <string>) [--campaign-dir <abs .blackhole> --issue <N>] [--receipt <abs wave-receipt.json> --issue <N>]\n' +
        '       bun run scripts/validate-worker-json.ts --role <role> --recover-transcript <path> [--campaign-dir <abs .blackhole> --issue <N>] [--receipt <abs wave-receipt.json> --issue <N>]\n' +
        '       --receipt refuses a return the wave receipt does not hold for (role, issue) (V-WAVE-02); it requires --issue\n' +
        '       --print <reformulation-comment|partial-notes|partial-status|partial-brief> also writes that text of a valid --file or --json return\n' +
        '       add --enum-source <tree root> to any of the above to read the role schema enums\n' +
        '       from that tree instead of this one — role resolution stays local (exit 2 when the\n' +
        '       named tree holds no validator module, or when the flag carries no value)',
    );
    process.exit(1);
  }

  if (recoverTranscript && !file && !json) {
    process.exit(runRecoverTranscript(validate, role, recoverTranscript, dispatch));
  }

  let payload: unknown;
  try {
    if (file) {
      payload = parseJsonObject(fs.readFileSync(file, 'utf-8'), file);
    } else if (json) {
      payload = parseJsonObject(json, '--json');
    } else {
      console.error('CLI mode requires --file or --json');
      process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  process.exit(runCli(validate, role, payload, dispatch, print));
}

if (import.meta.main) {
  main();
}
