import * as fs from 'fs';
import * as path from 'path';
import {
  ENUM_SOURCE_MISSING_VALUE_ERROR,
  resolveValidateWorker,
  type ValidateWorkerFn,
} from './lib/worker-json/enum-source.ts';
import { loadManifest, resolveDocsGovernanceActive } from './lib/carry-staged-artifacts.ts';
import { conceptApprovalsFor } from './lib/concept-approval.ts';
import { readJsonFile } from './lib/fs.ts';
import { dispatchVerdict, latestRoute } from './lib/route-artifacts.ts';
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
import { parseFlags } from './lib/argv-flags.ts';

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

  const errors = validate(role, workerJson);
  if (errors.length > 0) {
    printValidationErrors(errors);
    return 1;
  }

  return 0;
}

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
  if (hasCampaignDir !== hasIssue) {
    throw new Error('--campaign-dir and --issue must be passed together');
  }
  let campaignDir: string | null = null;
  let issue: number | null = null;
  if (hasCampaignDir && hasIssue) {
    const rawDir = flags['campaign-dir'];
    const rawIssue = flags.issue;
    if (typeof rawDir !== 'string' || rawDir.trim() === '') {
      throw new Error('--campaign-dir requires an absolute directory containing config.json');
    }
    if (!path.isAbsolute(rawDir) || !fs.existsSync(path.join(rawDir, 'config.json'))) {
      throw new Error(`--campaign-dir must be an absolute directory containing config.json: ${rawDir}`);
    }
    const parsedIssue = typeof rawIssue === 'string' && /^\d+$/.test(rawIssue) ? Number(rawIssue) : NaN;
    if (!Number.isInteger(parsedIssue) || parsedIssue <= 0) {
      throw new Error(`--issue must be a positive integer, got ${JSON.stringify(rawIssue)}`);
    }
    campaignDir = rawDir;
    issue = parsedIssue;
  }

  return {
    hook: flags.hook === true,
    role: typeof flags.role === 'string' ? (flags.role as Role) : null,
    file: typeof flags.file === 'string' ? flags.file : null,
    json: typeof flags.json === 'string' ? flags.json : null,
    recoverTranscript: typeof flags['recover-transcript'] === 'string' ? flags['recover-transcript'] : null,
    enumSource: typeof enumSourceRaw === 'string' ? enumSourceRaw : null,
    campaignDir,
    issue,
  };
}

function readOptionalCampaignJson(campaignDir: string, name: string): any {
  const file = path.join(campaignDir, name);
  return fs.existsSync(file) ? readJsonFile(file, file) : null;
}

function hasNonEmptyNote(
  campaignDir: string,
  issue: number,
  kind: 'research' | 'investigation' | 'analysis',
): boolean {
  const file = path.join(campaignDir, 'plans', `issue-${issue}-${kind}.md`);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf-8').trim().length > 0;
}

/**
 * Re-evaluates `dispatchVerdict` independently from campaign state on `implementer` returns
 * that claim completion or a PR, refusing unapproved dispatches (V-AUTO-03).
 */
export function reverifyDispatch(campaignDir: string, issue: number, payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return [];
  const data = payload as Record<string, unknown>;
  const claimsCompletion = data.status === 'complete' || ('pr_number' in data && data.pr_number !== undefined);
  if (!claimsCompletion) return [];

  const docsGovernance = resolveDocsGovernanceActive(path.join(campaignDir, 'config.json'));
  const route = latestRoute(
    readOptionalCampaignJson(campaignDir, 'findings-ledger.json'),
    readOptionalCampaignJson(campaignDir, 'queue.json'),
    issue,
  );
  const manifest = docsGovernance ? loadManifest(path.join(campaignDir, 'staged', String(issue), 'manifest.json')) : null;
  const investigatorNotes = {
    research: hasNonEmptyNote(campaignDir, issue, 'research'),
    investigation: hasNonEmptyNote(campaignDir, issue, 'investigation'),
    analysis: hasNonEmptyNote(campaignDir, issue, 'analysis'),
  };
  const approvals = conceptApprovalsFor(campaignDir, issue);
  const verdict = dispatchVerdict({ route, manifest, docsGovernance, investigatorNotes, approvals, issue });
  return verdict.ok ? [] : verdict.reasons.map((r) => `V-AUTO-03: issue #${issue} dispatch refused: ${r}`);
}

type DispatchCheck = { campaignDir: string | null; issue: number | null };

function runCli(validate: ValidateWorkerFn, role: Role, payload: unknown, dispatch: DispatchCheck): number {
  const errors = validate(role, payload);
  if (role === 'implementer' && dispatch.campaignDir !== null && dispatch.issue !== null) {
    errors.push(...reverifyDispatch(dispatch.campaignDir, dispatch.issue, payload));
  }
  if (errors.length > 0) {
    printValidationErrors(errors);
    return 1;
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

  const errors = validate(role, workerJson);
  if (role === 'implementer' && dispatch.campaignDir !== null && dispatch.issue !== null) {
    errors.push(...reverifyDispatch(dispatch.campaignDir, dispatch.issue, workerJson));
  }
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
  const { hook, role, file, json, recoverTranscript, enumSource, campaignDir, issue } = args;
  const dispatch: DispatchCheck = { campaignDir, issue };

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
        '       bun run scripts/validate-worker-json.ts --role <planner|implementer|reviewer|router|investigator|hunter> (--file <path> | --json <string>) [--campaign-dir <abs .blackhole> --issue <N>]\n' +
        '       bun run scripts/validate-worker-json.ts --role <role> --recover-transcript <path> [--campaign-dir <abs .blackhole> --issue <N>]\n' +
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

  process.exit(runCli(validate, role, payload, dispatch));
}

if (import.meta.main) {
  main();
}
