import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import type { CommittedTargetTree } from '../build/paths.ts';
import { INCLUDE_MARKER } from '../build/content.ts';

// Smoke conformance for every compiled harness target tree: deterministic, offline, no LLM.
// Iterates the `COMMITTED_TARGET_TREES` registry, so a new target without a smoke spec fails here
// instead of shipping unverified. Freshness of the trees is `build.check.ts`'s job, not this one's.

export type TargetSmokeSpec = {
  /** Directory holding the target's blackhole skill entry; the tree-local prefix for the other fields. */
  skillDir: string;
  /** Skill entry file relative to `skillDir`. */
  skillEntry: string;
  /** Vcodes reference relative to `skillDir`. */
  vcodes: string;
  /** Agents directory (repo-relative) that must be non-empty; omitted when the target ships none. */
  agentsDir?: string;
};

const SKILL_ENTRY = 'skills/blackhole/SKILL.md';
const SKILL_VCODES = 'skills/blackhole/references/blackhole-vcodes.md';
const skillsTree = (dir: string, agentsDir?: string): TargetSmokeSpec => ({
  skillDir: dir, skillEntry: SKILL_ENTRY, vcodes: SKILL_VCODES, ...(agentsDir ? { agentsDir } : {}),
});

/** Registry id -> smoke spec. Keep in step with `COMMITTED_TARGET_TREES`; the check fails on any gap. */
export const TARGET_SMOKE_SPECS: Record<string, TargetSmokeSpec> = {
  'skills-registry': { skillDir: '.', skillEntry: 'SKILL.md', vcodes: 'references/blackhole-vcodes.md', agentsDir: 'agents' },
  cursor: skillsTree('.cursor', '.cursor/agents'),
  'claude-native': skillsTree('.claude', '.claude/agents'),
  'claude-marketplace': skillsTree('plugins/blackhole-claude', 'plugins/blackhole-claude/agents'),
  codex: { skillDir: 'codex-skills/blackhole', skillEntry: 'SKILL.md', vcodes: 'references/blackhole-vcodes.md', agentsDir: 'codex-agents' },
  'gemini-workspace': skillsTree('.agents/build', '.agents/build/agents'),
  'gemini-distribution': skillsTree('plugins/blackhole'),
  'agent-plugins': skillsTree('plugins/blackhole-agent-plugins'),
  pi: skillsTree('plugins/blackhole-pi'),
  minimal: { skillDir: 'plugins/blackhole-minimal', skillEntry: 'SKILL.md', vcodes: 'references/blackhole-vcodes.md', agentsDir: 'plugins/blackhole-minimal/agents' },
};

const OTHER_TREE_CITATION = /plugins\/blackhole(?:-[a-z]+)?\//g;

const frontmatterField = (text: string, key: string): string | undefined =>
  new RegExp(`^${key}:[ \\t]*(\\S.*)$`, 'm').exec(text.split(/^---\s*$/m)[1] ?? '')?.[1];

const nonEmptyDir = (abs: string): boolean => fs.existsSync(abs) && fs.statSync(abs).isDirectory() && fs.readdirSync(abs).length > 0;

/** Errors for one target tree; each is prefixed with the registry id so a failure names its harness. */
export const targetConformanceErrors = (repoRoot: string, tree: CommittedTargetTree, spec: TargetSmokeSpec | undefined): string[] => {
  const errs: string[] = [];
  const fail = (msg: string) => errs.push(`${tree.id}: ${msg}`);
  if (!spec) return [`${tree.id}: no smoke spec in TARGET_SMOKE_SPECS (add one so this target is verified)`];

  for (const p of tree.paths) {
    const abs = path.join(repoRoot, p);
    if (!fs.existsSync(abs)) fail(`missing ${p}`);
    else if (fs.statSync(abs).isDirectory() && fs.readdirSync(abs).length === 0) fail(`empty ${p}`);
  }

  const skillDir = path.join(repoRoot, spec.skillDir);
  const entry = path.join(skillDir, spec.skillEntry);
  if (!fs.existsSync(entry)) fail(`missing skill entry ${path.posix.join(spec.skillDir, spec.skillEntry)}`);
  else {
    const text = fs.readFileSync(entry, 'utf-8');
    if (frontmatterField(text, 'name') !== 'blackhole') fail(`${spec.skillEntry} frontmatter name must be blackhole`);
    if (!frontmatterField(text, 'description')) fail(`${spec.skillEntry} frontmatter has no description`);
  }

  const vcodes = path.join(skillDir, spec.vcodes);
  if (!fs.existsSync(vcodes) || fs.statSync(vcodes).size === 0) fail(`missing or empty ${path.posix.join(spec.skillDir, spec.vcodes)}`);
  if (spec.agentsDir && !nonEmptyDir(path.join(repoRoot, spec.agentsDir))) fail(`missing or empty ${spec.agentsDir}/`);

  // Compiled prose must be fully expanded and must not point a consumer at a sibling harness tree.
  const own = spec.skillDir === '.' ? undefined : `${spec.skillDir.split('/').slice(0, 2).join('/')}/`;
  const scanned = [entry, ...[path.dirname(vcodes), spec.agentsDir && path.join(repoRoot, spec.agentsDir)]
    .flatMap((d) => (d ? walkFilesAbs(d) : []))].filter((f) => f.endsWith('.md') && fs.existsSync(f));
  for (const file of scanned) {
    const rel = path.relative(repoRoot, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf-8');
    if (new RegExp(INCLUDE_MARKER.source).test(text)) fail(`${rel} has an unexpanded {{INCLUDE:<dir>/*}} marker`);
    const foreign = [...new Set(text.match(OTHER_TREE_CITATION) ?? [])].filter((c) => c !== own);
    if (foreign.length) fail(`${rel} cites another harness tree (${foreign.join(', ')})`);
  }
  return errs;
};

/** Smoke-conformance errors across the whole registry, plus any spec whose registry entry is gone. */
export const allTargetConformanceErrors = (
  repoRoot: string,
  trees: CommittedTargetTree[],
  specs: Record<string, TargetSmokeSpec> = TARGET_SMOKE_SPECS,
): string[] => {
  const ids = new Set(trees.map((t) => t.id));
  return [
    ...trees.flatMap((t) => targetConformanceErrors(repoRoot, t, specs[t.id])),
    ...Object.keys(specs).filter((id) => !ids.has(id)).map((id) => `${id}: smoke spec has no COMMITTED_TARGET_TREES entry`),
  ];
};
