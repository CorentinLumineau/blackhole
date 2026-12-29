import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import * as parseModule from './script-usage-parse.ts';
import {
  UNPARSEABLE_USAGE_SCRIPTS,
  extractScriptCalls,
  parseScriptUsage,
  scanScriptCalls,
} from './script-usage-parse.ts';

const MODES = [
  'const USAGE = `usage: exp.ts [--campaign-dir <dir>]',
  '  --turn-end --turn-id <n>   record a turn',
  '  --other   do the other thing`;',
].join('\n');

const root = path.resolve(import.meta.dir, '..', '..');

describe('mode-listing forms require their own mode flag', () => {
  const exp = { exp: parseScriptUsage(MODES) };
  const scan = (call: string) => scanScriptCalls(`\`bun run scripts/exp.ts ${call}\``, exp).drifts;

  test('a call carrying its own mode flag and that form flags passes', () => {
    expect(scan('--turn-end --turn-id 3')).toEqual([]);
    expect(scan('--other')).toEqual([]);
  });

  test('a call with no mode flag matches only the optional base form', () => {
    expect(scan('--campaign-dir x')).toEqual([]);
  });

  test('a mode flag without the form required companion flag is reported', () => {
    expect(scan('--turn-end')).toEqual(['md:1 scripts/exp.ts: missing required flag --turn-id']);
  });

  test('a flag that belongs only to another mode form does not satisfy this one', () => {
    expect(scan('--turn-id 3')).toEqual(['md:1 scripts/exp.ts: missing required flag --turn-end']);
    expect(scan('--turn-end --campaign-dir x')).toEqual(['md:1 scripts/exp.ts: missing required flag --turn-id']);
  });
});

describe('a usage text of only mode-listing lines', () => {
  const only = { tool: parseScriptUsage(['// Usage: tool.ts --alpha <n>', '//   --beta   do beta'].join('\n')) };
  const scan = (call: string) => scanScriptCalls(`\`bun run scripts/tool.ts ${call}\``, only).drifts;

  test('a call with no mode flag is reported, a call with its own mode flag passes', () => {
    expect(scan('')).toEqual(['md:1 scripts/tool.ts: missing required flag --alpha']);
    expect(scan('--beta')).toEqual([]);
    expect(scan('--alpha 1')).toEqual([]);
  });
});

describe('scanScriptCalls counts', () => {
  test('counts compared calls and skipped calls separately', () => {
    const usage = { exp: parseScriptUsage(MODES), blank: [], other: [] };
    const md = ['`bun run scripts/exp.ts --other`', '`bun run scripts/other.ts`', '`bun run scripts/unknown.ts`'].join('\n');
    const result = scanScriptCalls(md, usage);
    expect(result.checked).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.drifts).toEqual(['md:2 scripts/other.ts: no parseable usage text and not in UNPARSEABLE_USAGE_SCRIPTS']);
  });

  test('a named exemption is skipped without a drift', () => {
    const result = scanScriptCalls('`bun run scripts/doctor.ts`', { doctor: [] });
    expect(result).toEqual({ drifts: [], checked: 0, partial: 0, skipped: 1 });
  });
});

describe('UNPARSEABLE_USAGE_SCRIPTS', () => {
  test('names exactly the scripts with no readable usage text, each with a reason', () => {
    expect([...UNPARSEABLE_USAGE_SCRIPTS.keys()].sort()).toEqual(
      [
        'compute-body-hash',
        'doc-health-signal',
        'doctor',
        'release-trailers',
        'stack-parent',
      ],
    );
    for (const reason of UNPARSEABLE_USAGE_SCRIPTS.values()) expect(reason.trim().length).toBeGreaterThan(0);
  });

  test('every exempted script still has no parseable usage (a stale exemption fails)', () => {
    for (const script of UNPARSEABLE_USAGE_SCRIPTS.keys()) {
      const source = fs.readFileSync(path.join(root, 'scripts', `${script}.ts`), 'utf-8');
      expect(parseScriptUsage(source)).toEqual([]);
    }
  });
});

