import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile, walkFilesAbs } from './lib/fs.ts';
import { AGENT_PLUGINS_SCHEMA } from './lib/build/manifests.ts';
import { listStandaloneSkillNames, MINIMAL_ALLOWED_TOP_LEVEL } from './lib/build/paths.ts';

/** Errors for each standalone skill (`src/skills/<name>/`) missing from a shipped tree. `label` is the
 * message prefix, `skillsDir` the tree's skills directory (`codex-skills` for Codex). */
export const standaloneSkillErrors = (
  skillsRoot: string,
  names: string[],
  label: string,
  skillsDir = 'skills',
): string[] =>
  names
    .filter((n) => !fs.existsSync(path.join(skillsRoot, skillsDir, n, 'SKILL.md')))
    .map((n) => `missing ${label}${skillsDir}/${n}/SKILL.md`);

/** agent-plugins.org `name` field pattern (plugin.schema.json v1.0.0). */
export const AGENT_PLUGINS_NAME_PATTERN =
  /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

const AGENT_PLUGINS_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]);

// Single source of truth for "what does a valid compiled plugin tree look like" — consumed by
// both scripts/build.ts (build-time, throw-on-invalid) and scripts/verify.ts (post-hoc,
// collect-and-report). Zero imports from either file by design: RULES_LIST and agent file
// lists stay owned by build.ts (per the F1 precedent), passed in as parameters here instead.

/** General plugin-tree shape check: rules/, skills/blackhole/{SKILL.md,references/}, and
 * (when manifestPath is non-null) the manifest's required top-level fields. Pass `null` for
 * manifestPath when the manifest hasn't been written yet at call time (see build.ts's Gemini
 * workspace call, which asserts shape before writeGeminiManifest runs). */
export const validatePluginTreeShape = (
  treeRoot: string,
  manifestPath: string | null,
  labels: { treePrefix: string; manifest: string },
  rulesList: string[],
  names: string[] = listStandaloneSkillNames(),
): string[] => {
  const errors: string[] = [];

  for (const rule of rulesList) {
    if (!fs.existsSync(path.join(treeRoot, 'rules', rule))) {
      errors.push(`missing ${labels.treePrefix}rules/${rule}`);
    }
  }

  const skillPath = path.join(treeRoot, 'skills', 'blackhole', 'SKILL.md');
  if (!fs.existsSync(skillPath)) {
    errors.push(`missing ${labels.treePrefix}skills/blackhole/SKILL.md`);
  }

  const shadcnPath = path.join(treeRoot, 'skills', 'shadcn', 'SKILL.md');
  if (!fs.existsSync(shadcnPath)) {
    errors.push(`missing ${labels.treePrefix}skills/shadcn/SKILL.md`);
  }
  errors.push(...standaloneSkillErrors(treeRoot, names, labels.treePrefix));

  const refsDir = path.join(treeRoot, 'skills', 'blackhole', 'references');
  if (!fs.existsSync(refsDir) || fs.readdirSync(refsDir).length === 0) {
    errors.push(`missing or empty ${labels.treePrefix}skills/blackhole/references/`);
  }

  if (manifestPath !== null) {
    if (!fs.existsSync(manifestPath)) {
      errors.push(`missing ${labels.manifest}`);
    } else {
      try {
        const manifest = readJsonFile(manifestPath, manifestPath) as Record<string, unknown>;
        for (const key of ['$schema', 'name', 'version', 'description']) {
          if (!manifest[key]) errors.push(`plugin.json missing ${key}`);
        }
      } catch {
        errors.push('plugin.json invalid JSON');
      }
    }
  }

  return errors;
};

/** Gemini/Antigravity workspace tree — requires exactly `expectedAgentCount` agents (opposite
 * invariant of distributionTreeErrors below). Called with manifestPath: null since build.ts's
 * call site runs before the detached .gemini-plugin/plugin.json is written.
 * `expectedAgentCount` is caller-supplied (never hardcoded here) so the next agent addition
 * doesn't re-trip this check — pass `AGENT_NAMES.length` (or an equivalent already-derived
 * constant) from the call site (issue #199). */
