// Pure parser for a script's usage text and for the `bun run scripts/<name>.ts ...` calls the
// playbooks quote (V-SCRIPTCALL-01). Content-first: no filesystem, so fixture strings drive the tests.
// Deliberately conservative: a shape this parser cannot read is skipped, never reported.
import { CWD_CLAUSE, CWD_FLAG } from './script-invocations.ts';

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

/** A text to read as a command, with the place of each of its characters in the markdown text. */
type Layer = { text: string; at: number[] };
/** A layer that was read: `own` is its text with everything nested deeper blanked. */
type Command = Layer & { own: string };
/** What the texts of one line share: whether a backtick nests a command (in a code block), and the steps taken so far. */
type Line = { ticks: boolean; steps: number };
type Closer = '"' | '\\"' | ')' | '`';

/** What stands before the value of a JSON or YAML string, and what follows it. */
const DATA_KEY = /(?:"\s*:\s*|[[,]\s*|^\s*(?:- )?[\w-]+:\s+)$/;
const DATA_END = /^\s*(?:[,}\]:]|#|$)/;
/** What stands right after a quoted text that is an item of a list, or part of a sentence. After any other mark the shell word goes on. */
const QUOTED_TEXT_ENDS = /^(?:[\]},\u0080-\uffff]|:[[{]*\\?['"]|\\n|\.\w+\(|[^a-zA-Z0-9\s'"$`\\]+(?:[\s;|&<>()]|$))/;
const MAX_DEPTH = 50;
/** Bounds the time on a line of marks that never close. No call is read from a line that needs more. */
const MAX_STEPS = 2_000_000;

const slice = ({ text, at }: Layer, from: number, to: number): Layer => ({ text: text.slice(from, to), at: at.slice(from, to) });

/** The text without one layer of backslashes: each one before a character of `escaped` is dropped. */
const unescaped = (layer: Layer, escaped: string): Layer => {
  const kept: number[] = [];
  for (let i = 0; i < layer.text.length; i += 1) {
    if (layer.text[i] === '\\' && escaped.includes(layer.text[i + 1] ?? ' ')) i += 1;
    kept.push(i);
  }
  return { text: kept.map((i) => layer.text[i]).join(''), at: kept.map((i) => layer.at[i]!) };
};

/** A quote with its neighbours that can be an apostrophe, as in `don't`. */
const APOSTROPHE = /^\w'(?:s|t|re|ve|ll|d|m)\b/;
/** A quote with its neighbours that can end a text: it stands after a word or at the start (`^`), and nothing is glued to it. */
const CLOSING_QUOTE = /^[\^\w}\])/;.!?]['"][\s;|&<>)]?$/;
/** A quote with its neighbours that can open a text which goes on in the next line. */
const OPENING_QUOTE = /^[\s=(:,[{^]['"][^\s;|&)]?$/;

const around = (text: string, i: number, after: number): string => (text[i - 1] ?? '^') + text.slice(i, i + after);
const canBeApostrophe = (text: string, i: number): boolean => APOSTROPHE.test(around(text, i, 4));
/** The apostrophe of a placeholder, as in `<the owner's file>` or `<the owners' file>`. */
const inPlaceholder = (text: string, i: number): boolean =>
  (canBeApostrophe(text, i) || /^s' \w/.test(around(text, i, 3))) &&
  /<[^<>'"]*$/.test(text.slice(Math.max(0, i - 80), i)) &&
  /^'[^<>'"]*\w>/.test(text.slice(i, i + 80));

type Quotes = {
  /** The end of the quoted text that opens at `i`, without regard for what nests in it, or -1. In `$'...'` a backslash escapes. */
  end: (i: number) => number;
  /** Whether the quote at `i` is a character. `closing`: it can also be the end of a text of an earlier line. */
  isCharacter: (i: number, closing?: boolean) => boolean;
};

/**
 * Tells a quote that opens a text from an apostrophe or the end of a text of an earlier line. Both readings are tried on the rest
 * of the text, and the one that leaves no quote open holds. When that does not decide, it is a
 * character in a comment, and where the quoted text would hide a call.
 */
const quotesOf = (text: string): Quotes => {
  /** Whether `'...\'` would end the text at `i`: right for bash, but such a quote is nearly always an escaped one outside quotes. */
  const endsAtEscape = (i: number, end: number): boolean => text[i] === "'" && text[i - 1] !== '$' && text[end - 1] === '\\' && (end > i + 2 || text[end + 1] === "'");
  let table: { ends: Int32Array; closes: Uint8Array } | undefined;
  const build = (): { ends: Int32Array; closes: Uint8Array } => {
    const size = text.length;
    const ends = new Int32Array(size + 2).fill(-1);
    const closes = new Uint8Array(size + 2).fill(1);
    let nextSingle = -1;
    /** The next `'` and `"` that no backslash escapes, from each place on. */
    const single = new Int32Array(size + 2).fill(-1);
    const double = new Int32Array(size + 2).fill(-1);
    for (let i = size - 1; i >= 0; i -= 1) {
      const ch = text[i]!;
      const step = ch === '\\' ? 2 : 1;
      single[i] = ch === "'" ? i : single[i + step]!;
      double[i] = ch === '"' ? i : double[i + step]!;
      closes[i] = closes[Math.min(i + step, size)]!;
      if (ch === '"' || (ch === "'" && !inPlaceholder(text, i))) {
        const end = ch === '"' ? double[i + 1]! : text[i - 1] === '$' ? single[i + 1]! : nextSingle;
        ends[i] = end;
        const asCharacter = canBeApostrophe(text, i) && closes[i + 1] === 1;
        closes[i] = asCharacter || (end < 0 ? OPENING_QUOTE.test(around(text, i, 2)) : closes[end + 1] === 1 && !endsAtEscape(i, end)) ? 1 : 0;
        if (ch === "'") nextSingle = i;
      }
    }
    return { ends, closes };
  };
  const end = (i: number): number => (table ??= build()).ends[i]!;
  return {
    end,
    isCharacter: (i, closing = false) => {
      if (end(i) < 0) return true;
      if (!closing && !canBeApostrophe(text, i)) return false;
      const asQuote = table!.closes[end(i) + 1] === 1 && !endsAtEscape(i, end(i));
      const asCharacter = table!.closes[i + 1] === 1;
      return asQuote === asCharacter ? /^\s*#/.test(text) || text.slice(i, end(i)).includes('scripts/') : asCharacter;
    },
  };
};

/**
 * Finds where a nested text of a shell command ends: the index of its closer, or -1 when it never closes. Whatever opens inside
 * it is skipped as a whole, and a mark inside it that never closes is a character.
 */
const closerFinder = (text: string, line: Line, quotes = quotesOf(text)): ((closer: Closer, from: number) => number) => {
  const known = new Map<string, number>();
  const find = (closer: Closer, from: number, depth: number): number => {
    const key = closer + from;
    if (known.has(key)) return known.get(key)!;
    let found = -1;
    const skip = (inner: Closer, start: number): number => {
      const end = depth < MAX_DEPTH ? find(inner, start, depth + 1) : -1;
      return end < 0 ? start - 1 : end;
    };
    for (let i = from; i < text.length && (line.steps += 1) < MAX_STEPS; i += 1) {
      const ch = text[i]!;
      if (closer === '\\"' ? ch === '\\' && text[i + 1] === '"' : ch === closer) {
        found = i;
        break;
      }
      // An unescaped quote ends the text around a pair of escaped ones.
      if (closer === '\\"' && ch === '"') break;
      if (ch === '\\') i += closer === '\\"' && text.startsWith('\\\\\\"', i) ? 3 : 1;
      else if (closer === '`' || closer === '\\"') continue;
      else if (ch === '$' && text[i + 1] === '(') i = skip(')', i + 2);
      else if (ch === '`' && line.ticks) i = skip('`', i + 1);
      else if (closer === ')' && ch === '(') i = skip(')', i + 1);
      else if (closer === ')' && ch === '"') i = skip('"', i + 1);
      else if (closer === ')' && ch === "'") i = quotes.isCharacter(i) ? i : quotes.end(i);
    }
    known.set(key, found);
    return found;
  };
  return (closer, from) => find(closer, from, 0);
};

/** The end of the JSON or YAML string that opens at `open`, or -1 when the quote there is one of a shell command. */
const dataStringEnd = (text: string, open: number): number => {
  if (!DATA_KEY.test(text.slice(Math.max(0, open - 80), open))) return -1;
  let end = open + 1;
  while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
  if (end >= text.length || !DATA_END.test(text.slice(end + 1, end + 80))) return -1;
  // A shell quote inside `$(...)` ends it in the middle: what stands before that quote leaves the `$(` open.
  const value = unescaped({ text: text.slice(open + 1, end), at: [] }, '"\\').text;
  return closerFinder(`${value})`, { ticks: false, steps: 0 })(')', 0) < 0 ? -1 : end;
};

/**
 * The commands in a text, from the outside in. A quoted word is read again as a command after its quotes and one layer of
 * backslashes are gone, as `bash -c`, `ssh` and a JSON reader see it; a `$(...)` is read as it stands.
 */
const readCommands = (layer: Layer, line: Line, depth = 0): Command[] => {
  const { text, at } = layer;
  const quotes = quotesOf(text);
  const find = closerFinder(text, line, quotes);
  const own = text.split('');
  const nested: Command[] = [];
  let word: Layer = { text: '', at: [] };
  let quoted = false;
  let quoteEnd = -1;
  const indent = text.search(/\S/);
  /** No quoted text has come yet on the line, so its next quote can end one that opened on an earlier line. */
  let first = depth === 0;

  const descend = (inner: Layer): void => {
    if (depth < MAX_DEPTH && inner.text.includes('scripts/')) nested.push(...readCommands(inner, line, depth + 1));
  };
  const add = (part: Layer): void => {
    word.text += part.text;
    for (const place of part.at) word.at.push(place);
  };
  const endWord = (): void => {
    if (quoted) descend(word);
    word = { text: '', at: [] };
    quoted = false;
  };
  /** Reads the `$(...)` or backticked command at `i`, if one closes there, and gives the index after it. */
  const substitution = (i: number): number => {
    const tick = line.ticks && text[i] === '`';
    if (!tick && !text.startsWith('$(', i)) return i;
    const from = i + (tick ? 1 : 2);
    const end = find(tick ? '`' : ')', from);
    if (end < 0) return i;
    descend(tick ? unescaped(slice(layer, from, end), '`$\\') : slice(layer, from, end));
    add({ text: '_', at: [at[i]!] });
    return end + 1;
  };
  /**
   * Whether a `$(` between the two places never closes: the command in it goes on in the next line, and the quote around it too.
   * Asked only where the quote that seems to end the text stands as one that opens a text in that command.
   */
  const staysOpen = (from: number, to: number): boolean => {
    for (let i = from; i < to; i += 1) {
      if (text[i] === '\\') i += 1;
      else if (text.startsWith('$(', i)) {
        const end = find(')', i + 2);
        if (end < 0) return true;
        i = end;
      }
    }
    return false;
  };
  const doubleQuoted = (from: number, to: number): void => {
    for (let i = from; i < to; ) {
      const after = substitution(i);
      if (after > i) i = after;
      else {
        if (text[i] === '\\' && '"\\$`'.includes(text[i + 1]!)) i += 1;
        add(slice(layer, i, i + 1));
        i += 1;
      }
    }
  };

  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    let after = substitution(i);
    const quote = ch === "'" || ch === '"';
    const closing = quote && first && CLOSING_QUOTE.test(i === indent ? `^${text.slice(i, i + 2)}` : around(text, i, 2));
    if (ch === "'") {
      const end = quotes.isCharacter(i, closing) ? -1 : quotes.end(i);
      if (end >= 0) {
        const part = slice(layer, i + 1, end);
        add(text[i - 1] === '$' ? unescaped(part, '\'"\\') : part);
        after = end + 1;
        quoted = true;
      }
    } else if (ch === '"' && !(closing && quotes.isCharacter(i, closing))) {
      const data = dataStringEnd(text, i);
      const close = data < 0 ? find('"', i + 1) : data;
      const end = data < 0 && /[\s=]/.test(text[close - 1] ?? '') && staysOpen(i + 1, close) ? -1 : close;
      if (data >= 0) {
        endWord();
        descend(unescaped(slice(layer, i + 1, end), '"\\'));
      } else if (end >= 0) {
        doubleQuoted(i + 1, end);
        quoted = true;
      }
      if (end >= 0) after = end + 1;
    } else if (depth === 0 && text.startsWith('\\"', i) && !/\w/.test(text[i - 1] ?? '')) {
      // The line can be the middle of a longer quoted command, where escaped quotes are the plain ones.
      const end = find('\\"', i + 2);
      if (end >= 0) {
        add(unescaped(slice(layer, i + 2, end), '"\\$`'));
        after = end + 2;
        quoted = true;
      }
    }
    if (closing) first = false;
    if (after > i) {
      own.fill(' ', i, after);
      i = after;
      quoteEnd = quoted ? after : -1;
      if (quote) first = false;
      continue;
    }
    if (/[\s;|&<>()]/.test(ch) || (i === quoteEnd && QUOTED_TEXT_ENDS.test(text.slice(i, i + 12)))) endWord();
    else add(slice(layer, ch === '\\' ? i + 1 : i, i + (ch === '\\' ? 2 : 1)));
    i += ch === '\\' ? 2 : 1;
  }
  endWord();
  return [{ ...layer, own: own.join('') }, ...nested];
};

/** A backtick, except the two around the value of a call's `--cwd`. */
const SPAN_END = new RegExp(`${CWD_FLAG}(?:\`[^\`]*\`|"[^"]*") (?=\\S*scripts/)|\``, 'g');

/** The commands of a markdown line. Outside a code block a backtick ends an inline span, and no command goes past it. */
const lineCommands = (text: string, fenced: boolean): Command[] => {
  if (!text.includes('scripts/')) return [];
  const ends = fenced ? [] : [...text.matchAll(SPAN_END)].filter((mark) => mark[0] === '`').map((mark) => mark.index);
  return [...ends, text.length].flatMap((end, n) => {
    const from = n ? ends[n - 1]! + 1 : 0;
    const line = { ticks: fenced, steps: 0 };
    const commands = readCommands({ text: text.slice(from, end), at: Array.from({ length: end - from }, (_, i) => from + i) }, line);
    return line.steps < MAX_STEPS ? commands : [];
  });
};

/** The calls of a command itself. One that starts in a nested text belongs to that text, and hides none that starts inside its match. */
const ownCalls = ({ text, own }: Command): RegExpExecArray[] => {
  const calls: RegExpExecArray[] = [];
  CALL.lastIndex = 0;
  for (let match = CALL.exec(text); match; match = CALL.exec(text)) {
    if (own[match.index] === ' ') CALL.lastIndex = match.index + 1;
    else calls.push(match);
  }
  return calls;
};

// Calls quoted in a markdown file. `complete` is false when the call may continue past what the
// parser saw (an inline span with no closing backtick on the line, or a `...` elision). A call's
// arguments are the text of its own command, up to the next call in it.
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
    const found: { at: number; call: ScriptCall }[] = [];
    for (const command of lineCommands(text, fenced)) {
      const matches = ownCalls(command);
      for (const [n, match] of matches.entries()) {
        const at = command.at[match.index]!;
        const from = match.index + match[0].length;
        const rest = command.own.slice(from, matches[n + 1]?.index);
        const grouped = fenced ? rest.replace(/\([^()]*\)/g, (g) => g.replace(/\|/g, '/')) : rest;
        const cut = grouped.split(fenced ? /`| \| | && | ; | > | 2>|\s#\s/ : /`| \| | && | ; | > | 2>|\s#\s|\)\s|\(/)[0]!;
        const cleaned = cut.replace(/<[^>]*>/g, ' ');
        const word = cleaned.trim().split(/\s+/)[0] ?? '';
        found.push({
          at,
          call: {
            script: match[1]!,
            subcommand: /^[a-z][a-z0-9-]*$/.test(word) ? word : /^<[^>]*>/.test(cut.trim()) ? '*' : null,
            flags: [...new Set(cleaned.match(FLAG) ?? [])],
            complete: (fenced || text.includes('`', command.at[from - 1])) && !/\.\.\./.test(cut),
            line: first + 1 + starts.findLastIndex((s) => s <= at),
          },
        });
      }
    }
    calls.push(...found.sort((a, b) => a.at - b.at).map(({ call }) => call));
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
