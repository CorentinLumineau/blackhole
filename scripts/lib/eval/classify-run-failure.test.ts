import { describe, expect, test } from 'bun:test';
import { classifyRunFailure } from './classify-run-failure.ts';

const line = (o: unknown) => JSON.stringify(o);
const allowed = line({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: {} },
});
const ok = line({ type: 'result', subtype: 'success', is_error: false, result: 'done' });

describe('classifyRunFailure', () => {
  test('allowed rate_limit_event with a success result is not an infra failure', () => {
    expect(classifyRunFailure('', `${allowed}\n${ok}\n`)).toBeNull();
  });

  test('an allowed_warning rate_limit_event (near the limit, still allowed) is not an infra failure', () => {
    const warning = line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } });
    expect(classifyRunFailure('', `${warning}\n${ok}\n`)).toBeNull();
  });

  test('a non-allowed rate_limit_event is quota', () => {
    const rejected = line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } });
    expect(classifyRunFailure('', `${rejected}\n${ok}\n`)).toBe('quota');
  });

  test('an error result mentioning a usage limit is quota', () => {
    const err = line({ type: 'result', subtype: 'error', is_error: true, result: 'Claude usage limit reached' });
    expect(classifyRunFailure('', `${allowed}\n${err}\n`)).toBe('quota');
  });

  test('an error result matching the auth or timeout patterns maps to that kind', () => {
    const auth = line({ type: 'result', is_error: true, result: 'Please run /login' });
    const timeout = line({ type: 'result', is_error: true, result: 'request timed out' });
    expect(classifyRunFailure('', auth)).toBe('auth');
    expect(classifyRunFailure('', timeout)).toBe('timeout');
  });

  test('a successful result whose text mentions quota is ignored', () => {
    const talky = line({ type: 'result', is_error: false, result: 'handled the quota and rate limit docs' });
    expect(classifyRunFailure('', talky)).toBeNull();
  });

  test('stderr is still classified by the plain-text patterns', () => {
    expect(classifyRunFailure('429 rate limit', ok)).toBe('quota');
    expect(classifyRunFailure('Invalid API key', ok)).toBe('auth');
    expect(classifyRunFailure('connect ETIMEDOUT', ok)).toBe('timeout');
  });

  test('non-JSON stdout lines are still classified as plain text', () => {
    expect(classifyRunFailure('', `Claude usage limit reached\n${ok}`)).toBe('quota');
  });
});

describe('malformed stream lines', () => {
  test('a truncated JSON line is judged as plain text', () => {
    expect(classifyRunFailure('', '{"type":"result",\n')).toBeNull();
    expect(classifyRunFailure('', '{"error":"401 Unauthorized"\n')).toBe(classifyRunFailure('', '401 Unauthorized\n'));
  });
});
