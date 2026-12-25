import { describe, expect, it } from 'bun:test';
import {
  CanaryError,
  assertCanaries,
  checkCanaries,
  sanitizeTranscript,
  scrubText,
} from './transcript-sanitizer.ts';

describe('transcript-sanitizer', () => {
  it('scrubs home, scratch, repo, user, email, LAN host, plugin path, and remote URLs', () => {
    const raw = [
      'home=/home/alice/project',
      'scratch=/tmp/eval-scratch-99/work',
      'repo=/home/alice/work/blackhole',
      'email=alice.dev@example.com',
      'lan=builder.internal.lan',
      'remote=https://github.com/alice/secret-repo.git',
      'tmp=/tmp/claude-1001',
    ].join(' ');

    const scrubbed = scrubText(raw, {
      home: '/home/alice',
      scratch: '/tmp/eval-scratch-99',
      user: 'alice',
      repo: '/home/alice/work/blackhole',
    });

    expect(scrubbed).not.toContain('/home/alice');
    expect(scrubbed).not.toContain('/tmp/eval-scratch-99');
    expect(scrubbed).not.toContain('alice.dev@example.com');
    expect(scrubbed).not.toContain('builder.internal.lan');
    expect(scrubbed).not.toContain('secret-repo.git');
    expect(scrubbed).toContain('<scratch>/work');
    expect(scrubbed).toContain('<repo>');
    expect(scrubbed).toContain('/tmp/claude-<uid>');
    expect(scrubbed).toContain('<redacted>');
  });

  it("scrubs a run's own temporary directory as it does the shared one, so two recordings of a run match", () => {
    expect(scrubText('/tmp/bh-aB3xYz/claude-1001/-x/1f-2e/scratchpad/a.txt')).toBe('/tmp/claude-<uid>/-x/1f-2e/scratchpad/a.txt');
  });

  it('reduces stream-json records and respects keepReport / keepUsage / keepProse', () => {
    const rawJsonl = [
      JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-6', cwd: '/home/bob/repo' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/tmp/sb/a.ts' } },
            { type: 'text', text: 'Sensitive prose by bob@corp.com' },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        stop_reason: 'end_turn',
        num_turns: 2,
        is_error: false,
        result: '{"status":"ok"}',
        total_cost_usd: 0.012,
        duration_ms: 4200,
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
      JSON.stringify({ type: 'user', message: { content: 'dropped user event' } }),
    ].join('\n');

    const sanitized = sanitizeTranscript(rawJsonl, {
      home: '/home/bob',
      scratch: '/tmp/sb',
      user: 'bob',
      repo: '/home/bob/repo',
      keepReport: true,
      keepUsage: true,
      keepProse: false,
    });

    const records = sanitized.trim().split('\n').map((l) => JSON.parse(l));
    expect(records.length).toBe(3);
    expect(records[0]).toEqual({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-6' });
    expect(records[1].message.content[0].input.file_path).toBe('<scratch>/a.ts');
    // keepProse is false so prose text is omitted while chars length is preserved
    expect(records[1].message.content[1].text).toBeUndefined();
    expect(records[1].message.content[1].chars).toBeGreaterThan(0);
    expect(records[2].result).toBe('{"status":"ok"}');
    expect(records[2].total_cost_usd).toBe(0.012);
    expect(records[2].usage).toEqual({ input_tokens: 100, output_tokens: 50 });
  });

  it('keeps whether a call failed, and nothing it returned', () => {
    const result = (id: string, extra: object) => ({ type: 'tool_result', tool_use_id: id, content: 'token in /home/bob', ...extra });
    const raw = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: [result('t1', { is_error: true }), { type: 'text', text: 'a prompt' }] }, tool_use_result: { stdout: 'token' } }),
      JSON.stringify({ type: 'user', message: { content: [result('t2', {}), result('t3', { is_error: false })] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'no id' }, null] } }),
    ].join('\n');
    const kept = (id: string, is_error: boolean) => ({ type: 'tool_result', tool_use_id: id, is_error });
    expect(sanitizeTranscript(raw).trim().split('\n').map((l) => JSON.parse(l))).toEqual([
      { type: 'user', message: { content: [kept('t1', true)] } },
      { type: 'user', message: { content: [kept('t2', false), kept('t3', false)] } },
    ]);
  });

  it('rejects host-leaking canaries and verifies surviving canaries', () => {
    expect(() =>
      checkCanaries(['alice'], {
        home: '/home/alice',
        scratch: '/tmp/s',
        user: 'alice',
        repo: '/app/blackhole',
      }),
    ).toThrow(CanaryError);

    expect(() =>
      checkCanaries(['dev@example.com'], {
        home: '/home/alice',
        scratch: '/tmp/s',
        user: 'alice',
        repo: '/app/blackhole',
      }),
    ).toThrow(CanaryError);

    const raw = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'CANARY_OK_42' });
    const sanitized = sanitizeTranscript(raw, {
      home: '/home/alice',
      scratch: '/tmp/s',
      user: 'alice',
      repo: '/app/blackhole',
      keepReport: true,
      canaries: ['CANARY_OK_42'],
    });
    expect(() => assertCanaries(raw, sanitized, ['CANARY_OK_42'])).not.toThrow();
    expect(() => assertCanaries(raw, sanitized, ['MISSING_CANARY'])).toThrow(CanaryError);
  });
});

