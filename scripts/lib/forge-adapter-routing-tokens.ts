import { findMatchingClose, scanTopLevelPunct, type TsToken } from './ts-tokens.ts';

// Token-navigation helpers for V-FORGE-01 (`scripts/checks/forge-adapter-routing.check.ts`):
// identifies literal forge CLI spawns, named function/arrow bodies, dynamic-spawn wrappers, and
// alias chains across tokenized TypeScript source without triggering on comments or prose strings.

export type NamedBody = { name: string; start: number; end: number };

const ARGV_SPAWN_FNS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'spawnForgeAsync']);
const VAR_DECL_RE = /^(?:const|let|var)$/;

const isArgvSpawnAt = (tokens: TsToken[], i: number): boolean =>
  tokens[i].kind === 'ident' && ARGV_SPAWN_FNS.has(tokens[i].value);

export const isExecAt = (tokens: TsToken[], i: number): boolean =>
  tokens[i].kind === 'ident' &&
  (tokens[i].value === 'execSync' ||
    (tokens[i].value === 'exec' &&
      (tokens[i - 1]?.value !== '.' || /^(?:child_process|cp)$/.test(tokens[i - 2]?.value ?? ''))));

const isCmdStringArrayAt = (tokens: TsToken[], i: number): boolean =>
  tokens[i].value === 'cmd' &&
  tokens[i + 1]?.value === ':' &&
  tokens[i + 2]?.value === '[' &&
  tokens[i + 3]?.kind === 'string';

const bracketDelta = (token: TsToken): number => {
  if (token.kind !== 'punct') return 0;
  if ('{(['.includes(token.value)) return 1;
  return '})]'.includes(token.value) ? -1 : 0;
};

const literalCmdInObject = (tokens: TsToken[], openBraceIdx: number): string | null => {
  const end = findMatchingClose(tokens, openBraceIdx);
  for (let i = openBraceIdx + 1, depth = 0; i < end; i++) {
    const t = tokens[i];
    if (t.kind === 'punct') {
      depth += bracketDelta(t);
      continue;
    }
    if (depth === 0 && isCmdStringArrayAt(tokens, i)) return tokens[i + 3].value;
  }
  return null;
};

export const literalBinaryAt = (tokens: TsToken[], parenIdx: number): string | null => {
  const first = tokens[parenIdx + 1];
  if (!first) return null;
  if (first.kind === 'string') return first.value;
  if (first.value === '[') return tokens[parenIdx + 2]?.kind === 'string' ? tokens[parenIdx + 2].value : null;
  if (first.value === '{') return literalCmdInObject(tokens, parenIdx + 1);
  return null;
};

const shellArgMatchesCli = (first: TsToken | undefined, cli: string): boolean =>
  (first?.kind === 'string' || first?.kind === 'template_head') &&
  new RegExp(`(?:^|[;&|])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+)*${cli}(?:\\s|$)`).test(first.value);

export const callMatchesCli = (
  tokens: TsToken[],
  parenIdx: number,
  mode: 'argv' | 'shell' | 'any',
  cli: string,
): boolean => {
  if ((mode === 'argv' || mode === 'any') && literalBinaryAt(tokens, parenIdx) === cli) return true;
  return (mode === 'shell' || mode === 'any') && shellArgMatchesCli(tokens[parenIdx + 1], cli);
};

const OBJECT_TYPE_PREFIX_PUNCT = new Set([':', '|', '&', '=>', '?']);
const OBJECT_TYPE_PREFIX_KEYWORDS = new Set(['extends', 'keyof', 'readonly']);
const RETURN_TYPE_STOP_KEYWORDS = new Set([
  'function', 'class', 'const', 'let', 'var', 'export', 'return', 'if', 'for', 'while', 'switch', 'try', 'throw',
]);

