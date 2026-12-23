import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { AGENT_NAMES } from './lib/build/facts.ts';
import {
  THINKING_LEVELS,
  buildWorkerCommand,
  isAgentRole,
  isThinkingLevel,
  resolveAgentFile,
} from './lib/unharnessed-worker.ts';

// Starts one Blackhole worker as a headless Unharnessed child session (claude-code-native.md
// § Unharnessed). The orchestrator runs it in the background from its REPL:
//
//   h = bash('bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/unharnessed-worker.ts --role implementer '
//            '--cwd ../wt-42 --prompt-file .blackhole/.tmp/spawn-42.md --out .blackhole/.tmp/result-42.md',
//            timeout=None)
//
// and ends its turn; the harness notifies it when the worker exits. The worker's final message is
// written to --out (and echoed to stdout), so the barrier reads the result from disk.
// Exit: the child's exit code; 2 on bad usage or a missing agent file / prompt.

const USAGE =
  'usage: unharnessed-worker.ts --role <' + AGENT_NAMES.join('|') + '> (--prompt <text> | --prompt-file <path>) ' +
  '[--cwd <dir>] [--model <provider/id>] [--thinking <' + THINKING_LEVELS.join('|') + '>] [--out <file>] ' +
  '[--plugin-root <dir>] [--keep-session] [--dry-run]';

const fail = (message: string): never => {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
};

const main = async () => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['role', 'prompt', 'prompt-file', 'cwd', 'model', 'thinking', 'out', 'plugin-root', 'keep-session', 'dry-run']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const dryRun = booleanFlag(flags, 'dry-run', fail);
  if (!isAgentRole(flags.role)) fail(`--role must be one of ${AGENT_NAMES.join(', ')}`);
  const role = flags.role as Parameters<typeof resolveAgentFile>[1];
  if (flags.thinking !== undefined && !isThinkingLevel(flags.thinking)) fail(`--thinking must be one of ${THINKING_LEVELS.join(', ')}`);
  for (const key of ['prompt', 'prompt-file', 'cwd', 'model', 'out', 'plugin-root']) {
    if (flags[key] === true) fail(`--${key} needs a value`);
  }

  let prompt: string;
  if (typeof flags.prompt === 'string' && typeof flags['prompt-file'] === 'string') fail('pass --prompt or --prompt-file, not both');
  if (typeof flags['prompt-file'] === 'string') {
    try {
      prompt = fs.readFileSync(flags['prompt-file'], 'utf8');
    } catch (err) {
      fail(`cannot read --prompt-file: ${(err as Error).message}`);
    }
  } else if (typeof flags.prompt === 'string') {
    prompt = flags.prompt;
  } else {
    fail('missing --prompt or --prompt-file');
  }
  if (!prompt!.trim()) fail('the prompt is empty');

  const pluginRoot = path.resolve(
    (flags['plugin-root'] as string | undefined) || process.env.BLACKHOLE_PLUGIN_ROOT || path.join(import.meta.dir, '..'),
  );
  const agentPath = resolveAgentFile(pluginRoot, role);
  if (!agentPath) fail(`no ${role}.md agent file under ${pluginRoot} (looked in agents/, .cursor/agents/, .claude/agents/)`);
  const cwd = path.resolve((flags.cwd as string | undefined) ?? process.cwd());
  if (!fs.existsSync(cwd)) fail(`--cwd does not exist: ${cwd}`);

  const command = buildWorkerCommand({
    role,
    pluginRoot,
    agentFile: fs.readFileSync(agentPath!, 'utf8'),
    prompt: prompt!,
    cwd,
    model: flags.model as string | undefined,
    thinking: flags.thinking as Parameters<typeof buildWorkerCommand>[0]['thinking'],
    keepSession: flags['keep-session'] === true,
    bin: process.env.UNHARNESSED_BIN || undefined,
  });

  if (dryRun) {
    console.log(JSON.stringify({ ...command, agentFile: agentPath }, null, 2));
    return;
  }

  const out = typeof flags.out === 'string' ? path.resolve(flags.out) : null;
  if (out) fs.mkdirSync(path.dirname(out), { recursive: true });
  const chunks: Buffer[] = [];
  const child = spawn(command.bin, command.args, {
    cwd,
    env: { ...process.env, ...command.env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  child.stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    process.stdout.write(chunk);
  });
  const code: number = await new Promise((resolve) => {
    child.on('error', (err) => {
      console.error(`cannot start ${command.bin}: ${err.message} (set UNHARNESSED_BIN or put unharnessed on PATH)`);
      resolve(2);
    });
    child.on('close', (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
  });
  if (out) fs.writeFileSync(out, Buffer.concat(chunks));
  process.exit(code);
};

await main();
