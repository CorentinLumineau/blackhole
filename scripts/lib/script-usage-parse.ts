// Pure parser for a script's usage text and for the `bun run scripts/<name>.ts ...` calls the
// playbooks quote (V-SCRIPTCALL-01). Content-first: no filesystem, so fixture strings drive the tests.
// Deliberately conservative: a shape this parser cannot read is skipped, never reported.
import { CWD_CLAUSE } from './script-invocations.ts';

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

const FENCE = /^\s*(?:[*>-]\s+)?```/;
const CALL = new RegExp(String.raw`bun run(?:\s+${CWD_CLAUSE})? (?:"[^"]*"|\S)*?scripts\/([a-z0-9-]+)\.ts(?![\w-])`, 'g');

/** The level of a character that opens or closes a nested text; it belongs to neither side. */
const EDGE = Number.POSITIVE_INFINITY;

/**
 * A mark that can open or close a nested text, with its backslashes, or a backtick. `'\\''` and `'"'"'` write a quote inside a
 * single-quoted text, so each is one mark that leaves that text open.
 */
const MARK = /(\\*)('(?:\\+'|\\*"'\\*")'|\$\(|["'()`])/g;

/**
 * The nesting level of each character: 0 outside, and a higher number of its own for each quoted text and `$(...)`. Marks pair as
 * they are written, not as one shell would read them, because a line can hold a command inside a command: `\"` closes only `\"`.
 * A mark opens only when its closer follows before the next backtick and, for a quote, before the text around it ends, so an
 * apostrophe or a stray quote in prose nests nothing. In a code block (`fenced`) a backtick ends no text.
 */
const nestingLevels = (text: string, fenced: boolean): number[] => {
  const marks = [...text.matchAll(MARK)].map((match) => {
    const slashes = match[1]!;
    const mark = match[2]!;
    // An outer text doubles the backslash of `\(` but adds none to a bare parenthesis, so any backslash makes one plain.
    const escaped = mark !== '$(' && (/[()]/.test(mark) ? slashes !== '' : slashes.length % 2 === 1);
    return { mark, at: match.index + slashes.length, name: escaped ? match[0] : mark };
  });
  type Mark = (typeof marks)[number];
  // Single quotes know no escape, so a backslash before their closer is part of the text.
  const closes = ({ name, mark }: Mark, closer: string): boolean => name === closer || (closer === "'" && mark === "'");
  const opens = (m: Mark, n: number, around: string): boolean => {
    if (m.mark === '`' || (/[()]$/.test(m.name) && m.name !== '$(')) return false;
    if (m.mark.startsWith("'") && /\w/.test(text[m.at - 1] ?? '')) return false;
    let depth = 0;
    for (let i = n + 1; i < marks.length; i += 1) {
      const x = marks[i]!;
      if (x.mark === '`' && !fenced) return false;
      if (closes(x, m.name === '$(' ? ')' : m.name)) return true;
      if (m.name === '$(') continue;
      if (around !== ')') {
        if (closes(x, around)) return false;
      } else if (text[m.at - 1] === '\\') {
        // A `)` is plain text inside quotes, so it bounds no quote that opens in `$(...)`. An escaped quote can also be a lone
        // character there (`cut -d\"`): it is one when the `)` of that `$(...)` comes first and no closer follows it directly.
        if (x.name === '(' || x.name === '$(') depth += 1;
        else if (x.name === ')' && (depth -= 1) < 0 && !text.startsWith(m.name, x.at + 1)) return false;
      }
    }
    return false;
  };
  const levels: number[] = [];
  const open = [{ level: 0, closer: '' }];
  let last = 0;
  marks.forEach((m, n) => {
    const { level, closer } = open.at(-1)!;
    while (levels.length < m.at) levels.push(level);
    let own = level;
    if (closes(m, closer)) {
      open.pop();
      // A subshell inside `$(...)` shares its level, so its closer is not an edge.
      own = open.at(-1)!.level === level ? level : EDGE;
    } else if (m.name === '(' && closer === ')') open.push({ level, closer });
    else if (opens(m, n, closer)) {
      last += 1;
      open.push({ level: last, closer: m.name === '$(' ? ')' : m.name });
      own = EDGE;
    }
    levels.push(...Array<number>(m.mark.length).fill(own));
  });
  while (levels.length < text.length) levels.push(open.at(-1)!.level);
  return levels;
};

/** The text from `from` to `end` or the end of the nesting level `level`, with everything nested deeper blanked. */
const ownText = (text: string, levels: number[], level: number, from: number, end: number): string => {
  let own = '';
  for (let i = from; i < end && levels[i]! >= level; i += 1) own += levels[i] === level ? text[i]! : ' ';
  return own;
};

// Calls quoted in a markdown file. `complete` is false when the call may continue past what the
// parser saw (an inline span with no closing backtick on the line, or a `...` elision). A call's
// arguments are the text of its own nesting level, up to the next call of that level.
export const extractScriptCalls = (md: string): ScriptCall[] => {
  const calls: ScriptCall[] = [];
  const lines = md.split('\n');
  let fenced = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (FENCE.test(lines[i]!)) {
      fenced = !fenced;
      continue;
    }
    let text = lines[i]!;
    const starts = [0];
    const first = i;
    while (/\\\s*$/.test(text) && i + 1 < lines.length && !FENCE.test(lines[i + 1]!)) {
      i += 1;
      text = `${text.replace(/\\\s*$/, '')} `;
      starts.push(text.length);
      text += lines[i]!;
    }
    const levels = nestingLevels(text, fenced);
    const matches = [...text.matchAll(CALL)];
    for (const [n, match] of matches.entries()) {
      const from = match.index! + match[0].length;
      const level = levels[match.index!]!;
      // `ownText` blanks a quoted path or `--cwd` value, so only the original text shows every next call.
      const next = matches.slice(n + 1).find((m) => levels[m.index!] === level);
      const rest = ownText(text, levels, level, from, next?.index ?? text.length);
      const grouped = fenced ? rest.replace(/\([^()]*\)/g, (g) => g.replace(/\|/g, '/')) : rest;
      const cut = grouped.split(fenced ? /`| \| | && | ; | > | 2>|\s#\s/ : /`| \| | && | ; | > | 2>|\s#\s|\)\s|\(/)[0]!;
      const cleaned = cut.replace(/"[^"]*"|'[^']*'|<[^>]*>/g, ' ');
      const word = cleaned.trim().split(/\s+/)[0] ?? '';
      calls.push({
        script: match[1]!,
        subcommand: /^[a-z][a-z0-9-]*$/.test(word) ? word : /^<[^>]*>/.test(cut.trim()) ? '*' : null,
        flags: [...new Set(cleaned.match(FLAG) ?? [])],
        complete: (fenced || text.includes('`', from)) && !/\.\.\./.test(cut),
        line: first + 1 + starts.findLastIndex((s) => s <= match.index!),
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
