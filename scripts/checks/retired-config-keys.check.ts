import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { read, root, type CheckResult } from './check-utils.ts';
import { parseConfigTemplateKeys } from './config-registration.check.ts';

// V-CONFIG-04 — a key dropped from the config-template.md field table (vs origin/main)
// must have no leftover consumers in scripts, protocols, skills, V-codes or agents,
// except an explicit allowlist (retired leftover warnings, named "ignored" tests).

const CONSUMER_ROOTS = ['src', 'scripts', 'rules', 'agents'];
const CONSUMER_EXTS = new Set(['.ts', '.md', '.mdc']);
const SKIP_DIR = new Set(['node_modules', 'plugins']);
const SKIP_FILE = new Set(['config-template.md']);

export type RetiredAllow = { key: string; path: string; reason: string };

/** Intentional leftover readers: retired sleep_mode still warns (ADR-059). */
export const RETIRED_KEY_CONSUMER_ALLOWLIST: RetiredAllow[] = [
  { key: 'sleep_mode', path: 'src/references/run-context.md', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'src/references/status-page.md', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'src/references/coordinator-dashboard.md', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'src/references/launch-gate.md', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/campaign-status.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/launch-summary.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/run-state.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/types.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/decide-round.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/pending-decisions.ts', reason: 'ADR-059 leftover warning' },
  { key: 'sleep_mode', path: 'scripts/lib/campaign-status/launch-config-rows.ts', reason: 'omit leftover block from Other config; warning already names it' },
];

export type RetiredHit = { key: string; path: string; line: number };

export const allowedHit = (hit: RetiredHit, allowlist: RetiredAllow[] = RETIRED_KEY_CONSUMER_ALLOWLIST): boolean =>
  allowlist.some((a) => a.key === hit.key && hit.path.replace(/\\/g, '/') === a.path.replace(/\\/g, '/'));

export const isTestFile = (rel: string): boolean => /\.test\.ts$/.test(rel) || /\/[^/]+\.test\.ts$/.test(rel);

export const findRetiredKeyConsumers = (
  removed: string[],
  files: { path: string; text: string }[],
  allowlist: RetiredAllow[] = RETIRED_KEY_CONSUMER_ALLOWLIST,
): RetiredHit[] => {
  const hits: RetiredHit[] = [];
  for (const key of removed) {
    for (const file of files) {
      if (isTestFile(file.path)) continue;
      if (!file.text.includes(key)) continue;
      for (const [i, line] of file.text.split('\n').entries()) {
        if (!line.includes(key)) continue;
        const hit = { key, path: file.path, line: i + 1 };
        if (!allowedHit(hit, allowlist)) hits.push(hit);
      }
    }
  }
  return hits;
};

export const removedKeysFromTemplates = (base: string, head: string): string[] => {
  const lost: string[] = [];
  for (const key of parseConfigTemplateKeys(base)) {
    if (!parseConfigTemplateKeys(head).has(key)) lost.push(key);
  }
  return lost.sort();
};

export const readBaseTemplate = (cwd = root): string | null => {
  for (const ref of ['origin/main', 'main']) {
    const r = spawnSync('git', ['show', `${ref}:src/references/config-template.md`], {
      cwd,
      encoding: 'utf8',
    });
    if (r.status === 0 && r.stdout) return r.stdout;
  }
  return null;
};

const listConsumerFiles = (): { path: string; text: string }[] => {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string, rel: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIR.has(ent.name)) continue;
        walk(path.join(dir, ent.name), path.join(rel, ent.name));
        continue;
      }
      if (SKIP_FILE.has(ent.name)) continue;
      if (ent.name === 'retired-config-keys.check.ts') continue;
      if (!CONSUMER_EXTS.has(path.extname(ent.name))) continue;
      const relPath = path.join(rel, ent.name);
      out.push({ path: relPath.replace(/\\/g, '/'), text: fs.readFileSync(path.join(dir, ent.name), 'utf8') });
    }
  };
  for (const r of CONSUMER_ROOTS) walk(path.join(root, r), r);
  const skill = path.join(root, 'SKILL.md');
  if (fs.existsSync(skill)) out.push({ path: 'SKILL.md', text: fs.readFileSync(skill, 'utf8') });
  return out;
};

const checkRetiredConfigKeys = (): CheckResult => {
  const base = readBaseTemplate();
  if (base === null) {
    return { id: 'V-CONFIG-04', ok: false, detail: 'cannot read origin/main (or main) src/references/config-template.md to compare retired keys' };
  }
  const head = read('src/references/config-template.md');
  const removed = removedKeysFromTemplates(base, head);
  if (removed.length === 0) return { id: 'V-CONFIG-04', ok: true };
  const hits = findRetiredKeyConsumers(removed, listConsumerFiles());
  if (hits.length) {
    const detail = hits
      .slice(0, 20)
      .map((h) => `${h.key} at ${h.path}:${h.line}`)
      .join('; ');
    const more = hits.length > 20 ? ` (+${hits.length - 20} more)` : '';
    return {
      id: 'V-CONFIG-04',
      ok: false,
      detail: `keys removed from the config-template field table still have consumers (hardcode the constant or keep the table row): ${detail}${more}`,
    };
  }
  return { id: 'V-CONFIG-04', ok: true };
};

export const runChecks = (): CheckResult[] => [checkRetiredConfigKeys()];