describe('campaign-status usage', () => {
  const forms = parseScriptUsage(fs.readFileSync(path.join(root, 'scripts', 'campaign-status.ts'), 'utf-8'));

  test('is no longer a blanket-skipped script', () => {
    expect('PARTIAL_USAGE_SCRIPTS' in parseModule).toBe(false);
  });

  test('declares every mode the dispatcher handles', () => {
    const subcommands = new Set(forms.flatMap((f) => f.subcommands));
    const flags = new Set(forms.flatMap((f) => f.flags));
    for (const sub of ['config-summary', 'target', 'usage-caps', 'release-contract']) expect(subcommands.has(sub)).toBe(true);
    for (const flag of ['--summary', '--stale-check', '--record-refresh', '--json', '--html', '--data', '--db-batch']) {
      expect(flags.has(flag)).toBe(true);
    }
  });

  test('each flag mode is its own form that requires that flag', () => {
    const required = new Set(forms.flatMap((f) => f.requiredFlags));
    for (const flag of ['--summary', '--stale-check', '--record-refresh', '--html', '--data', '--db-batch']) {
      expect(required.has(flag)).toBe(true);
    }
  });
});

describe('campaign-status header against the dispatcher', () => {
  const source = fs.readFileSync(path.join(root, 'scripts', 'campaign-status.ts'), 'utf-8');
  const forms = parseScriptUsage(source);

  test('every subcommand and mode main() dispatches is declared in the Usage block', () => {
    const subcommands = [...source.matchAll(/process\.argv\[2\] === '([a-z-]+)'/g)].map((m) => m[1]!);
    const modes = [...source.matchAll(/\bmode === '([a-z-]+)'/g)].map((m) => m[1]!).filter((m) => m !== 'dashboard');
    expect(subcommands.length).toBeGreaterThanOrEqual(3);
    expect(modes.length).toBeGreaterThanOrEqual(4);
    const declaredSubcommands = new Set(forms.flatMap((f) => f.subcommands));
    const declaredFlags = new Set(forms.flatMap((f) => f.flags));
    for (const sub of subcommands) expect(declaredSubcommands.has(sub)).toBe(true);
    for (const mode of modes) expect(declaredSubcommands.has(mode) || declaredFlags.has(`--${mode}`)).toBe(true);
  });
});

describe('usage alternation and continuation rules', () => {
  test('a top-level `a --p <v> | b --q <v>` splits into two subcommand forms', () => {
    const forms = parseScriptUsage("// Usage: bun run scripts/x.ts a --p <v> | b --q <v>");
    expect(forms).toEqual([
      { subcommands: ['a'], flags: ['--p'], requiredFlags: ['--p'] },
      { subcommands: ['b'], flags: ['--q'], requiredFlags: ['--q'] },
    ]);
  });

  test('alternation inside [], <> and () does not split', () => {
    for (const group of ['[--a | --b]', '[a | b]', '(a | b)', '<a | b>']) {
      const forms = parseScriptUsage(`// Usage: bun run scripts/x.ts ${group} --p <v>`);
      expect(forms.length).toBe(1);
      expect(forms[0]!.flags).toContain('--p');
    }
    expect(parseScriptUsage('// Usage: bun run scripts/x.ts <a --p | b>')[0]!.subcommands).toEqual(['a', 'b']);
  });

  test('a `|`-led continuation line wraps onto the previous form', () => {
    const forms = parseScriptUsage(["const U =", "  'Usage: bun run scripts/x.ts a --p <v> ' +", "  '| b --q <v>';"].join('\n'));
    expect(forms.map((f) => f.subcommands)).toEqual([['a'], ['b']]);
    expect(forms[1]!.requiredFlags).toEqual(['--q']);
  });

  test('a `bun scripts/x.ts` usage without `run` parses', () => {
    expect(parseScriptUsage('// Usage: bun scripts/x.ts a --p <v>')).toEqual([{ subcommands: ['a'], flags: ['--p'], requiredFlags: ['--p'] }]);
  });
});

