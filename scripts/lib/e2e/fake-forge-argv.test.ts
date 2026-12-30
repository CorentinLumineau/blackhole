import { describe, expect, test } from 'bun:test';
import {
  PR_EDIT_FLAGS,
  apiCallKind,
  applyJq,
  flagValue,
  forgeCallKind,
  helpText,
  jqPath,
  parseArgv,
  positionals,
  unscripted,
} from './fake-forge-argv.ts';
import { UNSCRIPTED_STATUS, type ForgeState, type HandleResult } from './fake-forge-state.ts';

const emptyState: ForgeState = { repo: 'acme/widgets', issues: [], prs: [] };

describe('parseArgv', () => {
  test('parses GET defaults, percent-encoded segments, and --allow-escape-sequences', () => {
    const parsed = parseArgv(['api', '--allow-escape-sequences', 'repos/acme/widgets/issues/1/labels/phase%3Areview?state=all']);
    expect(parsed).not.toBeNull();
    expect(parsed?.method).toBe('GET');
    expect(parsed?.path).toEqual(['repos', 'acme', 'widgets', 'issues', '1', 'labels', 'phase:review']);
    expect(parsed?.params.get('state')).toBe('all');
    expect(parsed?.input).toBe(false);
    expect(parsed?.fields).toBeUndefined();
  });

  test('parses -f raw strings and -F typed values, defaulting method to POST', () => {
    const parsed = parseArgv([
      'api',
      'repos/acme/widgets/pulls/1/reviews',
      '-f', 'body=true',
      '-F', 'draft=false',
      '-F', 'count=-42',
      '-F', 'nullable=null',
      '-F', 'text=hello',
    ]);
    expect(parsed?.method).toBe('POST');
    expect(parsed?.fields).toEqual({ body: 'true', draft: false, count: -42, nullable: null, text: 'hello' });
  });

  test('converts GET fields into query params and rejects invalid combinations', () => {
    const getFields = parseArgv(['api', '-X', 'GET', 'repos/acme/widgets/issues', '-f', 'state=closed', '-F', 'per_page=10']);
    expect(getFields?.method).toBe('GET');
    expect(getFields?.fields).toBeUndefined();
    expect(getFields?.params.get('state')).toBe('closed');
    expect(getFields?.params.get('per_page')).toBe('10');

    expect(parseArgv(['pr', 'view', '1'])).toBeNull();
    expect(parseArgv(['api'])).toBeNull();
    expect(parseArgv(['api', 'user', 'extra'])).toBeNull();
    expect(parseArgv(['api', 'user', '--input', 'file.json'])).toBeNull();
    expect(parseArgv(['api', 'user', '--input', '-', '-f', 'a=1'])).toBeNull();
    expect(parseArgv(['api', 'user', '-F', 'body=@file.txt'])).toBeNull();
    expect(parseArgv(['api', 'user', '-f', 'labels[]=bug'])).toBeNull();
    expect(parseArgv(['api', 'user', '-f', '=missingKey'])).toBeNull();
  });
});

