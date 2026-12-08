import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { OAUTH_USAGE_URL, OAuthUsageError, credentialsPath, fetchOAuthUsage, readOAuthCredentials } from './claude-oauth-usage.ts';

const SENTINEL = 'sk-ant-SENTINEL-do-not-leak';
const REFRESH = 'sk-ant-REFRESH-do-not-leak';
const NOW = 1_796_128_800;

const writeCreds = (dir: string, body: unknown) => fs.writeFileSync(path.join(dir, '.credentials.json'), typeof body === 'string' ? body : JSON.stringify(body));
const oauthCreds = (extra: Record<string, unknown> = {}) => ({ claudeAiOauth: { accessToken: SENTINEL, refreshToken: REFRESH, expiresAt: (NOW + 3600) * 1000, ...extra } });
const refusal = (fn: () => unknown): OAuthUsageError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OAuthUsageError);
    return error as OAuthUsageError;
  }
  throw new Error('expected a refusal');
};

describe('credentialsPath', () => {
  test('CLAUDE_CONFIG_DIR selects the file, the default is ~/.claude', () => {
    expect(credentialsPath({ CLAUDE_CONFIG_DIR: '/cfg' })).toBe(path.join('/cfg', '.credentials.json'));
    expect(credentialsPath({})).toBe(path.join(os.homedir(), '.claude', '.credentials.json'));
  });
});

describe('readOAuthCredentials', () => {
  test('a valid file returns the access token', () => {
    withTempDir('oauth-creds', (dir) => {
      writeCreds(dir, oauthCreds());
      expect(readOAuthCredentials(NOW, { CLAUDE_CONFIG_DIR: dir })).toBe(SENTINEL);
    });
  });

  test('an absent expiresAt is accepted', () => {
    withTempDir('oauth-creds', (dir) => {
      writeCreds(dir, { claudeAiOauth: { accessToken: SENTINEL } });
      expect(readOAuthCredentials(NOW, { CLAUDE_CONFIG_DIR: dir })).toBe(SENTINEL);
    });
  });

  test('a missing file names the path, never contents', () => {
    withTempDir('oauth-creds', (dir) => {
      const e = refusal(() => readOAuthCredentials(NOW, { CLAUDE_CONFIG_DIR: dir }));
      expect(e.message).toContain(path.join(dir, '.credentials.json'));
    });
  });

  test.each([
    ['unparseable file', '{not json'],
    ['no claudeAiOauth key', { other: 1 }],
    ['no accessToken', { claudeAiOauth: { refreshToken: REFRESH } }],
    ['empty accessToken', { claudeAiOauth: { accessToken: '' } }],
    ['non-string accessToken', { claudeAiOauth: { accessToken: 5 } }],
  ])('%s is refused without echoing the file', (_label, body) => {
    withTempDir('oauth-creds', (dir) => {
      writeCreds(dir, body);
      const e = refusal(() => readOAuthCredentials(NOW, { CLAUDE_CONFIG_DIR: dir }));
      expect(e.message).not.toContain(SENTINEL);
      expect(e.message).not.toContain(REFRESH);
    });
  });

  test('an expired token (expiresAt <= now) is refused with the refresh hint', () => {
    withTempDir('oauth-creds', (dir) => {
      for (const expiresAt of [NOW * 1000, (NOW - 10) * 1000]) {
        writeCreds(dir, oauthCreds({ expiresAt }));
        const e = refusal(() => readOAuthCredentials(NOW, { CLAUDE_CONFIG_DIR: dir }));
        expect(e.message).toBe('token expired: run any claude command to refresh it');
      }
    });
  });
});

