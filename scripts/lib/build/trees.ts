import * as fs from 'fs';
import * as path from 'path';
import { CLAUDE_RULES_LIST, RULES_LIST } from './facts.ts';
import { root, srcDir, templatesDir, STANDALONE_SKILLS_DIR, listStandaloneSkillNames } from './paths.ts';
import { compileFolder, processFile } from './content.ts';
import { BUNDLED_TEMPLATE_SUBDIRS } from './links.ts';
import type { Target } from './facts.ts';

/** Cloud Agent env + plugin enablement. Not compiled from src/; copied after cleanDir(.cursor). */
export const CURSOR_CLOUD_TEMPLATE_FILES = ['environment.json', 'settings.json'] as const;

export const copyCursorCloudConfig = (cursorRoot: string) => {
  const src = path.join(templatesDir, 'cursor-cloud');
  fs.mkdirSync(cursorRoot, { recursive: true });
  for (const file of CURSOR_CLOUD_TEMPLATE_FILES) {
    const from = path.join(src, file);
    if (!fs.existsSync(from)) {
      throw new Error(`copyCursorCloudConfig: missing ${from}`);
    }
    fs.copyFileSync(from, path.join(cursorRoot, file));
  }
};

/** Copies templates/companion-files/ and templates/status-dashboard/ (repo root, not src/) into
 * destRoot's own templates/ subtree; the Claude status flow reads the dashboard page from there. Isolated distribution bundles need their own copy since
 * they don't ship at the repo root: the Gemini/Antigravity bundle (plugins/blackhole/) and, since
 * ADR-009 (issue #262), the Claude Code marketplace bundle (plugins/blackhole-claude/) — both
 * call this via compileGeminiTree. Cursor and Codex still install via full-repo-source/committed
 * mechanisms and already have templates/ at its natural repo-relative path with zero
 * build-pipeline change. */
export const copyTemplatesDir = (destRoot: string) => {
  for (const name of BUNDLED_TEMPLATE_SUBDIRS) {
    const src = path.join(templatesDir, name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(destRoot, 'templates', name), { recursive: true });
  }
};

/** Copies the sensitive-filename pattern data (`templates/hooks/pretooluse/patterns/file-patterns.json`)
 * to `<destRoot>/hooks/patterns/`, the first of the two paths the staging gate resolves (V-SEC-11,
 * `gates/07-sensitive-filename-staging-gate.md`). It is data for a pre-`git add` check, not a hook:
 * nothing registers or runs it (ADR-065). */
export const copySensitiveFilePatterns = (destRoot: string) => {
  const src = path.join(templatesDir, 'hooks', 'pretooluse', 'patterns', 'file-patterns.json');
  const dest = path.join(destRoot, 'hooks', 'patterns', 'file-patterns.json');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
};

/** Copies the runtime workflow scripts (`workflows/*.js`, repo root, not `src/`) to
 * `<destRoot>/workflows/`. Only the Claude trees ship them: the `Workflow` tool is Claude Code's.
 * A `.test.ts` beside a script never ships, and a repo with no `workflows/` ships nothing. */
export const copyWorkflows = (destRoot: string, repoRoot: string = root) => {
  const src = path.join(repoRoot, 'workflows');
  if (!fs.existsSync(src)) return;
  for (const name of fs.readdirSync(src).filter((n) => n.endsWith('.js')).sort()) {
    const dest = path.join(destRoot, 'workflows', name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(src, name), dest);
  }
};

const SHADCN_RUNNERS = ['npx shadcn@latest', 'pnpm dlx shadcn@latest', 'bunx --bun shadcn@latest'];
const SHADCN_SAFE_SUBCOMMANDS = ['view', 'search', 'list', 'info', 'docs', 'add', 'diff'];

/** Shipped `allowed-tools` for the bundled skill: only read-only/additive subcommands, so
 * `apply` and `init` (unpinned remote code, owner-OK gated) always prompt. */
export const SHADCN_SHIPPED_ALLOWED_TOOLS = SHADCN_RUNNERS.flatMap((r) =>
  SHADCN_SAFE_SUBCOMMANDS.map((c) => `Bash(${r} ${c} *)`),
).join(', ');

/** Copy of the pinned official shadcn/ui skill (vendor/shadcn/skill/) into a plugin tree's
 * skills/ (or Codex `codex-skills/`) directory. Raw copy (processFile's markdown pass would
 * rewrite upstream paths) except SKILL.md's `allowed-tools` line, narrowed per
 * SHADCN_SHIPPED_ALLOWED_TOOLS; vendor/ itself stays verbatim. */
