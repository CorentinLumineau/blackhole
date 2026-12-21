import { describe, expect, test } from 'bun:test';
import { MIN_CHECKED_CALLS, runChecks, scanTree } from './script-call-usage.check.ts';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../lib/test-fixtures.ts';
import { extractScriptCalls, parseScriptUsage, scanScriptCalls, type UsageForm } from '../lib/script-usage-parse.ts';

const HYGIENE = [
  'const USAGE = [',
  "  'Usage: bun run scripts/backlog-hygiene.ts run [--campaign-dir <dir>] [--dry-run]',",
  "  '       bun run scripts/backlog-hygiene.ts detect [--campaign-dir <dir>]',",
  '].join("\\n");',
].join('\n');
const PACE = [
  '// Usage: bun run scripts/pace-gate.ts --current <n> --max <n> [--usage-file <path>] [--catchup]',
].join('\n');
const drifts = (md: string, u: Record<string, UsageForm[]>): string[] => scanScriptCalls(md, u).drifts;
const usage = { 'backlog-hygiene': parseScriptUsage(HYGIENE), 'pace-gate': parseScriptUsage(PACE) };

describe('parseScriptUsage', () => {
  test('reads subcommands, flags and required flags from multi-line usage', () => {
    expect(parseScriptUsage(HYGIENE)).toEqual([
      { subcommands: ['run'], flags: ['--campaign-dir', '--dry-run'], requiredFlags: [] },
      { subcommands: ['detect'], flags: ['--campaign-dir'], requiredFlags: [] },
    ]);
    expect(parseScriptUsage(PACE)[0]!.requiredFlags).toEqual(['--current', '--max']);
  });

  test('a script with no usage text yields no forms', () => {
    expect(parseScriptUsage('const x = 1;')).toEqual([]);
  });
});

describe('scanScriptCalls', () => {
  test('a call matching the usage passes', () => {
    expect(drifts('Run `bun run scripts/backlog-hygiene.ts run --dry-run` now.', usage)).toEqual([]);
  });

  test('a missing subcommand is reported', () => {
    expect(drifts('`bun run scripts/backlog-hygiene.ts`', usage)).toEqual([
      'md:1 scripts/backlog-hygiene.ts: no subcommand given',
    ]);
  });

  test('an unknown subcommand and an unknown flag are reported', () => {
    expect(drifts('`bun run scripts/backlog-hygiene.ts nuke`', usage)[0]).toContain('unknown subcommand nuke');
    expect(drifts('`bun run scripts/backlog-hygiene.ts run --bogus`', usage)[0]).toContain('unknown flag --bogus');
  });

  test('a missing required flag is reported, a truncated call is exempt', () => {
    expect(drifts('`bun run scripts/pace-gate.ts --catchup`', usage)).toEqual([
      'md:1 scripts/pace-gate.ts: missing required flag --current, --max',
    ]);
    expect(drifts('`bun run scripts/pace-gate.ts --catchup ...`', usage)).toEqual([]);
  });

  test('a bare call to a single-form required-flag script is reported', () => {
    expect(drifts('`bun run scripts/pace-gate.ts`', usage)).toEqual([
      'md:1 scripts/pace-gate.ts: missing required flag --current, --max',
    ]);
  });

  test('a bare call to a script whose usage wraps across lines is reported (V-SCRIPTCALL-01)', () => {
    const wrapped = [
      '// Usage: bun run scripts/audit-context.ts --repo-dir <dir> --base-ref <ref>',
      '//   --issue-ref <N> (--plan-file <path> | --no-plan-reason <why>)',
      '//   --queue-file <q> [--out <file>]',
    ].join('\n');
    const forms = parseScriptUsage(wrapped);
    expect(forms[0]!.requiredFlags).toEqual(['--repo-dir', '--base-ref', '--issue-ref', '--queue-file']);
    const audit = { 'audit-context': forms };
    expect(drifts('`bun run scripts/audit-context.ts`', audit)).toEqual([
      'md:1 scripts/audit-context.ts: missing required flag --repo-dir, --base-ref, --issue-ref, --queue-file',
    ]);
    expect(drifts('`bun run scripts/audit-context.ts --repo-dir a --base-ref b --issue-ref 1 --queue-file q`', audit)).toEqual([]);
  });

  test('mode lines with a description column are separate forms, not one conjunction', () => {
    const modes = parseScriptUsage(
      ['const USAGE = `usage: exp.ts [--campaign-dir <dir>]', '  --turn-end --turn-id <n>   record a turn', '  --comparison-table [--json]   render`;'].join('\n'),
    );
    expect(modes.map((f) => f.requiredFlags)).toEqual([[], ['--turn-end', '--turn-id'], ['--comparison-table']]);
    expect(drifts('`bun run scripts/exp.ts --turn-end --turn-id 3`', { exp: modes })).toEqual([]);
  });

  test('a script without usage text is skipped', () => {
    expect(drifts('`bun run scripts/other.ts --x`', usage)).toEqual([]);
  });

  test('--cwd, placeholders and a backslash continuation are read as one call', () => {
    const md = 'bun run --cwd <plugin root> scripts/pace-gate.ts \\\n  --current <n> --max <n> --catchup\n';
    expect(extractScriptCalls(md)[0]).toMatchObject({ script: 'pace-gate', flags: ['--current', '--max', '--catchup'] });
    expect(drifts(md, usage)).toEqual([]);
  });

  test('an alternation group and a <command> placeholder are read as subcommands', () => {
    const peers = {
      'peer-campaigns': parseScriptUsage("'Usage: bun run scripts/peer-campaigns.ts <heartbeat --turn <n> | detect | release> [--campaign-dir <dir>]'"),
    };
    expect(peers['peer-campaigns']![0]!.subcommands).toEqual(['heartbeat', 'detect', 'release']);
    expect(drifts('`bun run scripts/peer-campaigns.ts release`', peers)).toEqual([]);
    expect(drifts('`bun run scripts/peer-campaigns.ts <command> ...`', peers)).toEqual([]);
    expect(drifts('`bun run scripts/peer-campaigns.ts purge`', peers)[0]).toContain('unknown subcommand purge');
  });
});

