import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { COMMITTED_TARGET_TREES } from '../lib/build/paths.ts';
import { readJsonFile, walkFilesAbs } from '../lib/fs.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';

// claude-leak.check.ts (V-CLAUDELEAK-01): a compiled tree for any harness other than Claude Code must
// not carry Claude-Code-only assumptions in its markdown. Scope: `.md` / `.mdc` under every
// committed target tree except the two Claude trees; runtime `.ts` scripts are gated by the host
// adapter and out of scope. `.claude/` is scanned too: the files that only list this repo's own build-output
// directories are exempt, each with a reason.

const CLAUDE_TREE_IDS: ReadonlySet<string> = new Set(['claude-native', 'claude-marketplace']);

export const LEAK_TOKENS = ['AskUserQuestion', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SESSION_ID', '~/.claude', '.claude/'] as const;

export type LeakExemption = { relFile: string; token: string; reason: string };

// Keyed per basename + token (a file compiles into several trees). Each entry must still match a
// live occurrence, so a stale or over-broad exemption fails the check.
export const EXEMPTIONS: readonly LeakExemption[] = [
  { relFile: 'clarify-gates.md', token: 'AskUserQuestion', reason: 'harness capability table naming each host question tool' },
  { relFile: 'run-context.md', token: 'AskUserQuestion', reason: 'harness capability table naming each host question tool' },
  { relFile: 'decision-parking.md', token: 'AskUserQuestion', reason: 'V-SLEEP-01 contract text that names the tool it guards' },
  // `.claude/` below is this repo's own build-output directory, listed among the other trees.
  { relFile: 'planner.md', token: '.claude/', reason: 'lists the compiled output trees of this repo' },
  { relFile: 'blackhole-state.md', token: '.claude/', reason: 'lists the build-output trees of this repo' },
  { relFile: 'merge-conflict-protocol.md', token: '.claude/', reason: 'lists generated build paths the stack filter ignores' },
  { relFile: 'companion-file-sync.md', token: '.claude/', reason: 'lists this repo\'s generated trees and agent dirs' },
  // Rewording the Runtime Proof gate (composed into implementer.md) invalidates the recorded
  // implementer eval (V-EVAL-02), which only a live `eval:record` run can refresh.
  { relFile: 'implementer.md', token: '.claude/', reason: 'Runtime Proof gate names the project verification skill path; reword with a re-recorded eval' },
  { relFile: 'release-milestone-governance.md', token: '.claude/', reason: 'hand-authored maintainer policy for this repo, not compiled from src/' },
  { relFile: 'hook-schemas.md', token: '.claude/', reason: 'names this repo\'s own settings.json that the build cleans' },
];

const nonClaudeRoots = (): string[] =>
  COMMITTED_TARGET_TREES.filter((t) => !CLAUDE_TREE_IDS.has(t.id))
    .flatMap((t) => t.paths)
    .filter((p) => p.endsWith('/'))
    .map((p) => p.replace(/\/$/, ''));

export const evaluateClaudeLeak = (rootDir: string, exemptions: readonly LeakExemption[] = EXEMPTIONS): string[] => {
  const exempt = new Set(exemptions.map((e) => `${e.relFile}\0${e.token}`));
  const exemptKey = (base: string, token: string): string => `${base.replace(/\.mdc$/, '.md')}\0${token}`;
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
            const key = exemptKey(base, token);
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
    const parsed = readJsonFile(path.join(dir, file), `templates/hooks/${file}`) as {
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

// V-CLAUDELEAK-01: non-claude compiled trees carry no unexempted Claude-Code-only token; hook fallbacks exist
const checkClaudeLeak = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) return { id: 'V-CLAUDELEAK-01', ok: false, detail: `build failed: ${build.output}` };
  }
  const errors = [...evaluateClaudeLeak(root), ...hookFallbackErrors(root)];
  return errors.length ? { id: 'V-CLAUDELEAK-01', ok: false, detail: errors.join('; ') } : { id: 'V-CLAUDELEAK-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkClaudeLeak()];
