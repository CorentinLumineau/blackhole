export type TsTokenKind = 'ident' | 'string' | 'template_head' | 'template_middle' | 'template_tail' | 'number' | 'regex' | 'punct';

export type TsToken = {
  kind: TsTokenKind;
  value: string;
};

export type TsTokenSpan = TsToken & {
  start: number;
  end: number;
};

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'case',
  'throw',
  'new',
  'await',
  'yield',
  'else',
  'do',
  'default',
]);

/** A `(...)` after one of these is a condition or a loop header, so a statement and not an operator follows it. */
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const CLOSE_FOR: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

const SKIP_RE = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))+/y;
const COMMENT_RE = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const NON_CODE_TOKEN_KINDS = new Set<TsTokenKind>(['string', 'template_head', 'template_middle', 'template_tail', 'regex']);
// A raw newline ends no string: an unclosed quote is a punctuator, and the code after it stays visible.
const STRING_RE = /'((?:\\(?:\r\n|[\s\S])|[^'\\\n])*)'|"((?:\\(?:\r\n|[\s\S])|[^"\\\n])*)"/y;
const REGEX_RE = /\/(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n])+\/[a-zA-Z]*/y;
const IDENT_RE = /[\p{ID_Start}_$][\p{ID_Continue}$\u200c\u200d]*/uy;
const NUMBER_RE = /[0-9][0-9a-zA-Z_.]*/y;
const PUNCT_RE = /===|!==|=>|==|!=|<=|>=|\+\+|--|./y;

const matchAt = (re: RegExp, src: string, pos: number): RegExpExecArray | null => {
  re.lastIndex = pos;
  return re.exec(src);
};

const decodeEscape = (ch: string): string => (ch === 't' ? '\t' : ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch);

const decodeString = (raw: string): string => raw.replace(/\\([\s\S])/g, (_, c: string) => decodeEscape(c));

const blankKeepingNewlines = (text: string): string => (text.includes('\n') ? text.replace(/[^\n]/g, '') : ' ');

const stripCommentsFromGap = (gap: string): string =>
  gap.replace(COMMENT_RE, (comment) => (comment.startsWith('//') ? '' : blankKeepingNewlines(comment)));

/**
 * What a `/` means depends on what came before it: a division after an operand, else the start of a regex.
 * The last token alone does not tell for `)`, `!` and a keyword used as a property name.
 */
class OperandTracker {
  /** The last token closes an operand. */
  endsOperand = false;
  private dots = 0;
  private afterHash = false;
  private controlHead = false;
  private readonly controlParens: boolean[] = [];

  /** `gap` is the text between the last token and this one. */
  push(tok: TsToken, gap: string): void {
    const isProperty = this.dots === 1 || this.afterHash;
    this.afterHash = tok.kind === 'punct' && tok.value === '#';
    this.dots = tok.kind === 'punct' && tok.value === '.' ? this.dots + 1 : 0;
    const wasControlHead = this.controlHead;
    this.controlHead =
      tok.kind === 'ident' && !isProperty && (CONTROL_KEYWORDS.has(tok.value) || (tok.value === 'await' && wasControlHead));
    if (tok.kind === 'ident') this.endsOperand = isProperty || !REGEX_PREV_KEYWORDS.has(tok.value);
    else if (tok.kind === 'punct') this.endsOperand = this.punctEndsOperand(tok.value, gap, wasControlHead);
    else this.endsOperand = tok.kind !== 'template_head' && tok.kind !== 'template_middle';
  }

  private punctEndsOperand(value: string, gap: string, wasControlHead: boolean): boolean {
    if (value === '(') this.controlParens.push(wasControlHead);
    if (value === ')') return !this.controlParens.pop();
    // A non-null assertion follows its operand on the same line; every other `!` is a negation.
    if (value === '!') return this.endsOperand && !gap.includes('\n');
    return value === ']' || value === '++' || value === '--';
  }
}

const readTemplateChunk = (src: string, start: number, isHead: boolean, depths: number[]): [TsToken, number] => {
  let i = start;
  let value = '';
  while (i < src.length) {
    if (src[i] === '\\') {
      value += src[i + 1] !== undefined ? decodeEscape(src[i + 1]) : '';
      i += 2;
      continue;
    }
    if (src[i] === '`') return [{ kind: isHead ? 'string' : 'template_tail', value }, i + 1];
    if (src[i] === '$' && src[i + 1] === '{') {
      depths.push(0);
      return [{ kind: isHead ? 'template_head' : 'template_middle', value }, i + 2];
    }
    value += src[i++];
  }
  return [{ kind: isHead ? 'string' : 'template_tail', value }, i];
};

const readTemplateBrace = (src: string, i: number, depths: number[]): [TsToken, number] => {
  if (src[i] === '{') {
    depths[depths.length - 1]++;
    return [{ kind: 'punct', value: '{' }, i + 1];
  }
  if (depths[depths.length - 1] === 0) {
    depths.pop();
    return readTemplateChunk(src, i + 1, false, depths);
  }
  depths[depths.length - 1]--;
  return [{ kind: 'punct', value: '}' }, i + 1];
};

