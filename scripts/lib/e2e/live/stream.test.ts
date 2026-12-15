import { describe, expect, test } from 'bun:test';
import { classifyHooks, findHookDenies, findOutsideWrites, parseStreamJson, unexpectedDenies } from './stream.ts';

const PLUGIN = '/work/plugins/blackhole-claude';
const line = (o: unknown) => JSON.stringify(o);
const pluginHook = { type: 'system', subtype: 'hook_started', hook_event: 'SessionStart', command: `sh ${PLUGIN}/hooks/x.sh` };
const hostHook = { type: 'system', subtype: 'hook_started', hook_event: 'PreToolUse', command: 'python3 /home/me/.claude/hooks/guard.py' };
const deny = { type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 2, outcome: 'error', stderr: `blocked by ${PLUGIN}/hooks/guard.sh: .env` };

describe('parseStreamJson', () => {
  test('parses JSON lines and counts non-JSON lines instead of throwing', () => {
    const parsed = parseStreamJson(`${line(pluginHook)}\nnot json\n\n${line({ type: 'result', subtype: 'success' })}\n`);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.malformed).toBe(1);
  });
});

describe('classifyHooks', () => {
  test('splits hook events into plugin-attributable and host', () => {
    const { events } = parseStreamJson([line(pluginHook), line(hostHook), line({ type: 'assistant' })].join('\n'));
    const split = classifyHooks(events, PLUGIN);
    expect(split.plugin).toHaveLength(1);
    expect(split.host).toHaveLength(1);
  });

  test('a plugin dir that is only a prefix of another path is not attributed', () => {
    const { events } = parseStreamJson(line({ ...pluginHook, command: `sh ${PLUGIN}-other/hooks/x.sh` }));
    expect(classifyHooks(events, PLUGIN).host).toHaveLength(1);
  });
});

describe('hook denies', () => {
  test('detects an exit-2 response and a permissionDecision deny, and skips successes', () => {
    const viaJson = { type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 0, stdout: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' };
    const ok = { type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 0, stdout: '' };
    const { events } = parseStreamJson([deny, viaJson, ok].map(line).join('\n'));
    expect(findHookDenies(events)).toHaveLength(2);
  });

  test('unexpectedDenies drops those matching an expected entry and keeps the rest', () => {
    const { events } = parseStreamJson(line(deny));
    const denies = findHookDenies(events);
    expect(unexpectedDenies(denies, [{ hook_event: 'PreToolUse', pattern: '\\.env' }])).toEqual([]);
    expect(unexpectedDenies(denies, [{ hook_event: 'PreToolUse', pattern: 'secrets' }])).toHaveLength(1);
    expect(unexpectedDenies(denies, [{ hook_event: 'SessionStart', pattern: '\\.env' }])).toHaveLength(1);
    expect(unexpectedDenies(denies, [])).toHaveLength(1);
  });
});

describe('findOutsideWrites', () => {
  const write = (file: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file } }] } });
  test('flags Write/Edit paths outside the work dir and accepts those inside', () => {
    const { events } = parseStreamJson([write('/work/repo/a.ts'), write('/etc/passwd'), write('/work/repo-evil/b')].map(line).join('\n'));
    expect(findOutsideWrites(events, '/work/repo')).toEqual(['/etc/passwd', '/work/repo-evil/b']);
  });
});