describe('fetchOAuthUsage', () => {
  type Call = { url: string; init: RequestInit };
  const okFetch = (calls: Call[], body = '{"five_hour":null}', status = 200) =>
    (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(body, { status });
    }) as unknown as typeof fetch;

  test('the endpoint is a hardcoded https URL on api.anthropic.com', () => {
    expect(OAUTH_USAGE_URL.startsWith('https://api.anthropic.com/')).toBe(true);
  });

  test('sends exactly the bearer, beta and generic user-agent headers, refusing redirects, with a signal', async () => {
    const calls: Call[] = [];
    const body = await fetchOAuthUsage(SENTINEL, { fetchImpl: okFetch(calls, '{"x":1}') });
    expect(body).toBe('{"x":1}');
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(OAUTH_USAGE_URL);
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${SENTINEL}`);
    expect(headers['anthropic-beta']).toBe('oauth-2025-04-20');
    expect(headers['User-Agent']).toBe('blackhole-usage-probe');
    expect(Object.keys(headers).sort()).toEqual(['Authorization', 'User-Agent', 'anthropic-beta']);
    expect(JSON.stringify(init)).not.toContain(REFRESH);
  });

  test.each([401, 403, 500])('HTTP %d is a refusal naming only the status', async (status) => {
    const calls: Call[] = [];
    const e = await fetchOAuthUsage(SENTINEL, { fetchImpl: okFetch(calls, `body ${SENTINEL}`, status) }).catch((x) => x);
    expect(e).toBeInstanceOf(OAuthUsageError);
    expect(e.message).toBe(`HTTP ${status}`);
  });

  test('a rejecting fetch whose message carries the token yields a fixed string', async () => {
    const fetchImpl = (async () => {
      throw new Error(`connect failed with Bearer ${SENTINEL}`);
    }) as unknown as typeof fetch;
    const e = await fetchOAuthUsage(SENTINEL, { fetchImpl }).catch((x) => x);
    expect(e).toBeInstanceOf(OAuthUsageError);
    expect(e.message).toBe('network error');
    expect(e.message).not.toContain(SENTINEL);
  });

  const rejectWith = (error: unknown) => (async () => { throw error; }) as unknown as typeof fetch;
  const failure = (error: unknown) => fetchOAuthUsage(SENTINEL, { fetchImpl: rejectWith(error) }).catch((x) => x);

  test('a rejection carrying an error code appends only that code', async () => {
    const e = await failure(Object.assign(new Error(`x ${SENTINEL}`), { code: 'ECONNREFUSED' }));
    expect(e).toBeInstanceOf(OAuthUsageError);
    expect(e.message).toBe('network error (ECONNREFUSED)');
    expect(e.message).not.toContain(SENTINEL);
  });

  test('the code is read from error.cause when the error has none', async () => {
    const e = await failure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
    expect(e.message).toBe('network error (ENOTFOUND)');
  });

  test.each(['PATH_LENGTH_EXCEEDED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'])(
    'TLS code %s adds the system CA hint',
    async (code) => {
      const e = await failure(Object.assign(new TypeError('fetch failed'), { cause: { code } }));
      expect(e.message).toBe(`network error (${code}); try NODE_USE_SYSTEM_CA=1`);
    },
  );

  test.each(['ConnectionRefused', 'a'.repeat(64)])('error.code %s is echoed', async (code) => {
    const e = await failure(Object.assign(new Error('x'), { code }));
    expect(e.message).toBe(`network error (${code})`);
  });

  test.each(['ConnectionRefused', 'a'.repeat(64)])('error.cause.code %s is echoed', async (code) => {
    const e = await failure(Object.assign(new TypeError('fetch failed'), { cause: { code } }));
    expect(e.message).toBe(`network error (${code})`);
  });

  test('a 65-character code is not echoed', async () => {
    const e = await failure(Object.assign(new Error('x'), { code: 'a'.repeat(65) }));
    expect(e.message).toBe('network error');
  });

  test('a token-shaped error.code is not echoed', async () => {
    const e = await failure(Object.assign(new Error('x'), { code: 'sk-ant-oat01-abc_DEF' }));
    expect(e.message).toBe('network error');
    expect(e.message).not.toContain('sk-ant');
  });

  test('a token-shaped error.cause.code alone is not echoed', async () => {
    const e = await failure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'sk-ant-oat01-abc_DEF' } }));
    expect(e.message).toBe('network error');
    expect(e.message).not.toContain('sk-ant');
  });

  test.each([`bad ${SENTINEL}`, 'has-dash', 42, null])('a code outside the allowlist shape (%p) is ignored', async (code) => {
    const e = await failure(Object.assign(new Error('x'), { code }));
    expect(e.message).toBe('network error');
    expect(e.message).not.toContain(SENTINEL);
  });

  test('a body read failure reports its code the same way', async () => {
    const fetchImpl = (async () => ({ status: 200, text: async () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); } })) as unknown as typeof fetch;
    const e = await fetchOAuthUsage(SENTINEL, { fetchImpl }).catch((x) => x);
    expect(e.message).toBe('network error (ECONNRESET)');
  });

  test('a hung fetch is aborted by the timeout and reported as timeout', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const e = await fetchOAuthUsage(SENTINEL, { fetchImpl, timeoutMs: 20 }).catch((x) => x);
    expect(e).toBeInstanceOf(OAuthUsageError);
    expect(e.message).toBe('timeout');
  });
});
