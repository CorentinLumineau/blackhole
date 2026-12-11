import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';

// ADR-081: pure state-protection path resolver and posture evaluator.
// Workers legitimately write plans, designs, and staged artifacts inside `.blackhole/`, so the
// protected surface is the single-writer state files rather than the directory as a whole.

/** Single-writer campaign state files and directories inside `.blackhole/` protected by sandbox deny rules. */
export const PROTECTED_STATE_FILES = [
  'queue.json',
  'findings-ledger.json',
  'config.json',
  'owner-decisions.json',
  'pending-decisions.json',
  'decide-baseline.json',
  'archive',
] as const;

/** Evaluated write-protection posture for single-writer campaign state paths. */
export type StateProtectionPosture = 'kernel-protected' | 'detect-only' | 'unavailable';

/** Minimal subset of Claude user settings read for sandbox and permission deny evaluation. */
export type SandboxSettingsInput = {
  sandbox?: {
    enabled?: unknown;
    allowUnsandboxedCommands?: unknown;
    allowNestedUserns?: unknown;
    filesystem?: {
      denyWrite?: unknown;
    };
  };
  permissions?: {
    deny?: unknown;
  };
};

/** Result of evaluating sandbox write protection across the resolved campaign state paths. */
export type StateProtectionEvaluation = {
  posture: StateProtectionPosture;
  protectedPaths: string[];
  uncoveredPaths: string[];
  reason: string;
};

/** Options for discovering `.blackhole/` directories across the main repo and live peer worktrees. */
export type CollectCampaignDirsOptions = {
  peerWorktrees?: readonly string[];
  existsSync?: (p: string) => boolean;
};

/** Options for resolving protected state file paths inside campaign directories. */
export type ResolvePathsOptions = {
  includeAbsent?: boolean;
  existsSync?: (p: string) => boolean;
  realpathSync?: (p: string) => string;
};