export const copyShadcnSkill = (destRoot: string, skillsDir = 'skills') => {
  const src = path.join(root, 'vendor', 'shadcn', 'skill');
  if (!fs.existsSync(path.join(src, 'SKILL.md'))) {
    throw new Error(`copyShadcnSkill: missing ${path.join(src, 'SKILL.md')}`);
  }
  const dest = path.join(destRoot, skillsDir, 'shadcn');
  fs.cpSync(src, dest, { recursive: true });
  const skillPath = path.join(dest, 'SKILL.md');
  const text = fs.readFileSync(skillPath, 'utf-8');
  const narrowed = text.replace(/^allowed-tools:.*$/m, `allowed-tools: ${SHADCN_SHIPPED_ALLOWED_TOOLS}`);
  if (narrowed === text) throw new Error('copyShadcnSkill: SKILL.md has no allowed-tools line to narrow');
  fs.writeFileSync(skillPath, narrowed);
};

const STANDALONE_EXCLUDED = (name: string): boolean =>
  name === 'evals' || /\.test\.[^.]+$/.test(name) || name.startsWith('.env');

/** `line` without a trailing YAML comment (a `#` at line start or after whitespace, outside quotes).
 * Throws on a quote left open, which would let a comment marker hide later entries. */
const stripYamlComment = (line: string): string => {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i);
  }
  if (quote) throw new Error('allowed-tools: unterminated quote in frontmatter value');
  return line;
};

/** Entries of a SKILL.md frontmatter `allowed-tools`, from the inline form (comma- or
 * space-separated, optionally a single- or multi-line flow sequence) or a YAML list, with comment
 * and blank lines allowed between items. Separators inside parentheses are kept, so
 * `Bash(git status:*)` stays one entry. Fails closed: every continuation line is collected, and a
 * form that cannot be fully parsed (block scalars, anchors, tags, unterminated flow or parentheses)
 * throws rather than yielding fewer entries, so the Bash gate can never be bypassed by spelling. */