describe('canary refusals and record reduction', () => {
  const host = { home: '/home/alice', scratch: '/tmp/s', user: 'alice@corp', repo: '/srv/repo' };

  it.each([
    ['x/home/alice/y', 'contains or is part of a host detail'],
    ['alice-token', 'contains or is part of a host detail'],
    ['bob@example.com-canary', 'looks like an email address'],
    ['db.internal.lan', 'looks like a LAN host'],
  ])('refuses canary %s', (canary, message) => {
    expect(() => checkCanaries([canary], host)).toThrow(message);
  });

  it('refuses canaries that are missing before or after sanitizing', () => {
    expect(() => assertCanaries('raw', 'raw', ['nothere-1'])).toThrow('did not appear in the raw transcript');
    expect(() => assertCanaries('say "hi" now', '', ['say "hi"'])).toThrow('did not survive transcript sanitization');
  });

  it('keeps only numeric usage fields, and drops noise, empty, non-object and unknown records', () => {
    const lines = [
      'not json',
      'null',
      '[1, 2]',
      '42',
      '"bare string"',
      JSON.stringify({ type: 'assistant', message: { content: ['x', { type: 'thinking' }] } }),
      JSON.stringify({ type: 'user', message: { content: 'prompt' } }),
      JSON.stringify({ type: 'other' }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        total_cost_usd: 0.5,
        duration_ms: 'slow',
        usage: { input_tokens: 3, service_tier: 'standard' },
        modelUsage: { m1: { inputTokens: 4, note: 'x' }, m2: null },
      }),
    ];
    const out = sanitizeTranscript(lines.join('\n'), { keepUsage: true, ...host }).trim().split('\n');
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0])).toEqual({
      type: 'result',
      subtype: 'success',
      total_cost_usd: 0.5,
      usage: { input_tokens: 3 },
      modelUsage: { m1: { inputTokens: 4 } },
    });
    expect(sanitizeTranscript('', host)).toBe('');
  });
});

describe('scrubbing before serialization', () => {
  it.each([
    ['after a newline', 'a\nqa@example.com'],
    ['after a tab', 'a\tbuild.corp.lan'],
  ])('keeps the tool call when an address sits %s', (_name, command) => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, [command]: 1 } }] },
    });
    const out = JSON.parse(sanitizeTranscript(line, { home: '/home/nobody', user: 'nobody' }));
    const kept = `${command.slice(0, 2)}<redacted>`;
    expect(out.message.content[0].input).toEqual({ command: kept, [kept]: 1 });
  });
});
