import * as os from 'os';
import * as path from 'path';
import { textLength, textMarkdown } from './transcript-parser.ts';

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

const RESULT_KEEP = ['type', 'subtype', 'stop_reason', 'num_turns', 'is_error'] as const;
const SYSTEM_KEEP: Record<string, readonly string[]> = {
  init: ['type', 'subtype', 'model'],
  hook_started: ['type', 'subtype', 'hook_name'],
  hook_response: ['type', 'subtype', 'hook_name'],
};
const USAGE_KEEP = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const;

/** The second part is a run's own temporary directory (`RUN_TMP_PREFIX`). */
const CLAUDE_TMP = /\/tmp\/(?:bh-\w+\/)?claude-\d+/g;
const PLUGIN_PATH = /(?:~|\/[^\s"'`=]*)\/(?:plugins\/blackhole-claude|\.claude\/plugins\/[^\s"'`=]*blackhole)\b/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LAN_HOST = /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.lan\b/gi;
const REMOTE_SLUG = /([:/])[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.git\b/g;
const REMOTE_URL_HOST = /((?:https?|ssh|git):\/\/(?:[^@/\s"\\]+@)?)[^/\s"\\:]+(?=[^\s"\\]*\.git\b)/g;

export class CanaryError extends Error {
  override name = 'CanaryError';
}

export interface ScrubOptions {
  home?: string;
  scratch?: string;
  user?: string;
  repo?: string;
  canaries?: string[];
}

export interface SanitizeOptions extends ScrubOptions {
  keepReport?: boolean;
  keepProse?: boolean;
  keepUsage?: boolean;
}

function replaceAllLiteral(text: string, needle: string, replacement: string): string {
  return needle ? text.split(needle).join(replacement) : text;
}

const jsonInner = (c: string): string => JSON.stringify(c).slice(1, -1);

function safeUsername(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? process.env.USERNAME ?? '';
  }
}

export function checkCanaries(canaries: string[], opts: Required<Pick<ScrubOptions, 'home' | 'scratch' | 'user' | 'repo'>>): void {
  const hostNames = [
    opts.home,
    opts.scratch,
    opts.repo,
    ...new Set([opts.user, (opts.user || '').split('@')[0]].filter((n) => n && n.length >= 3)),
  ].filter(Boolean);
  const emailRe = new RegExp(EMAIL.source);
  const lanHostRe = new RegExp(LAN_HOST.source, 'i');

  for (const c of canaries) {
    const hit = hostNames.find((h) => c.includes(h) || h.includes(c));
    if (hit) {
      throw new CanaryError(
        `canary "${c}" contains or is part of a host detail (${hit.length} chars of home, scratch, repo or login name) and cannot be allowlisted`,
      );
    }
    if (emailRe.test(c)) throw new CanaryError(`canary "${c}" looks like an email address and cannot be allowlisted`);
    if (lanHostRe.test(c)) throw new CanaryError(`canary "${c}" looks like a LAN host and cannot be allowlisted`);
  }
}

export function scrubText(text: string, options: ScrubOptions = {}): string {
  const home = options.home ?? os.homedir();
  const scratch = options.scratch ?? '';
  const user = options.user ?? safeUsername();
  const repo = options.repo ?? DEFAULT_REPO_ROOT;
  const canaries = options.canaries ?? [];

  const forms: Array<[string, string]> = [...canaries]
    .sort((a, b) => b.length - a.length)
    .flatMap((c, i) => {
      const raw: [string, string] = [c, `\uE000${i}\uE001`];
      const esc = jsonInner(c);
      return esc === c ? [raw] : [raw, [esc, `\uE002${i}\uE003`]];
    });

  let out = text;
  for (const [needle, token] of forms) out = replaceAllLiteral(out, needle, token);

  out = replaceAllLiteral(out, scratch, '<scratch>');
  out = replaceAllLiteral(out, repo, '<repo>');
  if (home && repo && repo.startsWith(`${home}/`)) {
    out = replaceAllLiteral(out, `~${repo.slice(home.length)}`, '<repo>');
  }
  out = replaceAllLiteral(out, home, '~');
  if (home) {
    out = replaceAllLiteral(out, home.replace(/[^A-Za-z0-9]/g, '-'), '~');
  }
  out = out
    .replace(REMOTE_SLUG, '$1<redacted>.git')
    .replace(REMOTE_URL_HOST, '$1<redacted>');

  for (const name of new Set([user, (user || '').split('@')[0]])) {
    if (name && name.length >= 3) out = replaceAllLiteral(out, name, '<user>');
  }

  out = out
    .replace(PLUGIN_PATH, '<plugin>')
    .replace(CLAUDE_TMP, '/tmp/claude-<uid>')
    .replace(EMAIL, '<redacted>')
    .replace(LAN_HOST, '<redacted>');

  for (const [needle, token] of forms) out = replaceAllLiteral(out, token, needle);
  return out;
}

/**
 * `scrubText` over every string and key of a JSON value. It runs before serialization: on serialized
 * JSON a pattern can consume the letter of an escape such as `\n` and leave the document unparseable.
 */
export function scrubValue(value: unknown, options: ScrubOptions = {}): unknown {
  if (typeof value === 'string') return scrubText(value, options);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, options));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [scrubText(k, options), scrubValue(v, options)]));
}

function pick(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in obj) out[k] = obj[k];
  }
  return out;
}