const safeRealpath = (target: string, realpathSync: (p: string) => string): string => {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

const normalizePath = (p: string): string => {
  const resolved = path.resolve(p);
  return resolved.length > 1 && resolved.endsWith(path.sep) ? resolved.slice(0, -1) : resolved;
};

/** Collects existing `.blackhole` directories across `repoRoot` and live peer worktrees. */
export function collectCampaignDirs(repoRoot: string, opts: CollectCampaignDirsOptions = {}): string[] {
  const exists = opts.existsSync ?? fs.existsSync;
  const seen = new Set<string>();
  const dirs: string[] = [];

  for (const root of [repoRoot, ...(opts.peerWorktrees ?? [])]) {
    if (!root) continue;
    const candidate = normalizePath(path.join(root, '.blackhole'));
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (exists(candidate)) dirs.push(candidate);
  }

  return dirs;
}

/** Resolves concrete absolute paths of single-writer state files across `campaignDirs`. */
export function resolveProtectedStatePaths(
  campaignDirs: readonly string[],
  opts: ResolvePathsOptions = {},
): string[] {
  const exists = opts.existsSync ?? fs.existsSync;
  const realpath = opts.realpathSync ?? fs.realpathSync;
  const includeAbsent = opts.includeAbsent === true;
  const seen = new Set<string>();
  const out: string[] = [];

  for (const dir of campaignDirs) {
    if (!dir) continue;
    const base = normalizePath(exists(dir) ? safeRealpath(dir, realpath) : dir);
    for (const rel of PROTECTED_STATE_FILES) {
      const target = normalizePath(path.join(base, rel));
      if (seen.has(target)) continue;
      if (!includeAbsent && !exists(target)) continue;
      seen.add(target);
      out.push(target);
    }
  }

  return out;
}

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : [];

const isPathCoveredByDenyWrite = (targetPath: string, denyWriteEntries: readonly string[]): boolean => {
  const normalizedTarget = normalizePath(targetPath);
  return denyWriteEntries.some((entry) => {
    const normalizedEntry = normalizePath(entry);
    return normalizedTarget === normalizedEntry || normalizedTarget.startsWith(`${normalizedEntry}${path.sep}`);
  });
};

const matchesPermissionRule = (
  targetPath: string,
  rules: readonly string[],
  toolName: 'Edit' | 'Write',
): boolean => {
  const normalizedTarget = normalizePath(targetPath);
  const prefix = `${toolName}(`;
  return rules.some((raw) => {
    const trimmed = raw.trim();
    if (trimmed === toolName) return true;
    if (!trimmed.startsWith(prefix) || !trimmed.endsWith(')')) return false;
    const inner = trimmed.slice(prefix.length, -1).trim();
    if (!inner) return false;
    const withoutWildcard = inner.endsWith('/**') ? inner.slice(0, -3) : inner.endsWith('/*') ? inner.slice(0, -2) : inner;
    const normalizedRulePath = normalizePath(withoutWildcard);
    return normalizedTarget === normalizedRulePath || normalizedTarget.startsWith(`${normalizedRulePath}${path.sep}`);
  });
};

const isUnsupportedHarness = (env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null => {
  if (env.ANTIGRAVITY === '1') return 'antigravity host has no Claude built-in sandbox';
  if (env.CURSOR_AGENT === '1' || env.CURSOR_TRACE_ID) return 'cursor host has no Claude built-in sandbox';
  if (env.UNHARNESSED_KERNEL_OWNER_PID || env.UNHARNESSED_CODING_AGENT_DIR) {
    return 'unharnessed host has no Claude built-in sandbox';
  }
  if (platform === 'win32') return 'native Windows requires srt-win verification';
  return null;
};

/** Input configuration and environment overrides for `evaluateStateProtection`. */
export type EvaluateStateProtectionInput = {
  protectedPaths: readonly string[];
  settings?: SandboxSettingsInput | null;
  settingsError?: string | null;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
};

/** Evaluates whether `protectedPaths` are `kernel-protected`, `detect-only`, or `unavailable` (ADR-081). */
export function evaluateStateProtection(input: EvaluateStateProtectionInput): StateProtectionEvaluation {
  const protectedPaths = [...input.protectedPaths];
  const env = input.env ?? {};
  const platform = input.platform ?? process.platform;
  const settings = input.settings ?? null;

  if (input.settingsError) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: protectedPaths,
      reason: `unreadable sandbox settings (${input.settingsError})`,
    };
  }

  const unsupported = isUnsupportedHarness(env, platform);
  if (unsupported && settings?.sandbox?.enabled !== true) {
    return {
      posture: 'unavailable',
      protectedPaths,
      uncoveredPaths: protectedPaths,
      reason: unsupported,
    };
  }

  if (!settings || settings.sandbox?.enabled !== true) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: protectedPaths,
      reason: settings ? 'sandbox.enabled is not true' : 'no sandbox settings configured',
    };
  }

  if (settings.sandbox.allowUnsandboxedCommands !== false) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: protectedPaths,
      reason: 'sandbox.allowUnsandboxedCommands must be false',
    };
  }

  if (settings.sandbox.allowNestedUserns === true) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: protectedPaths,
      reason: 'sandbox.allowNestedUserns weakens write denies',
    };
  }

  const denyWrite = asStringArray(settings.sandbox.filesystem?.denyWrite);
  const missingDenyWrite = protectedPaths.filter((p) => !isPathCoveredByDenyWrite(p, denyWrite));
  if (missingDenyWrite.length > 0) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: missingDenyWrite,
      reason: `${missingDenyWrite.length} path(s) missing from sandbox.filesystem.denyWrite`,
    };
  }

  const permDeny = asStringArray(settings.permissions?.deny);
  const missingToolDeny = protectedPaths.filter(
    (p) => !matchesPermissionRule(p, permDeny, 'Edit') || !matchesPermissionRule(p, permDeny, 'Write'),
  );
  if (missingToolDeny.length > 0) {
    return {
      posture: 'detect-only',
      protectedPaths,
      uncoveredPaths: missingToolDeny,
      reason: `${missingToolDeny.length} path(s) missing Edit/Write rules in permissions.deny`,
    };
  }

  return {
    posture: 'kernel-protected',
    protectedPaths,
    uncoveredPaths: [],
    reason: `sandbox denyWrite and Edit/Write rules cover ${protectedPaths.length} path(s)`,
  };
}

/** Reads user-level Claude settings if present without leaking file content; returns null when absent. */
export function readSandboxSettings(
  settingsPath: string,
  existsSync: (p: string) => boolean = fs.existsSync,
): { settings: SandboxSettingsInput | null; error: string | null } {
  if (!existsSync(settingsPath)) return { settings: null, error: null };
  try {
    const parsed = readJsonFile(settingsPath, settingsPath);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { settings: null, error: `${path.basename(settingsPath)} is not a JSON object` };
    }
    return { settings: parsed as SandboxSettingsInput, error: null };
  } catch (error) {
    return { settings: null, error: error instanceof Error ? error.message : String(error) };
  }
}
