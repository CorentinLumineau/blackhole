// Pure parser for a script's usage text and for the `bun run scripts/<name>.ts ...` calls the
// playbooks quote (V-SCRIPTCALL-01). Content-first: no filesystem, so fixture strings drive the tests.
// Deliberately conservative: a shape this parser cannot read is skipped, never reported.
export type UsageForm = { subcommands: string[]; flags: string[]; requiredFlags: string[] };
export type ScriptCall = { script: string; subcommand: string | null; flags: string[]; complete: boolean; line: number };

// Scripts whose usage text names only some of their modes (campaign-status.ts dispatches further
// subcommands and a default mode its usage constants omit): their calls are not checked.
export const PARTIAL_USAGE_SCRIPTS: ReadonlySet<string> = new Set(['campaign-status']);

const FLAG = /--[a-z][a-z0-9-]*/g;
const FORM_START = /^(?:bun run\b.*?scripts\/[a-z0-9-]+\.ts|[a-z0-9-]+\.ts)(?![\w-])/;
const SUBCOMMAND_LINE = /^[a-z][a-z0-9-]*\s+(?:--|\[|<)/;
const WRAP_LINE = /^(?:[[(]|--)/;

const stripQuotes = (line: string): string =>
  line
    .replace(/^\s*(?:\/\/|\*)?\s*/, '')
    .replace(/^['"`]/, '')
    .replace(/['"`,;+\\\s]*$/, '')
    .trim();

// `<a --x <n> | b | c>` : a leading alternation group becomes a `( ... )` group (its closing `>`
// is the one that balances the opening `<`) and its words are the subcommands.
const openGroup = (rest: string): { text: string; words: string[] } => {
  let depth = 0;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '<') depth += 1;
    else if (rest[i] === '>' && (depth -= 1) === 0) {
      const group = rest.slice(1, i);
      const flat = group.replace(/<[^>]*>/g, ' ');
      const words = [...flat.matchAll(/(?:^|\|\s*)([a-z][a-z0-9-]*)/g)].map((m) => m[1]!);
      return { text: `(${group})${rest.slice(i + 1)}`, words };
    }
  }
  return { text: rest, words: [] };
};

const parseForm = (text: string): UsageForm => {
  const withoutInterpolation = text.replace(/\$\{[^}]*\}/g, '');
  let rest = withoutInterpolation.replace(FORM_START, '').trim();
  const subcommands: string[] = [];
  if (/^<(?:subcommand|cmd|command)>/.test(rest)) subcommands.push('*');
  else if (rest.startsWith('<')) {
    const group = openGroup(rest);
    subcommands.push(...group.words);
    rest = group.text;
  } else {
    const first = rest.split(/\s+/)[0] ?? '';
    if (/^[a-z][a-z0-9-]*$/.test(first)) subcommands.push(first);
  }
  const structure = rest
    .replace(/<[^>]*>/g, ' ')
    .replace(/(--[a-z0-9-]+)\s*\|\s*(--[a-z0-9-]+)/g, '[$1] [$2]');
  const flags: string[] = [];
  const requiredFlags: string[] = [];
  let depth = 0;
  for (const token of structure.split(/(\s+|(?=[[\]()])|(?<=[[\]()]))/)) {
    if (token === '[' || token === '(') depth += 1;
    else if (token === ']' || token === ')') depth = Math.max(0, depth - 1);
    else if (/^--[a-z][a-z0-9-]*$/.test(token)) {
      flags.push(token);
      if (depth === 0) requiredFlags.push(token);
    }
  }
  return { subcommands, flags, requiredFlags };
};

// Every usage form in a script source: the text after `Usage:`/`usage:` and the consecutive lines
// that follow. A line opening with `bun run`/`<name>.ts` (or `<word> --flag`) starts a form; one
// opening with `[`, `(` or `--` wraps the previous form, whose required flags then span the
// wrapped lines (an alternative is written `(--a | --b)` or `[--a]`, both optional-depth). A
// `--flag ...  description` line (a column gap before prose) is a mode listing: its own form.
export const parseScriptUsage = (content: string): UsageForm[] => {
  const forms: { text: string }[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const match = /\b[Uu]sage:\s*(.*)$/.exec(lines[i]!);
    if (!match) continue;
    let script = '';
    const feed = (raw: string, first: boolean): boolean => {
      const piece = stripQuotes(raw);
      const start = FORM_START.exec(piece);
      if (start) {
        script = /([a-z0-9-]+\.ts)$/.exec(start[0])![1]!;
        forms.push({ text: piece });
      } else if (!first && script && SUBCOMMAND_LINE.test(piece)) forms.push({ text: `${script} ${piece}` });
      else if (!first && script && WRAP_LINE.test(piece) && / {2,}\S/.test(piece)) forms.push({ text: `${script} ${piece.split(/ {2,}/)[0]}` });
      else if (!first && forms.length && WRAP_LINE.test(piece)) {
        const last = forms[forms.length - 1]!;
        last.text += ` ${piece}`;
      } else if (!first && piece.startsWith('->')) return true;
      else return first;
      return true;
    };
    feed(match[1]!.replace(/\\n/g, '\n').split('\n')[0]!, true);
    for (const extra of match[1]!.replace(/\\n/g, '\n').split('\n').slice(1)) feed(extra, false);
    for (let j = i + 1; j < lines.length && feed(lines[j]!, false); j += 1);
  }
  return forms.map((f) => parseForm(f.text));
};

const CALL = /bun run(?: --cwd (?:"[^"]*"|<[^>]*>|\S+))? (?:"[^"]*"|\S)*?scripts\/([a-z0-9-]+)\.ts(?![\w-])(.*)$/;

// Calls quoted in a markdown file. `complete` is false when the call may continue past what the
// parser saw (an inline span with no closing backtick on the line, or a `...` elision).
export const extractScriptCalls = (md: string): ScriptCall[] => {
  const calls: ScriptCall[] = [];
  const lines = md.split('\n');
  let fenced = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(?:[*>-]\s+)?```/.test(lines[i]!)) {
      fenced = !fenced;
      continue;
    }
    const match = CALL.exec(lines[i]!);
    if (!match) continue;
    let rest = match[2]!;
    let end = i;
    while (/\\\s*$/.test(rest) && end + 1 < lines.length) {
      end += 1;
      rest = `${rest.replace(/\\\s*$/, '')} ${lines[end]!}`;
    }
    const closed = rest.includes('`');
    const grouped = fenced ? rest.replace(/\([^()]*\)/g, (g) => g.replace(/\|/g, '/')) : rest;
    const cut = grouped.split(fenced ? /`| \| | && | ; | > | 2>|\s#\s/ : /`| \| | && | ; | > | 2>|\s#\s|\)\s|\(/)[0]!;
    const cleaned = cut.replace(/"[^"]*"|'[^']*'|<[^>]*>/g, ' ');
    const first = cleaned.trim().split(/\s+/)[0] ?? '';
    calls.push({
      script: match[1]!,
      subcommand: /^[a-z][a-z0-9-]*$/.test(first) ? first : /^<[^>]*>/.test(cut.trim()) ? '*' : null,
      flags: [...new Set(cleaned.match(FLAG) ?? [])],
      complete: (fenced || closed) && !/\.\.\./.test(cut),
      line: i + 1,
    });
  }
  return calls;
};

// Drift messages for the calls of one markdown file against each script's usage forms. A script
// absent from `usageByScript` (no parseable usage) is skipped.
export const findScriptCallDrifts = (
  mdContent: string,
  usageByScript: Record<string, UsageForm[]>,
  label = 'md',
): string[] => {
  const drifts: string[] = [];
  for (const call of extractScriptCalls(mdContent)) {
    const forms = usageByScript[call.script];
    if (!forms?.length || PARTIAL_USAGE_SCRIPTS.has(call.script)) continue;
    const where = `${label}:${call.line} scripts/${call.script}.ts`;
    const declared = new Set(forms.flatMap((f) => f.subcommands));
    const anySubcommand = declared.has('*');
    const matching = forms.filter((f) =>
      call.subcommand === null
        ? f.subcommands.length === 0 || anySubcommand
        : call.subcommand === '*' || f.subcommands.includes(call.subcommand) || f.subcommands.includes('*'),
    );
    if (!matching.length && declared.size && !anySubcommand) {
      drifts.push(`${where}: ${call.subcommand === null ? 'no subcommand given' : `unknown subcommand ${call.subcommand}`}`);
      continue;
    }
    const scoped = matching.length ? matching : forms;
    const known = new Set(forms.flatMap((f) => (anySubcommand || !declared.size ? f.flags : scoped.flatMap((s) => s.flags))));
    const unknown = call.flags.filter((flag) => !known.has(flag));
    if (unknown.length) {
      drifts.push(`${where}: unknown flag ${unknown.join(', ')}`);
      continue;
    }
    if (!call.complete) continue;
    if (!scoped.some((f) => f.requiredFlags.every((flag) => call.flags.includes(flag)))) {
      const missing = scoped[0]!.requiredFlags.filter((flag) => !call.flags.includes(flag));
      drifts.push(`${where}: missing required flag ${missing.join(', ')}`);
    }
  }
  return drifts;
};
