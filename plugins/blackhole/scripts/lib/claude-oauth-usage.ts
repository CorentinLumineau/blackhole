import * as fs from 'fs';
import * as path from 'path';
import { claudeConfigDir } from './rate-limit-cache.ts';

// The only module that touches the Claude OAuth credentials file. It reads `claudeAiOauth.accessToken`
// and `claudeAiOauth.expiresAt` and nothing else (the refresh token is never read), never writes the
// file and never refreshes the token. The token goes into one Authorization header and nowhere else.

/** Hardcoded on purpose: no env or flag override, because an override would let a caller send the
 * bearer token to another host. */
export const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const REQUEST_TIMEOUT_MS = 15_000;

/** A refusal whose message is a fixed string or names a path or HTTP status: it never carries the
 * token, the file's contents, a response body, or a caught error's own message. */
export class OAuthUsageError extends Error {}

export const credentialsPath = (env: NodeJS.ProcessEnv = process.env): string => path.join(claudeConfigDir(env), '.credentials.json');

export const readOAuthCredentials = (now: number, env: NodeJS.ProcessEnv = process.env): string => {
  const file = credentialsPath(env);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new OAuthUsageError(`cannot read Claude credentials at ${file}`);
  }
  const oauth = (parsed as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } } | null)?.claudeAiOauth;
  const token = oauth?.accessToken;
  if (typeof token !== 'string' || token === '') throw new OAuthUsageError(`no claudeAiOauth.accessToken in ${file}`);
  const expiresAt = oauth?.expiresAt;
  if (typeof expiresAt === 'number' && expiresAt <= now * 1000) throw new OAuthUsageError('token expired: run any claude command to refresh it');
  return token;
};

export const fetchOAuthUsage = async (
  token: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<string> => {
  const { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  let response: Response;
  try {
    response = await fetchImpl(OAUTH_USAGE_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'blackhole-usage-probe' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    throw new OAuthUsageError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network error');
  }
  if (response.status !== 200) throw new OAuthUsageError(`HTTP ${response.status}`);
  try {
    return await response.text();
  } catch {
    throw new OAuthUsageError('network error');
  }
};
