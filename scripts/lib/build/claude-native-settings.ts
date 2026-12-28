import * as fs from 'fs';
import * as path from 'path';
import { writeJsonAtomic } from '../fs.ts';

/**
 * .claude/settings.json cleanup (ADR-065). Earlier builds merged blackhole's PreToolUse guard entries
 * into this repo's own `.claude/settings.json`; no guard ships any more, so the build removes exactly
 * those entries and passes every other key, hook event and foreign PreToolUse entry through
 * untouched (the file may carry maintainer-set `permissions`/`env`/`skillOverrides`). Writes go
 * through the same atomic tmp+rename idiom as
 * `scripts/campaign-resume-signal.ts:writeResumeRequestAtomic` (V-INT-02).
 */

export type HookCommand = { command?: unknown };
export type PreToolUseEntry = { matcher?: unknown; hooks?: unknown };

/**
 * Basenames / command substrings of retired ADR-065 guard validators (issue #1507).
 * Single source of truth shared by `.claude/settings.json` cleanup, `claude-native-settings.check.ts`,
 * and `hooks.check.ts`.
 */
export const RETIRED_GUARD_FINGERPRINTS: readonly string[] = [
  'validate-bash-command.js',
  'validate-file-changes.js',
  'shell-invocation-scan.js',
  'git-main-clone-guard.js',
  'worktree-removal-guard.js',
  'bash-write-target-guard.js',
];

/** True when `command` is a string invoking any retired blackhole guard script. */
export const isRetiredGuardCommand = (command: unknown): boolean =>
  typeof command === 'string' && RETIRED_GUARD_FINGERPRINTS.some((f) => command.includes(f));

/** True when `entry` runs a retired blackhole validator — identified by the script filename in its
 * command, not by matcher alone, so a maintainer's own Bash-matcher entry is never removed. */
export const isRetiredGuardEntry = (entry: PreToolUseEntry): boolean => {
  const hooks = Array.isArray(entry.hooks) ? (entry.hooks as HookCommand[]) : [];
  return hooks.some((h) => isRetiredGuardCommand(h?.command));
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stripRetiredPreToolUse = (hooks: Record<string, unknown>): Record<string, unknown> => {
  const { PreToolUse, ...otherEvents } = hooks;
  const kept = Array.isArray(PreToolUse) ? (PreToolUse as PreToolUseEntry[]).filter((e) => !isRetiredGuardEntry(e)) : PreToolUse;
  if (kept === undefined || (Array.isArray(kept) && kept.length === 0)) return otherEvents;
  return { ...otherEvents, PreToolUse: kept };
};

/**
 * Pure removal: computes the next `.claude/settings.json` content from `existing`. Idempotent — a
 * second pass over its own output is byte-identical. An emptied `PreToolUse` array and an emptied
 * `hooks` object are dropped, so a settings file that carried only blackhole's guards ends as `{}`.
 */
export const stripBlackholeGuardHooksFrom = (existing: unknown): Record<string, unknown> => {
  if (existing !== null && existing !== undefined && !isPlainObject(existing)) {
    throw new Error(
      'claude-native-settings: existing .claude/settings.json does not parse to a JSON object — refusing to guess at its shape',
    );
  }
  const { hooks, ...rest } = isPlainObject(existing) ? existing : ({} as Record<string, unknown>);
  if (!isPlainObject(hooks)) return hooks === undefined ? rest : { ...rest, hooks };

  const nextHooks = stripRetiredPreToolUse(hooks);
  return Object.keys(nextHooks).length === 0 ? rest : { ...rest, hooks: nextHooks };
};

/**
 * Reads `<claudeRoot>/settings.json` (an absent file stays absent), removes the retired guard
 * entries, and writes the result back atomically. A file that exists but is malformed or zero-byte
 * is a distinct, suspicious state from "no settings yet": it throws rather than treating maintainer
 * state as empty (guessing wrong here is data loss, not a test failure).
 */
export const stripBlackholeGuardHooks = (claudeRoot: string): void => {
  const target = path.join(claudeRoot, 'settings.json');
  if (!fs.existsSync(target)) return;
  const raw = fs.readFileSync(target, 'utf-8');
  if (raw.trim().length === 0) {
    throw new Error(
      `claude-native-settings: ${target} exists but is empty — refusing to guess whether this is fresh or truncated state`,
    );
  }
  const next = stripBlackholeGuardHooksFrom(JSON.parse(raw));
  writeJsonAtomic(target, next);
};