const matchLiteralOrIdent = (src: string, i: number, regexAllowed: boolean): [TsToken, number] | null => {
  const str = matchAt(STRING_RE, src, i);
  if (str) {
    const raw = str[1] !== undefined ? str[1] : str[2];
    return [{ kind: 'string', value: decodeString(raw) }, STRING_RE.lastIndex];
  }
  if (src[i] === '/' && regexAllowed) {
    const rx = matchAt(REGEX_RE, src, i);
    if (rx) return [{ kind: 'regex', value: rx[0] }, REGEX_RE.lastIndex];
  }
  const id = matchAt(IDENT_RE, src, i);
  if (id) return [{ kind: 'ident', value: id[0] }, IDENT_RE.lastIndex];
  const num = matchAt(NUMBER_RE, src, i);
  if (num) return [{ kind: 'number', value: num[0] }, NUMBER_RE.lastIndex];
  return null;
};

const scanNextToken = (src: string, i: number, depths: number[], regexAllowed: boolean): [TsToken, number] => {
  if (src[i] === '`') return readTemplateChunk(src, i + 1, true, depths);
  if (depths.length > 0 && (src[i] === '{' || src[i] === '}')) return readTemplateBrace(src, i, depths);
  const lit = matchLiteralOrIdent(src, i, regexAllowed);
  if (lit) return lit;
  const pun = matchAt(PUNCT_RE, src, i)!;
  return [{ kind: 'punct', value: pun[0] }, PUNCT_RE.lastIndex];
};

const scanTsTokens = (src: string, onToken: (tok: TsToken, start: number, end: number) => void): void => {
  const depths: number[] = [];
  const operands = new OperandTracker();
  let prevEnd = 0;
  for (let i = 0; i < src.length; ) {
    const skip = matchAt(SKIP_RE, src, i);
    if (skip) {
      i = SKIP_RE.lastIndex;
      continue;
    }
    const [tok, end] = scanNextToken(src, i, depths, !operands.endsOperand);
    onToken(tok, i, end);
    operands.push(tok, src.slice(prevEnd, i));
    prevEnd = end;
    i = end;
  }
};

/**
 * Lightweight TS/JS tokenizer for static checks: drops line/block comments, isolates string and
 * template text tokens so prose cannot match identifier calls, and tokenizes `${...}` expressions
 * as code.
 */
export function tokenizeTsSource(src: string): TsToken[] {
  const tokens: TsToken[] = [];
  scanTsTokens(src, (tok) => tokens.push(tok));
  return tokens;
}

/** Tokenizes TS/JS source with half-open character offsets `[start, end)` in `src`. */
export function tokenizeTsSpans(src: string): TsTokenSpan[] {
  const tokens: TsTokenSpan[] = [];
  scanTsTokens(src, (tok, start, end) => tokens.push({ ...tok, start, end }));
  return tokens;
}

/**
 * Strips comments, string literals, regex literals, and template literal text chunks from TS/JS
 * source while preserving executable code (including `${...}` template interpolations) and
 * 1-to-1 line alignment across multiline constructs.
 */
export function stripTsCommentsAndStrings(src: string): string {
  let out = '';
  let cursor = 0;
  scanTsTokens(src, (tok, start, end) => {
    out += stripCommentsFromGap(src.slice(cursor, start));
    out += NON_CODE_TOKEN_KINDS.has(tok.kind) ? blankKeepingNewlines(src.slice(start, end)) : src.slice(start, end);
    cursor = end;
  });
  out += stripCommentsFromGap(src.slice(cursor));
  return out;
}

/** Finds the matching closing `)`, `]`, or `}` for `tokens[openIdx]`, or `-1`. */
export const findMatchingClose = (tokens: readonly TsToken[], openIdx: number): number => {
  const open = tokens[openIdx]?.value;
  const close = CLOSE_FOR[open];
  if (!close) return -1;
  for (let i = openIdx, depth = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== 'punct') continue;
    if (tokens[i].value === open) depth++;
    else if (tokens[i].value === close && --depth === 0) return i;
  }
  return -1;
};

/** Scans forward at nesting depth 0 for `target` punctuator, stopping on `;` or unmatched close. */
export const scanTopLevelPunct = (tokens: readonly TsToken[], start: number, target: string, includeAngles = true): number => {
  const opens = includeAngles ? '([{<' : '([{';
  const closes = includeAngles ? ')]}>' : ')]}';
  for (let i = start, depth = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== 'punct') continue;
    if (opens.includes(t.value)) {
      if (depth === 0 && t.value === target) return i;
      depth++;
    } else if (closes.includes(t.value)) {
      if (depth === 0) return -1;
      depth--;
    } else if (depth === 0 && (t.value === target || t.value === ';')) {
      return t.value === target ? i : -1;
    }
  }
  return -1;
};
