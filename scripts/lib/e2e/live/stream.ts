// Reads the `claude -p --output-format stream-json` stream a live run produces.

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

const isHookEvent = (e: StreamEvent): boolean => e.type === 'system' && typeof e.subtype === 'string' && e.subtype.startsWith('hook');

/** True when `text` names `dir` as a whole path (not a longer sibling such as `<dir>-other`). */
const mentionsDir = (text: string, dir: string): boolean => text.split(dir).slice(1).some((rest) => !/^[\w.-]/.test(rest));

/** Hook events split by whether the serialised event names the plugin directory. */
export function classifyHooks(events: StreamEvent[], pluginDir: string): { plugin: StreamEvent[]; host: StreamEvent[] } {
  const hooks = events.filter(isHookEvent);
  const plugin = hooks.filter((e) => mentionsDir(JSON.stringify(e), pluginDir));
  return { plugin, host: hooks.filter((e) => !plugin.includes(e)) };
}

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

/** Paths a Write/Edit tool call targeted outside `workDir`. */
export function findOutsideWrites(events: StreamEvent[], workDir: string): string[] {
  const outside: string[] = [];
  for (const e of events) {
    const message = e.message as { content?: unknown } | undefined;
    if (e.type !== 'assistant' || !Array.isArray(message?.content)) continue;
    for (const part of message.content as Array<Record<string, unknown>>) {
      const input = part.input as Record<string, unknown> | undefined;
      const file = input?.file_path ?? input?.notebook_path;
      if (part.type !== 'tool_use' || !WRITE_TOOLS.has(String(part.name)) || typeof file !== 'string') continue;
      if (file !== workDir && !file.startsWith(`${workDir}/`)) outside.push(file);
    }
  }
  return outside;
}

/** The final `result` event, when the stream has one. */
export const findResult = (events: StreamEvent[]): StreamEvent | undefined => [...events].reverse().find((e) => e.type === 'result');
