import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  applyPlatformConditionals,
  compileContent,
  parseMdFrontmatter,
  buildCodexAgentYaml,
  serializeCodexAgentYaml,
  generatedMarkerLine,
  expandIncludes,
  compileFolder,
  processFile,
} from './lib/build/content.ts';
import { rewriteRelativeMarkdownLinks } from './lib/build/links.ts';
import {
  buildGeminiPluginManifest,
  buildCodexPluginManifest,
  buildCodexMarketplace,
  buildClaudePluginManifest,
  buildClaudeMarketplace,
} from './lib/build/manifests.ts';
import {
  compileGeminiTree,
  copyTemplatesDir,
  copyShadcnSkill,
  copyStandaloneSkills,
  copyBundledSkills,
  writeGeminiManifest,
  compileCodexTree,
} from './lib/build/trees.ts';
import { allowedToolEntries, isUnrestrictedBash } from './lib/build/allowed-tools.ts';
import { compileAgentPluginsSkillTree } from './lib/build/targets.ts';
import { cleanDir, isTargetTracked, determineBuildTargets } from './lib/build/clean.ts';
import {
  GEMINI_TARGET_DIRS,
  CODEX_TARGET_DIRS,
  AGENT_PLUGINS_TARGET_DIRS,
  DEPRECATED_BUILD_FLAGS,
  CLAUDE_DISTRIBUTION_ROOT,
  CLAUDE_DISTRIBUTION_AGENT_DIR,
  CLAUDE_DISTRIBUTION_VCODES,
  AGENT_PLUGINS_DISTRIBUTION_AGENT_DIR,
  AGENT_PLUGINS_DISTRIBUTION_VCODES,
  listStandaloneSkillNames,
} from './lib/build/paths.ts';
import { AGENT_NAMES, PLATFORM_TARGETS, BUILD_INPUT_ONLY_DIRS, INCLUDE_MARKER_SITES, RULES_LIST, CLAUDE_RULES_LIST } from './lib/build/facts.ts';
import { projectIdentity } from './project-identity.ts';
import { makeTempDir as sharedMakeTempDir } from './lib/fs.ts';
import { read } from './checks/check-utils.ts';

const root = path.resolve(import.meta.dirname, '..');

const makeTempDir = (): string => sharedMakeTempDir('blackhole-build-test');

const makeTempGitRepo = (): string => {
  const dir = makeTempDir();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};

describe('PLATFORM_TARGETS', () => {
  test('is the single declared SSOT for the 5 platform-target names (issue #327)', () => {
    expect(PLATFORM_TARGETS).toEqual(['cursor', 'claude', 'skills', 'gemini', 'codex']);
  });
});

describe('applyPlatformConditionals', () => {
  test('gemini keeps gemini body and removes cursor/claude/skills', () => {
    const input = `before
{{#cursor}}cursor only{{/cursor}}
{{#claude}}claude only{{/claude}}
{{#skills}}skills only{{/skills}}
{{#gemini}}gemini content{{/gemini}}
after`;
    const result = applyPlatformConditionals(input, 'gemini');
    expect(result).toContain('gemini content');
    expect(result).not.toContain('cursor only');
    expect(result).not.toContain('claude only');
    expect(result).not.toContain('skills only');
    expect(result).not.toContain('{{#cursor}}');
    expect(result).not.toContain('{{#claude}}');
    expect(result).not.toContain('{{#gemini}}');
  });

  test('codex keeps codex body and removes other platforms', () => {
    const input = `before
{{#cursor}}cursor only{{/cursor}}
{{#claude}}claude only{{/claude}}
{{#codex}}codex content{{/codex}}
after`;
    const result = applyPlatformConditionals(input, 'codex');
    expect(result).toContain('codex content');
    expect(result).not.toContain('cursor only');
    expect(result).not.toContain('claude only');
    expect(result).not.toContain('{{#codex}}');
  });

  test('skills target resolves model-routing.md: keeps skills.sh block, strips other hosts, preserves role tier table (R-20 harness integration)', () => {
    const source = fs.readFileSync(path.join(root, 'src/references/model-routing.md'), 'utf-8');
    const result = applyPlatformConditionals(source, 'skills');

    // The {{#skills}} block resolved and kept.
    expect(result).toContain('### skills.sh / generic');
    expect(result).toContain('No fixed slug list');

    // The other four {{#host}} blocks were stripped, not just skills kept.
    expect(result).not.toContain('### Cursor');
    expect(result).not.toContain('### Claude Code');
    expect(result).not.toContain('### Codex CLI');
    expect(result).not.toContain('### Antigravity / Gemini');

    // The host-agnostic Base tier by role and track table (§ Task-tier matrix) survives
    // unchanged — this is the resolved model ladder per role the skills.sh target defers to
    // in the absence of its own fixed slug ladder.
    expect(result).toContain('| `router` | `economy` |');
    expect(result).toContain('| `planner` + `track: design` | `premium` |');
    expect(result).toContain('| `implementer` | `standard` |');
    expect(result).toContain('| `reviewer` | `standard` |');
  });
});

// ADR-034 T1 — expandIncludes: the {{INCLUDE:<dir>/*}} build-time include-marker primitive.
// Fixture module directories live transiently under the real src/references/ tree (same
// established convention as the "cleanDir(.claude/skills)" sentinel test below) rather than an
// injected base-dir override, since expandIncludes always resolves a marker's <dir> relative to
// the real srcDir — that resolution rule is the behavior under test, not an implementation detail
// to bypass. Every fixture directory is removed in afterEach even on assertion failure.
describe('expandIncludes (ADR-034 T1)', () => {
  const fixtureModulesRel = 'references/__fixture_expand_includes__';
  const fixtureModulesAbs = path.join(root, 'src', fixtureModulesRel);
  const fakeShellPath = path.join(root, 'src/agents/__fixture_shell__.md');
  // ADR-039 (issue #882): expandIncludes now expands only at a declared site. These fixtures
  // exercise the primitive against a throwaway shell path outside the two real sites, so they
  // pass their own site list (the trailing `siteList` parameter) naming `fakeShellPath` itself,
  // rather than mutating the production INCLUDE_MARKER_SITES fact for the duration of a test.
  const fixtureSiteList = [path.relative(root, fakeShellPath).split(path.sep).join('/')];

  afterEach(() => {
    fs.rmSync(fixtureModulesAbs, { recursive: true, force: true });
  });

  test('(a) expands a two-file fixture directory in lexical order, consuming the marker', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, '01-first.md'), 'FIRST BODY');
    fs.writeFileSync(path.join(fixtureModulesAbs, '02-second.md'), 'SECOND BODY');

    const shell = `before\n{{INCLUDE:${fixtureModulesRel}/*}}\nafter`;
    const result = expandIncludes(shell, fakeShellPath, [], fixtureSiteList);

    expect(result).not.toContain('{{INCLUDE:');
    expect(result).toContain('before');
    expect(result).toContain('after');
    const firstIdx = result.indexOf('FIRST BODY');
    const secondIdx = result.indexOf('SECOND BODY');
    expect(firstIdx).toBeGreaterThan(-1);
    expect(secondIdx).toBeGreaterThan(firstIdx);
  });

  test('(b) returns content byte-identically when no marker is present', () => {
    const content = 'plain content with no markers\nsecond line';
    expect(expandIncludes(content, fakeShellPath)).toBe(content);
  });

  test('(c) throws rather than expanding to empty for a non-existent directory or one with zero .md files', () => {
    expect(() =>
      expandIncludes(`{{INCLUDE:references/__does_not_exist__/*}}`, fakeShellPath, undefined, fixtureSiteList)
    ).toThrow();

    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, 'notes.txt'), 'not markdown');
    expect(() =>
      expandIncludes(`{{INCLUDE:${fixtureModulesRel}/*}}`, fakeShellPath, undefined, fixtureSiteList)
    ).toThrow();
  });

  test('(d) a module body starting with "---" does not corrupt parseMdFrontmatter on the shell file', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(
      path.join(fixtureModulesAbs, '01-mod.md'),
      '---\nnot real frontmatter\n---\nmodule body'
    );

    const shell = `---\nname: test-agent\ndescription: test\n---\n\nBody\n{{INCLUDE:${fixtureModulesRel}/*}}\n`;
    const expanded = expandIncludes(shell, fakeShellPath, [], fixtureSiteList);
    const { frontmatter, body } = parseMdFrontmatter(expanded);
    expect(frontmatter).toContain('name: test-agent');
    expect(body).toContain('module body');
  });

  test('(e) a module platform-conditional block is stripped on non-cursor targets and kept on cursor, proving expansion precedes applyPlatformConditionals', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(
      path.join(fixtureModulesAbs, '01-mod.md'),
      '{{#cursor}}cursor only{{/cursor}}\nshared text'
    );

    const shell = `before\n{{INCLUDE:${fixtureModulesRel}/*}}\nafter`;
    const expanded = expandIncludes(shell, fakeShellPath, [], fixtureSiteList);
    // Still raw at this point — proves expansion ran without also resolving platform blocks.
    expect(expanded).toContain('{{#cursor}}cursor only{{/cursor}}');

    expect(applyPlatformConditionals(expanded, 'cursor')).toContain('cursor only');
    expect(applyPlatformConditionals(expanded, 'gemini')).not.toContain('cursor only');
  });

  test('extraSources accumulator receives the resolved module paths in expansion order', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, '01-first.md'), 'FIRST');
    fs.writeFileSync(path.join(fixtureModulesAbs, '02-second.md'), 'SECOND');

    const extraSources: string[] = [];
    expandIncludes(`{{INCLUDE:${fixtureModulesRel}/*}}`, fakeShellPath, extraSources, fixtureSiteList);
    expect(extraSources).toEqual([
      `src/${fixtureModulesRel}/01-first.md`,
      `src/${fixtureModulesRel}/02-second.md`,
    ]);
  });
});

