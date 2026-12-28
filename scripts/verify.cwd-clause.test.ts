import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { findConsumerReleaseImpositions } from './checks/consumer-release-imposition.check.ts';
import { findMissingCwdPin, findPlaceholderCwdPin } from './checks/cwd-pin-guard.check.ts';
import {
  findAliasInvocations,
  findForgeTextArguments,
  findHardcodedPluginRootInvocations,
  findUnguardedSubstitutions,
} from './checks/playbook-invocation.check.ts';
import { extractScriptCalls } from './lib/script-usage-parse.ts';

type Guard = { read: (line: string) => unknown[]; call: (pin: string) => string };

const GUARDS = {
  alias: { read: (line) => findAliasInvocations(line, 'f', ['status']), call: (pin) => `bun run ${pin} status` },
  'unguarded substitution': {
    read: (line) => findUnguardedSubstitutions(line, 'f'),
    call: (pin) => `gh issue view $(bun run ${pin} scripts/a.ts)`,
  },
  'forge text': {
    read: (line) => findForgeTextArguments(line, 'f'),
    call: (pin) => `bun run ${pin} scripts/a.ts --text "<title>"`,
  },
  'hardcoded plugin root': {
    read: (line) => findHardcodedPluginRootInvocations(line, 'f'),
    call: (pin) => `bun run ${pin} "$BLACKHOLE_PLUGIN_ROOT"/scripts/a.ts`,
  },
  'release imposition': {
    read: (line) => findConsumerReleaseImpositions(line, 'f'),
    call: (pin) => `bun run ${pin} release`,
  },
  'script usage': {
    read: (line) => extractScriptCalls(['```', line, '```'].join('\n')),
    call: (pin) => `bun run ${pin} scripts/a.ts --flag`,
  },
} satisfies Record<string, Guard>;

const expectBothFormsRead = ({ read, call }: Guard, value: string): void => {
  const spaced = read(call(`--cwd ${value}`));
  expect(spaced).toHaveLength(1);
  expect(read(call(`--cwd=${value}`))).toEqual(spaced);
};

describe('the --cwd clause of a documented script call', () => {
  describe('reads --cwd=<dir> as it reads --cwd <dir>', () => {
    test.each(Object.keys(GUARDS) as (keyof typeof GUARDS)[])('%s', (name) => {
      expectBothFormsRead(GUARDS[name], '/r');
    });

    test('plugin-root placeholder', () => {
      expectBothFormsRead({ read: (line) => findPlaceholderCwdPin(line, 'f'), call: (pin) => pin }, '<plugin root>');
    });

    test('a pinned call', () => {
      const call = (pin: string): string => `bun run ${pin}scripts/plan-quality-gate.ts`;
      expect(findMissingCwdPin(call(''), 'f')).toHaveLength(1);
      expect(findMissingCwdPin(call('--cwd /r '), 'f')).toEqual([]);
      expect(findMissingCwdPin(call('--cwd=/r '), 'f')).toEqual([]);
    });

    test.each(['--cwd /r ', '--cwd=/r ', '--cwd "a b" '])('a call without a pin after one with %s', (pin) => {
      const line = `bun run ${pin}scripts/plan-quality-gate.ts && bun run scripts/plan-quality-gate.ts`;
      expect(findMissingCwdPin(line, 'f')).toEqual(['f:1']);
    });
  });

  test.each([
    ['release imposition', '"a b"'],
    ['forge text', '`git rev-parse --show-toplevel`'],
    ['script usage', '`git rev-parse --show-toplevel`'],
  ] as const)('%s reads the value %s', (name, value) => {
    expectBothFormsRead(GUARDS[name], value);
  });

  test('no guard spells the clause out', () => {
    // The option name followed by `\s` or by a group; prose such as `--cwd <dir>` does not match.
    const spelledOut = /--cwd(?:\\s| ?\(\?:)/;
    const files = [
      ...fs
        .readdirSync(path.join(root, 'scripts/checks'))
        .filter((name) => name.endsWith('.check.ts'))
        .map((name) => `scripts/checks/${name}`),
      'scripts/lib/script-usage-parse.ts',
    ];
    expect(files.filter((file) => spelledOut.test(fs.readFileSync(path.join(root, file), 'utf-8')))).toEqual([]);
  });
});
