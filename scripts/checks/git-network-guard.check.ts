import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { lineNumberAt } from '../lib/check-common.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { gitSubcommand, isGitNetworkCommand } from '../lib/git-network.ts';
import { findMatchingClose, tokenizeTsSpans, type TsToken, type TsTokenSpan } from '../lib/ts-tokens.ts';

// V-GITNET-01: remote-capable `git` spawns under `scripts/**` (`fetch`, `push`, `ls-remote`, `pull`,
// `clone`, or dynamic wrappers in files with a network argv literal) must use `gitSpawnGuard` /
// `gitExecGuard`, or `GIT_TERMINAL_PROMPT=0` (`gitNoPromptEnv`) + `timeout`.
// Exceptions carry `// git-network-guard: local-only` on the spawn line or the line above.
const scriptsDir = path.join(root, 'scripts');

// Local-only modules: `git-network.ts` defines the guard; eval/e2e sandboxes only target local bare repos.
const NO_REMOTE_MODULE_RE = /^scripts\/lib\/(?:git-network|eval\/sandbox|e2e\/live\/sandbox|e2e\/sandbox-git)\.ts$/;

const SPAWN_CALLEES = new Set(['spawnSync', 'execFileSync', 'execSync', 'execFile', 'spawn']);
const GUARD_IDENTS = new Set(['gitSpawnGuard', 'gitExecGuard']);
const NOPROMPT_IDENTS = new Set(['gitNoPromptEnv', 'GIT_TERMINAL_PROMPT']);
const TIMEOUT_IDENTS = new Set(['timeout', 'GIT_NETWORK_TIMEOUT_MS']);
const LOCAL_ONLY_RE = /git-network-guard:\s*local-only/;
const DYNAMIC = '<dynamic>';

type PropMatch = { kind: 'shorthand' } | { kind: 'value'; index: number };

const isPunct = (tok: TsToken | undefined, value: string): boolean => tok?.kind === 'punct' && tok.value === value;
const isIdent = (tok: TsToken | undefined, value?: string): boolean =>
  tok?.kind === 'ident' && (value === undefined || tok.value === value);
const isStringVal = (tok: TsToken | undefined, value: string): boolean => tok?.kind === 'string' && tok.value === value;

const bracketDelta = (tok: TsToken): number => {
  if (tok.kind !== 'punct') return 0;
  if ('([{'.includes(tok.value)) return 1;
  return ')]}'.includes(tok.value) ? -1 : 0;
};

const arrayElementValue = (tokens: readonly TsToken[], start: number, end: number): string =>
  end - start === 1 && tokens[start].kind === 'string' ? tokens[start].value : DYNAMIC;

const splitArrayElements = (tokens: readonly TsToken[], openIdx: number): string[] => {
  const closeIdx = findMatchingClose(tokens, openIdx);
  if (closeIdx <= openIdx + 1) return [];
  const parts: string[] = [];
  let depth = 0;
  let elemStart = openIdx + 1;
  for (let i = openIdx + 1; i < closeIdx; i++) {
    if (depth === 0 && isPunct(tokens[i], ',')) {
      if (i > elemStart) parts.push(arrayElementValue(tokens, elemStart, i));
      elemStart = i + 1;
      continue;
    }
    depth += bracketDelta(tokens[i]);
  }
  if (closeIdx > elemStart) parts.push(arrayElementValue(tokens, elemStart, closeIdx));
  return parts;
};

const readTemplateArgv = (tokens: readonly TsToken[], startIdx: number): string[] => {
  let raw = tokens[startIdx].value;
  let tplDepth = 1;
  for (let i = startIdx + 1; i < tokens.length && tplDepth > 0; i++) {
    const tok = tokens[i];
    if (tok.kind === 'template_head') tplDepth++;
    else if (tok.kind === 'template_middle' && tplDepth === 1) raw += DYNAMIC + tok.value;
    else if (tok.kind === 'template_tail') {
      if (tplDepth === 1) raw += DYNAMIC + tok.value;
      tplDepth--;
    }
  }
  return raw
    .replace(/^git\s+/, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => (!part.startsWith('-') && part.includes(DYNAMIC) ? DYNAMIC : part));
};

const matchObjectProp = (tokens: readonly TsToken[], i: number, name: string): PropMatch | null => {
  if (!isIdent(tokens[i], name) && !isStringVal(tokens[i], name)) return null;
  if (isPunct(tokens[i + 1], ':')) return { kind: 'value', index: i + 2 };
  return isPunct(tokens[i + 1], ',') || isPunct(tokens[i + 1], '}') ? { kind: 'shorthand' } : null;
};

const findObjectProp = (tokens: readonly TsToken[], openBrace: number, name: string): PropMatch | null => {
  const closeBrace = findMatchingClose(tokens, openBrace);
  if (closeBrace === -1) return null;
  for (let i = openBrace + 1, depth = 0; i < closeBrace; i++) {
    if (depth === 0 && (i === openBrace + 1 || isPunct(tokens[i - 1], ','))) {
      const hit = matchObjectProp(tokens, i, name);
      if (hit) return hit;
    }
    depth += bracketDelta(tokens[i]);
  }
  return null;
};

const extractCmdPropArgv = (tokens: readonly TsToken[], openBrace: number): string[] | null => {
  const prop = findObjectProp(tokens, openBrace, 'cmd');
  if (!prop) return null;
  if (prop.kind === 'shorthand') return [DYNAMIC];
  const val = tokens[prop.index];
  if (isPunct(val, '[')) {
    return isStringVal(tokens[prop.index + 1], 'git') ? splitArrayElements(tokens, prop.index).slice(1) : null;
  }
  const next = tokens[prop.index + 1];
  return isIdent(val) && (isPunct(next, ',') || isPunct(next, '}')) ? [DYNAMIC] : null;
};