// V-INCLUDE-02 (ADR-039, issue #882) gate: expandIncludes must expand only when `srcPath`
// resolves to a declared INCLUDE_MARKER_SITES entry — every other path, including a doc comment
// that merely illustrates the marker syntax with a real directory name, must come back unchanged
// rather than depending on unenforced comment-writing discipline (the bug this issue closes).
describe('expandIncludes declared-site gate (ADR-039, issue #882)', () => {
  const fixtureModulesRel = 'references/__fixture_site_gate__';
  const fixtureModulesAbs = path.join(root, 'src', fixtureModulesRel);
  const declaredSitePath = path.join(root, 'src', 'agents', 'reviewer.md');
  const undeclaredSitePath = path.join(root, 'src', 'agents', '__fixture_undeclared_site__.md');

  afterEach(() => {
    fs.rmSync(fixtureModulesAbs, { recursive: true, force: true });
  });

  test('expands when srcPath resolves to a declared marker site (src/agents/reviewer.md)', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, '01-mod.md'), 'SITE GATE MODULE BODY');

    const shell = `before\n{{INCLUDE:${fixtureModulesRel}/*}}\nafter`;
    const result = expandIncludes(shell, declaredSitePath);

    expect(result).not.toContain('{{INCLUDE:');
    expect(result).toContain('SITE GATE MODULE BODY');
  });

  test('no-ops when srcPath does not resolve to a declared marker site', () => {
    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, '01-mod.md'), 'SITE GATE MODULE BODY');

    const shell = `before\n{{INCLUDE:${fixtureModulesRel}/*}}\nafter`;
    const result = expandIncludes(shell, undeclaredSitePath);

    expect(result).toBe(shell);
    expect(result).toContain('{{INCLUDE:');
  });
});

// AC-2 (issue #882): read() must not expand a literal {{INCLUDE:<dir>/*}} marker sitting in a
// doc comment of a file that is not itself a declared marker site — even when that file matches
// a content-gates glob target (scripts/checks/*.check.ts) and even when the named directory is a
// real, non-empty one (references/audits), so this test can't pass by accident of the directory
// not existing.
describe('read() does not expand a literal marker outside a declared site (issue #882 AC-2)', () => {
  const fixtureRel = 'scripts/checks/__fixture_include_doc_comment__.check.ts';
  const fixtureAbs = path.join(root, fixtureRel);

  afterEach(() => {
    fs.rmSync(fixtureAbs, { force: true });
  });

  test('a literal marker in a .ts doc comment under a content-gates glob is returned byte-identically, LOC unchanged', () => {
    // references/audits is real and non-empty — if expansion fired here, this fixture's content
    // would balloon far past its authored 2 lines, not stay byte-identical.
    const auditsDir = path.join(root, 'src', 'references', 'audits');
    expect(fs.existsSync(auditsDir)).toBe(true);
    const audits = fs.readdirSync(auditsDir).filter((f) => f.endsWith('.md'));
    expect(audits.length).toBeGreaterThan(0);

    const raw = '// See {{INCLUDE:references/audits/*}} for the full audit list.\nexport const runChecks = () => [];\n';
    fs.writeFileSync(fixtureAbs, raw, 'utf-8');

    const result = read(fixtureRel);

    expect(result).toBe(raw);
    expect(result).toContain('{{INCLUDE:references/audits/*}}');
    expect(result.split('\n').length).toBe(raw.split('\n').length);
  });
});

