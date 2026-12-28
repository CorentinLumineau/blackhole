import * as path from 'path';
import type { HookInput } from './validate-worker-json';
import { STATUS_COMMAND } from './lib/campaign-status/cli.ts';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags } from './lib/argv-flags.ts';
import { evaluateResumeHook } from './lib/resume-signal/evaluate.ts';

export type { CampaignAgent } from './lib/resume-signal/barrier.ts';
export type {
  ResumeHookResult,
  ResumeReason,
  ResumeRequest,
} from './lib/resume-signal/request-store.ts';

export {
  checkpointInFlightWorkersNonEmpty,
  checkpointReadySetNonEmpty,
  detectStaleBarrier,
  hasWorkRemaining,
  resolveCampaignAgent,
  workerArtifactsSatisfyGate,
} from './lib/resume-signal/barrier.ts';

export {
  buildDedupeKey,
  buildResumeRequest,
  mergeResumeRequest,
  readResumeRequest,
  writeResumeRequestAtomic,
} from './lib/resume-signal/request-store.ts';

export { evaluateResumeHook } from './lib/resume-signal/evaluate.ts';

export const DOORBELL_MESSAGE = `Blackhole: pending resume-request.json. Run coordinator turn flow — ${STATUS_COMMAND} (full dashboard), then resume orchestrator with interrupt:false if an issue can still progress without the owner. Ack resume-request.json after resume.`;

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

async function runHook(campaignDir: string): Promise<number> {
  try {
    let raw: string;
    try {
      raw = await readStdin();
    } catch (error) {
      console.error(`resume hook stdin read failed: ${formatError(error)}`);
      return 0;
    }

    if (!raw.trim()) {
      return 0;
    }

    let input: HookInput;
    try {
      input = JSON.parse(raw) as HookInput;
    } catch (error) {
      console.error(`resume hook stdin JSON parse failed: ${formatError(error)}`);
      return 0;
    }

    const result = evaluateResumeHook(input, campaignDir);
    if (result.action === 'file_and_doorbell') {
      console.log(JSON.stringify({ followup_message: DOORBELL_MESSAGE }));
    }

    return 0;
  } catch (error) {
    console.error(`resume hook error: ${formatError(error)}`);
    return 0;
  }
}

function parseCliArgs(argv: string[]) {
  const flags = parseFlags(argv);
  return {
    hook: flags.hook === true,
    campaignDir: typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : null,
    inputFile: typeof flags.input === 'string' ? flags.input : null,
  };
}

async function main() {
  // Project root is the working directory: the script may run from an installed plugin copy.
  const root = process.cwd();
  const argv = process.argv.slice(2);
  const { hook, campaignDir, inputFile } = parseCliArgs(argv);
  const resolvedCampaignDir = campaignDir
    ? path.isAbsolute(campaignDir)
      ? campaignDir
      : path.join(root, campaignDir)
    : path.join(root, '.blackhole');

  if (hook || (argv.length === 0 && !process.stdin.isTTY)) {
    process.exit(await runHook(resolvedCampaignDir));
  }

  if (inputFile) {
    const input = readJsonFile(inputFile, inputFile) as HookInput;
    const result = evaluateResumeHook(input, resolvedCampaignDir);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.error(
    'Usage: bun run scripts/campaign-resume-signal.ts --hook\n' +
      '       bun run scripts/campaign-resume-signal.ts --campaign-dir <path> --input <hook.json>',
  );
  process.exit(1);
}

if (import.meta.main) {
  main();
}
