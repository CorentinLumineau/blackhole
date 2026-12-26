import * as fs from 'fs';
import * as path from 'path';
import { readCiMode } from '../ci-watch.ts';
import { readPrSizing, resolveEffectiveMode } from '../pr-sizing.ts';
import { findRetiredConfigKeys, loadRetiredConfigKeys } from '../retired-config-registry.ts';
import { readReleaseContract } from '../version-bump-model.ts';
import type { DoctorCheck } from './types.ts';

const REQUIRED_CONFIG_KEYS = ['repo', 'target_branch'] as const;

export function validateConfigJson(content: string): { ok: boolean; detail?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, detail: 'invalid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, detail: 'config must be a JSON object' };
  }
  const config = parsed as Record<string, unknown>;

  for (const key of REQUIRED_CONFIG_KEYS) {
    if (!config[key] || typeof config[key] !== 'string') {
      return { ok: false, detail: `missing or invalid ${key}` };
    }
  }
  // Optional: `D-FORGE-01` infers an omitted forge from origin and refuses an unknown one.
  if (config.forge !== undefined && typeof config.forge !== 'string') {
    return { ok: false, detail: 'invalid forge: expected a string, or omit it to infer from origin' };
  }

  return { ok: true };
}

export function checkConfigExists(configPath: string): DoctorCheck {
  if (!fs.existsSync(configPath)) {
    return {
      id: 'D-CONFIG-01',
      severity: 'BLOCK',
      ok: false,
      detail: `${configPath} not found`,
    };
  }
  return { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true };
}

export function checkConfigValid(configPath: string): DoctorCheck {
  const content = fs.readFileSync(configPath, 'utf-8');
  const result = validateConfigJson(content);
  if (!result.ok) {
    return {
      id: 'D-CONFIG-02',
      severity: 'BLOCK',
      ok: false,
      detail: result.detail,
    };
  }
  return { id: 'D-CONFIG-02', severity: 'BLOCK', ok: true };
}

/** Warns when `.blackhole/config.json` still carries keys listed in `retired-config-keys.json` (advisory `WARN`, never blocks legacy repos). */
export function checkRetiredConfigKeys(
  config: Record<string, unknown>,
  retiredKeysOverride?: readonly string[],
  load: () => readonly string[] = loadRetiredConfigKeys,
): DoctorCheck {
  const id = 'D-CONFIG-03';
  let retiredKeys: readonly string[];
  try {
    retiredKeys = retiredKeysOverride ?? load();
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: `retired config keys unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const matched = findRetiredConfigKeys(config, retiredKeys);
  if (matched.length === 0) {
    return { id, severity: 'WARN', ok: true };
  }
  return {
    id,
    severity: 'WARN',
    ok: false,
    detail: `retired config key(s) present: ${matched.join(', ')} — remove them (ignored at runtime)`,
  };
}

/** Reports the declared and the effective PR sizing mode, and warns when they diverge or the block is malformed. */
export function checkPrSizing(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-PRSIZING-01';
  try {
    const sizing = readPrSizing(config);
    const { declared, effective, reasons } = resolveEffectiveMode(sizing);
    const why = reasons.length ? ` (${reasons.join('; ')})` : '';
    const overrides = Object.keys(sizing.initiatives).length;
    const overrideNote = overrides ? `; initiatives ${overrides} with budget override(s)` : '';
    return {
      id,
      severity: 'WARN',
      ok: declared === effective,
      detail: `pr_sizing declared=${declared} effective=${effective}${why}${overrideNote}`,
    };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports whether the campaign waits for remote CI; warns when the `pipeline` block is malformed. */
export function checkPipeline(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-PIPELINE-01';
  try {
    return { id, severity: 'WARN', ok: true, detail: `ci_mode ${readCiMode(config)}` };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function formatReleaseSummary(
  model: string,
  declared: boolean,
  holdPaths: readonly string[],
  prTrailers: readonly string[],
  doc: string | null,
): string {
  const parts = [`release.version_bump ${model} (${declared ? 'declared' : 'default, undeclared'})`];
  if (holdPaths.length) parts.push(`release.hold_paths ${holdPaths.length} pattern(s)`);
  if (prTrailers.length) parts.push(`release.pr_trailers ${prTrailers.length} name(s)`);
  if (doc !== null) parts.push(`release.doc ${doc}`);
  return parts.join('; ');
}

/** Reports the repo's release contract (`version_bump`, `hold_paths`, `pr_trailers`, `doc`); an invalid key or a `doc` that is not a file under `repoRoot` is the failure. */
export function checkVersionBump(config: Record<string, unknown>, repoRoot: string): DoctorCheck {
  const id = 'D-RELEASE-01';
  try {
    const { versionBump: { model, declared }, holdPaths, prTrailers, doc } = readReleaseContract(config);
    if (doc !== null && !fs.statSync(path.join(repoRoot, doc), { throwIfNoEntry: false })?.isFile()) {
      return { id, severity: 'WARN', ok: false, detail: `release.doc: ${doc} does not exist` };
    }
    return {
      id,
      severity: 'WARN',
      ok: true,
      detail: formatReleaseSummary(model, declared, holdPaths, prTrailers, doc),
    };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
