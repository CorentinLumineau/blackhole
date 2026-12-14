import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { COMMITTED_TARGET_TREES } from '../lib/build/paths.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';

// claude-leak.check.ts (V-HARNESS-01): a compiled tree for any harness other than Claude Code must
// not carry Claude-Code-only assumptions in its markdown. Scope: `.md` / `.mdc` under every
// committed target tree except the two Claude trees; runtime `.ts` scripts are gated by the host
// adapter and out of scope. The token `.claude/` is not scanned: it also names this repo's own
// build-output directories, which any harness documenting the repo may cite.

const CLAUDE_TREE_IDS: ReadonlySet<string> = new Set(['claude-native', 'claude-marketplace']);

export const LEAK_TOKENS = ['AskUserQuestion', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SESSION_ID', '~/.claude'] as const;

export type LeakExemption = { relFile: string; token: string; reason: string };

// Keyed per basename + token (a file compiles into several trees). Each entry must still match a
// live occurrence, so a stale or over-broad exemption fails the check.
export const EXEMPTIONS: readonly LeakExemption[] = [
  { relFile: 'clarify-gates.md', token: 'AskUserQuestion', reason: 'harness capability table naming each host question tool' },
  { relFile: 'run-context.md', token: 'AskUserQuestion', reason: 'harness capability table naming each host question tool' },
  { relFile: 'decision-parking.md', token: 'AskUserQuestion', reason: 'V-SLEEP-01 contract text that names the tool it guards' },
];

const nonClaudeRoots = (): string[] =>
  COMMITTED_TARGET_TREES.filter((t) => !CLAUDE_TREE_IDS.has(t.id))
    .flatMap((t) => t.paths)
    .filter((p) => p.endsWith('/'))
    .map((p) => p.replace(/\/$/, ''));

export const evaluateClaudeLeak = (rootDir: string, exemptions: readonly LeakExemption[] = EXEMPTIONS): string[] => {
  const exempt = new Set(exemptions.map((e) => `${e.relFile}\0${e.token}`));
  const used = new Set<string>();
  const errors: string[] = [];

  for (const relRoot of nonClaudeRoots()) {
    const absRoot = path.join(rootDir, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    for (const abs of walkFilesAbs(absRoot)) {
      if (!abs.endsWith('.md') && !abs.endsWith('.mdc')) continue;
      const rel = path.relative(rootDir, abs).split(path.sep).join('/');
      const base = path.posix.basename(rel);
      fs.readFileSync(abs, 'utf-8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          for (const token of LEAK_TOKENS) {
            if (!line.includes(token)) continue;
            const key = `${base}\0${token}`;
            if (exempt.has(key)) used.add(key);
            else errors.push(`${rel}:${i + 1}: Claude-only token ${token} outside a claude tree`);
          }
        });
    }
  }

  for (const e of exemptions) {
    if (!used.has(`${e.relFile}\0${e.token}`)) errors.push(`stale exemption ${e.relFile} / ${e.token}: no live occurrence`);
  }
  return errors;
};

// Each shipped hook template must call an existing script that also runs without `--hook`
// (the plain-script fallback documented in hook-schemas.md).
export const hookFallbackErrors = (rootDir: string): string[] => {
  const dir = path.join(rootDir, 'templates', 'hooks');
  if (!fs.existsSync(dir)) return [];
  const errors: string[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as {
      hooks?: Record<string, { command?: string }[]>;
    };
    for (const entries of Object.values(parsed.hooks ?? {})) {
      for (const { command = '' } of entries) {
        const script = command.match(/scripts\/[\w.-]+\.ts/)?.[0];
        if (!script) continue;
        const abs = path.join(rootDir, script);
        if (!fs.existsSync(abs)) errors.push(`templates/hooks/${file}: ${script} does not exist`);
        else if (!/--(file|input)\b/.test(fs.readFileSync(abs, 'utf-8'))) {
          errors.push(`templates/hooks/${file}: ${script} has no non-hook (--file/--input) invocation`);
        }
      }
    }
  }
  return errors;
};

// V-HARNESS-01: non-claude compiled trees carry no unexempted Claude-Code-only token; hook fallbacks exist
const checkClaudeLeak = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) return { id: 'V-HARNESS-01', ok: false, detail: `build failed: ${build.output}` };
  }
  const errors = [...evaluateClaudeLeak(root), ...hookFallbackErrors(root)];
  return errors.length ? { id: 'V-HARNESS-01', ok: false, detail: errors.join('; ') } : { id: 'V-HARNESS-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkClaudeLeak()];
