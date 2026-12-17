import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../lib/fs.ts';
import { findMatchingClose, scanTopLevelPunct, tokenizeTsSource, type TsToken } from '../lib/ts-tokens.ts';
import { root, type CheckResult } from './check-utils.ts';

// Issue #679/#680/#681/#2548: forge CLI spawns only in forge-adapter/*-cli.ts. Outside the
// allowlisted file, V-FORGE-01 flags direct spawns (`spawn`, `spawnSync`, `Bun.spawn`,
// `Bun.spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync`) and local dynamic-spawn
// wrappers invoked with a forge CLI, skipping comments and prose strings.

const SCRIPTS_DIR = path.join(root, 'scripts');

type CliName = 'gh' | 'gt' | 'glab';

const CLI_ALLOWLIST: Record<CliName, string> = {
  gh: path.join(root, 'scripts', 'lib', 'forge-adapter', 'cli.ts'),
  gt: path.join(root, 'scripts', 'lib', 'forge-adapter', 'gt-cli.ts'),
  glab: path.join(root, 'scripts', 'lib', 'forge-adapter', 'glab-cli.ts'),
};

/** `tea` is retired (ADR-066): no file may spawn it, the former wrapper's name included. */
const BANNED_CLIS = ['tea'] as const;

const ARGV_SPAWN_FNS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

const isExecAt = (tokens: TsToken[], i: number): boolean =>
  tokens[i].kind === 'ident' &&
  (tokens[i].value === 'execSync' ||
    (tokens[i].value === 'exec' &&
      (tokens[i - 1]?.value !== '.' || /^(?:child_process|cp)$/.test(tokens[i - 2]?.value ?? ''))));

const literalBinaryAt = (tokens: TsToken[], parenIdx: number): string | null => {
  const first = tokens[parenIdx + 1];
  if (!first) return null;
  if (first.kind === 'string') return first.value;
  if (first.value === '[') return tokens[parenIdx + 2]?.kind === 'string' ? tokens[parenIdx + 2].value : null;
  if (first.value !== '{') return null;
  for (let i = parenIdx + 2, end = findMatchingClose(tokens, parenIdx + 1), depth = 0; i < end; i++) {
    const t = tokens[i];
    if (t.kind === 'punct') {
      if ('{(['.includes(t.value)) depth++;
      else if ('})]'.includes(t.value)) depth--;
      continue;
    }
    if (depth === 0 && t.value === 'cmd' && tokens[i + 1]?.value === ':' && tokens[i + 2]?.value === '[' && tokens[i + 3]?.kind === 'string') {
      return tokens[i + 3].value;
    }
  }
  return null;
};

const callMatchesCli = (tokens: TsToken[], parenIdx: number, mode: 'argv' | 'shell' | 'any', cli: string): boolean => {
  if ((mode === 'argv' || mode === 'any') && literalBinaryAt(tokens, parenIdx) === cli) return true;
  const first = tokens[parenIdx + 1];
  return (
    (mode === 'shell' || mode === 'any') &&
    (first?.kind === 'string' || first?.kind === 'template_head') &&
    new RegExp(`(?:^|[;&|])\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+)*${cli}(?:\\s|$)`).test(first.value)
  );
};

const findNamedBodies = (tokens: TsToken[]): Array<{ name: string; start: number; end: number }> => {
  const out: Array<{ name: string; start: number; end: number }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'ident' && t.value === 'function' && tokens[i + 1]?.kind === 'ident') {
      const cp = findMatchingClose(tokens, scanTopLevelPunct(tokens, i + 2, '('));
      const ob = cp === -1 ? -1 : scanTopLevelPunct(tokens, cp + 1, '{');
      const cb = ob === -1 ? -1 : findMatchingClose(tokens, ob);
      if (cb !== -1) out.push({ name: tokens[i + 1].value, start: ob, end: cb });
    } else if (t.kind === 'ident' && /^(?:const|let|var)$/.test(t.value) && tokens[i + 1]?.kind === 'ident') {
      const eq = scanTopLevelPunct(tokens, i + 2, '=');
      const k = eq === -1 ? -1 : eq + 1 + (tokens[eq + 1]?.value === 'async' ? 1 : 0);
      const cp = k !== -1 && tokens[k]?.value === '(' ? findMatchingClose(tokens, k) : -1;
      const arrow =
        k === -1
          ? -1
          : tokens[k]?.kind === 'ident' && tokens[k + 1]?.value === '=>'
            ? k + 1
            : cp !== -1
              ? scanTopLevelPunct(tokens, cp + 1, '=>')
              : -1;
      if (arrow === -1) continue;
      const start = arrow + 1;
      const end = tokens[start]?.value === '{' ? findMatchingClose(tokens, start) : scanTopLevelPunct(tokens, start, ';', false);
      out.push({ name: tokens[i + 1].value, start, end: end === -1 ? tokens.length - 1 : end });
    }
  }
  return out;
};

