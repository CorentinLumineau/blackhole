import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile, walkFilesAbs } from '../fs.ts';
import { listStandaloneSkillNames, type CommittedTargetTree } from '../build/paths.ts';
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
  /** Extension of one declared agent file in `agentsDir`; defaults to `.md`. */
  agentExt?: string;
  /** Repo-relative directory holding one `<name>/SKILL.md` per declared skill; omitted when the target ships none. */
  skillsRoot?: string;
  /** Repo-relative hooks directory (`patterns/file-patterns.json`, optional `hooks.json`); omitted when none ships. */
  hooksDir?: string;
};

/** Agents and skills the source declares; every tree that ships them must carry each one. */
export type DeclaredTargetAssets = { agents: string[]; skills: string[] };

const PATTERNS_FILE = 'patterns/file-patterns.json';

const SKILL_ENTRY = 'skills/blackhole/SKILL.md';
const SKILL_VCODES = 'skills/blackhole/references/blackhole-vcodes.md';
const skillsTree = (dir: string, agentsDir?: string): TargetSmokeSpec => ({
  skillDir: dir, skillEntry: SKILL_ENTRY, vcodes: SKILL_VCODES, ...(agentsDir ? { agentsDir } : {}),
  skillsRoot: `${dir}/skills`, hooksDir: `${dir}/hooks`,
});

/** Registry id -> smoke spec. Keep in step with `COMMITTED_TARGET_TREES`; the check fails on any gap. */
export const TARGET_SMOKE_SPECS: Record<string, TargetSmokeSpec> = {
  'skills-registry': { skillDir: '.', skillEntry: 'SKILL.md', vcodes: 'references/blackhole-vcodes.md', agentsDir: 'agents', skillsRoot: 'skills' },
  cursor: skillsTree('.cursor', '.cursor/agents'),
  'claude-native': skillsTree('.claude', '.claude/agents'),
  'claude-marketplace': skillsTree('plugins/blackhole-claude', 'plugins/blackhole-claude/agents'),
  codex: { skillDir: 'codex-skills/blackhole', skillEntry: 'SKILL.md', vcodes: 'references/blackhole-vcodes.md', agentsDir: 'codex-agents', agentExt: '.yaml', skillsRoot: 'codex-skills', hooksDir: 'codex-skills/hooks' },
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

/** Declared agents (`src/agents/*.md`) and skills (`blackhole`, `shadcn`, each `src/skills/<name>/`) of `repoRoot`. */
export const declaredTargetAssets = (repoRoot: string): DeclaredTargetAssets => {
  const agentsSrc = path.join(repoRoot, 'src/agents');
  const agents = fs.existsSync(agentsSrc)
    ? fs.readdirSync(agentsSrc).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort()
    : [];
  const standalone = listStandaloneSkillNames(path.join(repoRoot, 'src/skills'));
  return { agents, skills: agents.length ? ['blackhole', 'shadcn', ...standalone] : [] };
};

const declaredNameOf = (file: string, text: string): string | undefined =>
  file.endsWith('.md') ? frontmatterField(text, 'name') : /^name:[ \t]*(\S+)/m.exec(text)?.[1];

/** Every declared agent file in `agentsDir` exists, is non-empty and declares its own name. */
const agentErrors = (repoRoot: string, spec: TargetSmokeSpec, agents: string[]): string[] =>
  (spec.agentsDir ? agents : []).flatMap((name) => {
    const rel = `${spec.agentsDir}/${name}${spec.agentExt ?? '.md'}`;
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) return [`missing declared agent ${rel}`];
    const text = fs.readFileSync(abs, 'utf-8');
    if (!text.trim()) return [`empty declared agent ${rel}`];
    return declaredNameOf(rel, text) === name ? [] : [`declared agent ${rel} frontmatter name must be ${name}`];
  });

/** Every declared skill directory resolves to a `SKILL.md` whose frontmatter names it. */
const skillErrors = (repoRoot: string, spec: TargetSmokeSpec, skills: string[]): string[] =>
  (spec.skillsRoot ? skills : []).flatMap((name) => {
    const rel = `${spec.skillsRoot}/${name}/SKILL.md`;
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) return [`missing declared skill ${rel}`];
    return frontmatterField(fs.readFileSync(abs, 'utf-8'), 'name') === name ? [] : [`declared skill ${rel} frontmatter name must be ${name}`];
  });

const PLUGIN_ROOT_REF = /\$\{?CLAUDE_PLUGIN_ROOT\}?\/([^\s"'`;&|)]+)/g;

/** The hook sensitive-filename patterns load and compile; a shipped `hooks.json` parses and its plugin-root references resolve. */
const hookErrors = (repoRoot: string, spec: TargetSmokeSpec): string[] => {
  if (!spec.hooksDir) return [];
  const errs: string[] = [];
  const patterns = `${spec.hooksDir}/${PATTERNS_FILE}`;
  const load = (rel: string): unknown => {
    try { return readJsonFile(path.join(repoRoot, rel), rel); } catch (e) { errs.push(`hook file ${rel} does not load: ${(e as Error).message}`); return undefined; }
  };
  const loaded = fs.existsSync(path.join(repoRoot, patterns)) ? load(patterns) : (errs.push(`missing hook file ${patterns}`), undefined);
  const entries = (loaded as { sensitiveFiles?: { pattern: string; flags?: string }[] } | undefined)?.sensitiveFiles;
  if (loaded !== undefined && !Array.isArray(entries)) errs.push(`hook file ${patterns} has no sensitiveFiles array`);
  for (const e of Array.isArray(entries) ? entries : []) {
    try { new RegExp(e.pattern, e.flags); } catch { errs.push(`hook file ${patterns} has a pattern that does not compile: ${e.pattern}`); }
  }
  const hooksJson = `${spec.hooksDir}/hooks.json`;
  if (!fs.existsSync(path.join(repoRoot, hooksJson))) return errs;
  const decl = load(hooksJson) as { hooks?: Record<string, unknown> } | undefined;
  if (decl === undefined) return errs;
  if (!decl.hooks || typeof decl.hooks !== 'object') errs.push(`hook file ${hooksJson} has no hooks object`);
  for (const m of JSON.stringify(decl).matchAll(PLUGIN_ROOT_REF)) {
    const ref = `${spec.skillDir}/${m[1]}`;
    if (!fs.existsSync(path.join(repoRoot, ref))) errs.push(`hook file ${hooksJson} references missing ${ref}`);
  }
  return errs;
};

/** Errors for one target tree; each is prefixed with the registry id so a failure names its harness. */
export const targetConformanceErrors = (
  repoRoot: string,
  tree: CommittedTargetTree,
  spec: TargetSmokeSpec | undefined,
  declared: DeclaredTargetAssets = { agents: [], skills: [] },
): string[] => {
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
  for (const e of [...agentErrors(repoRoot, spec, declared.agents), ...skillErrors(repoRoot, spec, declared.skills), ...hookErrors(repoRoot, spec)]) fail(e);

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
  declared: DeclaredTargetAssets = declaredTargetAssets(repoRoot),
): string[] => {
  const ids = new Set(trees.map((t) => t.id));
  return [
    ...trees.flatMap((t) => targetConformanceErrors(repoRoot, t, specs[t.id], declared)),
    ...Object.keys(specs).filter((id) => !ids.has(id)).map((id) => `${id}: smoke spec has no COMMITTED_TARGET_TREES entry`),
  ];
};
