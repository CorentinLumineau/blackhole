import { describe, expect, test } from 'bun:test';
import { extractScriptCalls, findScriptCallDrifts, parseScriptUsage } from '../lib/script-usage-parse.ts';

const HYGIENE = [
  'const USAGE = [',
  "  'Usage: bun run scripts/backlog-hygiene.ts run [--campaign-dir <dir>] [--dry-run]',",
  "  '       bun run scripts/backlog-hygiene.ts detect [--campaign-dir <dir>]',",
  '].join("\\n");',
].join('\n');
const PACE = [
  '// Usage: bun run scripts/pace-gate.ts --current <n> --max <n> [--usage-file <path>] [--catchup]',
].join('\n');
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

describe('findScriptCallDrifts', () => {
  test('a call matching the usage passes', () => {
    expect(findScriptCallDrifts('Run `bun run scripts/backlog-hygiene.ts run --dry-run` now.', usage)).toEqual([]);
  });

  test('a missing subcommand is reported', () => {
    expect(findScriptCallDrifts('`bun run scripts/backlog-hygiene.ts`', usage)).toEqual([
      'md:1 scripts/backlog-hygiene.ts: no subcommand given',
    ]);
  });

  test('an unknown subcommand and an unknown flag are reported', () => {
    expect(findScriptCallDrifts('`bun run scripts/backlog-hygiene.ts nuke`', usage)[0]).toContain('unknown subcommand nuke');
    expect(findScriptCallDrifts('`bun run scripts/backlog-hygiene.ts run --bogus`', usage)[0]).toContain('unknown flag --bogus');
  });

  test('a missing required flag is reported, a truncated call is exempt', () => {
    expect(findScriptCallDrifts('`bun run scripts/pace-gate.ts --catchup`', usage)).toEqual([
      'md:1 scripts/pace-gate.ts: missing required flag --current, --max',
    ]);
    expect(findScriptCallDrifts('`bun run scripts/pace-gate.ts --catchup ...`', usage)).toEqual([]);
  });

  test('a script without usage text is skipped', () => {
    expect(findScriptCallDrifts('`bun run scripts/other.ts --x`', usage)).toEqual([]);
  });

  test('--cwd, placeholders and a backslash continuation are read as one call', () => {
    const md = 'bun run --cwd <plugin root> scripts/pace-gate.ts \\\n  --current <n> --max <n> --catchup\n';
    expect(extractScriptCalls(md)[0]).toMatchObject({ script: 'pace-gate', flags: ['--current', '--max', '--catchup'] });
    expect(findScriptCallDrifts(md, usage)).toEqual([]);
  });

  test('an alternation group and a <command> placeholder are read as subcommands', () => {
    const peers = {
      'peer-campaigns': parseScriptUsage("'Usage: bun run scripts/peer-campaigns.ts <heartbeat --turn <n> | detect | release> [--campaign-dir <dir>]'"),
    };
    expect(peers['peer-campaigns']![0]!.subcommands).toEqual(['heartbeat', 'detect', 'release']);
    expect(findScriptCallDrifts('`bun run scripts/peer-campaigns.ts release`', peers)).toEqual([]);
    expect(findScriptCallDrifts('`bun run scripts/peer-campaigns.ts <command> ...`', peers)).toEqual([]);
    expect(findScriptCallDrifts('`bun run scripts/peer-campaigns.ts purge`', peers)[0]).toContain('unknown subcommand purge');
  });
});