function pickNumbers(obj: Record<string, unknown>, keys?: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if ((!keys || keys.includes(k)) && typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

function keepUsageFields(obj: Record<string, unknown>, kept: Record<string, unknown>): void {
  for (const k of ['total_cost_usd', 'duration_ms']) {
    if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) kept[k] = obj[k];
  }
  if (obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)) {
    kept.usage = pickNumbers(obj.usage as Record<string, unknown>, USAGE_KEEP);
  }
  if (obj.modelUsage && typeof obj.modelUsage === 'object' && !Array.isArray(obj.modelUsage)) {
    const mu: Record<string, Record<string, number>> = {};
    for (const [model, v] of Object.entries(obj.modelUsage as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        mu[model] = pickNumbers(v as Record<string, unknown>);
      }
    }
    kept.modelUsage = mu;
  }
}

function reduceRecord(
  obj: Record<string, unknown>,
  opts: { keepReport: boolean; keepProse: boolean; keepUsage: boolean },
): Record<string, unknown> | null {
  if (obj.type === 'assistant') {
    const msg = obj.message as { content?: unknown } | undefined;
    const rawContent = Array.isArray(msg?.content) ? msg.content : [];
    const content = rawContent.flatMap((b) => {
      if (!b || typeof b !== 'object') return [];
      const block = b as Record<string, unknown>;
      if (block.type === 'tool_use') return [pick(block, ['type', 'id', 'name', 'input'])];
      if (block.type === 'text') {
        const md = textMarkdown(block);
        return [
          {
            type: 'text',
            ...(opts.keepProse && typeof block.text === 'string' ? { text: block.text } : {}),
            chars: textLength(block),
            ...(md === null ? {} : { markdown: md }),
          },
        ];
      }
      return [];
    });
    return content.length ? { type: 'assistant', message: { content } } : null;
  }

  if (obj.type === 'user') {
    // Whether a call failed, never what it returned: a tool's output can hold anything the host shows it.
    const msg = obj.message as { content?: unknown } | undefined;
    const content = (Array.isArray(msg?.content) ? msg.content : []).flatMap((b: Record<string, unknown> | null) =>
      b?.type === 'tool_result' && typeof b.tool_use_id === 'string' ? [{ type: 'tool_result', tool_use_id: b.tool_use_id, is_error: b.is_error === true }] : [],
    );
    return content.length ? { type: 'user', message: { content } } : null;
  }

  if (obj.type === 'result') {
    const kept = pick(obj, RESULT_KEEP);
    if (opts.keepReport && typeof obj.result === 'string') kept.result = obj.result;
    if (opts.keepUsage) keepUsageFields(obj, kept);
    return kept;
  }

  if (obj.type === 'system' && typeof obj.subtype === 'string' && obj.subtype in SYSTEM_KEEP) {
    return pick(obj, SYSTEM_KEEP[obj.subtype]);
  }

  return null;
}

export function sanitizeTranscript(rawJsonl: string, options: SanitizeOptions = {}): string {
  const home = options.home ?? os.homedir();
  const scratch = options.scratch ?? '';
  const user = options.user ?? safeUsername();
  const repo = options.repo ?? DEFAULT_REPO_ROOT;
  const canaries = options.canaries ?? [];

  if (canaries.length > 0) checkCanaries(canaries, { home, scratch, user, repo });

  const keepReport = options.keepReport === true;
  const keepProse = options.keepProse === true;
  const keepUsage = options.keepUsage === true;

  const out: string[] = [];
  for (const line of rawJsonl.split('\n')) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const reduced = reduceRecord(obj, { keepReport, keepProse, keepUsage });
    if (!reduced) continue;
    out.push(JSON.stringify(scrubValue(reduced, { home, scratch, user, repo, canaries })));
  }

  return out.length ? `${out.join('\n')}\n` : '';
}

export function assertCanaries(rawJsonl: string, sanitizedJsonl: string, canaries: string[]): void {
  for (const c of canaries) {
    const rawFound = rawJsonl.includes(c) || rawJsonl.includes(jsonInner(c));
    if (!rawFound) {
      throw new CanaryError(`canary "${c}" did not appear in the raw transcript`);
    }
    const sanFound = sanitizedJsonl.includes(c) || sanitizedJsonl.includes(jsonInner(c));
    if (!sanFound) {
      throw new CanaryError(`canary "${c}" did not survive transcript sanitization`);
    }
  }
}