// ADR-034 T2 — BUILD_INPUT_ONLY_DIRS + compileFolder exclusion. Mutates the real (empty-by-
// default) BUILD_INPUT_ONLY_DIRS array for the duration of one test, restored in `finally` —
// safe because bun:test runs tests within one file sequentially (no test.concurrent here) and
// the array is only mutated by this describe block.
describe('BUILD_INPUT_ONLY_DIRS + compileFolder exclusion (ADR-034 T2)', () => {
  test('compileFolder skips every file under a declared build-input-only subdirectory but emits every other file', () => {
    const fixtureRel = 'references/__fixture_build_input_only__';
    const fixtureAbs = path.join(root, 'src', fixtureRel);
    const destRoot = makeTempDir();
    fs.mkdirSync(fixtureAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureAbs, '01-mod.md'), 'fixture module body');
    BUILD_INPUT_ONLY_DIRS.push(fixtureRel);

    try {
      compileFolder('references', destRoot, '', 'references/blackhole-vcodes.md', 'skills');

      expect(fs.existsSync(path.join(destRoot, '__fixture_build_input_only__'))).toBe(false);
      // A real, unrelated reference file still compiles normally.
      expect(fs.existsSync(path.join(destRoot, 'blackhole-vcodes.md'))).toBe(true);
    } finally {
      const idx = BUILD_INPUT_ONLY_DIRS.indexOf(fixtureRel);
      if (idx !== -1) BUILD_INPUT_ONLY_DIRS.splice(idx, 1);
      fs.rmSync(fixtureAbs, { recursive: true, force: true });
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('an empty BUILD_INPUT_ONLY_DIRS (today\'s real declaration) excludes nothing', () => {
    const destRoot = makeTempDir();
    try {
      compileFolder('references', destRoot, '', 'references/blackhole-vcodes.md', 'skills');
      expect(fs.existsSync(path.join(destRoot, 'blackhole-vcodes.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('compileContent', () => {
  test('substitutes AGENT_DIR and VCODES_PATH for distribution layout', () => {
    const result = compileContent(
      'dir={{AGENT_DIR}} vcodes={{VCODES_PATH}}',
      'plugins/blackhole',
      'plugins/blackhole/rules/blackhole-vcodes.md',
      'gemini'
    );
    expect(result).toBe(
      'dir=plugins/blackhole vcodes=plugins/blackhole/rules/blackhole-vcodes.md'
    );
  });

  test('substitutes workspace paths for .agents/build layout', () => {
    const result = compileContent(
      'dir={{AGENT_DIR}} vcodes={{VCODES_PATH}}',
      '.agents/build',
      '.agents/build/rules/blackhole-vcodes.md',
      'gemini'
    );
    expect(result).toBe('dir=.agents/build vcodes=.agents/build/rules/blackhole-vcodes.md');
  });

  test('skills-target agent cites skills/blackhole/ (not flat references/)', () => {
    const input = 'see `{{AGENT_DIR}}/skills/blackhole/references/confidence-gates.md`';
    const result = compileContent(input, '', 'rules/blackhole-vcodes.mdc', 'skills', true);
    expect(result).toBe('see `skills/blackhole/references/confidence-gates.md`');
  });

  test('skills-target flat SKILL.md still strips to references/', () => {
    const input = 'ref {{AGENT_DIR}}/skills/blackhole/references/foo.md';
    const result = compileContent(input, '', 'references/blackhole-vcodes.md', 'skills', false);
    expect(result).toBe('ref references/foo.md');
  });

  test('cursor-target agent substitution unchanged', () => {
    const input = '{{AGENT_DIR}}/skills/blackhole/references/foo.md';
    const result = compileContent(
      input,
      '.cursor',
      '.cursor/rules/blackhole-vcodes.mdc',
      'cursor',
      true
    );
    expect(result).toBe('.cursor/skills/blackhole/references/foo.md');
  });
});

describe('buildGeminiPluginManifest', () => {
  test('includes required Antigravity schema fields', () => {
    const manifest = buildGeminiPluginManifest('1.2.3');
    expect(manifest.$schema).toBe('https://antigravity.google/schemas/v1/plugin.json');
    expect(manifest.name).toBe('blackhole');
    expect(manifest.author.name).toBe('blackhole contributors');
    expect(manifest.keywords[0]).toBe('blackhole');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.description).toContain('backlog campaign');
  });

  test('sources description and keywords from project-identity.ts (not a separate literal)', () => {
    const manifest = buildGeminiPluginManifest('1.2.3');
    expect(manifest.description).toBe(projectIdentity.description);
    expect(manifest.keywords).toEqual([projectIdentity.name, 'gemini', ...projectIdentity.keywordsBase]);
  });
});

describe('cleanDir', () => {
  test('removes an existing directory recursively', () => {
    const destRoot = makeTempDir();
    try {
      const nested = path.join(destRoot, 'a', 'b');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'file.txt'), 'x');

      cleanDir(path.join(destRoot, 'a'));

      expect(fs.existsSync(path.join(destRoot, 'a'))).toBe(false);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('is a no-op when the directory does not exist', () => {
    const destRoot = makeTempDir();
    try {
      const missing = path.join(destRoot, 'does-not-exist');
      expect(() => cleanDir(missing)).not.toThrow();
      expect(fs.existsSync(missing)).toBe(false);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('leaves sibling directories untouched (regression: cleaning .claude/agents must not remove .claude/initiatives)', () => {
    const destRoot = makeTempDir();
    try {
      const claudeDir = path.join(destRoot, '.claude');
      fs.mkdirSync(path.join(claudeDir, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(claudeDir, 'initiatives'), { recursive: true });
      fs.writeFileSync(path.join(claudeDir, 'progress.md'), 'in progress');

      cleanDir(path.join(claudeDir, 'agents'));

      expect(fs.existsSync(path.join(claudeDir, 'agents'))).toBe(false);
      expect(fs.existsSync(path.join(claudeDir, 'initiatives'))).toBe(true);
      expect(fs.readFileSync(path.join(claudeDir, 'progress.md'), 'utf-8')).toBe('in progress');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('compileGeminiTree', () => {
  test('includeAgents: false produces rules + skill + references but no agents/ dir', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(
        destRoot,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );

      expect(fs.existsSync(path.join(destRoot, 'agents'))).toBe(false);

      for (const rule of RULES_LIST) {
        expect(fs.existsSync(path.join(destRoot, 'rules', rule))).toBe(true);
      }

      const skillPath = path.join(destRoot, 'skills', 'blackhole', 'SKILL.md');
      expect(fs.existsSync(skillPath)).toBe(true);

      const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
      expect(fs.existsSync(refsDir)).toBe(true);
      expect(fs.readdirSync(refsDir).length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  // ADR-009 (issue #262): compileGeminiTree is reused for the Claude marketplace distribution
  // bundle via `target: 'claude'`. Platform-conditional {{#claude}}/{{#gemini}} blocks must
  // resolve to the CORRECT platform's content — passing the wrong target would silently compile
  // the other platform's conditional text into the bundle.
  test('target: "claude" compiles Claude-specific platform-conditional content, not Gemini (issue #262)', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(
        destRoot,
        CLAUDE_DISTRIBUTION_AGENT_DIR,
        CLAUDE_DISTRIBUTION_VCODES,
        { includeAgents: true, target: 'claude' }
      );

      const protocol = fs.readFileSync(path.join(destRoot, 'rules', 'blackhole-protocol.md'), 'utf-8');
      expect(protocol).toContain('**Use `/goal`**');
      expect(protocol).not.toContain('**No `/goal`**');

      expect(fs.readdirSync(path.join(destRoot, 'rules')).sort()).toEqual([...CLAUDE_RULES_LIST].sort());
      for (const ref of RULES_LIST) {
        expect(fs.existsSync(path.join(destRoot, 'skills', 'blackhole', 'references', ref))).toBe(true);
      }

      expect(fs.existsSync(path.join(destRoot, 'agents'))).toBe(true);
      expect(fs.readdirSync(path.join(destRoot, 'agents')).length).toBe(AGENT_NAMES.length);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('default target (no option passed) still compiles Gemini-specific content unchanged (regression)', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(destRoot, '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
      const protocol = fs.readFileSync(path.join(destRoot, 'rules', 'blackhole-protocol.md'), 'utf-8');
      expect(protocol).toContain('**No `/goal`**');
      expect(protocol).not.toContain('**Use `/goal`**');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('CLAUDE_DISTRIBUTION_ROOT', () => {
  test('is plugins/blackhole-claude, distinct from the Gemini DISTRIBUTION_ROOT (ADR-009)', () => {
    expect(CLAUDE_DISTRIBUTION_ROOT).toBe(path.join('plugins', 'blackhole-claude'));
    expect(CLAUDE_DISTRIBUTION_AGENT_DIR).toBe('plugins/blackhole-claude');
    expect(CLAUDE_DISTRIBUTION_VCODES).toBe('plugins/blackhole-claude/skills/blackhole/references/blackhole-vcodes.md');
  });
});

describe('copyTemplatesDir', () => {
  test('copies all files from templates/companion-files into destRoot, preserving filenames', () => {
    const destRoot = makeTempDir();
    try {
      copyTemplatesDir(destRoot);

      const sourceDir = path.join(root, 'templates', 'companion-files');
      const destDir = path.join(destRoot, 'templates', 'companion-files');
      const sourceFiles = fs.readdirSync(sourceDir).sort();
      const destFiles = fs.readdirSync(destDir).sort();

      expect(destFiles).toEqual(sourceFiles);
      for (const file of sourceFiles) {
        expect(fs.readFileSync(path.join(destDir, file), 'utf-8')).toBe(
          fs.readFileSync(path.join(sourceDir, file), 'utf-8')
        );
      }
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('both compileGeminiTree call-site shapes (workspace and distribution) populate templates/companion-files', () => {
    const workspaceRoot = makeTempDir();
    const distributionRoot = makeTempDir();
    try {
      compileGeminiTree(workspaceRoot, '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
      compileGeminiTree(
        distributionRoot,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );

      const sourceFiles = fs.readdirSync(path.join(root, 'templates', 'companion-files')).sort();
      expect(
        fs.readdirSync(path.join(workspaceRoot, 'templates', 'companion-files')).sort()
      ).toEqual(sourceFiles);
      expect(
        fs.readdirSync(path.join(distributionRoot, 'templates', 'companion-files')).sort()
      ).toEqual(sourceFiles);
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
      fs.rmSync(distributionRoot, { recursive: true, force: true });
    }
  });
});

describe('bundled shadcn skill wiring', () => {
  test('implementer inlines the shadcn gate and refuses apply / init --preset without owner OK', () => {
    const implementer = read('src/agents/implementer.md');
    expect(implementer).toContain('Bundled shadcn skill');
    expect(implementer).toContain('never run `shadcn apply` or');
    expect(implementer).toContain('init --preset');
    expect(implementer).toContain('without the owner');
  });

  test('planner and DESIGN.md-authority audit cite the wrapper', () => {
    expect(read('src/agents/planner.md')).toContain('shadcn-skill.md');
    expect(read('src/references/audit-modules/10-companion-file-audit.md')).toContain('shadcn apply');
  });
});

describe('shipped standalone skills', () => {
  const trees = ['skills', 'codex-skills', 'plugins/blackhole-claude/skills', 'plugins/blackhole/skills', 'plugins/blackhole-agent-plugins/skills', '.claude/skills', '.cursor/skills', '.agents/build/skills'];
  test('every standalone skill name ships in each built tree that carries shadcn', () => {
    for (const name of listStandaloneSkillNames()) {
      for (const d of trees) {
        if (!fs.existsSync(path.join(root, d, 'shadcn', 'SKILL.md'))) continue;
        expect(fs.existsSync(path.join(root, d, name, 'SKILL.md'))).toBe(true);
      }
    }
  });
});

describe('shipped shadcn allowed-tools', () => {
  const shipped = ['skills', 'codex-skills', 'plugins/blackhole-claude/skills', 'plugins/blackhole/skills', 'plugins/blackhole-agent-plugins/skills', '.claude/skills', '.cursor/skills', '.agents/build/skills']
    .map((d) => path.join(root, d, 'shadcn', 'SKILL.md'))
    .filter((f) => fs.existsSync(f));
  test('no built copy pre-approves apply or init', () => {
    expect(shipped.length).toBeGreaterThan(0);
    for (const f of shipped) {
      const tools = /^allowed-tools:(.*)$/m.exec(fs.readFileSync(f, 'utf-8'))![1];
      expect(tools).not.toMatch(/\b(apply|init)\b/);
    }
  });
});

describe('copyShadcnSkill', () => {
  test('copies vendor/shadcn/skill into destRoot/skills/shadcn, narrowing only allowed-tools', () => {
    const destRoot = makeTempDir();
    try {
      copyShadcnSkill(destRoot);
      const destSkill = path.join(destRoot, 'skills', 'shadcn', 'SKILL.md');
      const srcSkill = path.join(root, 'vendor', 'shadcn', 'skill', 'SKILL.md');
      expect(fs.existsSync(destSkill)).toBe(true);
      const stripTools = (t: string) => t.replace(/^allowed-tools:.*$/m, '');
      const shipped = fs.readFileSync(destSkill, 'utf-8');
      expect(stripTools(shipped)).toBe(stripTools(fs.readFileSync(srcSkill, 'utf-8')));
      const tools = /^allowed-tools:(.*)$/m.exec(shipped)![1];
      expect(tools).not.toMatch(/\b(apply|init)\b/);
      expect(tools).not.toMatch(/shadcn@latest \*\)/);
      expect(fs.existsSync(path.join(destRoot, 'skills', 'shadcn', 'cli.md'))).toBe(true);
      expect(fs.existsSync(path.join(destRoot, 'skills', 'shadcn', 'evals'))).toBe(false);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('Codex layout uses codex-skills/shadcn, not skills/shadcn', () => {
    const destRoot = makeTempDir();
    try {
      copyShadcnSkill(destRoot, 'codex-skills');
      expect(fs.existsSync(path.join(destRoot, 'codex-skills', 'shadcn', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(destRoot, 'skills', 'shadcn', 'SKILL.md'))).toBe(false);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('compileGeminiTree and compileCodexTree both ship the bundled skill', () => {
    const geminiRoot = makeTempDir();
    const codexRoot = makeTempDir();
    try {
      compileGeminiTree(geminiRoot, '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
      compileCodexTree(codexRoot, 'codex-skills', 'codex-skills/blackhole/references/blackhole-vcodes.md');
      expect(fs.existsSync(path.join(geminiRoot, 'skills', 'shadcn', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(codexRoot, 'codex-skills', 'shadcn', 'SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(geminiRoot, { recursive: true, force: true });
      fs.rmSync(codexRoot, { recursive: true, force: true });
    }
  });
});

describe('writeGeminiManifest', () => {
  test('writes valid JSON matching the input object, creating parent dirs as needed', () => {
    const destRoot = makeTempDir();
    try {
      const destPath = path.join(destRoot, 'nested', 'dir', 'plugin.json');
      const manifest = buildGeminiPluginManifest('9.9.9');

      writeGeminiManifest(destPath, manifest);

      expect(fs.existsSync(destPath)).toBe(true);
      const written = JSON.parse(fs.readFileSync(destPath, 'utf-8'));
      expect(written).toEqual(manifest);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('buildCodexPluginManifest', () => {
  test('includes required Codex plugin fields', () => {
    const manifest = buildCodexPluginManifest('0.3.0');
    expect(manifest.name).toBe('blackhole');
    expect(manifest.version).toBe('0.3.0');
    expect(manifest.skills).toBe('./codex-skills/');
    expect(manifest.interface?.displayName).toBe('Blackhole');
    expect(manifest.interface?.defaultPrompt?.length).toBeGreaterThan(0);
  });

  test('sources name, description, homepage, repository, and keywords from project-identity.ts', () => {
    const manifest = buildCodexPluginManifest('0.3.0');
    expect(manifest.name).toBe(projectIdentity.name);
    expect(manifest.description).toBe(projectIdentity.description);
    expect(manifest.homepage).toBe(projectIdentity.homepage);
    expect(manifest.repository).toBe(projectIdentity.repository);
    expect(manifest.interface?.websiteURL).toBe(projectIdentity.repository);
    expect(manifest.keywords).toEqual([projectIdentity.name, 'codex', ...projectIdentity.keywordsBase]);
  });
});

describe('buildClaudePluginManifest', () => {
  test('includes required Claude Code plugin fields, sourced from project-identity.ts', () => {
    const manifest = buildClaudePluginManifest('1.2.3');
    expect(manifest.name).toBe(projectIdentity.name);
    expect(manifest.description).toBe(projectIdentity.description);
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.license).toBe('Apache-2.0');
    expect(manifest.keywords).toEqual([projectIdentity.name, 'claude-code', ...projectIdentity.keywordsBase]);
  });
});

describe('buildClaudeMarketplace', () => {
  test('derives name from project-identity.ts and embeds the plugin manifest', () => {
    const pluginMeta = buildClaudePluginManifest('1.2.3');
    const marketplace = buildClaudeMarketplace(pluginMeta);
    expect(marketplace.name).toBe(`${projectIdentity.name}-marketplace`);
    expect(marketplace.plugins[0].name).toBe(projectIdentity.name);
  });

  // ADR-009 (issue #262): source points at the isolated Claude marketplace bundle, not the repo
  // root — Claude Code resolves a relative "./..." source against the marketplace root.
  test('source points at the isolated Claude marketplace bundle, not the repo root', () => {
    const pluginMeta = buildClaudePluginManifest('1.2.3');
    const marketplace = buildClaudeMarketplace(pluginMeta);
    expect(marketplace.plugins[0].source).toBe('./plugins/blackhole-claude');
  });
});

describe('buildCodexMarketplace', () => {
  test('uses git source format not Claude owner shape', () => {
    const marketplace = buildCodexMarketplace();
    expect(marketplace.name).toBe('blackhole-codex');
    expect(marketplace.plugins[0].source.source).toBe('git');
    expect(marketplace.plugins[0].source.url).toBe(projectIdentity.repository);
    expect((marketplace as Record<string, unknown>).owner).toBeUndefined();
  });

  test('derives name and plugin name from project-identity.ts', () => {
    const marketplace = buildCodexMarketplace();
    expect(marketplace.name).toBe(`${projectIdentity.name}-codex`);
    expect(marketplace.plugins[0].name).toBe(projectIdentity.name);
  });
});

describe('parseMdFrontmatter', () => {
  test('extracts body after first closing --- only, not markdown horizontal rules', () => {
    const input = `---
name: test-agent
description: A test
---

Opening paragraph.

---

## Section after horizontal rule

More content here.`;
    const { frontmatter, body } = parseMdFrontmatter(input);
    expect(frontmatter).toContain('name: test-agent');
    expect(body).toContain('Opening paragraph.');
    expect(body).toContain('## Section after horizontal rule');
    expect(body).toContain('More content here.');
  });
});

describe('serializeCodexAgentYaml', () => {
  test('omits model when absent from frontmatter', () => {
    const yaml = serializeCodexAgentYaml(
      { name: 'test', description: 'desc', permissionMode: 'default' },
      'body content here'
    );
    expect(yaml).not.toMatch(/^model:/m);
    expect(yaml).not.toContain('model:');
  });

  test('emits model when present in frontmatter', () => {
    const yaml = serializeCodexAgentYaml(
      { name: 'test', description: 'desc', model: 'sonnet', permissionMode: 'default' },
      'body'
    );
    expect(yaml).toContain('model: sonnet');
  });
});

describe('agent model frontmatter per target (issue #1098)', () => {
  const agentSrc = path.join(root, 'src', 'agents', 'planner.md');

  test('claude target keeps model: opus[1m]; cursor, gemini and skills targets drop it', () => {
    const dir = makeTempDir();
    for (const target of ['claude', 'cursor', 'gemini', 'skills'] as const) {
      const dest = path.join(dir, target, 'planner.md');
      processFile(agentSrc, dest, '.x', '.x/rules/blackhole-vcodes.md', target, false, true);
      const fm = parseMdFrontmatter(fs.readFileSync(dest, 'utf-8')).frontmatter;
      if (target === 'claude') expect(fm).toMatch(/^model: opus\[1m\]$/m);
      else expect(fm).not.toMatch(/^model:/m);
    }
  });

  test('codex agent yaml omits the Claude-only model slug', () => {
    const yaml = buildCodexAgentYaml(fs.readFileSync(agentSrc, 'utf-8'), 'codex-skills', 'r.md');
    expect(yaml).not.toMatch(/^model:/m);
  });
});

describe('buildCodexAgentYaml', () => {
  const agentDir = 'codex-skills';
  const rulesPath = 'codex-skills/blackhole/references/blackhole-vcodes.md';

  test('preserves frontmatter metadata and compiles codex-only body', () => {
    const yaml = buildCodexAgentYaml(
      `---
name: coordinator
description: test desc
permissionMode: default
disallowedTools: [Write, Edit, Delete]
---

{{#codex}}codex intro{{/codex}}
{{#cursor}}cursor only{{/cursor}}

---

## Section after HR
`,
      agentDir,
      rulesPath
    );
    expect(yaml).toMatch(/^name: coordinator\n/);
    expect(yaml).toContain('description: test desc');
    expect(yaml).not.toMatch(/^model:/m);
    expect(yaml).toContain('permissionMode: default');
    expect(yaml).toContain('disallowedTools:');
    expect(yaml).toContain('  - Write');
    expect(yaml).toContain('codex intro');
    expect(yaml).not.toContain('cursor only');
    expect(yaml).toContain('## Section after HR');
    const instructions = yaml.split('instructions: |\n')[1] ?? '';
    expect(instructions.replace(/^  /gm, '').trim().length).toBeGreaterThan(20);
  });

  test('coordinator source yields full metadata and long instructions', () => {
    const source = fs.readFileSync(path.join(root, 'src/agents/coordinator.md'), 'utf-8');
    const yaml = buildCodexAgentYaml(source, agentDir, rulesPath);
    expect(yaml).toMatch(/^name: coordinator\n/);
    expect(yaml).toContain('description: Multitask Mode coordinator');
    expect(yaml).not.toMatch(/^model:/m);
    expect(yaml).toContain('permissionMode: default');
    expect(yaml).toContain('  - Write');
    const instructions = yaml.split('instructions: |\n')[1] ?? '';
    expect(instructions.replace(/^  /gm, '').trim().length).toBeGreaterThan(200);
    expect(instructions).toContain('Chat Feedback Intake Protocol');
    expect(instructions).toContain('Interrupt & Management Policy');
  });

  test('implementer has empty disallowedTools and full instructions', () => {
    const source = fs.readFileSync(path.join(root, 'src/agents/implementer.md'), 'utf-8');
    const yaml = buildCodexAgentYaml(source, agentDir, rulesPath);

    expect(yaml).toMatch(/^name: implementer\n/);
    expect(yaml).toContain('disallowedTools: []');
    expect(yaml).toContain('5-Field Contract');
    expect(yaml).toContain('Refactoring & Implementation Workflow');
  });
});

describe('generatedMarkerLine', () => {
  test('html style produces the markdown/MDC comment marker', () => {
    expect(generatedMarkerLine('src/SKILL.md', 'html')).toBe(
      '<!-- GENERATED by scripts/build.ts from src/SKILL.md — do not hand-edit -->'
    );
  });

  test('yaml style produces the codex YAML comment marker', () => {
    expect(generatedMarkerLine('src/agents/coordinator.md', 'yaml')).toBe(
      '# GENERATED by scripts/build.ts from src/agents/coordinator.md — do not hand-edit'
    );
  });

  // ADR-034 T3 — extraSources: the footer must under-report zero real inputs.
  test('a no-extra-sources call is byte-identical to today\'s exact string', () => {
    expect(generatedMarkerLine('src/SKILL.md', 'html', [])).toBe(
      '<!-- GENERATED by scripts/build.ts from src/SKILL.md — do not hand-edit -->'
    );
  });

  test('two extra sources are both named in the footer', () => {
    expect(
      generatedMarkerLine('src/agents/reviewer.md', 'html', [
        'src/references/reviewer-audits/01-solid.md',
        'src/references/reviewer-audits/02-security.md',
      ])
    ).toBe(
      '<!-- GENERATED by scripts/build.ts from src/agents/reviewer.md (includes: src/references/reviewer-audits/01-solid.md, src/references/reviewer-audits/02-security.md) — do not hand-edit -->'
    );
  });
});

describe('generated-file marker', () => {
  test('compiled SKILL.md contains the html marker referencing its source', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(
        destRoot,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );
      const skillContent = fs.readFileSync(
        path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'),
        'utf-8'
      );
      expect(skillContent).toContain(
        '<!-- GENERATED by scripts/build.ts from src/SKILL.md — do not hand-edit -->'
      );
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('compiled rules/blackhole-protocol.md contains the html marker referencing its source', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(
        destRoot,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );
      const ruleContent = fs.readFileSync(
        path.join(destRoot, 'rules', 'blackhole-protocol.md'),
        'utf-8'
      );
      expect(ruleContent).toContain(
        '<!-- GENERATED by scripts/build.ts from src/references/blackhole-protocol.md — do not hand-edit -->'
      );
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('compiled codex-agents/coordinator.yaml contains the yaml marker and remains valid YAML', () => {
    const destRoot = makeTempDir();
    try {
      compileCodexTree(
        destRoot,
        'codex-skills',
        'codex-skills/blackhole/references/blackhole-vcodes.md'
      );
      const yamlContent = fs.readFileSync(
        path.join(destRoot, 'codex-agents', 'coordinator.yaml'),
        'utf-8'
      );
      expect(yamlContent).toContain(
        '# GENERATED by scripts/build.ts from src/agents/coordinator.md — do not hand-edit'
      );
      expect(yamlContent).toContain('instructions: |');
      expect(yamlContent).toMatch(/^name: coordinator\n/);
      expect(yamlContent).toContain('disallowedTools:');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('double compileGeminiTree into independent temp dirs is byte-identical (idempotency)', () => {
    const destRootA = makeTempDir();
    const destRootB = makeTempDir();
    try {
      compileGeminiTree(
        destRootA,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );
      compileGeminiTree(
        destRootB,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );
      const contentA = fs.readFileSync(
        path.join(destRootA, 'skills', 'blackhole', 'SKILL.md'),
        'utf-8'
      );
      const contentB = fs.readFileSync(
        path.join(destRootB, 'skills', 'blackhole', 'SKILL.md'),
        'utf-8'
      );
      expect(contentA).toBe(contentB);
    } finally {
      fs.rmSync(destRootA, { recursive: true, force: true });
      fs.rmSync(destRootB, { recursive: true, force: true });
    }
  });

  test('marked .claude-agent-equivalent output still round-trips through parseMdFrontmatter', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(destRoot, '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
      const agentContent = fs.readFileSync(
        path.join(destRoot, 'agents', 'coordinator.md'),
        'utf-8'
      );
      expect(agentContent).toContain(
        '<!-- GENERATED by scripts/build.ts from src/agents/coordinator.md — do not hand-edit -->'
      );
      const { frontmatter } = parseMdFrontmatter(agentContent);
      expect(frontmatter.length).toBeGreaterThan(0);
      expect(frontmatter).toContain('name: coordinator');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

// ADR-034 T6 — fixture agent, end-to-end across every target. A throwaway two-module fixture
// agent, compiled through the real pipeline (real src/agents/, src/references/ trees — same
// "temporarily place a fixture under real src/, clean up in finally" convention as the
// "cleanDir(.claude/skills)" sentinel test below) into temp destRoots only, never a real
// destination. Fixture names are prefixed `__fixture_` and never collide with AGENT_NAMES or a
// real reference-tree subdirectory (§ Execution Strategy — Fixture isolation).
describe('fixture agent — end-to-end across every target (ADR-034 T6)', () => {
  test('a two-module fixture agent lands as exactly one file per agent on each of the 6 agent trees, both modules inlined, and the fixture module directory is absent from all 9 reference trees', () => {
    const fixtureAgentName = '__fixture_include_agent__';
    const fixtureModulesRel = 'references/__fixture_include_modules__';
    const fixtureAgentPath = path.join(root, 'src', 'agents', `${fixtureAgentName}.md`);
    const fixtureModulesAbs = path.join(root, 'src', fixtureModulesRel);
    const destRoot = makeTempDir();

    fs.mkdirSync(fixtureModulesAbs, { recursive: true });
    fs.writeFileSync(path.join(fixtureModulesAbs, '01-alpha.md'), 'ALPHA MODULE BODY');
    fs.writeFileSync(path.join(fixtureModulesAbs, '02-beta.md'), 'BETA MODULE BODY');
    fs.writeFileSync(
      fixtureAgentPath,
      `---\nname: ${fixtureAgentName}\ndescription: ADR-034 T6 fixture agent\npermissionMode: default\ndisallowedTools: []\n---\n\n{{INCLUDE:${fixtureModulesRel}/*}}\n`
    );
    BUILD_INPUT_ONLY_DIRS.push(fixtureModulesRel);
    // ADR-039 (issue #882): compileFolder->processFile->expandIncludes now expands only at a
    // declared INCLUDE_MARKER_SITES entry. Same established "mutate the real array for this
    // test, restore in finally" convention as BUILD_INPUT_ONLY_DIRS immediately above — the
    // *committed* fact stays exactly the two production agent shells; this is a transient,
    // in-memory addition for the lifetime of this one test.
    const fixtureAgentRel = path.relative(root, fixtureAgentPath).split(path.sep).join('/');
    INCLUDE_MARKER_SITES.push(fixtureAgentRel);

    try {
      // The 6 agent output trees (targets.ts).
      compileFolder('agents', path.join(destRoot, '1-skills', 'agents'), '', 'references/blackhole-vcodes.md', 'skills', true);
      compileFolder('agents', path.join(destRoot, '2-cursor', 'agents'), '.cursor', '.cursor/rules/blackhole-vcodes.mdc', 'cursor', true);
      compileFolder('agents', path.join(destRoot, '3-claude-native', 'agents'), '.claude', '.claude/rules/blackhole-vcodes.md', 'claude', true);
      compileGeminiTree(
        path.join(destRoot, '4-claude-marketplace'),
        'plugins/blackhole-claude',
        'plugins/blackhole-claude/rules/blackhole-vcodes.md',
        { includeAgents: true, target: 'claude' }
      );
      compileGeminiTree(path.join(destRoot, '5-gemini-workspace'), '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
      compileCodexTree(path.join(destRoot, '6-codex'), 'codex-skills', 'codex-skills/blackhole/references/blackhole-vcodes.md');

      const agentTreeFiles = [
        { label: 'skills.sh', path: path.join(destRoot, '1-skills', 'agents', `${fixtureAgentName}.md`) },
        { label: 'cursor', path: path.join(destRoot, '2-cursor', 'agents', `${fixtureAgentName}.md`) },
        { label: 'claude-native', path: path.join(destRoot, '3-claude-native', 'agents', `${fixtureAgentName}.md`) },
        { label: 'claude-marketplace', path: path.join(destRoot, '4-claude-marketplace', 'agents', `${fixtureAgentName}.md`) },
        { label: 'gemini-workspace', path: path.join(destRoot, '5-gemini-workspace', 'agents', `${fixtureAgentName}.md`) },
        { label: 'codex', path: path.join(destRoot, '6-codex', 'codex-agents', `${fixtureAgentName}.yaml`) },
      ];

      for (const { label, path: p } of agentTreeFiles) {
        expect(fs.existsSync(p), `${label}: expected exactly one compiled fixture agent file at ${p}`).toBe(true);
        const content = fs.readFileSync(p, 'utf-8');
        expect(content, `${label}: missing ALPHA module body`).toContain('ALPHA MODULE BODY');
        expect(content, `${label}: missing BETA module body`).toContain('BETA MODULE BODY');
      }

      // The 9 reference trees — one representative compileFolder('references', ...)/tree call
      // per distinct wiring shape in targets.ts. Cursor's two reference-tree copies
      // (skills/blackhole/references and .cursor/skills/blackhole/references) are the same
      // compileFolder call made twice with identical arguments in compileCursorTarget, so testing
      // one exercises the same code path as both — this omits no genuinely distinct wiring.
      compileFolder('references', path.join(destRoot, 'r1-skills'), '', 'references/blackhole-vcodes.md', 'skills');
      compileFolder('references', path.join(destRoot, 'r2-cursor'), '.cursor', '.cursor/rules/blackhole-vcodes.mdc', 'cursor');
      compileFolder('references', path.join(destRoot, 'r3-claude-native'), '.claude', '.claude/rules/blackhole-vcodes.md', 'claude');
      compileGeminiTree(path.join(destRoot, 'r4-gemini-dist'), 'plugins/blackhole', 'plugins/blackhole/rules/blackhole-vcodes.md', { includeAgents: false });
      compileAgentPluginsSkillTree(
        path.join(destRoot, 'r5-agent-plugins'),
        AGENT_PLUGINS_DISTRIBUTION_AGENT_DIR,
        AGENT_PLUGINS_DISTRIBUTION_VCODES
      );

      const referenceTreeChecks = [
        { label: 'skills.sh references', dir: path.join(destRoot, 'r1-skills') },
        { label: 'cursor references (both copies share this wiring)', dir: path.join(destRoot, 'r2-cursor') },
        { label: 'claude-native references', dir: path.join(destRoot, 'r3-claude-native') },
        { label: 'claude-marketplace references', dir: path.join(destRoot, '4-claude-marketplace', 'skills', 'blackhole', 'references') },
        { label: 'gemini-workspace references', dir: path.join(destRoot, '5-gemini-workspace', 'skills', 'blackhole', 'references') },
        { label: 'gemini-distribution references', dir: path.join(destRoot, 'r4-gemini-dist', 'skills', 'blackhole', 'references') },
        { label: 'codex references', dir: path.join(destRoot, '6-codex', 'codex-skills', 'blackhole', 'references') },
        { label: 'agent-plugins.org references', dir: path.join(destRoot, 'r5-agent-plugins', 'skills', 'blackhole', 'references') },
      ];

      for (const { label, dir } of referenceTreeChecks) {
        expect(
          fs.existsSync(path.join(dir, '__fixture_include_modules__')),
          `${label}: fixture module directory leaked into a compiled reference tree`
        ).toBe(false);
      }
    } finally {
      const idx = BUILD_INPUT_ONLY_DIRS.indexOf(fixtureModulesRel);
      if (idx !== -1) BUILD_INPUT_ONLY_DIRS.splice(idx, 1);
      const siteIdx = INCLUDE_MARKER_SITES.indexOf(fixtureAgentRel);
      if (siteIdx !== -1) INCLUDE_MARKER_SITES.splice(siteIdx, 1);
      fs.rmSync(fixtureAgentPath, { force: true });
      fs.rmSync(fixtureModulesAbs, { recursive: true, force: true });
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

// ADR-007 T2 (R5′): tracked ⇒ built-by-default. Step 0 requires an independently-testable
// tracking audit — a build target only keeps an opt-in flag requirement when it is genuinely
// untracked in git (ADR-007 Risk Assessment row 4).
describe('isTargetTracked', () => {
  test('reports true when the directory has at least one git-tracked file', () => {
    const repo = makeTempGitRepo();
    try {
      fs.mkdirSync(path.join(repo, 'tracked-target'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'tracked-target', 'file.txt'), 'x');
      execFileSync('git', ['add', 'tracked-target'], { cwd: repo });

      expect(isTargetTracked(repo, ['tracked-target'])).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('reports false for a fixture with one deliberately-untracked target directory (not silently defaulted on)', () => {
    const repo = makeTempGitRepo();
    try {
      fs.mkdirSync(path.join(repo, 'untracked-target'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'untracked-target', 'file.txt'), 'y');
      // Deliberately not `git add`-ed.

      expect(isTargetTracked(repo, ['untracked-target'])).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('reports true when only one of several candidate paths is tracked', () => {
    const repo = makeTempGitRepo();
    try {
      fs.mkdirSync(path.join(repo, 'tracked'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'tracked', 'file.txt'), 'x');
      execFileSync('git', ['add', 'tracked'], { cwd: repo });
      fs.mkdirSync(path.join(repo, 'untracked'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'untracked', 'file.txt'), 'y');

      expect(isTargetTracked(repo, ['untracked', 'tracked'])).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('reports false when no path exists at all (path outside repo or nonexistent)', () => {
    const repo = makeTempGitRepo();
    try {
      expect(isTargetTracked(repo, ['does-not-exist'])).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('live-repo audit: every current gemini and codex build target is git-tracked today (step 0 finding)', () => {
    expect(isTargetTracked(root, GEMINI_TARGET_DIRS)).toBe(true);
    expect(isTargetTracked(root, CODEX_TARGET_DIRS)).toBe(true);
  });
});

describe('bun run build — tracked ⇒ built-by-default (ADR-007 T2)', () => {
  const runBuild = (extraArgs: string[]): { stdout: string; stderr: string; status: number | null } => {
    const proc = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/build.ts', ...extraArgs],
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      stdout: proc.stdout.toString('utf-8'),
      stderr: proc.stderr.toString('utf-8'),
      status: proc.exitCode,
    };
  };

  const snapshotTargets = (dirs: string[]): string =>
    dirs
      .map((dir) => {
        const abs = path.join(root, dir);
        if (!fs.existsSync(abs)) return `${dir}:absent`;
        const stat = fs.statSync(abs);
        if (stat.isFile()) return `${dir}:${fs.readFileSync(abs, 'utf-8')}`;
        const files: string[] = [];
        const walk = (d: string) => {
          for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walk(full);
            else files.push(`${path.relative(abs, full)}:${fs.readFileSync(full, 'utf-8')}`);
          }
        };
        walk(abs);
        return files.sort().join('\n');
      })
      .join('\n---\n');

  test('plain invocation (no flags) regenerates every currently git-tracked target', () => {
    const result = runBuild([]);
    expect(result.status).toBe(0);
    const baseline = snapshotTargets([...GEMINI_TARGET_DIRS, ...CODEX_TARGET_DIRS]);
    expect(baseline).not.toContain(':absent');
  });

  // The flagless reference is built once and shared by the three cases below, rather than rebuilt
  // per flag: each case previously paid two full builds, and on CI those three
  // tests cost 20.9s between them. Sharing it cannot mask a divergence — each case still runs its
  // own flagged build and compares that flag's real output against the reference, so a flag that
  // alters output still fails its own case. What the per-case rebuild covered incidentally is
  // flagless-build determinism across repeated runs, and that is asserted directly elsewhere: by
  // the `double compileGeminiTree into independent temp dirs is byte-identical (idempotency)` test
  // and by CI's own "Verify build is in sync" step.
  let flaglessBaseline: string | undefined;
  const flaglessReference = (): string => {
    if (flaglessBaseline === undefined) {
      const flagless = runBuild([]);
      expect(flagless.status).toBe(0);
      flaglessBaseline = snapshotTargets([...GEMINI_TARGET_DIRS, ...CODEX_TARGET_DIRS]);
    }
    return flaglessBaseline;
  };

  test.each(['--gemini', '--all', '--no-codex'])(
    '%s is a behaviorally no-op alias producing byte-identical output to the flagless run',
    (flag) => {
      const baseline = flaglessReference();

      const flagged = runBuild([flag]);
      const afterFlagged = snapshotTargets([...GEMINI_TARGET_DIRS, ...CODEX_TARGET_DIRS]);
      expect(flagged.status).toBe(0);
      expect(afterFlagged).toBe(baseline);
    }
  );

  test.each(['--gemini', '--all', '--no-codex'])(
    '%s emits a one-line deprecation notice to stderr',
    (flag) => {
      const result = runBuild([flag]);
      expect(result.status).toBe(0);
      expect(result.stderr.toLowerCase()).toContain('deprecat');
      expect(result.stderr).toContain(flag);
    }
  );

  test('DEPRECATED_BUILD_FLAGS names exactly the three retired flags', () => {
    expect(new Set(DEPRECATED_BUILD_FLAGS)).toEqual(new Set(['--gemini', '--all', '--no-codex']));
  });

  test('determineBuildTargets uses tracking-only gating — deprecated flags do not change target booleans', () => {
    const expected = {
      gemini: isTargetTracked(root, GEMINI_TARGET_DIRS),
      codex: isTargetTracked(root, CODEX_TARGET_DIRS),
      agentPlugins: isTargetTracked(root, AGENT_PLUGINS_TARGET_DIRS),
    };

    const baseline = determineBuildTargets(new Set());
    expect(baseline).toEqual(expected);

    for (const flag of DEPRECATED_BUILD_FLAGS) {
      expect(determineBuildTargets(new Set([flag]))).toEqual(expected);
    }
    expect(determineBuildTargets(new Set([...DEPRECATED_BUILD_FLAGS]))).toEqual(expected);
  });
});

describe('cleanDir(.claude/skills) narrowed to blackhole/ only (issue #267)', () => {
  const runBuild = (): { status: number | null } => {
    const proc = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/build.ts'],
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { status: proc.exitCode };
  };

  test('a sibling maintainer skill under .claude/skills/ survives a rebuild, and blackhole/SKILL.md is still regenerated', () => {
    const sentinelDir = path.join(root, '.claude', 'skills', '_sentinel_test');
    const sentinelFile = path.join(sentinelDir, 'SKILL.md');
    const sentinelContent = '# sentinel — must survive scripts/build.ts\n';
    fs.mkdirSync(sentinelDir, { recursive: true });
    fs.writeFileSync(sentinelFile, sentinelContent);

    try {
      const result = runBuild();
      expect(result.status).toBe(0);

      // Sentinel: build.ts must not have touched a skill dir it doesn't own.
      expect(fs.existsSync(sentinelFile)).toBe(true);
      expect(fs.readFileSync(sentinelFile, 'utf-8')).toBe(sentinelContent);

      // The dir build.ts DOES own is still regenerated with fresh generated content.
      const blackholeSkillPath = path.join(root, '.claude', 'skills', 'blackhole', 'SKILL.md');
      expect(fs.existsSync(blackholeSkillPath)).toBe(true);
      expect(fs.readFileSync(blackholeSkillPath, 'utf-8')).toContain(
        '<!-- GENERATED by scripts/build.ts from src/SKILL.md — do not hand-edit -->'
      );
    } finally {
      fs.rmSync(sentinelDir, { recursive: true, force: true });
    }
  });
});

// Issue #363 — SRP gate: thin entry + focused modules under scripts/lib/build/.
const splitLines = (content: string): string[] => {
  const lines = content.split('\n');
  return lines.length && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
};

const countFileLoc = (filePath: string): number =>
  splitLines(fs.readFileSync(filePath, 'utf-8')).length;

const MAX_BUILD_MODULE_LOC = 300;

const buildModuleFiles = (): string[] => [
  path.join(root, 'scripts', 'build.ts'),
  ...fs
    .readdirSync(path.join(root, 'scripts', 'lib', 'build'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(root, 'scripts', 'lib', 'build', f)),
];

const checkDomainConsumerFiles = (): string[] => {
  const checksDir = path.join(root, 'scripts', 'checks');
  return [
    ...fs.readdirSync(checksDir).filter((f) => f.endsWith('.check.ts')).map((f) => path.join(checksDir, f)),
    path.join(root, 'scripts', 'verify.ts'),
  ];
};

describe('build module SRP (issue #363)', () => {
  test.each(buildModuleFiles().map((f) => [path.relative(root, f), f] as const))(
    '%s is ≤ 300 LOC',
    (_rel, filePath) => {
      expect(countFileLoc(filePath)).toBeLessThanOrEqual(MAX_BUILD_MODULE_LOC);
    }
  );
});

describe('build.ts CLI-only (issue #378)', () => {
  test('build.ts has no export statements', () => {
    const buildSource = fs.readFileSync(path.join(root, 'scripts', 'build.ts'), 'utf-8');
    expect(buildSource).not.toMatch(/^export\s/m);
  });

  test('check domains and verify.ts import lib/build/* directly, not the build.ts barrel', () => {
    const barrelImportRe = /from\s+['"](?:\.\.\/|\.\/)build\.ts['"]/;
    for (const filePath of checkDomainConsumerFiles()) {
      const content = fs.readFileSync(filePath, 'utf-8');
      expect(
        barrelImportRe.test(content),
        `${path.relative(root, filePath)} still imports build.ts barrel`
      ).toBe(false);
    }
  });
});

describe('opportunistic-fix always-on rule', () => {
  test('RULES_LIST ships opportunistic-fix.md so every platform install gets it', () => {
    expect(RULES_LIST).toContain('opportunistic-fix.md');
  });

  test('source is alwaysApply Cursor MDC and requires filing a forge issue', () => {
    const src = fs.readFileSync(path.join(root, 'src/references/opportunistic-fix.md'), 'utf-8');
    expect(src).toMatch(/^---\n[\s\S]*alwaysApply:\s*true\b/m);
    expect(src).toMatch(/file a forge issue/i);
  });

  test('compileGeminiTree emits opportunistic-fix.md into rules/', () => {
    const destRoot = makeTempDir();
    try {
      compileGeminiTree(
        destRoot,
        'plugins/blackhole',
        'plugins/blackhole/rules/blackhole-vcodes.md',
        { includeAgents: false }
      );
      const compiled = fs.readFileSync(path.join(destRoot, 'rules', 'opportunistic-fix.md'), 'utf-8');
      expect(compiled).toMatch(/file a forge issue/i);
      expect(compiled).toContain('GENERATED by scripts/build.ts from src/references/opportunistic-fix.md');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('AGENTS.md points Cloud/agents at the compiled always-on Cursor and Claude rules', () => {
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf-8');
    expect(agents).toContain('## Opportunistic hygiene (always on)');
    expect(agents).toContain('.cursor/rules/opportunistic-fix.mdc');
    expect(agents).toContain('.claude/rules/opportunistic-fix.md');
  });

  test('Cursor compile keeps alwaysApply: true on opportunistic-fix.mdc', () => {
    const destRoot = makeTempDir();
    try {
      const dest = path.join(destRoot, 'opportunistic-fix.mdc');
      processFile(
        path.join(root, 'src/references/opportunistic-fix.md'),
        dest,
        '.cursor',
        '.cursor/rules/blackhole-vcodes.mdc',
        'cursor'
      );
      const body = fs.readFileSync(dest, 'utf-8');
      expect(body).toMatch(/^---\n[\s\S]*alwaysApply:\s*true\b/m);
      expect(body).toContain('GENERATED by scripts/build.ts from src/references/opportunistic-fix.md');
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('rewriteRelativeMarkdownLinks', () => {
  test('rewrites escaping relative links per output depth, preserves #fragment and trailing /, and skips fenced/external/anchor links', () => {
    const srcSkill = path.join(root, 'src', 'SKILL.md');
    const content = [
      'Companion: [README](../templates/companion-files/README.md#skip-if-exists)',
      'Sibling: [run-context](references/run-context.md)',
      'External: [docs](https://example.com) [mail](mailto:a@b.com) [jump](#top)',
      '```md',
      '[fenced](../templates/companion-files/README.md)',
      '```',
    ].join('\n');

    const rootOut = rewriteRelativeMarkdownLinks(content, srcSkill, path.join(root, 'SKILL.md'));
    expect(rootOut).toContain('[README](templates/companion-files/README.md#skip-if-exists)');
    expect(rootOut).toContain('[run-context](references/run-context.md)');
    expect(rootOut).toContain('[docs](https://example.com)');
    expect(rootOut).toContain('[fenced](../templates/companion-files/README.md)');

    const claudeNativeOut = rewriteRelativeMarkdownLinks(content, srcSkill, path.join(root, '.claude', 'skills', 'blackhole', 'SKILL.md'));
    expect(claudeNativeOut).toContain('[README](../../../templates/companion-files/README.md#skip-if-exists)');

    const srcRef = path.join(root, 'src', 'references', 'hook-schemas.md');
    const dirLink = rewriteRelativeMarkdownLinks(
      'Fixtures: [`fixtures/worker-json/`](../../fixtures/worker-json/).',
      srcRef,
      path.join(root, '.agents', 'build', 'skills', 'blackhole', 'references', 'hook-schemas.md'),
    );
    expect(dirLink).toBe('Fixtures: [`fixtures/worker-json/`](../../../../../fixtures/worker-json/).');
  });

  test('in isolated bundles, points bundled templates to bundle root and renders repo-only links as inline code', () => {
    const srcSkill = path.join(root, 'src', 'SKILL.md');
    const claudeSkillDest = path.join(root, 'plugins', 'blackhole-claude', 'skills', 'blackhole', 'SKILL.md');
    const skillOut = rewriteRelativeMarkdownLinks(
      'Full contract: [templates/companion-files/README.md](../templates/companion-files/README.md).',
      srcSkill,
      claudeSkillDest,
    );
    expect(skillOut).toBe('Full contract: [templates/companion-files/README.md](../../templates/companion-files/README.md).');

    const cursorSkillOut = rewriteRelativeMarkdownLinks(
      'Full contract: [templates/companion-files/README.md](../templates/companion-files/README.md#skip-if-exists).',
      srcSkill,
      path.join(root, '.cursor', 'skills', 'blackhole', 'SKILL.md'),
    );
    expect(cursorSkillOut).toBe('Full contract: [templates/companion-files/README.md](../../templates/companion-files/README.md#skip-if-exists).');

    const codexSkillOut = rewriteRelativeMarkdownLinks(
      'Full contract: [templates/companion-files/README.md](../templates/companion-files/README.md).',
      srcSkill,
      path.join(root, 'codex-skills', 'blackhole', 'SKILL.md'),
    );
    expect(codexSkillOut).toBe('Full contract: [templates/companion-files/README.md](../templates/companion-files/README.md).');

    const agentPluginsSkillOut = rewriteRelativeMarkdownLinks(
      'Full contract: [templates/companion-files/README.md](../templates/companion-files/README.md).',
      srcSkill,
      path.join(root, 'plugins', 'blackhole-agent-plugins', 'skills', 'blackhole', 'SKILL.md'),
    );
    expect(agentPluginsSkillOut).toBe('Full contract: [templates/companion-files/README.md](../../templates/companion-files/README.md).');

    const srcRef = path.join(root, 'src', 'references', 'hook-schemas.md');
    const agyRefDest = path.join(root, 'plugins', 'blackhole', 'skills', 'blackhole', 'references', 'hook-schemas.md');
    const refOut = rewriteRelativeMarkdownLinks(
      'Hook: [`templates/hooks/README.md`](../../templates/hooks/README.md) and [ADR-065](../../documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md).',
      srcRef,
      agyRefDest,
    );
    expect(refOut).toBe('Hook: `templates/hooks/README.md` and `ADR-065`.');
  });
});


const writeFixtureSkill = (skillsSrc: string, name: string, extra = '') => {
  const dir = path.join(skillsSrc, name);
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: fixture\n${extra}---\n\nBody\n`);
  fs.writeFileSync(path.join(dir, 'references', 'a.md'), '# a\n');
  return dir;
};

describe('standalone skills', () => {
  const withFixture = (fn: (skillsSrc: string, tmp: string) => void) => {
    const skillsSrc = makeTempDir();
    const tmp = makeTempDir();
    try {
      writeFixtureSkill(skillsSrc, 'fixture-skill');
      fn(skillsSrc, tmp);
    } finally {
      fs.rmSync(skillsSrc, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  const shipped = (base: string, skillsDir = 'skills') => {
    expect(fs.existsSync(path.join(base, skillsDir, 'fixture-skill', 'SKILL.md'))).toBe(true);
    expect(fs.readFileSync(path.join(base, skillsDir, 'fixture-skill', 'references', 'a.md'), 'utf-8')).toBe('# a\n');
  };

  test('copyBundledSkills ships shadcn plus the fixture into root, .cursor and .claude layouts', () => {
    withFixture((skillsSrc, tmp) => {
      for (const sub of ['', '.cursor', '.claude']) {
        const dest = path.join(tmp, sub);
        copyBundledSkills(dest, 'skills', skillsSrc);
        shipped(dest);
        expect(fs.existsSync(path.join(dest, 'skills', 'shadcn', 'SKILL.md'))).toBe(true);
      }
    });
  });

  test('compileGeminiTree ships the fixture for the claude target and the default target', () => {
    withFixture((skillsSrc, tmp) => {
      const claude = path.join(tmp, 'claude');
      const gemini = path.join(tmp, 'gemini');
      compileGeminiTree(claude, 'x', 'y', { target: 'claude', skillsSrc });
      compileGeminiTree(gemini, '.agents/build', '.agents/build/rules/blackhole-vcodes.md', { skillsSrc });
      shipped(claude);
      shipped(gemini);
    });
  });

  test('compileCodexTree ships the fixture under codex-skills', () => {
    withFixture((skillsSrc, tmp) => {
      compileCodexTree(tmp, 'codex-skills', 'codex-skills/blackhole/references/blackhole-vcodes.md', skillsSrc);
      shipped(tmp, 'codex-skills');
      expect(fs.existsSync(path.join(tmp, 'skills', 'fixture-skill'))).toBe(false);
    });
  });

  test('compileAgentPluginsSkillTree ships the fixture', () => {
    withFixture((skillsSrc, tmp) => {
      compileAgentPluginsSkillTree(tmp, 'x', 'y', skillsSrc);
      shipped(tmp);
    });
  });

  test('absent src/skills ships nothing extra and does not throw', () => {
    const tmp = makeTempDir();
    try {
      copyBundledSkills(tmp, 'skills', path.join(tmp, 'no-such-dir'));
      expect(fs.readdirSync(path.join(tmp, 'skills'))).toEqual(['shadcn']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('standalone skill input gate', () => {
  const withSrc = (fn: (skillsSrc: string, tmp: string) => void) => {
    const skillsSrc = makeTempDir();
    const tmp = makeTempDir();
    try {
      fn(skillsSrc, tmp);
    } finally {
      fs.rmSync(skillsSrc, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  test('lists sorted valid names, [] when the directory is absent', () => {
    withSrc((src) => {
      writeFixtureSkill(src, 'zeta');
      writeFixtureSkill(src, 'alpha');
      expect(listStandaloneSkillNames(src)).toEqual(['alpha', 'zeta']);
      expect(listStandaloneSkillNames(path.join(src, 'missing'))).toEqual([]);
    });
  });

  test.each(['Bad_Name', '.hidden', 'shadcn', 'blackhole'])('rejects directory name %s', (bad) => {
    withSrc((src) => {
      fs.mkdirSync(path.join(src, bad));
      fs.writeFileSync(path.join(src, bad, 'SKILL.md'), `---\nname: ${bad}\n---\n`);
      expect(() => listStandaloneSkillNames(src)).toThrow(bad);
    });
  });

  test('rejects a dir without SKILL.md and a name mismatch', () => {
    withSrc((src) => {
      fs.mkdirSync(path.join(src, 'empty-skill'));
      expect(() => listStandaloneSkillNames(src)).toThrow(/SKILL\.md/);
    });
    withSrc((src) => {
      writeFixtureSkill(src, 'one');
      fs.writeFileSync(path.join(src, 'one', 'SKILL.md'), '---\nname: other\n---\n');
      expect(() => listStandaloneSkillNames(src)).toThrow(/name/);
    });
  });

  test('copyStandaloneSkills throws on a symlink inside a skill dir', () => {
    withSrc((src, tmp) => {
      const dir = writeFixtureSkill(src, 'linky');
      fs.symlinkSync('/etc/hosts', path.join(dir, 'references', 'link.md'));
      expect(() => copyStandaloneSkills(tmp, 'skills', src)).toThrow(/symlink/);
    });
  });

  test('copyStandaloneSkills omits evals/, *.test.* and .env* files', () => {
    withSrc((src, tmp) => {
      const dir = writeFixtureSkill(src, 'clean-skill');
      fs.mkdirSync(path.join(dir, 'evals'));
      fs.writeFileSync(path.join(dir, 'evals', 'e.json'), '{}');
      fs.writeFileSync(path.join(dir, 'helper.test.ts'), '');
      fs.writeFileSync(path.join(dir, '.env.local'), 'SECRET=1');
      copyStandaloneSkills(tmp, 'skills', src);
      const out = path.join(tmp, 'skills', 'clean-skill');
      expect(fs.existsSync(path.join(out, 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(out, 'evals'))).toBe(false);
      expect(fs.existsSync(path.join(out, 'helper.test.ts'))).toBe(false);
      expect(fs.existsSync(path.join(out, '.env.local'))).toBe(false);
    });
  });

  test.each([
    ['Bash(*)', 'allowed-tools: Bash(*)\n'],
    ['lowercase bash(*)', 'allowed-tools: bash(*)\n'],
    ['Bash(*) in a space-separated list', 'allowed-tools: Bash(*) Read\n'],
    ['Bash(*) in a comma-separated list', 'allowed-tools: Read, Bash(*)\n'],
    ['bare Bash', 'allowed-tools: Bash, Read\n'],
    ['YAML list item', 'allowed-tools:\n  - Read\n  - "Bash(*)"\n'],
    ['extra whitespace', 'allowed-tools:   Read ,   Bash( * )   \n'],
    ['wildcard-only with colon', 'allowed-tools: Bash(:*)\n'],
  ])('copyStandaloneSkills rejects unrestricted Bash allowed-tools: %s', (_label, extra) => {
    withSrc((src, tmp) => {
      writeFixtureSkill(src, 'wild', extra);
      expect(() => copyStandaloneSkills(tmp, 'skills', src)).toThrow(/allowed-tools/);
    });
  });

  test.each([
    ['block scalar >-', 'allowed-tools: >-\n  Read Bash(*)\n'],
    ['block scalar |', 'allowed-tools: |\n  Bash(*)\n'],
    ['multi-line flow sequence', 'allowed-tools: [Read,\n  Bash(*)]\n'],
    ['list with a comment line between items', 'allowed-tools:\n  - Read\n  # note\n  - Bash(*)\n'],
    ['list with a blank line between items', 'allowed-tools:\n  - Read\n\n  - Bash(*)\n'],
    ['unindented list', 'allowed-tools:\n- Read\n- Bash(*)\n'],
  ])('copyStandaloneSkills rejects unrestricted Bash hidden in a YAML spelling: %s', (_label, extra) => {
    withSrc((src, tmp) => {
      writeFixtureSkill(src, 'wild', extra);
      expect(() => copyStandaloneSkills(tmp, 'skills', src)).toThrow(/unrestricted Bash/);
    });
  });

  test('allowedToolEntries reads a hash after whitespace as a YAML comment, as consumers do', () => {
    expect(allowedToolEntries('---\nallowed-tools: Read, "x # y", Bash(*)\n---\n')).toEqual(['Read', 'x']);
  });

  test.each([
    ['unknown anchor form', 'allowed-tools: &a Bash(*)\n'],
    ['unterminated flow sequence', 'allowed-tools: [Read, Bash(*)\n'],
    ['unbalanced parenthesis', 'allowed-tools: Read, Bash(*\n'],
  ])('copyStandaloneSkills fails closed on an allowed-tools value it cannot parse: %s', (_label, extra) => {
    withSrc((src, tmp) => {
      writeFixtureSkill(src, 'odd', extra);
      expect(() => copyStandaloneSkills(tmp, 'skills', src)).toThrow(/allowed-tools/);
    });
  });

  test('copyStandaloneSkills accepts narrow multi-line and commented allowed-tools forms', () => {
    withSrc((src, tmp) => {
      writeFixtureSkill(src, 'flow', 'allowed-tools: [Read,\n  Bash(git status:*)]\n');
      writeFixtureSkill(src, 'commented', 'allowed-tools: # tools\n  - Read\n  # note\n\n  - Bash(git status:*)\n');
      copyStandaloneSkills(tmp, 'skills', src);
      expect(fs.existsSync(path.join(tmp, 'skills', 'flow', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmp, 'skills', 'commented', 'SKILL.md'))).toBe(true);
    });
  });

  test.each([
    ['mixed-case key', 'Allowed-Tools: Bash(*)\n'],
    ['double-quote hex escape', 'allowed-tools: "B\\x61sh(*)"\n'],
    ['double-quote hex escape in a list item', 'allowed-tools:\n  - "B\\x61sh(*)"\n'],
    ['alias in a flow sequence', 't: &a Bash(*)\nallowed-tools: [*a]\n'],
    ['alias as a list item', 't: &a Bash(*)\nallowed-tools:\n  - *a\n'],
    ['alias as the whole value', 't: &a Bash(*)\nallowed-tools: *a\n'],
  ])('allowedToolEntries decodes YAML so Bash(*) cannot hide behind: %s', (_label, body) => {
    const entries = allowedToolEntries(`---\nname: x\ndescription: d\n${body}---\n\nBody\n`);
    expect(entries.some(isUnrestrictedBash)).toBe(true);
  });

  test('allowedToolEntries decodes a fully indented frontmatter mapping', () => {
    const entries = allowedToolEntries('---\n  name: x\n  allowed-tools: Read, Bash(*)\n---\n\nBody\n');
    expect(entries).toEqual(['Read', 'Bash(*)']);
  });

  test.each([
    ['YAML syntax error', 'allowed-tools: [Read, {\n'],
    ['duplicate key differing in case', 'allowed-tools: Read\n"Allowed-Tools": Bash(*)\n'],
    ['non-string list item', 'allowed-tools:\n  - Read\n  - 5\n'],
    ['mapping value', 'allowed-tools:\n  a: Bash(*)\n'],
    ['number value', 'allowed-tools: 5\n'],
  ])('allowedToolEntries throws on %s', (_label, body) => {
    expect(() => allowedToolEntries(`---\nname: x\n${body}---\n\nBody\n`)).toThrow(/allowed-tools|frontmatter/);
  });

  test('allowedToolEntries returns [] without frontmatter or without the key', () => {
    expect(allowedToolEntries('# no frontmatter\n')).toEqual([]);
    expect(allowedToolEntries('---\nname: x\n---\n')).toEqual([]);
  });

  test.each([
    ['opening fence with a trailing space', '--- \nname: x\nallowed-tools: Bash(*)\n---\n'],
    ['opening fence with a trailing tab', '---\t\nname: x\nallowed-tools: Bash(*)\n---\n'],
    ['closing fence with trailing spaces', '---\nname: x\nallowed-tools: Bash(*)\n---  \n'],
    ['CRLF fences', '---\r\nname: x\r\nallowed-tools: Bash(*)\r\n---\r\n'],
    ['leading blank line and BOM', '﻿\n---\nname: x\nallowed-tools: Bash(*)\n---\n'],
    ['BOM directly before the fence', '﻿---\nname: x\nallowed-tools: Bash(*)\n---\n'],
  ])('allowedToolEntries reads a whitespace-tolerant fence: %s', (_label, md) => {
    expect(allowedToolEntries(md).some(isUnrestrictedBash)).toBe(true);
  });

  test.each([
    ['opening line that is not an exact fence', '---x\nname: x\nallowed-tools: Bash(*)\n---\n'],
    ['unterminated frontmatter', '---\nname: x\nallowed-tools: Bash(*)\n'],
    ['exact duplicate key', '---\nname: x\nallowed-tools: Bash(*)\nallowed-tools: Read\n---\n'],
    ['plain then quoted duplicate key', '---\nname: x\nallowed-tools: Bash(*)\n"allowed-tools": Read\n---\n'],
    ['mixed-case duplicate key', '---\nallowed-tools: Bash(*)\nALLOWED-TOOLS: Read\n---\n'],
    ['lone CR hiding a duplicate key', '---\nallowed-tools: Bash(*)\nname: a\r"allowed\\x2dtools": Read\n---\n'],
    ['lone CR between duplicate keys', '---\nallowed-tools: Bash(*)\rallowed-tools: Read\n---\n'],
  ])('allowedToolEntries fails closed on %s', (_label, md) => {
    expect(() => allowedToolEntries(md)).toThrow(/allowed-tools|frontmatter/);
  });

  test.each([
    ['double-quoted key', '"allowed-tools": Bash(*)\n'],
    ['single-quoted key', "'allowed-tools': Bash(*)\n"],
    ['explicit key', '? allowed-tools\n: Bash(*)\n'],
    ['hex-escaped duplicate key', 'allowed-tools: Bash(*)\n"allowed\\x2dtools": Read\n'],
    ['unicode-escaped duplicate key', 'allowed-tools: Bash(*)\n"\\u0061llowed-tools": Read\n'],
    ['anchored duplicate key', 'allowed-tools: Bash(*)\n&a allowed-tools: Read\n'],
    ['tagged duplicate key', 'allowed-tools: Bash(*)\n!!str allowed-tools: Read\n'],
    ['explicit escaped duplicate key', 'allowed-tools: Bash(*)\n? "allowed\\x2dtools"\n: Read\n'],
    ['merge key', 'm: &m {allowed-tools: Read}\n<<: *m\n'],
    ['flow-mapping duplicate', '{"allowed-tools": "Bash(*)", "allowed-tools": "Read"}\n'],
    ['indented duplicate behind an escape', '  allowed-tools: Bash(*)\n  "allowed\\x2dtools": Read\n'],
  ])('allowedToolEntries fails closed on a non-plain top-level key: %s', (_label, body) => {
    expect(() => allowedToolEntries(`---\n${body}---\n`)).toThrow(/not a plain top-level key/);
  });

  test.each([
    ['double-quoted newline', 'Bash(\n*)'],
    ['newline after the wildcard', 'Bash(*\n)'],
    ['line separator', 'Bash( *)'],
  ])('isUnrestrictedBash treats a line break inside the argument as whitespace: %s', (_label, entry) => {
    expect(isUnrestrictedBash(entry)).toBe(true);
  });

  test('allowedToolEntries throws when the frontmatter is not a mapping', () => {
    expect(() => allowedToolEntries('---\n- a\n- b\n---\n')).toThrow(/frontmatter/);
  });

  test('copyStandaloneSkills accepts narrow Bash allowed-tools entries', () => {
    withSrc((src, tmp) => {
      writeFixtureSkill(src, 'narrow', 'allowed-tools: Bash(git status:*), Read\n');
      writeFixtureSkill(src, 'narrow-list', 'allowed-tools:\n  - Bash(git status:*)\n  - Read\n');
      copyStandaloneSkills(tmp, 'skills', src);
      expect(fs.existsSync(path.join(tmp, 'skills', 'narrow', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmp, 'skills', 'narrow-list', 'SKILL.md'))).toBe(true);
    });
  });
});