describe('campaign-record usage', () => {
  const forms = parseScriptUsage(fs.readFileSync(path.join(root, 'scripts', 'campaign-record.ts'), 'utf-8'));

  test('--campaign-dir is valid on every subcommand form', () => {
    expect(forms.length).toBeGreaterThan(5);
    for (const form of forms) expect(form.flags).toContain('--campaign-dir');
    expect(scanScriptCalls('`bun run scripts/campaign-record.ts ask --campaign-dir x`', { 'campaign-record': forms }).drifts).toEqual([]);
  });
});

describe('several calls on one line', () => {
  const usage = {
    a: parseScriptUsage('// Usage: bun run scripts/a.ts [--one]'),
    tool: parseScriptUsage('// Usage: bun run scripts/tool.ts --must <n>'),
  };
  const fence = (...lines: string[]) => ['```', ...lines, '```'].join('\n');
  const flagsOf = (...lines: string[]) => extractScriptCalls(fence(...lines)).map((c) => [c.script, c.flags]);

  test('each occurrence is one call with its own script, subcommand and flags', () => {
    const md = 'Run `bun run scripts/a.ts go --one`, then `bun run scripts/b.ts stop --two` or `bun run --cwd <root> scripts/c.ts --three`.';
    expect(extractScriptCalls(md)).toEqual([
      { script: 'a', subcommand: 'go', flags: ['--one'], complete: true, line: 1 },
      { script: 'b', subcommand: 'stop', flags: ['--two'], complete: true, line: 1 },
      { script: 'c', subcommand: null, flags: ['--three'], complete: true, line: 1 },
    ]);
  });

  test('flags stay with their call where only prose separates two calls', () => {
    const calls = extractScriptCalls(fence('bun run scripts/a.ts --one then bun run scripts/b.ts --two'));
    expect(calls.map((c) => [c.script, c.flags])).toEqual([['a', ['--one']], ['b', ['--two']]]);
  });

  test.each([
    ['a quoted path', 'bun run "$ROOT"/scripts/b.ts'],
    ['a wholly quoted path', 'bun run "$ROOT/scripts/b.ts"'],
    ['a quoted --cwd value', 'bun run --cwd "$ROOT" scripts/b.ts'],
  ])('a following call with %s ends the arguments of the call before it', (_case, next) => {
    const expected = [['a', ['--one']], ['b', ['--two']]];
    expect(flagsOf(`bun run scripts/a.ts --one || ${next} --two`)).toEqual(expected);
    expect(flagsOf('bun run scripts/a.ts --one \\', `  || ${next} --two`)).toEqual(expected);
    expect(flagsOf(`x=$(bun run scripts/a.ts --one || ${next} --two)`)).toEqual(expected);
  });

  test('a nested call with a quoted path does not end the outer call', () => {
    const calls = extractScriptCalls(fence('bun run scripts/tool.ts --id $(bun run "$ROOT"/scripts/a.ts --one) --must 1'));
    expect(calls.map((c) => [c.script, c.flags])).toEqual([['tool', ['--id', '--must']], ['a', ['--one']]]);
  });

  test('a drift in a later call is reported with its script and line', () => {
    const md = 'intro\n`bun run scripts/a.ts --one` and `bun run scripts/tool.ts`';
    expect(scanScriptCalls(md, usage).drifts).toEqual(['md:2 scripts/tool.ts: missing required flag --must']);
  });

  test('piped calls in a code block are separate calls', () => {
    const calls = extractScriptCalls(fence('bun run scripts/a.ts --x | bun run scripts/b.ts --y'));
    expect(calls.map((c) => [c.script, c.flags])).toEqual([['a', ['--x']], ['b', ['--y']]]);
  });

  test('an earlier call of a closed inline span is still held to its required flags', () => {
    const result = scanScriptCalls('`bun run scripts/tool.ts && bun run scripts/a.ts --one`', usage);
    expect(result).toEqual({ drifts: ['md:1 scripts/tool.ts: missing required flag --must'], checked: 2, partial: 0, skipped: 0 });
  });

  test('a call on a continuation line is reported once and keeps its own flags', () => {
    const calls = extractScriptCalls(fence('bun run scripts/a.ts --one \\', '  then bun run scripts/b.ts --two'));
    expect(calls.map((c) => [c.script, c.flags, c.line])).toEqual([['a', ['--one'], 2], ['b', ['--two'], 3]]);
  });

  test.each([
    ['a command substitution', '$(bun run scripts/a.ts)'],
    ['a quoted command substitution', '"$(bun run scripts/a.ts)"'],
    ['a double-quoted text', '"bun run scripts/a.ts"'],
    ['a single-quoted text', "'bun run scripts/a.ts'"],
    ['an escaped quote', '"say \\"bun run scripts/a.ts\\" now"'],
    ['a substitution that holds a subshell', '$( (cd x) && bun run scripts/a.ts)'],
  ])('a call inside %s leaves the later flags to the outer call', (_case, nested) => {
    const drifts = (...lines: string[]) => scanScriptCalls(fence(...lines), usage).drifts;
    expect(drifts(`bun run scripts/tool.ts --must 1 --note ${nested} --one`)).toEqual(['md:2 scripts/tool.ts: unknown flag --note, --one']);
    expect(drifts('bun run scripts/tool.ts --must 1 \\', `  --note ${nested} --one`)).toEqual(['md:2 scripts/tool.ts: unknown flag --note, --one']);
    expect(drifts(`bun run scripts/tool.ts ${nested} --must 1`)).toEqual([]);
  });

  test('a call inside another one keeps its own flags', () => {
    const calls = extractScriptCalls(fence('bun run scripts/tool.ts --id $(bun run scripts/a.ts --one) --must 1'));
    expect(calls.map((c) => [c.script, c.flags])).toEqual([['tool', ['--id', '--must']], ['a', ['--one']]]);
  });

  test.each([
    ['a JSON string', (args: string) => `"command": "bun run \\"\${ROOT:-.cursor}\\"/scripts/tool.ts ${args}",`],
    ['a bash -c text', (args: string) => `bash -c "bun run \\"$ROOT\\"/scripts/tool.ts ${args}"`],
  ])('a call with an escaped quote in %s is read whole', (_case, line) => {
    const drifts = (args: string) => scanScriptCalls(fence(line(args)), usage).drifts;
    expect(drifts('--must 1')).toEqual([]);
    expect(drifts('--must 1 --bogus')).toEqual(['md:2 scripts/tool.ts: unknown flag --bogus']);
    expect(drifts('')).toEqual(['md:2 scripts/tool.ts: missing required flag --must']);
  });

  const quoted = (text: string) => `"${text.replace(/[\\"$]/g, (c) => `\\${c}`)}"`;
  test.each([
    ['a command substitution', (line: string) => `x=$(${line})`],
    ['bash -c in double quotes', (line: string) => `bash -c ${quoted(line)}`],
    ["bash -c in single quotes with '\\''", (line: string) => `bash -c '${line.replace(/'/g, `'\\''`)}'`],
    [`bash -c in single quotes with '"'"'`, (line: string) => `bash -c '${line.replace(/'/g, `'"'"'`)}'`],
    ['a JSON string', (line: string) => `"command": ${JSON.stringify(line)},`],
    ['bash -c in a JSON string', (line: string) => `"command": ${JSON.stringify(`bash -c ${quoted(line)}`)},`],
    ['bash -c over ssh', (line: string) => `ssh host ${quoted(`bash -c ${quoted(line)}`)} && echo done`],
  ])('nested calls keep their own flags inside %s', (_case, wrap) => {
    const drifts = (args: string) => scanScriptCalls(fence(wrap(`bun run scripts/tool.ts ${args}`)), usage).drifts;
    for (const nested of ['$(bun run scripts/a.ts --one)', '"$(bun run scripts/a.ts --one)"', '"bun run scripts/a.ts --one"', '$(grep -c \\( f)', '"f(x)"', '"$(bun run scripts/a.ts --one ")")"', '$(cut -d\\" -f2 f)', "$(cut -d\\' -f2 f)", "'a b'", "'see `x`'"]) {
      expect(drifts(`--must ${nested}`)).toEqual([]);
      expect(drifts(`${nested} --must "$n" && echo "done"`)).toEqual([]);
      expect(drifts(`--must ${nested} --bogus "$n"`)).toEqual(['md:2 scripts/tool.ts: unknown flag --bogus']);
      expect(drifts(nested)).toEqual(['md:2 scripts/tool.ts: missing required flag --must']);
    }
  });

  const single = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
  const usageWithId = { tool: parseScriptUsage('// Usage: bun run scripts/tool.ts --must <n> [--id <t>]') };
  test.each([
    ['an escaped quote before a command that ends the substitution', String.raw`bun run scripts/tool.ts --id "$(grep -c \" f)" --must 1 @ && echo \"done\"`],
    ['an unbalanced bracket in a JSON string', String.raw`"command": "x=$(bun run scripts/tool.ts --id \"a) b\" --must 1 @)",`],
    ['an unbalanced bracket in a JSON array', String.raw`["bash", "-c", "x=$(bun run scripts/tool.ts --id \"a) b\" --must 1 @)"]`],
    ['an unbalanced bracket in a YAML value', String.raw`command: "x=$(bun run scripts/tool.ts --id \"a) b\" --must 1 @)"`],
    ['an unbalanced bracket in bash -c', String.raw`bash -c "x=\$(bun run scripts/tool.ts --id \"a) b\" --must 1 @)"`],
    ['an unbalanced bracket in bash -c over ssh', String.raw`ssh h "bash -c \"x=\\\$(bun run scripts/tool.ts --id \\\"1) first\\\" --must 1 @)\""`],
    ['a single quote in double quotes in single quotes', String.raw`v=$(tr -d '"'"'" < f) && bun run scripts/tool.ts --id "$v" --must 1 @`],
    ['a value spliced into single quotes', String.raw`bash -c 'echo "'"$v"'"' && bun run scripts/tool.ts --must "$v" @`],
    ['a colon between two quoted texts', String.raw`echo "$a":"$(bun run scripts/tool.ts --id "$n" --must 1 @)"`],
    ['a comma between two quoted texts', String.raw`echo "$a", "$(bun run scripts/tool.ts --id "$n" --must 1 @)"`],
    ['a comma as a quoted value in brackets', String.raw`["$(cut -d "," f | bun run scripts/tool.ts --id "," --must 1 @)"]`],
    ['a shell quote in a here-document that looks like JSON', String.raw`{"version": "$(bun run scripts/tool.ts --id "$n" --must 1 @)"}`],
    ['a volume option', String.raw`docker run -v "$PWD":"$(bun run scripts/tool.ts --must "$n" @)" img`],
    ['bash -c in bash -c in a JSON string', `{"command": ${JSON.stringify(`bash -c ${single(`bash -c ${single("bun run scripts/tool.ts --id 'x y' --must 1 @")}`)}`)}}`],
    ['an escaped quote in an ANSI-C string', String.raw`bun run scripts/tool.ts --id $'it\'s' --must '1' @ && echo 'ok'`],
    ['an ANSI-C string in a substitution', String.raw`x=$(bun run scripts/tool.ts --id $'it\') s' --must '1' @)`],
    ['the end of a single-quoted text of an earlier line', "}' f.json; bun run scripts/tool.ts --id 'x' --must 1 @"],
    ['the end of a double-quoted text of an earlier line', 'it\'s done" && bun run scripts/tool.ts --id "x" --must 1 @'],
    ['a closing quote at the start of the line', "'; bun run scripts/tool.ts --id 'x' --must 1 @"],
    ['an apostrophe in a comment', "# don't: bun run scripts/tool.ts --id 'x' --must 1 @"],
    ['placeholders with an apostrophe', "bun run scripts/tool.ts --id <the owner's file> --must <the run's number> @"],
    ['a quoted separator glued to an option', 'cut -d" " -f1 f && bun run scripts/tool.ts --id "x" --must 1 @'],
    ['a single-quoted separator glued to an option', "awk -F' ' 1 f | bun run scripts/tool.ts --id 'x' --must 1 @"],
    ['a quoted text glued to a variable', "echo $v' a' && bun run scripts/tool.ts --id 'x' --must 1 @"],
    ['the end of a multi-line awk program', "  print $1}' f | bun run scripts/tool.ts --id 'x' --must \"it's\" @"],
    ['a separator before a text that goes on in the next line', 'cut -d" " -f1 f && bun run scripts/tool.ts --id "x" --must 1 @ && echo "goes on'],
    ['two apostrophes around the call', "# it's bun run scripts/tool.ts --id 'x' --must 1 @ and that's all"],
    ['an emoji', 'echo "🚀 $(date)" && bun run scripts/tool.ts --id "🚀" --must 1 @'],
  ])('%s hides no flag, in a code block or inline', (_case, line) => {
    for (const wrap of [fence, (text: string) => `See \`${text}\` now`]) {
      expect(scanScriptCalls(wrap(line.replace(' @', '')), usageWithId).drifts).toEqual([]);
      const drifts = scanScriptCalls(wrap(line.replace('@', '--bogus')), usageWithId).drifts;
      expect(drifts.map((drift) => drift.replace(/^md:\d /, ''))).toEqual(['scripts/tool.ts: unknown flag --bogus']);
    }
  });

  test.each([
    ['in double quotes', 'gh pr comment --body "Run `bun run scripts/tool.ts --id "$n" --must 1 @` now"'],
    ['after a closed quote', 'echo "$(date): `bun run scripts/tool.ts --id "$n" --must 1 @`"'],
    ['after an inch mark', 'a 5" pipe: `bun run scripts/tool.ts --id "$n" --must 1 @`'],
  ])('a backticked command %s in a code block keeps its own quotes', (_case, line) => {
    expect(scanScriptCalls(fence(line.replace(' @', '')), usageWithId).drifts).toEqual([]);
    expect(scanScriptCalls(fence(line.replace('@', '--bogus')), usageWithId).drifts).toEqual(['md:2 scripts/tool.ts: unknown flag --bogus']);
  });

  test.each([
    ['single-quoted strings', "['bun run scripts/tool.ts --must 1','echo --bogus']"],
    ['escaped strings of an object', String.raw`{\"a\":\"bun run scripts/tool.ts --must 1\",\"b\":\"--bogus\"}`],
    ['escaped objects of an array', String.raw`[{\"a\":\"bun run scripts/tool.ts --must 1\"},{\"a\":\"--bogus\"}]`],
  ])('a list of %s without spaces keeps its strings apart', (_case, line) => {
    for (const md of [fence(line), `See \`${line}\` now`]) expect(scanScriptCalls(md, usageWithId)).toEqual({ drifts: [], checked: 1, partial: 0, skipped: 0 });
  });

  test.each([
    ['an array element', (text: string) => `"${text}",`],
    ['the last item of a list', (text: string) => `entry: ["bash", "-c", '${text}']`],
    ['a value of an object', (text: string) => `{'cmd': '${text}'}`],
    ['a function argument', (text: string) => `execSync('${text}', { cwd })`],
    ['an attribute', (text: string) => `<step run="${text}"/>`],
    ['a sentence', (text: string) => `Run "${text}", then push.`],
    ['the end of a sentence', (text: string) => `Run "${text}".`],
    ['bold text', (text: string) => `**"${text}"** first`],
    ['a text before a dash', (text: string) => `Run '${text}'—then push`],
  ])('the mark after a quoted call in %s is no part of the call', (_case, quote) => {
    const line = quote('bun run scripts/tool.ts go');
    for (const md of [fence(line), `See \`${line}\` now`, line]) expect(extractScriptCalls(md).map((c) => [c.script, c.subcommand, c.flags])).toEqual([['tool', 'go', []]]);
  });

  test('a glob or a list value in a quoted command does not end the command', () => {
    for (const value of ['"*.ts"', '"@f"', '"{a}"']) expect(flagsOf(`bash -c "bun run scripts/a.ts --one ${value} --two"`)).toEqual([['a', ['--one', '--two']]]);
  });

  test.each([
    ['a quoted substitution', '"$(cat f)"'],
    ['a quoted sum', '"$((i+1))"'],
    ['a quoted text', '"a b"'],
  ])('%s does not end a quoted substitution that closes on a later line', (_case, value) => {
    expect(flagsOf(`x="$(bun run scripts/a.ts --one ${value} --two |`, '  jq -r .x)"')).toEqual([['a', ['--one', '--two']]]);
    expect(flagsOf(`x="$(bun run scripts/a.ts --one ${value} \\`, '  --two', ')"')).toEqual([['a', ['--one', '--two']]]);
  });

  test('a quoted text that ends in bun run hides no later call', () => {
    expect(flagsOf('echo "bun run "; bun run "$D/scripts/a.ts"')).toEqual([['a', []]]);
  });

  test('the backticks of a --cwd value do not make a call outside a code span complete', () => {
    expect(extractScriptCalls('Run bun run --cwd `<root>` scripts/tool.ts').map((c) => [c.script, c.complete])).toEqual([['tool', false]]);
  });

  test('a backticked --cwd value does not end a call outside a code block', () => {
    const calls = extractScriptCalls('| bun run --cwd `<root>` scripts/a.ts --one | `bun run --cwd <root>` and `bun run scripts/b.ts --two` |');
    expect(calls.map((c) => [c.script, c.flags])).toEqual([['a', ['--one']], ['b', ['--two']]]);
  });

  test.each(['see', 's', 't', 'd', 'm', 're', 've', 'll'])("a quote inside a word belongs to that word: pre'%s", (rest) => {
    for (const line of [`bun run scripts/tool.ts --must 1 --id pre'${rest} --bogus'`, `x="$(bun run scripts/tool.ts --id pre'${rest} --bogus' --must 1)"`]) {
      expect(scanScriptCalls(fence(line), usageWithId)).toEqual({ drifts: [], checked: 1, partial: 0, skipped: 0 });
    }
  });

  test('a line of thousands of marks that never close is skipped, not reported', () => {
    expect(scanScriptCalls(fence(`bun run scripts/tool.ts --must 1 ${'$( '.repeat(3000)} --id "--bogus"`), usageWithId).drifts).toEqual([]);
  });

  test.each([
    ['quotes that never close, each a layer deeper', Array.from({ length: 40 }, (_, i) => `${'\\'.repeat(2 * i + 1)}"$(`).join(' ')],
    ['substitutions that never close', '"$('.repeat(20_000)],
    ['substitutions that close in the wrong order', `${'"$('.repeat(20_000)}${')"'.repeat(20_000)}`],
  ])('a line of %s is read in bounded time', (_case, marks) => {
    const start = performance.now();
    extractScriptCalls(fence(`bun run scripts/a.ts --one ${marks}`));
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('thousands of calls on one line are read in linear time', () => {
    const line = Array(8000).fill('bun run scripts/a.ts --one "x"').join(' ; ');
    const start = performance.now();
    expect(extractScriptCalls(fence(line))).toHaveLength(8000);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('an apostrophe or a stray quote in prose hides no call and no flag', () => {
    const calls = extractScriptCalls("It's `bun run scripts/a.ts --one`, isn't 5\" `bun run scripts/b.ts --two` the script's next step?");
    expect(calls.map((c) => [c.script, c.flags, c.complete])).toEqual([['a', ['--one'], true], ['b', ['--two'], true]]);
  });
});
