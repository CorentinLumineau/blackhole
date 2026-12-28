// Pure parser for a script's usage text and for the `bun run scripts/<name>.ts ...` calls the
// playbooks quote (V-SCRIPTCALL-01). Content-first: no filesystem, so fixture strings drive the tests.
// Deliberately conservative: a shape this parser cannot read is skipped, never reported.
export type UsageForm = { subcommands: string[]; flags: string[]; requiredFlags: string[] };
export type ScriptCall = { script: string; subcommand: string | null; flags: string[]; complete: boolean; line: number };

// Scripts whose source carries no usage text this parser can read (argv handled ad hoc, or the
// text is not shaped `Usage: bun [run] scripts/<name>.ts ...`): script -> why. A call to one of them
// is counted as skipped. A script outside this map that yields no usage forms fails the check, so
// the set cannot grow silently.
export const UNPARSEABLE_USAGE_SCRIPTS: ReadonlyMap<string, string> = new Map([
  ['stack-parent', 'argv handled ad hoc, no usage string'],
  ['doctor', 'argv handled ad hoc, no usage string'],
  ['release-trailers', 'argv handled ad hoc, no usage string'],
  ['doc-health-signal', 'argv handled ad hoc, no usage string'],
  ['compute-body-hash', 'argv handled ad hoc, no usage string'],
]);

const FLAG = /--[a-z][a-z0-9-]*/g;
const FORM_START = /^(?:bun\b.*?scripts\/[a-z0-9-]+\.ts|[a-z0-9-]+\.ts)(?![\w-])/;
const SUBCOMMAND_LINE = /^[a-z][a-z0-9-]*\s+(?:--|\[|<)/;
const WRAP_LINE = /^(?:[[(]|--|\|\s)/;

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

// `<script> a ... | b ...` : a top-level ` | ` before a lowercase word separates whole subcommand
// forms. Alternation inside `[]`, `()` or `<>` (a flag choice, a value list) never splits.
const splitAlternatives = (text: string): string[] => {
  const script = FORM_START.exec(text)?.[0];
  if (!script) return [text];
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '[' || ch === '(' || ch === '<') depth += 1;
    else if (ch === ']' || ch === ')' || ch === '>') depth = Math.max(0, depth - 1);
    else if (ch === '|' && depth === 0 && text[i - 1] === ' ' && /^ [a-z]/.test(text.slice(i + 1, i + 3))) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((part, n) => (n === 0 ? part.trim() : `${script} ${part.trim()}`));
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
  return forms.flatMap((f) => splitAlternatives(f.text)).map(parseForm);
};

const CALL = /bun run(?: --cwd (?:"[^"]*"|<[^>]*>|\S+))? (?:"[^"]*"|\S)*?scripts\/([a-z0-9-]+)\.ts(?![\w-])/g;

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
    for (const match of lines[i]!.matchAll(CALL)) {
      let tail = lines[i]!.slice(match.index! + match[0].length);
      let end = i;
      while (/\\\s*$/.test(tail) && end + 1 < lines.length) {
        end += 1;
        tail = `${tail.replace(/\\\s*$/, '')} ${lines[end]!}`;
      }
      // A call's arguments end where the next call starts, but the backtick that closes its span may
      // follow that call, so it is looked up in the whole tail.
      const next = tail.search(CALL);
      const rest = next < 0 ? tail : tail.slice(0, next);
      const closed = tail.includes('`');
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
  }
  return calls;
};

// `checked` counts calls compared in full (subcommand, flags and required flags); `partial` those
// compared for subcommand and flags only (an elided or unterminated call); `skipped` those not compared.
export type ScanResult = { drifts: string[]; checked: number; partial: number; skipped: number };

// Drift messages for the calls of one markdown file against each script's usage forms, with the
// number of calls compared (`checked`) and not compared (`skipped`). A script absent from
// `usageByScript` is not known to the caller and is skipped; a script present with no forms is
// skipped only when named in UNPARSEABLE_USAGE_SCRIPTS, otherwise it is a drift.
export const scanScriptCalls = (
  mdContent: string,
  usageByScript: Record<string, UsageForm[]>,
  label = 'md',
): ScanResult => {
  const drifts: string[] = [];
  let checked = 0;
  let partial = 0;
  let skipped = 0;
  for (const call of extractScriptCalls(mdContent)) {
    const forms = usageByScript[call.script];
    const where = `${label}:${call.line} scripts/${call.script}.ts`;
    if (!forms || UNPARSEABLE_USAGE_SCRIPTS.has(call.script)) {
      skipped += 1;
      continue;
    }
    if (!forms.length) {
      drifts.push(`${where}: no parseable usage text and not in UNPARSEABLE_USAGE_SCRIPTS`);
      continue;
    }
    if (call.complete) checked += 1;
    else partial += 1;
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
    // A form's leading required flag selects it: a call naming it is held to that form, so an
    // optional-only base form cannot absolve a call that names a mode but omits the mode's flags.
    const claimed = scoped.filter((f) => f.requiredFlags[0] !== undefined && call.flags.includes(f.requiredFlags[0]));
    // No mode named: a flag only a mode form declares still needs that mode's own flag.
    const base = scoped.filter((f) => f.requiredFlags.length === 0);
    const stray = claimed.length || !base.length ? [] : call.flags.filter((flag) => !base.some((f) => f.flags.includes(flag)));
    const owner = stray.length ? scoped.find((f) => f.requiredFlags.length && stray.some((flag) => f.flags.includes(flag))) : undefined;
    if (owner) {
      drifts.push(`${where}: missing required flag ${owner.requiredFlags.filter((flag) => !call.flags.includes(flag)).join(', ')}`);
      continue;
    }
    const candidates = claimed.length ? claimed : scoped;
    if (!candidates.some((f) => f.requiredFlags.every((flag) => call.flags.includes(flag)))) {
      const missing = candidates[0]!.requiredFlags.filter((flag) => !call.flags.includes(flag));
      drifts.push(`${where}: missing required flag ${missing.join(', ')}`);
    }
  }
  return { drifts, checked, partial, skipped };
};