const findDynamicWrappers = (tokens: TsToken[]): Set<string> => {
  const dyn: number[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i + 1].value !== '(') continue;
    if (tokens[i].kind === 'ident' && ARGV_SPAWN_FNS.has(tokens[i].value) && literalBinaryAt(tokens, i + 1) === null) dyn.push(i);
    else if (isExecAt(tokens, i) && tokens[i + 2]?.kind !== 'string' && tokens[i + 2]?.kind !== 'template_head') dyn.push(i);
  }
  const wrappers = new Set(findNamedBodies(tokens).filter((b) => dyn.some((d) => d >= b.start && d <= b.end)).map((b) => b.name));
  for (let grew = wrappers.size > 0; grew; ) {
    grew = false;
    for (let i = 1; i < tokens.length - 1; i++) {
      if (tokens[i].value !== '=' || tokens[i + 1].kind !== 'ident' || !wrappers.has(tokens[i + 1].value)) continue;
      let colonIdx = -1;
      for (let j = i - 1, depth = 0; j >= 0; j--) {
        const v = tokens[j].value;
        if (tokens[j].kind === 'punct' && ')]}>'.includes(v)) depth++;
        else if (tokens[j].kind === 'punct' && '([{<'.includes(v)) {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && (v === ',' || v === ';' || /^(?:const|let|var)$/.test(v))) break;
        else if (depth === 0 && v === ':') {
          colonIdx = j;
          break;
        }
      }
      const lhs = colonIdx !== -1 ? tokens[colonIdx - 1] : tokens[i - 1];
      if (lhs?.kind === 'ident' && !wrappers.has(lhs.value)) {
        wrappers.add(lhs.value);
        grew = true;
      }
    }
  }
  return wrappers;
};

const tokensHaveBareForgeCliSpawn = (tokens: TsToken[], wrappers: Set<string>, cli: string): boolean => {
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i + 1].value !== '(') continue;
    if (tokens[i].kind === 'ident' && ARGV_SPAWN_FNS.has(tokens[i].value) && callMatchesCli(tokens, i + 1, 'argv', cli)) return true;
    if (isExecAt(tokens, i) && callMatchesCli(tokens, i + 1, 'shell', cli)) return true;
    if (tokens[i].kind === 'ident' && wrappers.has(tokens[i].value) && tokens[i - 1]?.value !== '.' && callMatchesCli(tokens, i + 1, 'any', cli)) return true;
  }
  return false;
};

export const contentHasBareForgeCliSpawn = (content: string, cli: string): boolean => {
  const tokens = tokenizeTsSource(content);
  return tokensHaveBareForgeCliSpawn(tokens, findDynamicWrappers(tokens), cli);
};

export const findBareForgeCliSpawns = (files: string[]): string[] => {
  const violations: string[] = [];
  for (const file of files) {
    const tokens = tokenizeTsSource(fs.readFileSync(file, 'utf-8'));
    const wrappers = findDynamicWrappers(tokens);
    for (const cli of Object.keys(CLI_ALLOWLIST) as CliName[]) {
      if (file !== CLI_ALLOWLIST[cli] && tokensHaveBareForgeCliSpawn(tokens, wrappers, cli)) violations.push(`${path.relative(root, file)} (${cli})`);
    }
    for (const cli of BANNED_CLIS) {
      if (tokensHaveBareForgeCliSpawn(tokens, wrappers, cli)) violations.push(`${path.relative(root, file)} (${cli})`);
    }
  }
  return violations;
};

/** A missing allowlist file is a violation: a skipped CLI would let every spawn of it through. */
export const findMissingAllowlists = (allowlist: Record<string, string> = CLI_ALLOWLIST): string[] =>
  Object.entries(allowlist)
    .filter(([, file]) => !fs.existsSync(file))
    .map(([cli, file]) => `${path.relative(root, file)} (${cli} allowlist missing)`);

const checkBareForgeCliSpawns = (): CheckResult => {
  const scriptFiles = walkFilesAbs(SCRIPTS_DIR).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes(`${path.sep}checks${path.sep}`),
  );
  const violations = [...findMissingAllowlists(), ...findBareForgeCliSpawns(scriptFiles)];
  if (violations.length > 0) {
    return {
      id: 'V-FORGE-01',
      ok: false,
      detail: `bare forge CLI spawn outside forge-adapter/*-cli.ts, or a missing wrapper: ${violations.join(', ')}`,
    };
  }
  return { id: 'V-FORGE-01', ok: true };
};

export function runChecks(): CheckResult[] {
  return [checkBareForgeCliSpawns()];
}

export const findBareGhSpawns = findBareForgeCliSpawns;