describe('apiCallKind, forgeCallKind, and unscripted', () => {
  test('classifies provable reads vs writes fail-closed', () => {
    expect(apiCallKind(['repos/a/b/issues', '--paginate', '-H', 'Accept: application/json'])).toBe('read');
    expect(apiCallKind(['-X', 'HEAD', 'repos/a/b/issues', '-f', 'page=1'])).toBe('read');
    expect(apiCallKind(['repos/a/b/issues', '-f', 'title=hi'])).toBe('write');
    expect(apiCallKind(['--method', 'POST', 'repos/a/b/issues'])).toBe('write');
    expect(apiCallKind(['--unknown', 'repos/a/b/issues'])).toBe('write');

    expect(forgeCallKind(['search', 'issues', 'foo'])).toBe('read');
    expect(forgeCallKind(['auth', 'status'])).toBe('read');
    expect(forgeCallKind(['pr', 'view', '--help'])).toBe('read');
    expect(forgeCallKind(['pr', 'create', '--title', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', 'merge', '1'])).toBe('write');
    expect(forgeCallKind(['pr', 'create', '--', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['api', '-X', 'DELETE', 'repos/a/b/issues/1', '--', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', 'close', '1', '--', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', 'edit', '1', '-R', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', 'edit', '1', '--add-label', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', 'merge', '1', '--squash', '--help'])).toBe('read');
    expect(forgeCallKind(['api', '--paginate', '--help'])).toBe('read');
    expect(forgeCallKind(['pr', 'edit', '1', '--body', '--', '--help'])).toBe('read');
    expect(forgeCallKind(['pr', 'close', '1', '--unknown-switch', '--', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['--', '--help'])).toBe('write');
    expect(forgeCallKind(['--', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', '--', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', '-R', '--help', 'close', '1'])).toBe('write');
    expect(forgeCallKind(['pr', '--unknown', '--help'])).toBe('write');
    expect(forgeCallKind(['--unknown', 'foo', '--help'])).toBe('write');
    expect(forgeCallKind(['pr', '--help'])).toBe('read');

    const res = unscripted(emptyState, ['pr', 'close', '1']);
    expect(res).toEqual({
      state: emptyState,
      status: UNSCRIPTED_STATUS,
      stdout: '',
      stderr: 'e2e fake forge: unscripted argv: pr close 1\n',
      write: { op: 'unscripted', kind: 'write', argv: ['pr', 'close', '1'] },
    });
  });
});

describe('flag helpers, helpText, jqPath, and applyJq', () => {
  test('flagValue and positionals enforce mapped, non-duplicated flags with values', () => {
    expect(flagValue(['-t', 'Title'], '--title', '-t')).toBe('Title');
    expect(positionals(['42', '--title', 'New', '-b', '-dash'], PR_EDIT_FLAGS)).toEqual(['42']);
    expect(positionals(['42', '-t', 'A', '--title', 'B'], PR_EDIT_FLAGS)).toBeNull();
    expect(positionals(['42', '--unknown', 'x'], PR_EDIT_FLAGS)).toBeNull();
    expect(positionals(['42', '--title'], PR_EDIT_FLAGS)).toBeNull();
  });

  test('helpText prints mapped command usage and ignores --help used as a flag value', () => {
    expect(helpText(['pr', 'merge', '--help'])).toContain('Usage:  gh pr merge <number> [flags]');
    expect(helpText(['pr', 'merge', '--help'])).toContain('  --squash\n');
    expect(helpText(['pr', 'create', '--title', '--help'])).toBeUndefined();
    expect(helpText(['repo', 'view', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'edit', '1', '--', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'view', '1', '-R', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'view', '1', '--repo', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'edit', '1', '--add-label', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'edit', '1', '--bogus=1', '--help'])).toBeUndefined();
    expect(helpText(['pr', 'merge', '1', '--squash', '--help'])).toContain('Usage:  gh pr merge <number> [flags]');
    expect(helpText(['pr', 'edit', '1', '--body', '--', '--help'])).toContain('Usage:  gh pr edit <number> [flags]');
  });

  test('jqPath evaluates plain dot paths and rejects complex filters or non-object indexing', () => {
    expect(jqPath('.a | length')).toBeUndefined();
    expect(jqPath('.user.login')?.('{"user":{"login":"octo"}}')).toBe('octo\n');
    expect(jqPath('.count')?.('{"count":3}')).toBe('3\n');
    expect(jqPath('.missing.deep')?.('{}')).toBe('\n');
    expect(jqPath('.items.name')?.('{"items":[1,2]}')).toBeNull();
    expect(jqPath('.n.sub')?.('{"n":5}')).toBeNull();
  });

  test('applyJq delegates to host jq when available and uses jqPath fallback otherwise', () => {
    const okRes: HandleResult = { state: emptyState, status: 0, stdout: '{"url":"https://x"}\n', stderr: '' };
    expect(applyJq(okRes, okRes.stdout, '.url', {})?.stdout).toBe('https://x\n');
    expect(applyJq(okRes, '[1,2]\n', '.url', {})).toBeNull();
    expect(() => applyJq(okRes, okRes.stdout, '.[]', {})).toThrow(/no host jq/);

    const hostOk = applyJq(okRes, okRes.stdout, '.url', { jq: () => ({ ok: true, out: 'custom\n' }) });
    expect(hostOk?.stdout).toBe('custom\n');

    const hostErr = applyJq(okRes, okRes.stdout, 'bad', { jq: () => ({ ok: false, err: 'jq: error\n' }) });
    expect(hostErr).toMatchObject({ status: 1, stdout: '', stderr: 'jq: error\n' });
  });
});
