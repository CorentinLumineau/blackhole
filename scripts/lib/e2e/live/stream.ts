// Reads the `claude -p --output-format stream-json` stream a live run produces.

import * as path from 'path';

export type StreamEvent = Record<string, unknown>;

export function parseStreamJson(text: string): { events: StreamEvent[]; malformed: number } {
  const events: StreamEvent[] = [];
  let malformed = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) events.push(parsed as StreamEvent);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { events, malformed };
}

// Hook messages carry `hook_id`, `hook_name`, `hook_event`, `output`, `stdout`, `stderr`, `exit_code?` and
// `outcome` ('success' | 'error' | 'cancelled') per the SDK's SDKHookStartedMessage, SDKHookProgressMessage
// and SDKHookResponseMessage types (@anthropic-ai/claude-agent-sdk sdk.d.ts); none names the plugin.
const isHookEvent = (e: StreamEvent): boolean => e.type === 'system' && typeof e.subtype === 'string' && e.subtype.startsWith('hook');

export const hookEvents = (events: StreamEvent[]): StreamEvent[] => events.filter(isHookEvent);

/** `hook_event` of every hook_response whose outcome is success. */
export const successfulHookEvents = (events: StreamEvent[]): string[] =>
  events.filter((e) => isHookEvent(e) && e.subtype === 'hook_response' && e.outcome === 'success' && typeof e.hook_event === 'string').map((e) => String(e.hook_event));

/** A stream a verdict can rest on: parsed events, no garbled line and a final result event. */
export const streamIsIntact = (parsed: { events: StreamEvent[]; malformed: number }): boolean =>
  parsed.events.length > 0 && parsed.malformed === 0 && findResult(parsed.events) !== undefined;

/** A hook response that blocked the call: exit 2, or a `permissionDecision` of deny in its output. */
export function findHookDenies(events: StreamEvent[]): StreamEvent[] {
  const outputText = (e: StreamEvent) => [e.output, e.stdout, e.stderr].filter((v) => typeof v === 'string').join('\n');
  return events.filter((e) => isHookEvent(e) && e.subtype === 'hook_response' && (e.exit_code === 2 || /"permissionDecision"\s*:\s*"deny"/.test(outputText(e))));
}

export type ExpectedDeny = { hook_event?: string; pattern: string };

/** Denies not covered by an expected entry: the entry's hook_event (when given) equals the event's and its regex matches the serialised event. */
export function unexpectedDenies(denies: StreamEvent[], expected: ExpectedDeny[]): StreamEvent[] {
  return denies.filter((deny) => {
    const text = JSON.stringify(deny);
    return !expected.some((e) => (e.hook_event === undefined || e.hook_event === deny.hook_event) && new RegExp(e.pattern).test(text));
  });
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Paths a Write/Edit tool call targeted outside every one of `roots`, other than calls answered with an error. */
export function findOutsideWrites(events: StreamEvent[], roots: readonly string[]): string[] {
  const inside = (file: string) => {
    const resolved = path.posix.normalize(file);
    return roots.some((root) => resolved === root || resolved.startsWith(`${root}/`));
  };
  const parts = (type: string) =>
    events.flatMap((e) => {
      const content = (e.message as { content?: unknown } | undefined)?.content;
      return e.type === type && Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
    });
  // A call answered with an error (a permission denial, or a failed write) wrote nothing.
  const failed = new Set(parts('user').filter((p) => p.type === 'tool_result' && p.is_error === true).map((p) => p.tool_use_id));
  const outside: string[] = [];
  for (const part of parts('assistant')) {
    const input = part.input as Record<string, unknown> | undefined;
    const file = input?.file_path ?? input?.notebook_path;
    if (part.type !== 'tool_use' || !WRITE_TOOLS.has(String(part.name)) || typeof file !== 'string') continue;
    if (!inside(file) && !(part.id !== undefined && failed.has(part.id))) outside.push(file);
  }
  return outside;
}

/** The final `result` event, when the stream has one. */
export function findResult(events: StreamEvent[]): StreamEvent | undefined {
  return [...events].reverse().find((e) => e.type === 'result');
}

const BUDGET_ERROR = /budget/i;

/** The stream's final result reports a spent budget. */
export const hitBudget = (events: StreamEvent[]): boolean => {
  const result = findResult(events);
  return result !== undefined && (BUDGET_ERROR.test(String(result.subtype ?? '')) || (result.is_error === true && BUDGET_ERROR.test(String(result.result ?? ''))));
};

/** Total cost reported by the stream's final result, or 0 when absent. */
export const streamCost = (events: StreamEvent[]): number => {
  const cost = findResult(events)?.total_cost_usd;
  return typeof cost === 'number' ? cost : 0;
};

/** The `system/init` event, when the stream has one. */
const initEvent = (events: StreamEvent[]): StreamEvent | undefined => events.find((e) => e.type === 'system' && e.subtype === 'init');

const entries = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)) : [];

/** Names of the MCP servers the run loaded, from `init.mcp_servers`. */
export const initMcpServers = (events: StreamEvent[]): string[] => entries(initEvent(events)?.mcp_servers).map((s) => String(s.name ?? 'unnamed'));

// A builtin plugin reports `path: "builtin"` and a source ending `@builtin`; either field saying otherwise makes it a host plugin.
const isBuiltinPlugin = (p: Record<string, unknown>): boolean => p.path === 'builtin' && typeof p.source === 'string' && p.source.endsWith('@builtin');

/** Names of the non-builtin plugins the run loaded, from `init.plugins`. */
export const initHostPlugins = (events: StreamEvent[]): string[] =>
  entries(initEvent(events)?.plugins).filter((p) => !isBuiltinPlugin(p)).map((p) => String(p.name ?? 'unnamed'));