const extractStringGitArgv = (callTokens: readonly TsToken[], firstVal: string): string[] | null => {
  if (firstVal === 'git' && isPunct(callTokens[2], ',')) {
    return isPunct(callTokens[3], '[') ? splitArrayElements(callTokens, 3) : [DYNAMIC];
  }
  return /^git(?:\s|$)/.test(firstVal) ? firstVal.slice(3).trim().split(/\s+/).filter(Boolean) : null;
};

const extractGitArgv = (callTokens: readonly TsToken[]): string[] | null => {
  const first = callTokens[1];
  if (!first) return null;
  if (isPunct(first, '{')) return extractCmdPropArgv(callTokens, 1);
  if (isPunct(first, '[')) return isStringVal(callTokens[2], 'git') ? splitArrayElements(callTokens, 1).slice(1) : null;
  if (first.kind === 'template_head') return /^git\s/.test(first.value) ? readTemplateArgv(callTokens, 1) : null;
  return first.kind === 'string' ? extractStringGitArgv(callTokens, first.value) : null;
};

const isIdentOrKey = (tokens: readonly TsToken[], i: number): boolean =>
  tokens[i].kind === 'ident' || (tokens[i].kind === 'string' && isPunct(tokens[i + 1], ':'));

const hasGuardToken = (callTokens: readonly TsToken[]): boolean => {
  let hasNoPrompt = false;
  let hasTimeout = false;
  for (let i = 0; i < callTokens.length; i++) {
    if (!isIdentOrKey(callTokens, i)) continue;
    const val = callTokens[i].value;
    if (GUARD_IDENTS.has(val)) return true;
    if (NOPROMPT_IDENTS.has(val)) hasNoPrompt = true;
    if (TIMEOUT_IDENTS.has(val)) hasTimeout = true;
  }
  return hasNoPrompt && hasTimeout;
};

const hasNetworkArgvLiteral = (tokens: readonly TsToken[]): boolean => {
  for (let i = 0; i < tokens.length; i++) {
    if (!isPunct(tokens[i], '[')) continue;
    const elems = splitArrayElements(tokens, i);
    if (isGitNetworkCommand(elems[0] === 'git' ? elems.slice(1) : elems)) return true;
  }
  return false;
};

const receiverBefore = (tokens: readonly TsTokenSpan[], i: number): TsTokenSpan | null =>
  isPunct(tokens[i - 1], '.') && isIdent(tokens[i - 2]) ? tokens[i - 2] : null;

const spawnCallStart = (tokens: readonly TsTokenSpan[], i: number): number | null => {
  if (!isIdent(tokens[i]) || !isPunct(tokens[i + 1], '(') || isIdent(tokens[i - 1], 'function')) return null;
  const receiver = receiverBefore(tokens, i);
  if (receiver?.value === 'child_process') return receiver.start;
  if (!SPAWN_CALLEES.has(tokens[i].value)) return null;
  return receiver?.value === 'Bun' ? receiver.start : tokens[i].start;
};

const isLocalOnlyAt = (lines: readonly string[], lineNo: number): boolean =>
  LOCAL_ONLY_RE.test(lines[lineNo - 1] ?? '') || LOCAL_ONLY_RE.test(lines[lineNo - 2] ?? '');

const isRemoteCapable = (argv: readonly string[], fileHasNetworkArgv: boolean): boolean => {
  if (isGitNetworkCommand(argv)) return true;
  const sub = gitSubcommand(argv);
  return (sub === null || sub === DYNAMIC) && fileHasNetworkArgv;
};

// Spawn calls whose callee is a `git` invocation that reaches a remote, or might, without a guard.
// Returns `label:lineNumber` locations; local subcommands and `// git-network-guard: local-only` are ignored.
export const findUnguardedRemoteGitSpawns = (content: string, label: string): string[] => {
  const tokens = tokenizeTsSpans(content);
  const lines = content.split('\n');
  const fileHasNetworkArgv = hasNetworkArgvLiteral(tokens);
  const violations: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const start = spawnCallStart(tokens, i);
    if (start === null) continue;
    const closeIdx = findMatchingClose(tokens, i + 1);
    const callTokens = tokens.slice(i + 1, closeIdx === -1 ? tokens.length : closeIdx + 1);
    const argv = extractGitArgv(callTokens);
    if (!argv || !isRemoteCapable(argv, fileHasNetworkArgv) || hasGuardToken(callTokens)) continue;
    const lineNo = lineNumberAt(content, start);
    if (!isLocalOnlyAt(lines, lineNo)) violations.push(`${label}:${lineNo}`);
  }
  return violations;
};

const checkGitNetworkGuard = (): CheckResult => {
  const violations = walkFilesAbs(scriptsDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .filter((rel) => !NO_REMOTE_MODULE_RE.test(rel))
    .flatMap((rel) => findUnguardedRemoteGitSpawns(fs.readFileSync(path.join(root, rel), 'utf-8'), rel));
  if (violations.length) {
    return {
      id: 'V-GITNET-01',
      ok: false,
      detail: `remote git spawn without gitSpawnGuard/gitExecGuard (scripts/lib/git-network.ts): ${violations.join('; ')}`,
    };
  }
  return { id: 'V-GITNET-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — pure, no side effects, glob-discovered by scripts/verify.ts.
export const runChecks = (): CheckResult[] => [checkGitNetworkGuard()];