export const geminiWorkspaceTreeErrors = (
  destRoot: string,
  label: string,
  rulesList: string[],
  agentFiles: string[],
  expectedAgentCount: number
): string[] => {
  const errors: string[] = [];
  if (agentFiles.length !== expectedAgentCount) {
    errors.push(`Gemini ${label}: expected ${expectedAgentCount} agents, got ${agentFiles.length}`);
  }
  errors.push(
    ...validatePluginTreeShape(destRoot, null, { treePrefix: `${label}/`, manifest: '' }, rulesList)
  );
  return errors;
};

/** agent-plugins.org distribution bundle (issue #484) — skills-only shell: root plugin.json with
 * agent-plugins `$schema`, `skills/blackhole/{SKILL.md,references/}`, and no agents/, rules/, or
 * mcp.json at bundle root. Deliberately separate from distributionTreeErrors (Gemini rules/) and
 * claudeDistributionTreeErrors (requires agents/). */
export const agentPluginsManifestErrors = (manifestPath: string): string[] => {
  const errors: string[] = [];
  if (!fs.existsSync(manifestPath)) {
    errors.push('missing plugin.json');
    return errors;
  }
  try {
    const manifest = readJsonFile(manifestPath, manifestPath) as Record<string, unknown>;
    if (manifest.$schema !== AGENT_PLUGINS_SCHEMA) {
      errors.push(`plugin.json $schema must be ${AGENT_PLUGINS_SCHEMA}`);
    }
    if (!manifest.name || typeof manifest.name !== 'string') {
      errors.push('plugin.json missing name');
    } else if (!AGENT_PLUGINS_NAME_PATTERN.test(manifest.name)) {
      errors.push('plugin.json name fails agent-plugins pattern');
    }
    for (const key of Object.keys(manifest)) {
      if (!AGENT_PLUGINS_MANIFEST_KEYS.has(key)) {
        errors.push(`plugin.json unexpected key ${key}`);
      }
    }
  } catch {
    errors.push('plugin.json invalid JSON');
  }
  return errors;
};

export const agentPluginsTreeErrors = (
  destRoot: string,
  manifestPath: string,
  names: string[] = listStandaloneSkillNames(),
): string[] => {
  const errors: string[] = [...agentPluginsManifestErrors(manifestPath)];

  const skillPath = path.join(destRoot, 'skills', 'blackhole', 'SKILL.md');
  if (!fs.existsSync(skillPath)) {
    errors.push('missing skills/blackhole/SKILL.md');
  }

  if (!fs.existsSync(path.join(destRoot, 'skills', 'shadcn', 'SKILL.md'))) {
    errors.push('missing skills/shadcn/SKILL.md');
  }
  errors.push(...standaloneSkillErrors(destRoot, names, ''));

  const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
  if (!fs.existsSync(refsDir) || fs.readdirSync(refsDir).length === 0) {
    errors.push('missing or empty skills/blackhole/references/');
  }

  for (const forbidden of ['agents', 'rules']) {
    if (fs.existsSync(path.join(destRoot, forbidden))) {
      errors.push(`forbidden ${forbidden}/ at bundle root`);
    }
  }
  if (fs.existsSync(path.join(destRoot, 'mcp.json'))) {
    errors.push('forbidden mcp.json at bundle root');
  }

  return errors;
};

const MINIMAL_FORBIDDEN_ENTRIES = [
  '.claude-plugin', '.codex-plugin', '.cursor', '.gemini-plugin',
  'plugin.json', 'marketplace.json', 'mcp.json', 'rules', 'skills',
] as const;

const PI_FORBIDDEN_ENTRIES = ['agents', 'rules', '.claude-plugin', 'plugin.json', 'mcp.json'] as const;

/** Pi package tree (#2381): root `package.json` with the `pi-package` keyword and `pi.skills`
 * pointing at `./skills`, `skills/blackhole/{SKILL.md,references/}`, and none of the forbidden
 * entries (`agents/`, `rules/`, `.claude-plugin/`, `plugin.json`, `mcp.json`). */