export const allowedToolEntries = (skillMd: string): string[] => {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd)?.[1] ?? '';
  const lines = fm.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^allowed-tools\s*:/i.test(l));
  if (idx < 0) return [];
  const inline = stripYamlComment(lines[idx]!.replace(/^allowed-tools\s*:/i, '')).trim();
  if (/^[>|&*!{%@`]/.test(inline)) {
    throw new Error(`allowed-tools: unsupported YAML form "${inline.slice(0, 2)}" (block scalar, anchor, tag or mapping); use an inline value or a list`);
  }
  let text = inline;
  for (const l of lines.slice(idx + 1)) {
    const body = stripYamlComment(l);
    if (/^\S/.test(body) && !/^-(\s|$)/.test(body)) break;
    if (body.trim() === '') continue;
    text += `\n${body.replace(/^\s*-(\s+|$)/, '')}`;
  }
  if (text.trimStart().startsWith('[') && !text.includes(']')) {
    throw new Error('allowed-tools: unterminated flow sequence');
  }
  const entries: string[] = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur) entries.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (depth !== 0) throw new Error('allowed-tools: unbalanced parentheses');
  if (cur) entries.push(cur);
  return entries.map((e) => e.replace(/^[[\s'"]+|[\]\s'"]+$/g, '')).filter(Boolean);
};

/** True for a bare `Bash` or a `Bash(...)` whose argument is only wildcards/colons (or empty), any case. */
export const isUnrestrictedBash = (entry: string): boolean => {
  const m = /^bash(?:\((.*)\))?$/i.exec(entry.trim());
  if (!m) return false;
  return m[1] === undefined || /^[\s*:]*$/.test(m[1]);
};

/** Raw copy of every `src/skills/<name>/` into `destRoot/<skillsDir>/<name>/`, like
 * `copyShadcnSkill` (no markdown pass). Names are validated by `listStandaloneSkillNames` before
 * any filesystem use; symlinks abort the build, authoring leftovers (`evals/`, `*.test.*`,
 * `.env*`) are not shipped, and an unrestricted `Bash` `allowed-tools` entry is refused. */
export const copyStandaloneSkills = (
  destRoot: string,
  skillsDir = 'skills',
  skillsSrc: string = STANDALONE_SKILLS_DIR,
): void => {
  for (const name of listStandaloneSkillNames(skillsSrc)) {
    const src = path.join(skillsSrc, name);
    const skillMd = fs.readFileSync(path.join(src, 'SKILL.md'), 'utf-8');
    const unrestricted = allowedToolEntries(skillMd).find(isUnrestrictedBash);
    if (unrestricted !== undefined) {
      throw new Error(`standalone skill "${name}": allowed-tools must not pre-approve unrestricted Bash (${unrestricted})`);
    }
    fs.cpSync(src, path.join(destRoot, skillsDir, name), {
      recursive: true,
      filter: (from) => {
        if (fs.lstatSync(from).isSymbolicLink()) throw new Error(`standalone skill "${name}": symlink refused at ${from}`);
        return from === src || !STANDALONE_EXCLUDED(path.basename(from));
      },
    });
  }
};

/** The single seam every tree carrying `skills/shadcn/` uses: shadcn first, then standalone skills. */
export const copyBundledSkills = (
  destRoot: string,
  skillsDir = 'skills',
  skillsSrc: string = STANDALONE_SKILLS_DIR,
): void => {
  copyShadcnSkill(destRoot, skillsDir);
  copyStandaloneSkills(destRoot, skillsDir, skillsSrc);
};

/**
 * Compiles a full plugin tree — agents? + rules + SKILL.md + references + templates — for a
 * given platform `target` (default 'gemini', preserving every existing call site's behavior
 * unchanged). Reused as-is for the Claude Code marketplace distribution bundle (ADR-009, issue
 * #262) via `target: 'claude'`, since `applyPlatformConditionals` resolves `{{#claude}}`/
 * `{{#gemini}}` blocks differently per target — passing the wrong `target` for a destination
 * would silently compile the wrong platform's conditional content into it. Parameterizing the
 * existing walker (rather than hand-rolling a second one) keeps V-INT-02: the recursion itself
 * still runs through `walkFilesAbs` (scripts/lib/fs.ts) via `compileFolder`.
 */
export const compileGeminiTree = (
  destRoot: string,
  agentDir: string,
  rulesPath: string,
  options: { includeAgents?: boolean; target?: Target; isolatedBundle?: boolean; skillsSrc?: string } = {}
) => {
  const target = options.target ?? 'gemini';
  const isolatedBundleRoot = options.isolatedBundle ? destRoot : undefined;
  if (options.includeAgents !== false) {
    compileFolder('agents', path.join(destRoot, 'agents'), agentDir, rulesPath, target, true, isolatedBundleRoot);
  }
  const rulesList = target === 'claude' ? CLAUDE_RULES_LIST : RULES_LIST;
  for (const rule of rulesList) {
    processFile(
      path.join(srcDir, 'references', rule),
      path.join(destRoot, 'rules', rule),
      agentDir,
      rulesPath,
      target,
      false,
      false,
      false,
      isolatedBundleRoot
    );
  }
  processFile(
    path.join(srcDir, 'SKILL.md'),
    path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'),
    agentDir,
    rulesPath,
    target,
    false,
    false,
    false,
    isolatedBundleRoot
  );
  compileFolder(
    'references',
    path.join(destRoot, 'skills', 'blackhole', 'references'),
    agentDir,
    rulesPath,
    target,
    false,
    isolatedBundleRoot
  );
  copyTemplatesDir(destRoot);
  copySensitiveFilePatterns(destRoot);
  copyBundledSkills(destRoot, 'skills', options.skillsSrc);
};

export const writeGeminiManifest = (destPath: string, manifest: Record<string, unknown>) => {
  const destDir = path.dirname(destPath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  fs.writeFileSync(destPath, JSON.stringify(manifest, null, 2), 'utf-8');
};

export const compileCodexTree = (rootDir: string, agentDir: string, rulesPath: string, skillsSrc?: string) => {
  compileFolder('agents', path.join(rootDir, 'codex-agents'), agentDir, rulesPath, 'codex', true);
  processFile(
    path.join(srcDir, 'SKILL.md'),
    path.join(rootDir, 'codex-skills', 'blackhole', 'SKILL.md'),
    agentDir,
    rulesPath,
    'codex',
    false,
    false,
    true
  );
  compileFolder(
    'references',
    path.join(rootDir, 'codex-skills', 'blackhole', 'references'),
    agentDir,
    rulesPath,
    'codex'
  );
  copySensitiveFilePatterns(path.join(rootDir, 'codex-skills'));
  copyBundledSkills(rootDir, 'codex-skills', skillsSrc);
};
