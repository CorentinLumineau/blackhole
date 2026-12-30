import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, flagValues, parseFlags, requireFlag, unknownFlagKeys, validateFlagShape } from './argv-flags.ts';
import { makeTempDir } from './fs.ts';

describe('parseFlags', () => {
  test('a normal --flag value pair parses to a string value', () => {
    expect(parseFlags(['--flag', 'value'])).toEqual({ flag: 'value' });
  });

  test('a boolean flag with no trailing value parses to true', () => {
    expect(parseFlags(['--flag'])).toEqual({ flag: true });
  });

  test('a boolean flag followed by end-of-argv parses to true', () => {
    expect(parseFlags(['--tmp', 'x', '--flag'])).toEqual({ tmp: 'x', flag: true });
  });

  // The load-bearing fix: a flag immediately followed by another flag name must never swallow
  // that flag's name as a string value.
  test('a flag immediately followed by another flag name binds boolean true, never the flag name as a string', () => {
    expect(parseFlags(['--entity-key', '--live', '/x'])).toEqual({
      'entity-key': true,
      live: '/x',
    });
    expect(parseFlags(['--entity-key', '--live', '/x'])).not.toEqual({
      'entity-key': '--live',
    });
  });

  test('a non-flag leading token is skipped', () => {
    expect(parseFlags(['positional', '--flag', 'value'])).toEqual({ flag: 'value' });
  });

  test('stops parsing at POSIX end-of-options marker -- without creating an empty key', () => {
    expect(parseFlags(['--'])).toEqual({});
    expect(parseFlags(['--', '--dry-run', 'positional'])).toEqual({});
    expect(parseFlags(['--a', '1', '--', '--b', '2'])).toEqual({ a: '1' });
  });

  test('a flag immediately followed by -- binds boolean true and ignores tokens after --', () => {
    expect(parseFlags(['--flag', '--', '--after'])).toEqual({ flag: true });
  });
});

describe('requireFlag', () => {
  test('returns the string value when present', () => {
    expect(requireFlag({ flag: 'value' }, 'flag')).toBe('value');
  });

  test('throws when the value is the boolean true', () => {
    expect(() => requireFlag({ flag: true }, 'flag')).toThrow('missing required flag --flag');
  });

  test('throws when the flag is absent entirely', () => {
    expect(() => requireFlag({}, 'flag')).toThrow('missing required flag --flag');
  });
});

describe('unknownFlagKeys', () => {
  test('returns an empty array when every parsed key is known', () => {
    expect(unknownFlagKeys({ a: '1', b: '2' }, ['a', 'b', 'c'])).toEqual([]);
  });

  test('returns the unrecognized keys, preserving Flags iteration order', () => {
    expect(unknownFlagKeys({ a: '1', bogus: true, b: '2' }, ['a', 'b'])).toEqual(['bogus']);
  });

  test('an empty flags object has no unknown keys regardless of the known-key list', () => {
    expect(unknownFlagKeys({}, ['a', 'b'])).toEqual([]);
  });

  test('ignores tokens after POSIX -- so neither empty key nor trailing flags are reported unknown', () => {
    expect(unknownFlagKeys(parseFlags(['--known', '1', '--', '--unknown']), ['known'])).toEqual([]);
    expect(unknownFlagKeys(parseFlags(['--', '--dry-run', 'positional']), ['known'])).toEqual([]);
  });
});

describe('flagValues', () => {
  test('returns every string value of a repeated flag, in order', () => {
    expect(flagValues(['--dir', 'a', '--x', '1', '--dir', 'b'], 'dir')).toEqual(['a', 'b']);
  });

  test('skips a boolean occurrence and returns [] for an absent flag', () => {
    expect(flagValues(['--dir', '--other', 'v'], 'dir')).toEqual([]);
    expect(flagValues(['--other', 'v'], 'dir')).toEqual([]);
  });

  test('stops scanning at POSIX end-of-options marker --', () => {
    expect(flagValues(['--x', '1', '--', '--x', '2'], 'x')).toEqual(['1']);
    expect(flagValues(['--x', '--', 'val'], 'x')).toEqual([]);
    expect(flagValues(['--', '--x', '1'], 'x')).toEqual([]);
  });
});

describe('booleanFlag', () => {
  test('a bare switch is true, an absent one false, and a value is refused', () => {
    expect(booleanFlag(parseFlags(['--apply']), 'apply')).toBe(true);
    expect(booleanFlag({}, 'apply')).toBe(false);
    expect(() => booleanFlag(parseFlags(['--apply', 'true']), 'apply')).toThrow('--apply takes no value');
  });
});

