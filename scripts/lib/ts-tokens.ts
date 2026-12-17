export type TsTokenKind = 'ident' | 'string' | 'template_head' | 'template_middle' | 'template_tail' | 'number' | 'regex' | 'punct';

export type TsToken = {
  kind: TsTokenKind;
  value: string;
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

const SKIP_RE = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y;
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

/**
 * Lightweight TS/JS tokenizer for static checks: drops line/block comments, isolates string and
 * template text tokens so prose cannot match identifier calls, and tokenizes `${...}` expressions
 * as code.
 */
export function tokenizeTsSource(src: string): TsToken[] {
  const tokens: TsToken[] = [];
  const depths: number[] = [];
  for (let i = 0; i < src.length; ) {
    const skip = matchAt(SKIP_RE, src, i);
    if (skip) {
      i = SKIP_RE.lastIndex;
      continue;
    }
    const ch = src[i];
    if (ch === '`') {
      const [tok, end] = readTemplateChunk(src, i + 1, true, depths);
      tokens.push(tok);
      i = end;
      continue;
    }
    if (depths.length > 0 && ch === '{') {
      depths[depths.length - 1]++;
      tokens.push({ kind: 'punct', value: '{' });
      i++;
      continue;
    }
    if (depths.length > 0 && ch === '}') {
      if (depths[depths.length - 1] === 0) {
        depths.pop();
        const [tok, end] = readTemplateChunk(src, i + 1, false, depths);
        tokens.push(tok);
        i = end;
        continue;
      }
      depths[depths.length - 1]--;
      tokens.push({ kind: 'punct', value: '}' });
      i++;
      continue;
    }
    const str = matchAt(STRING_RE, src, i);
    if (str) {
      tokens.push({ kind: 'string', value: (str[1] ?? str[2] ?? '').replace(/\\([\s\S])/g, (_, c: string) => decodeEscape(c)) });
      i = STRING_RE.lastIndex;
      continue;
    }
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const rx = matchAt(REGEX_RE, src, i);
      if (rx) {
        tokens.push({ kind: 'regex', value: rx[0] });
        i = REGEX_RE.lastIndex;
        continue;
      }
    }
    const id = matchAt(IDENT_RE, src, i);
    if (id) {
      tokens.push({ kind: 'ident', value: id[0] });
      i = IDENT_RE.lastIndex;
      continue;
    }
    const num = matchAt(NUMBER_RE, src, i);
    if (num) {
      tokens.push({ kind: 'number', value: num[0] });
      i = NUMBER_RE.lastIndex;
      continue;
    }
    const pun = matchAt(PUNCT_RE, src, i)!;
    tokens.push({ kind: 'punct', value: pun[0] });
    i = PUNCT_RE.lastIndex;
  }
  return tokens;
}

/** Finds the matching closing `)`, `]`, or `}` for `tokens[openIdx]`, or `-1`. */
export const findMatchingClose = (tokens: TsToken[], openIdx: number): number => {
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
export const scanTopLevelPunct = (tokens: TsToken[], start: number, target: string, includeAngles = true): number => {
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