const isObjectTypeLiteralBrace = (tokens: TsToken[], braceIdx: number): boolean => {
  const prev = tokens[braceIdx - 1];
  if (!prev) return false;
  if (prev.kind === 'template_head' || prev.kind === 'template_middle') return true;
  if (prev.kind === 'punct') return OBJECT_TYPE_PREFIX_PUNCT.has(prev.value);
  if (prev.kind !== 'ident') return false;
  if (OBJECT_TYPE_PREFIX_KEYWORDS.has(prev.value)) return true;
  return prev.value === 'is' && tokens[braceIdx - 2]?.kind === 'ident';
};

const findFunctionBodyBrace = (tokens: TsToken[], afterParen: number): number => {
  const next = tokens[afterParen];
  if (!next) return -1;
  if (next.value === '{') return afterParen;
  if (next.value !== ':') return -1;
  for (let j = afterParen + 1, depth = 0; j < tokens.length; j++) {
    const t = tokens[j];
    if (depth === 0 && t.kind === 'ident' && RETURN_TYPE_STOP_KEYWORDS.has(t.value)) return -1;
    if (t.kind !== 'punct') continue;
    if (depth === 0 && t.value === '{') {
      if (!isObjectTypeLiteralBrace(tokens, j)) return j;
      const close = findMatchingClose(tokens, j);
      if (close === -1) return -1;
      j = close;
      continue;
    }
    if ('([{<'.includes(t.value)) {
      depth++;
    } else if (')]}>'.includes(t.value)) {
      if (depth === 0) return -1;
      depth--;
    } else if (depth === 0 && t.value === ';') {
      return -1;
    }
  }
  return -1;
};

export const parseFunctionDeclBody = (tokens: TsToken[], i: number): NamedBody | null => {
  const t = tokens[i];
  if (t.kind !== 'ident' || t.value !== 'function' || tokens[i + 1]?.kind !== 'ident') return null;
  const openParen = scanTopLevelPunct(tokens, i + 2, '(');
  const closeParen = findMatchingClose(tokens, openParen);
  if (closeParen === -1) return null;
  const openBrace = findFunctionBodyBrace(tokens, closeParen + 1);
  if (openBrace === -1) return null;
  const closeBrace = findMatchingClose(tokens, openBrace);
  return closeBrace === -1 ? null : { name: tokens[i + 1].value, start: openBrace, end: closeBrace };
};

const findArrowIndex = (tokens: TsToken[], rhsStart: number): number => {
  const k = rhsStart + (tokens[rhsStart]?.value === 'async' ? 1 : 0);
  if (tokens[k]?.kind === 'ident' && tokens[k + 1]?.value === '=>') return k + 1;
  if (tokens[k]?.value !== '(') return -1;
  const closeParen = findMatchingClose(tokens, k);
  return closeParen === -1 ? -1 : scanTopLevelPunct(tokens, closeParen + 1, '=>');
};

export const parseArrowVarBody = (tokens: TsToken[], i: number): NamedBody | null => {
  const t = tokens[i];
  if (t.kind !== 'ident' || !VAR_DECL_RE.test(t.value) || tokens[i + 1]?.kind !== 'ident') return null;
  const eq = scanTopLevelPunct(tokens, i + 2, '=');
  if (eq === -1) return null;
  const arrow = findArrowIndex(tokens, eq + 1);
  if (arrow === -1) return null;
  const start = arrow + 1;
  const end =
    tokens[start]?.value === '{'
      ? findMatchingClose(tokens, start)
      : scanTopLevelPunct(tokens, start, ';', false);
  return { name: tokens[i + 1].value, start, end: end === -1 ? tokens.length - 1 : end };
};

export const findNamedBodies = (tokens: TsToken[]): NamedBody[] => {
  const out: NamedBody[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const body = parseFunctionDeclBody(tokens, i) ?? parseArrowVarBody(tokens, i);
    if (body) out.push(body);
  }
  return out;
};

const isDynamicArgvSpawn = (tokens: TsToken[], i: number): boolean =>
  isArgvSpawnAt(tokens, i) && literalBinaryAt(tokens, i + 1) === null;