describe('runChecks', () => {
  test('every quoted script call in src/**/*.md matches its usage (V-SCRIPTCALL-01)', () => {
    expect(runChecks()).toEqual([{ id: 'V-SCRIPTCALL-01', ok: true }]);
  });

  test('the live tree checks at least the regression floor of calls', () => {
    const { checked } = scanTree();
    expect(checked).toBeGreaterThanOrEqual(MIN_CHECKED_CALLS);
    expect(MIN_CHECKED_CALLS).toBeGreaterThanOrEqual(100);
  });
});

describe('positive control', () => {
  const withFixture = (extra: (p: { src: string; scripts: string }) => void, run: (p: { src: string; scripts: string }) => void): void =>
    withTempDir('script-call-', (dir) => {
      const paths = { src: path.join(dir, 'src'), scripts: path.join(dir, 'scripts') };
      fs.mkdirSync(paths.src);
      fs.mkdirSync(paths.scripts);
      fs.writeFileSync(path.join(paths.src, 'a.md'), '`bun run scripts/doctor.ts`\n`bun run scripts/doctor.ts --x`\n');
      fs.writeFileSync(path.join(paths.scripts, 'doctor.ts'), 'const x = 1;\n');
      extra(paths);
      run(paths);
    });

  test('a tree whose calls are all skipped fails, naming the checked count and the floor', () => {
    withFixture(() => {}, (paths) => {
      const [result] = runChecks(paths);
      expect(result!.ok).toBe(false);
      expect(result!.detail).toContain(`checked 0 calls in full, below the floor of ${MIN_CHECKED_CALLS}`);
      expect(result!.detail).toContain('partial 0, skipped 2');
    });
  });

  test('a tree of only incomplete calls fails the floor and reports both counts', () => {
    withFixture(
      ({ src, scripts }) => {
        fs.writeFileSync(path.join(scripts, 'tool.ts'), "// Usage: bun run scripts/tool.ts --a <n>\n");
        fs.writeFileSync(path.join(src, 'c.md'), '`bun run scripts/tool.ts --a ...`\n'.repeat(MIN_CHECKED_CALLS + 5));
      },
      (paths) => {
        const [result] = runChecks(paths);
        expect(result!.ok).toBe(false);
        expect(result!.detail).toContain(`checked 0 calls in full, below the floor of ${MIN_CHECKED_CALLS}`);
        expect(result!.detail).toContain(`partial ${MIN_CHECKED_CALLS + 5}`);
      },
    );
  });

  test('a script with no parseable usage outside the exemption map fails naming the script', () => {
    withFixture(
      ({ src, scripts }) => {
        fs.writeFileSync(path.join(src, 'b.md'), '`bun run scripts/mystery.ts`\n');
        fs.writeFileSync(path.join(scripts, 'mystery.ts'), 'const x = 1;\n');
      },
      (paths) => expect(runChecks(paths)[0]!.detail).toContain('scripts/mystery.ts: no parseable usage text'),
    );
  });
});