describe('validateFlagShape', () => {
  const opts = { valueFlags: ['a', 'b'], booleanFlags: ['dry-run'] };

  test('returns null for clean argv with value flags, repeated flags, negative values, and boolean switches', () => {
    expect(validateFlagShape([], opts)).toBeNull();
    expect(validateFlagShape(['--a', '1', '--b', '-2', '--dry-run'], opts)).toBeNull();
    expect(validateFlagShape(['--dry-run', '--a', 'first', '--a', 'second'], opts)).toBeNull();
  });

  test.each([
    ['trailing valueless value flag', ['--a'], '--a requires a non-empty value'],
    ['valueless value flag before another flag', ['--a', '--b', '1'], '--a requires a non-empty value'],
    ['valueless value flag before --', ['--a', '--'], '--a requires a non-empty value'],
    ['empty value flag', ['--a', ''], '--a requires a non-empty value'],
    ['whitespace value flag', ['--a', '   '], '--a requires a non-empty value'],
    ['shadowed empty repeated value flag', ['--a', '', '--a', 'ok'], '--a requires a non-empty value'],
    ['trailing valueless repeated value flag', ['--a', 'ok', '--a'], '--a requires a non-empty value'],
    ['boolean flag given a value', ['--dry-run', 'true'], '--dry-run takes no value'],
    ['shadowed boolean flag given a value', ['--dry-run', 'true', '--dry-run'], '--dry-run takes no value'],
    ['leading positional argument', ['extra', '--a', '1'], 'unexpected argument: extra'],
    ['trailing positional argument', ['--a', '1', 'extra'], 'unexpected argument: extra'],
    ['short flag', ['-a', '1'], 'unexpected argument: -a'],
    ['bare POSIX --', ['--a', '1', '--'], 'unexpected argument: --'],
    ['unknown flag', ['--a', '1', '--bogus', 'x'], 'unknown flag: --bogus'],
  ])('rejects %s', (_label, argv, expected) => {
    expect(validateFlagShape(argv, opts)).toBe(expected);
  });

  test('supports a custom unexpectedArgPrefix', () => {
    expect(validateFlagShape(['extra'], { valueFlags: ['a'], unexpectedArgPrefix: 'Unknown argument' })).toBe('Unknown argument: extra');
    expect(validateFlagShape(['--'], { valueFlags: ['a'], unexpectedArgPrefix: 'Unknown argument' })).toBe('Unknown argument: --');
  });
});

describe('#2940 a switch given a value is a usage error, never a live run', () => {
  let dir: string;
  beforeAll(() => {
    dir = makeTempDir('boolean-flags');
    // No command may reach a forge or a model from here.
    for (const bin of ['gh', 'glab', 'tea', 'pi']) fs.writeFileSync(path.join(dir, bin), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test.each<[string, string[], number?]>([
    ['backlog-hygiene', ['close', '--dry-run', 'true', '--proposals-file', 'p.json', '--campaign-dir', '.']],
    ['forge-sync', ['--dry-run', 'true', '--campaign-dir', '.']],
    ['unharnessed-worker', ['--dry-run', 'true', '--role', 'reviewer', '--prompt', 'x']],
    ['triage-deferred-findings', ['--dry-run', 'true', '--offline', '--ledger', 'absent.json']],
    ['triage-deferred-findings', ['--promote', '--dry-run', 'true', '--ledger', '/absent/ledger.json'], 1],
    ['config-migrate', ['--dry-run', 'true', '--campaign-dir', '.']],
    ['merged-branch-cleanup', ['--dry-run', 'true', '--campaign-dir', '.', '--repo-root', '.']],
    ['staged-folder-cleanup', ['--dry-run', 'true', '--campaign-dir', '.', '--repo-root', '.']],
    ['cancel-stale-queued-runs', ['--dry-run', '--apply', 'true', '--repo', 'o/r']],
    ['doc-lifecycle-sweep', ['--apply', 'true', '--repo-root', '.']],
    ['doc-curate', ['--apply', 'true', '--repo-root', '.']],
    ['queue-migrate', ['--apply', 'true', '--campaign-dir', '.']],
    ['pr-deps-sync', ['--apply', 'true', '--campaign-dir', '.']],
    ['initiative-design', ['--apply', 'true', '--campaign-dir', '.']],
    ['stack-repair', ['repair', '--apply', 'true']],
  ])('%s %p', (script, args, code = 2) => {
    const r = Bun.spawnSync(['bun', path.join(import.meta.dir, '..', `${script}.ts`), ...args], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, UNHARNESSED_BIN: path.join(dir, 'pi') },
      stderr: 'pipe',
      stdout: 'pipe',
    });
    expect(r.stderr.toString()).toContain(`${args[args.indexOf('true') - 1]} takes no value`);
    expect(r.exitCode).toBe(code);
  });
});
