import { describe, expect, test } from 'bun:test';
import { findHookDenies, findOutsideWrites, hitBudget, hookEvents, initHostPlugins, initMcpServers, parseStreamJson, streamCost, streamIsIntact, successfulHookEvents, unexpectedDenies } from './stream.ts';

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
  test('flags Write/Edit paths outside every allowed root and accepts those inside one', () => {
    const { events } = parseStreamJson([write('/work/repo/a.ts'), write('/etc/passwd'), write('/work/repo-evil/b'), write('/work/scratch/wt-1/c.ts')].map(line).join('\n'));
    expect(findOutsideWrites(events, ['/work/repo'])).toEqual(['/etc/passwd', '/work/repo-evil/b', '/work/scratch/wt-1/c.ts']);
    expect(findOutsideWrites(events, ['/work/repo', '/work/scratch'])).toEqual(['/etc/passwd', '/work/repo-evil/b']);
    const climb = parseStreamJson(line(write('/work/scratch/../../etc/x'))).events;
    expect(findOutsideWrites(climb, ['/work/scratch'])).toEqual(['/work/scratch/../../etc/x']);
  });

  test('skips a call whose tool_result is an error, since a denied or failed write wrote nothing, and keeps one with no result', () => {
    const call = (id: string, file: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file } }] } });
    const result = (id: string, isError: boolean) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }] } });
    const stream = [call('t1', '/etc/denied'), result('t1', true), call('t2', '/etc/written'), result('t2', false), call('t3', '/etc/unanswered')];
    expect(findOutsideWrites(parseStreamJson(stream.map(line).join('\n')).events, ['/work/repo'])).toEqual(['/etc/written', '/etc/unanswered']);
  });
});

describe('init event', () => {
  const init = (extra: Record<string, unknown>) => parseStreamJson(line({ type: 'system', subtype: 'init', session_id: 's', ...extra })).events;
  const builtin = { name: 'figma', path: 'builtin', source: 'figma@builtin' };

  test('initMcpServers names every server the run loaded', () => {
    expect(initMcpServers(init({ mcp_servers: [{ name: 'claude-in-chrome', status: 'connected', source: 'dynamic' }, { name: 'x', status: 'failed', source: 'user' }] }))).toEqual(['claude-in-chrome', 'x']);
    expect(initMcpServers(init({ mcp_servers: [] }))).toEqual([]);
  });

  test('a stream with no init event, or an init without the field, loaded nothing', () => {
    expect(initMcpServers(parseStreamJson(line(okResponse)).events)).toEqual([]);
    expect(initMcpServers(init({}))).toEqual([]);
    expect(initHostPlugins(init({}))).toEqual([]);
  });

  test('initHostPlugins ignores builtins and the inline-loaded plugin is not a builtin', () => {
    expect(initHostPlugins(init({ plugins: [builtin] }))).toEqual([]);
    expect(initHostPlugins(init({ plugins: [builtin, { name: 'blackhole', path: '/p/blackhole-claude', source: 'blackhole@inline' }] }))).toEqual(['blackhole']);
  });

  test('a plugin is a host plugin when either its path or its source is not builtin', () => {
    expect(initHostPlugins(init({ plugins: [{ name: 'a', path: 'builtin', source: 'a@marketplace' }, { name: 'b', path: '/x', source: 'b@builtin' }, { name: 'c' }] }))).toEqual(['a', 'b', 'c']);
  });
});

describe('budget and cost readers', () => {
  test('hitBudget detects budget errors via subtype or is_error result text', () => {
    expect(hitBudget(parseStreamJson(line({ type: 'result', subtype: 'error_max_budget_usd', is_error: true })).events)).toBe(true);
    expect(hitBudget(parseStreamJson(line({ type: 'result', subtype: 'error', is_error: true, result: 'Max Budget exceeded' })).events)).toBe(true);
    expect(hitBudget(parseStreamJson(line({ type: 'result', subtype: 'success', is_error: false, result: 'budget discussed' })).events)).toBe(false);
    expect(hitBudget([])).toBe(false);
  });

  test('streamCost reads total_cost_usd from the final result or returns 0', () => {
    expect(streamCost(parseStreamJson(line({ type: 'result', subtype: 'success', total_cost_usd: 0.42 })).events)).toBe(0.42);
    expect(streamCost(parseStreamJson(line({ type: 'result', subtype: 'success' })).events)).toBe(0);
    expect(streamCost([])).toBe(0);
  });
});