const isDynamicExecSpawn = (tokens: TsToken[], i: number): boolean =>
  isExecAt(tokens, i) && tokens[i + 2]?.kind !== 'string' && tokens[i + 2]?.kind !== 'template_head';

export const collectDynamicSpawnSites = (tokens: TsToken[]): number[] => {
  const sites: number[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i + 1].value !== '(') continue;
    if (isDynamicArgvSpawn(tokens, i) || isDynamicExecSpawn(tokens, i)) sites.push(i);
  }
  return sites;
};

const reverseBracketDelta = (token: TsToken): number => {
  if (token.kind !== 'punct') return 0;
  if (')]}>'.includes(token.value)) return 1;
  return '([{<'.includes(token.value) ? -1 : 0;
};

const isBindingBoundary = (value: string): boolean => value === ',' || value === ';' || VAR_DECL_RE.test(value);

const findTypeAnnotationColon = (tokens: TsToken[], equalsIdx: number): number => {
  for (let j = equalsIdx - 1, depth = 0; j >= 0; j--) {
    const delta = reverseBracketDelta(tokens[j]);
    if (delta !== 0) {
      depth += delta;
      if (depth < 0) return -1;
      continue;
    }
    if (depth > 0) continue;
    if (isBindingBoundary(tokens[j].value)) return -1;
    if (tokens[j].value === ':') return j;
  }
  return -1;
};

export const resolveAssignedIdentifierBeforeEquals = (tokens: TsToken[], equalsIdx: number): string | null => {
  const colonIdx = findTypeAnnotationColon(tokens, equalsIdx);
  const lhs = colonIdx !== -1 ? tokens[colonIdx - 1] : tokens[equalsIdx - 1];
  return lhs?.kind === 'ident' ? lhs.value : null;
};

const propagateWrapperAliasesPass = (tokens: TsToken[], wrappers: Set<string>): boolean => {
  let grew = false;
  for (let i = 1; i < tokens.length - 1; i++) {
    if (tokens[i].value !== '=' || tokens[i + 1].kind !== 'ident' || !wrappers.has(tokens[i + 1].value)) continue;
    const lhs = resolveAssignedIdentifierBeforeEquals(tokens, i);
    if (lhs && !wrappers.has(lhs)) {
      wrappers.add(lhs);
      grew = true;
    }
  }
  return grew;
};

export const findDynamicWrappers = (tokens: TsToken[]): Set<string> => {
  const dyn = collectDynamicSpawnSites(tokens);
  const wrappers = new Set<string>();
  for (const body of findNamedBodies(tokens)) {
    if (dyn.some((d) => d >= body.start && d <= body.end)) wrappers.add(body.name);
  }
  if (wrappers.size === 0) return wrappers;
  while (propagateWrapperAliasesPass(tokens, wrappers)) {
    // Fixpoint: keep propagating aliases until no new wrapper names are discovered.
  }
  return wrappers;
};

const isWrapperCallAt = (tokens: TsToken[], i: number, wrappers: Set<string>): boolean =>
  tokens[i].kind === 'ident' && wrappers.has(tokens[i].value) && tokens[i - 1]?.value !== '.';

const isBareForgeCliCallAt = (tokens: TsToken[], i: number, wrappers: Set<string>, cli: string): boolean => {
  if (isArgvSpawnAt(tokens, i) && callMatchesCli(tokens, i + 1, 'argv', cli)) return true;
  if (isExecAt(tokens, i) && callMatchesCli(tokens, i + 1, 'shell', cli)) return true;
  return isWrapperCallAt(tokens, i, wrappers) && callMatchesCli(tokens, i + 1, 'any', cli);
};

export const tokensHaveBareForgeCliSpawn = (tokens: TsToken[], wrappers: Set<string>, cli: string): boolean => {
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i + 1].value === '(' && isBareForgeCliCallAt(tokens, i, wrappers, cli)) return true;
  }
  return false;
};
