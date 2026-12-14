import * as fs from 'fs';
import * as path from 'path';
import { AGENT_NAMES } from './build/facts.ts';

// Unharnessed fan-out (claude-code-native.md § Unharnessed). Unharnessed gives the agent one tool,
// a persistent Python REPL whose `bash()` starts background commands and notifies the session
// when one ends. It has no subagent tool, so a campaign worker is a headless child session:
// `unharnessed -p` run in the issue worktree with the role's agent file appended to its system
// prompt. This module builds that command; `scripts/unharnessed-worker.ts` runs it.

export type AgentRole = (typeof AGENT_NAMES)[number];

/** Unharnessed `--thinking` levels, cheapest first. */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const isAgentRole = (value: unknown): value is AgentRole =>
  typeof value === 'string' && (AGENT_NAMES as readonly string[]).includes(value);

export const isThinkingLevel = (value: unknown): value is ThinkingLevel =>
  typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value);

/** Where a plugin root keeps the agent files, in lookup order (root/skills.sh, Claude bundle, Cursor, Claude native). */
export const AGENT_DIR_CANDIDATES = ['agents', '.cursor/agents', '.claude/agents'] as const;

/** The role's agent file under `pluginRoot`, or `null` when no layout carries it. */
export const resolveAgentFile = (pluginRoot: string, role: AgentRole): string | null => {
  for (const dir of AGENT_DIR_CANDIDATES) {
    const file = path.join(pluginRoot, dir, `${role}.md`);
    if (fs.existsSync(file)) return file;
  }
  return null;
};

/** Splits YAML frontmatter from an agent file; the body is what the child session gets. */
export const splitFrontmatter = (content: string): { frontmatter: Record<string, string>; body: string } => {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { frontmatter: {}, body: content };
  const frontmatter: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) frontmatter[kv[1]] = kv[2].trim();
  }
  return { frontmatter, body: content.slice(match[0].length) };
};

/** Maps an agent's frontmatter `effort` (low | medium | high | max) to a `--thinking` level. */
export const thinkingForEffort = (effort: string | undefined): ThinkingLevel | null =>
  isThinkingLevel(effort) ? effort : null;

export type WorkerSpec = {
  role: AgentRole;
  pluginRoot: string;
  /** The agent file's content (frontmatter included). */
  agentFile: string;
  /** The task prompt the orchestrator built for this spawn (campaign-prompt.md / worker-schemas.md). */
  prompt: string;
  cwd: string;
  model?: string;
  thinking?: ThinkingLevel;
  /** Keep the child's session log (`unharnessed -r` can reopen it); off by default. */
  keepSession?: boolean;
  bin?: string;
};

export type WorkerCommand = { bin: string; args: string[]; env: Record<string, string> };

/**
 * The preamble every worker reads first: which harness it runs on, where the plugin lives, and
 * what replaces the subagent primitives its agent file names.
 */
export const workerPreamble = (role: AgentRole, pluginRoot: string, readOnly: boolean): string =>
  [
    `# Blackhole worker on Unharnessed (${role})`,
    '',
    `You are the Blackhole \`${role}\` worker, running as a headless Unharnessed child session started by the campaign orchestrator.`,
    `Plugin root: \`${pluginRoot}\` (also exported as \`BLACKHOLE_PLUGIN_ROOT\`). Resolve every Blackhole path your instructions cite`,
    '(`references/`, `rules/`, `skills/`, `agents/`, `scripts/`) against it; run scripts as `bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/<name>.ts`.',
    'Your tools are the Python REPL and its `bash()` function: read, search and edit files through them.',
    'Nobody reads this session: never ask the user a question; return the blocker in your result instead.',
    'You cannot spawn subagents; do your role\'s work yourself.',
    readOnly
      ? 'Your role is read-only: do not create, edit or delete files outside the paths your instructions explicitly allow.'
      : 'Write only inside the worktree and the paths your instructions name.',
    'End with your role\'s result exactly as your instructions specify (the JSON return schema): the orchestrator parses your final message.',
  ].join('\n');

/** Builds the `unharnessed -p` command for one worker. Pure: no I/O. */
export const buildWorkerCommand = (spec: WorkerSpec): WorkerCommand => {
  const { frontmatter, body } = splitFrontmatter(spec.agentFile);
  const disallowed = frontmatter.disallowedTools ?? '';
  const readOnly = /\bWrite\b/.test(disallowed) && /\bEdit\b/.test(disallowed);
  const systemAppend = `${workerPreamble(spec.role, spec.pluginRoot, readOnly)}\n\n${body.trim()}\n`;
  const thinking = spec.thinking ?? thinkingForEffort(frontmatter.effort);
  const args = ['-p', '--cwd', spec.cwd];
  if (!spec.keepSession) args.push('--no-session');
  if (spec.model) args.push('--model', spec.model);
  if (thinking) args.push('--thinking', thinking);
  args.push('--append-system-prompt', systemAppend, '--', spec.prompt);
  return {
    bin: spec.bin ?? 'unharnessed',
    args,
    env: { BLACKHOLE_PLUGIN_ROOT: spec.pluginRoot, BLACKHOLE_WORKER_ROLE: spec.role },
  };
};