export const piTreeErrors = (destRoot: string): string[] => {
  const errors: string[] = [];
  const manifestPath = path.join(destRoot, 'package.json');
  if (!fs.existsSync(manifestPath)) {
    errors.push('missing package.json');
  } else {
    try {
      const manifest = readJsonFile(manifestPath, manifestPath) as { name?: unknown; keywords?: unknown; pi?: { skills?: unknown } };
      if (typeof manifest.name !== 'string' || !manifest.name) errors.push('package.json missing name');
      if (!Array.isArray(manifest.keywords) || !manifest.keywords.includes('pi-package')) {
        errors.push('package.json keywords must include pi-package');
      }
      if (!Array.isArray(manifest.pi?.skills) || !manifest.pi.skills.includes('./skills')) {
        errors.push('package.json pi.skills must include ./skills');
      }
    } catch {
      errors.push('package.json invalid JSON');
    }
  }
  if (!fs.existsSync(path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'))) errors.push('missing skills/blackhole/SKILL.md');
  const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
  if (!fs.existsSync(refsDir) || fs.readdirSync(refsDir).length === 0) errors.push('missing or empty skills/blackhole/references/');
  for (const forbidden of PI_FORBIDDEN_ENTRIES) {
    if (fs.existsSync(path.join(destRoot, forbidden))) errors.push(`forbidden ${forbidden} at bundle root`);
  }
  return errors;
};

/** Minimal-harness tree (#2380): instructions and scripts only. Requires `SKILL.md`, non-empty
 * `references/` and `agents/`, and `scripts/`; forbids a `hooks/` directory at any depth, every
 * plugin/IDE manifest path, and any top-level entry outside `MINIMAL_ALLOWED_TOP_LEVEL`. */
export const minimalTreeErrors = (destRoot: string): string[] => {
  const errors: string[] = [];
  if (!fs.existsSync(path.join(destRoot, 'SKILL.md'))) errors.push('missing SKILL.md');
  for (const dir of ['references', 'agents']) {
    const abs = path.join(destRoot, dir);
    if (!fs.existsSync(abs) || fs.readdirSync(abs).length === 0) errors.push(`missing or empty ${dir}/`);
  }
  if (!fs.existsSync(path.join(destRoot, 'scripts'))) errors.push('missing scripts/');

  if (fs.existsSync(destRoot)) {
    for (const entry of fs.readdirSync(destRoot)) {
      if ((MINIMAL_FORBIDDEN_ENTRIES as readonly string[]).includes(entry)) errors.push(`forbidden ${entry} in minimal tree`);
      else if (!(MINIMAL_ALLOWED_TOP_LEVEL as readonly string[]).includes(entry)) errors.push(`unlisted top-level entry ${entry}`);
    }
    const hooksDirs = new Set<string>();
    for (const abs of walkFilesAbs(destRoot)) {
      const segments = path.relative(destRoot, path.dirname(abs)).split(path.sep);
      const at = segments.indexOf('hooks');
      if (at >= 0) hooksDirs.add(segments.slice(0, at + 1).join('/'));
    }
    for (const dir of [...hooksDirs].sort()) errors.push(`forbidden hooks/ at ${dir}`);
  }
  return errors;
};

/** Distribution bundle — deliberately separate from geminiWorkspaceTreeErrors: this tree
 * requires zero agents (AC4), the opposite invariant of the full-roster workspace tree. Do not
 * generalize these two into one parameterized "expected agent count" function. */
export const distributionTreeErrors = (
  destRoot: string,
  manifestPath: string,
  rulesList: string[]
): string[] => {
  const errors = validatePluginTreeShape(
    destRoot,
    manifestPath,
    { treePrefix: '', manifest: 'plugin.json' },
    rulesList
  );
  if (fs.existsSync(path.join(destRoot, 'agents'))) {
    errors.push('distribution bundle must not contain agents/ (AC4)');
  }
  return errors;
};

/** Claude Code marketplace distribution bundle (ADR-009, issue #262) — deliberately separate
 * from distributionTreeErrors above: this tree REQUIRES `expectedAgentCount` agents/, the inverse
 * of AC4 (Claude marketplace plugins ship agents; the Gemini/Antigravity no-agents rule is
 * platform-schema-scoped only). The manifest also lives at a different path than the Gemini
 * bundle's flat `plugin.json` — `.claude-plugin/plugin.json` *inside* the bundle — and carries no
 * `$schema` field, so its field check runs standalone here rather than through
 * validatePluginTreeShape's manifest branch. Do not generalize this with distributionTreeErrors
 * or geminiWorkspaceTreeErrors — the invariants stay deliberately incompatible (see the
 * "do not generalize" note above). */
export const claudeDistributionTreeErrors = (
  destRoot: string,
  agentFiles: string[],
  expectedAgentCount: number,
  rulesList: string[]
): string[] => {
  const errors: string[] = [];
  if (agentFiles.length !== expectedAgentCount) {
    errors.push(`Claude bundle: expected ${expectedAgentCount} agents, got ${agentFiles.length}`);
  }
  errors.push(
    ...validatePluginTreeShape(destRoot, null, { treePrefix: '', manifest: '' }, rulesList)
  );
  const rulesDir = path.join(destRoot, 'rules');
  if (fs.existsSync(rulesDir)) {
    const allowed = new Set(rulesList);
    for (const file of fs.readdirSync(rulesDir).sort()) {
      if (file.endsWith('.md') && !allowed.has(file)) {
        errors.push(`Claude bundle: unexpected rule rules/${file}`);
      }
    }
  }

  const manifestPath = path.join(destRoot, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    errors.push('missing .claude-plugin/plugin.json');
  } else {
    try {
      const manifest = readJsonFile(manifestPath, manifestPath) as Record<string, unknown>;
      for (const key of ['name', 'version', 'description']) {
        if (!manifest[key]) errors.push(`.claude-plugin/plugin.json missing ${key}`);
      }
    } catch {
      errors.push('.claude-plugin/plugin.json invalid JSON');
    }
  }

  return errors;
};

/** Codex YAML instructions-block scalar marker — the single source of truth consumed by
 * build.ts's serializer, this module's codexTreeErrors, and verify.ts's per-file check. */
export const INSTRUCTIONS_MARKER = 'instructions: |';

export const hasInstructionsBlock = (content: string): boolean => content.includes(INSTRUCTIONS_MARKER);

/** Codex CLI tree — exact `expectedAgentCount`-agent-yaml count, each with an instructions block
 * scalar, plus SKILL.md and a non-empty references/ dir. Message prefixes ("SKILL.md",
 * "references", "agent YAML files") are a deliberate, controlled contract with verify.ts's
 * V-code partitioning (Task 4) — pinned by this file's own message-contract tests; keep both
 * sides in sync. `expectedAgentCount` is caller-supplied (never hardcoded here), pass
 * `AGENT_NAMES.length` (or an equivalent already-derived constant) from the call site so the
 * next agent addition doesn't re-trip this check (issue #199). */
export const codexTreeErrors = (
  rootDir: string,
  agentFiles: string[],
  expectedAgentCount: number,
  names: string[] = listStandaloneSkillNames(),
): string[] => {
  const errors: string[] = [];
  if (agentFiles.length !== expectedAgentCount) {
    errors.push(`Codex: expected ${expectedAgentCount} agent YAML files, got ${agentFiles.length}`);
  }
  for (const file of agentFiles) {
    const content = fs.readFileSync(path.join(rootDir, 'codex-agents', file), 'utf-8');
    if (!hasInstructionsBlock(content)) {
      errors.push(`Codex: ${file} missing instructions block scalar`);
    }
  }
  const skillPath = path.join(rootDir, 'codex-skills', 'blackhole', 'SKILL.md');
  if (!fs.existsSync(skillPath)) {
    errors.push('Codex: missing codex-skills/blackhole/SKILL.md');
  }
  if (!fs.existsSync(path.join(rootDir, 'codex-skills', 'shadcn', 'SKILL.md'))) {
    errors.push('Codex: missing codex-skills/shadcn/SKILL.md');
  }
  errors.push(...standaloneSkillErrors(rootDir, names, '', 'codex-skills').map((e) => `Codex: ${e}`));
  const refsDir = path.join(rootDir, 'codex-skills', 'blackhole', 'references');
  if (!fs.existsSync(refsDir) || fs.readdirSync(refsDir).length === 0) {
    errors.push('Codex: missing or empty codex-skills/blackhole/references/');
  }
  return errors;
};

/** Cursor target tree — .cursor/agents/, .cursor/rules/*.mdc, rules/*.mdc, both SKILL.md trees
 * (root skills/ and .cursor/skills/), plus .cursor/environment.json and .cursor/settings.json. */
export const cursorTreeErrors = (
  rootDir: string,
  agentFiles: string[],
  expectedAgentCount: number,
  rulesList: string[],
  names: string[] = listStandaloneSkillNames(),
): string[] => {
  const errors: string[] = [];
  if (agentFiles.length !== expectedAgentCount) {
    errors.push(`Cursor: expected ${expectedAgentCount} agents in .cursor/agents/, got ${agentFiles.length}`);
  }

  for (const rule of rulesList) {
    const mdcName = rule.replace(/\.md$/, '.mdc');
    for (const relDir of ['.cursor/rules', 'rules']) {
      if (!fs.existsSync(path.join(rootDir, relDir, mdcName))) {
        errors.push(`Cursor: missing ${relDir}/${mdcName}`);
      }
    }
  }

  for (const prefix of ['', '.cursor']) {
    const label = prefix ? `${prefix}/` : '';
    const base = prefix ? path.join(rootDir, prefix) : rootDir;
    if (!fs.existsSync(path.join(base, 'skills', 'blackhole', 'SKILL.md'))) {
      errors.push(`Cursor: missing ${label}skills/blackhole/SKILL.md`);
    }
    if (!fs.existsSync(path.join(base, 'skills', 'shadcn', 'SKILL.md'))) {
      errors.push(`Cursor: missing ${label}skills/shadcn/SKILL.md`);
    }
    errors.push(...standaloneSkillErrors(base, names, label).map((e) => `Cursor: ${e}`));
    const refsDir = path.join(base, 'skills', 'blackhole', 'references');
    if (!fs.existsSync(refsDir) || fs.readdirSync(refsDir).length === 0) {
      errors.push(`Cursor: missing or empty ${label}skills/blackhole/references/`);
    }
  }

  for (const configFile of ['environment.json', 'settings.json']) {
    const configPath = path.join(rootDir, '.cursor', configFile);
    if (!fs.existsSync(configPath)) {
      errors.push(`Cursor: missing .cursor/${configFile}`);
    } else {
      try {
        const parsed = readJsonFile(configPath, configPath);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          errors.push(`Cursor: .cursor/${configFile} must be a JSON object`);
        }
      } catch {
        errors.push(`Cursor: .cursor/${configFile} invalid JSON`);
      }
    }
  }

  return errors;
};

/** Repo-root Claude plugin manifests — validates required fields in .claude-plugin/plugin.json
 * and plugin source and version alignment in .claude-plugin/marketplace.json. */
export const claudeRootManifestErrors = (rootDir: string, expectedSource: string): string[] => {
  const errors: string[] = [];
  const pluginPath = path.join(rootDir, '.claude-plugin', 'plugin.json');
  let pluginVersion: string | undefined;

  if (!fs.existsSync(pluginPath)) {
    errors.push('missing .claude-plugin/plugin.json');
  } else {
    try {
      const manifest = readJsonFile(pluginPath, pluginPath) as Record<string, unknown>;
      for (const key of ['name', 'version', 'description']) {
        if (!manifest[key] || typeof manifest[key] !== 'string') {
          errors.push(`.claude-plugin/plugin.json missing ${key}`);
        }
      }
      if (typeof manifest.version === 'string' && manifest.version) {
        pluginVersion = manifest.version;
      }
    } catch {
      errors.push('.claude-plugin/plugin.json invalid JSON');
    }
  }

  const marketplacePath = path.join(rootDir, '.claude-plugin', 'marketplace.json');
  if (!fs.existsSync(marketplacePath)) {
    errors.push('missing .claude-plugin/marketplace.json');
  } else {
    try {
      const marketplace = readJsonFile(marketplacePath, marketplacePath) as {
        plugins?: Array<Record<string, unknown>>;
      };
      const entry = Array.isArray(marketplace.plugins) ? marketplace.plugins[0] : undefined;
      if (!entry || typeof entry !== 'object') {
        errors.push('.claude-plugin/marketplace.json missing plugins[0] entry');
      } else {
        if (entry.source !== expectedSource) {
          errors.push(
            `.claude-plugin/marketplace.json plugins[0].source must be "${expectedSource}", got "${String(entry.source ?? '')}"`
          );
        }
        if (pluginVersion && entry.version !== pluginVersion) {
          errors.push(
            `.claude-plugin/marketplace.json plugins[0].version "${String(entry.version ?? '')}" does not match plugin.json version "${pluginVersion}"`
          );
        }
      }
    } catch {
      errors.push('.claude-plugin/marketplace.json invalid JSON');
    }
  }

  return errors;
};
