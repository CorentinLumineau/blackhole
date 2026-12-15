import { describe, expect, test } from 'bun:test';
import { findHookDenies, hookEvents, streamIsIntact, successfulHookEvents, findOutsideWrites, parseStreamJson, unexpectedDenies } from './stream.ts';

const PLUGIN = '/work/plugins/blackhole-claude';
const line = (o: unknown) => JSON.stringify(o);
const started = { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', uuid: 'u1', session_id: 's' };
const okResponse = { type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', output: '', stdout: '', stderr: '', exit_code: 0, outcome: 'success', uuid: 'u2', session_id: 's' };
const failedResponse = { ...okResponse, hook_id: 'h2', hook_event: 'PreToolUse', exit_code: 1, outcome: 'error' };
const deny = { type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 2, outcome: 'error', stderr: `blocked by ${PLUGIN}/hooks/guard.sh: .env` };

describe('parseStreamJson', () => {
  test('parses JSON lines and counts non-JSON lines instead of throwing', () => {
    const parsed = parseStreamJson(`${line(started)}\nnot json\n\n${line({ type: 'result', subtype: 'success' })}\n`);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.malformed).toBe(1);
  });
});

describe('hook events', () => {
  test('hookEvents keeps every hook_* system message; successfulHookEvents names the events of successful responses only', () => {
    const { events } = parseStreamJson([started, okResponse, failedResponse, { type: 'assistant' }].map(line).join('\n'));
    expect(hookEvents(events)).toHaveLength(3);
    expect(successfulHookEvents(events)).toEqual(['SessionStart']);
  });
});

describe('streamIsIntact', () => {
  test('requires events, no malformed line and a result event', () => {
    const result = { type: 'result', subtype: 'success' };
    expect(streamIsIntact(parseStreamJson(''))).toBe(false);
    expect(streamIsIntact(parseStreamJson(`${line(started)}`))).toBe(false);
    expect(streamIsIntact(parseStreamJson(`${line(result)}\ngarbage`))).toBe(false);
    expect(streamIsIntact(parseStreamJson(`${line(started)}\n${line(result)}`))).toBe(true);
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
