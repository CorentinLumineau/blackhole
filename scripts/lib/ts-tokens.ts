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
]);

const CLOSE_FOR: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

const SKIP_RE = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))+/y;
const COMMENT_RE = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const NON_CODE_TOKEN_KINDS = new Set<TsTokenKind>(['string', 'template_head', 'template_middle', 'template_tail', 'regex']);
const STRING_RE = /'((?:\\[\s\S]|[^'\\])*)'|"((?:\\[\s\S]|[^"\\])*)"/y;
const REGEX_RE = /\/(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n])+\/[a-zA-Z]*/y;
const IDENT_RE = /[A-Za-z_$][\w$]*/y;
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

const canStartRegex = (prev: TsToken | undefined): boolean =>
  !prev ||
  prev.kind === 'template_head' ||
  prev.kind === 'template_middle' ||
  (prev.kind === 'punct'
    ? !/^[)\]]|\+\+|--$/.test(prev.value)
    : prev.kind === 'ident' && REGEX_PREV_KEYWORDS.has(prev.value));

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

const matchLiteralOrIdent = (src: string, i: number, prev: TsToken | undefined): [TsToken, number] | null => {
  const str = matchAt(STRING_RE, src, i);
  if (str) {
    const raw = str[1] !== undefined ? str[1] : str[2];
    return [{ kind: 'string', value: decodeString(raw) }, STRING_RE.lastIndex];
  }
  if (src[i] === '/' && canStartRegex(prev)) {
    const rx = matchAt(REGEX_RE, src, i);
    if (rx) return [{ kind: 'regex', value: rx[0] }, REGEX_RE.lastIndex];
  }
  const id = matchAt(IDENT_RE, src, i);
  if (id) return [{ kind: 'ident', value: id[0] }, IDENT_RE.lastIndex];
  const num = matchAt(NUMBER_RE, src, i);
  if (num) return [{ kind: 'number', value: num[0] }, NUMBER_RE.lastIndex];
  return null;
};

const scanNextToken = (src: string, i: number, depths: number[], prev: TsToken | undefined): [TsToken, number] => {
  if (src[i] === '`') return readTemplateChunk(src, i + 1, true, depths);
  if (depths.length > 0 && (src[i] === '{' || src[i] === '}')) return readTemplateBrace(src, i, depths);
  const lit = matchLiteralOrIdent(src, i, prev);
  if (lit) return lit;
  const pun = matchAt(PUNCT_RE, src, i)!;
  return [{ kind: 'punct', value: pun[0] }, PUNCT_RE.lastIndex];
};

const scanTsTokens = (src: string, onToken: (tok: TsToken, start: number, end: number) => void): void => {
  const depths: number[] = [];
  let prev: TsToken | undefined;
  for (let i = 0; i < src.length; ) {
    const skip = matchAt(SKIP_RE, src, i);
    if (skip) {
      i = SKIP_RE.lastIndex;
      continue;
    }
    const [tok, end] = scanNextToken(src, i, depths, prev);
    onToken(tok, i, end);
    prev = tok;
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
