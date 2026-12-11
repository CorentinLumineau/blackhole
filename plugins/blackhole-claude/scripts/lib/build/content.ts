import * as fs from 'fs';
import * as path from 'path';
import { INSTRUCTIONS_MARKER } from '../../tree-shape.ts';
import { walkFilesAbs } from '../fs.ts';
import { stripClaudeOnlyAgentFrontmatter } from './agent-frontmatter.ts';
import { BUILD_INPUT_ONLY_DIRS, INCLUDE_MARKER_SITES, PLATFORM_TARGETS, type Target } from './facts.ts';
import { rewriteRelativeMarkdownLinks } from './links.ts';
import { root, srcDir } from './paths.ts';

// ADR-034: {{INCLUDE:<dir>/*}} build-time include marker. `<dir>` is resolved relative to
// `srcDir` (src/) — the same anchor `BUILD_INPUT_ONLY_DIRS` declares its entries against, so
// expandIncludes and compileFolder's exclusion below never need two different path conventions.
// `<`/`>` excluded from the captured group: real directory names never contain them, and this
// keeps a doc's own illustrative `{{INCLUDE:<dir>/*}}` placeholder text (e.g.
// blackhole-vcodes.md's own V-INCLUDE-01 row, itself a compiled src/references/*.md file) from
// being mistaken for a real marker. Exported so build-input-dirs.check.ts's independent scan
// (V-INCLUDE-01 leg B) shares this exact pattern rather than maintaining a second copy (V-DRY-01).
export const INCLUDE_MARKER = /\{\{INCLUDE:([^}<>]+?)\/\*\}\}/g;

// A module's own YAML frontmatter is module metadata for the checks that read the directory
// (`vcodes:`/`section:`), never prose the compiled agent should carry: inlined verbatim it would
// render mid-document as a stray horizontal rule plus key/value noise. `parseMdFrontmatter`
// returns `{frontmatter: '', body: content}` for a module with none, so a frontmatter-less module
// is inlined byte-identically — the pre-existing behavior.
const moduleBody = (raw: string): string => parseMdFrontmatter(raw).body;

// Expands every {{INCLUDE:<dir>/*}} marker in `content` by inlining the .md files under
// `srcDir/<dir>` in lexical filename order (ADR-034 Decision point 5 — append-only NN- prefixed
// module numbering sorts correctly as plain strings), each stripped of its own frontmatter
// (`moduleBody`). `extraSources`, when passed, accumulates
// each inlined file's src/-relative path in expansion order so processFile can extend the
// generated-footer marker with every real input (ADR-034 "Provenance" — no compiled file may
// under-report its inputs). Fails loudly (thrown error) rather than expanding to an empty string
// when the named directory is missing or has zero .md files — a silent empty expansion would
// delete an agent's compiled content behind a green build.
//
// ADR-039 (issue #882): expansion is scoped to a declared marker site — `content` is returned
// unchanged, marker(s) and all, unless `srcPath` resolves (repo-root-relative, POSIX) to an
// entry in `siteList`. This is what makes a real directory name in an illustrative doc comment
// (e.g. facts.ts's own prose, or a doc under documentation/) inert prose rather than a directive:
// before this gate, `read()`'s unconditional call meant *any* file `read()` reached was a
// potential expansion site. `siteList` defaults to the production INCLUDE_MARKER_SITES fact; the
// parameter exists only so scripts/build.test.ts's ADR-034 T1 fixtures — which exercise this
// primitive against a throwaway shell path outside the two real sites — can declare their own
// fixture site without mutating the production fact (mirrors `extraSources`'s own
// test-injectable-with-production-default convention on this same function).
export const expandIncludes = (
  content: string,
  srcPath: string,
  extraSources: string[] = [],
  siteList: string[] = INCLUDE_MARKER_SITES
): string => {
  const relToRoot = path.relative(root, srcPath).split(path.sep).join('/');
  if (!siteList.includes(relToRoot)) return content;

  return content.replace(INCLUDE_MARKER, (_match, dirRel: string) => {
    const dirAbs = path.join(srcDir, dirRel);
    const files = fs.existsSync(dirAbs)
      ? walkFilesAbs(dirAbs).filter((f) => f.endsWith('.md')).sort()
      : [];
    if (files.length === 0) {
      throw new Error(
        `expandIncludes: {{INCLUDE:${dirRel}/*}} in ${path.relative(root, srcPath)} names a directory that does not exist or has zero .md files: ${dirRel}`
      );
    }
    for (const f of files) extraSources.push(path.relative(root, f).split(path.sep).join('/'));
    return files.map((f) => moduleBody(fs.readFileSync(f, 'utf-8'))).join('\n');
  });
};

// Strip Cursor-only MDC frontmatter (--- globs: / alwaysApply: ---) for non-Cursor targets.
// The frontmatter block is kept as-is for Cursor; for Claude/Gemini/Codex/skills.sh agents it is
// preserved (YAML name/description). Rules still strip, since those platforms reject MDC metadata.
const stripCursorFrontmatter = (content: string): string => {
  return content.replace(/^---\n(?:.*\n)*?---\n\n?/, '');
};

// Parse YAML frontmatter from markdown — body is everything after the first closing --- only.
export const parseMdFrontmatter = (content: string): { frontmatter: string; body: string } => {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { frontmatter: '', body: content };
  return { frontmatter: match[1], body: match[2] };
};

export const parseFrontmatterFields = (fmContent: string): Record<string, string> => {
  const fm: Record<string, string> = {};
  for (const line of fmContent.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.substring(0, colonIdx).trim();
    const val = line.substring(colonIdx + 1).trim();
    if (key) fm[key] = val;
  }
  return fm;
};

export const parseDisallowedTools = (fm: Record<string, string>): string[] => {
  if (!fm.disallowedTools) return [];
  const m = fm.disallowedTools.match(/\[(.*)\]/);
  if (!m || !m[1].trim()) return [];
  return m[1].split(',').map((t) => t.trim()).filter(Boolean);
};

export const serializeCodexAgentYaml = (fm: Record<string, string>, bodyContent: string): string => {
  const tools = parseDisallowedTools(fm);
  let yaml = '';
  yaml += `name: ${fm.name || ''}\n`;
  yaml += `description: ${fm.description || ''}\n`;
  if (fm.model) yaml += `model: ${fm.model}\n`;
  yaml += `permissionMode: ${fm.permissionMode || ''}\n`;
  if (tools.length > 0) {
    yaml += `disallowedTools:\n`;
    for (const tool of tools) yaml += `  - ${tool}\n`;
  } else {
    yaml += `disallowedTools: []\n`;
  }
  const indentedBody = bodyContent
    .split('\n')
    .map((line) => (line ? `  ${line}` : ''))
    .join('\n');
  yaml += `${INSTRUCTIONS_MARKER}\n${indentedBody}\n`;
  return yaml;
};

export const buildCodexAgentYaml = (
  sourceContent: string,
  agentDir: string,
  rulesPath: string
): string => {
  const { frontmatter, body } = parseMdFrontmatter(stripClaudeOnlyAgentFrontmatter(sourceContent));
  const fm = parseFrontmatterFields(frontmatter);
  let bodyContent = applyPlatformConditionals(body, 'codex');
  bodyContent = compileContent(bodyContent, agentDir, rulesPath, 'codex');
  return serializeCodexAgentYaml(fm, bodyContent.trim());
};

// Enrich Cursor MDC frontmatter with glob patterns so the rule auto-applies on matching files.
const enrichVcodesMdcGlobs = (content: string): string => {
  return content.replace(
    'globs:\nalwaysApply: false',
    'globs: ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx", "**/*.go", "**/*.py", "**/*.rs", "**/*.java", "**/*.c", "**/*.cpp", "**/*.cs"]\nalwaysApply: false'
  );
};

// Strip platform-conditional blocks: {{#cursor}}...{{/cursor}} etc.
// Keeps only the block matching the current compile target.
export const applyPlatformConditionals = (content: string, target: Target): string => {
  const active = target === 'skills' ? 'skills' : target;
  let res = content;
  for (const platform of PLATFORM_TARGETS) {
    if (platform !== active) {
      res = res.replace(new RegExp(`\\{\\{#${platform}\\}\\}[\\s\\S]*?\\{\\{/${platform}\\}\\}\\n?`, 'g'), '');
    }
  }
  res = res.replace(new RegExp(`\\{\\{#${active}\\}\\}`, 'g'), '');
  res = res.replace(new RegExp(`\\{\\{/${active}\\}\\}\\n?`, 'g'), '');
  return res;
};

export const compileContent = (
  content: string,
  agentDir: string,
  rulesPath: string,
  target: Target,
  isAgent = false
): string => {
  let res = content;
  if (target === 'codex') {
    res = res.replaceAll('{{AGENT_DIR}}/skills/blackhole/', 'codex-skills/blackhole/');
  }
  if (agentDir === '') {
    if (target === 'skills' && isAgent) {
      // skills.sh root agents: cite the skills/blackhole/ tree (not flat references/)
      res = res.replaceAll('{{AGENT_DIR}}/skills/blackhole/', 'skills/blackhole/');
      res = res.replaceAll('{{AGENT_DIR}}', '');
    } else {
      // skills.sh root layout: flat references/ at repo root
      res = res.replaceAll('{{AGENT_DIR}}/skills/blackhole/', '');
      res = res.replaceAll('{{AGENT_DIR}}', '');
    }
  } else {
    res = res.replaceAll('{{AGENT_DIR}}', agentDir);
  }
  res = res.replaceAll('{{VCODES_PATH}}', rulesPath);
  if (target === 'skills' && agentDir !== '') {
    res = res.replaceAll('skills/blackhole/skills/blackhole/', 'skills/blackhole/');
  }
  return res;
};

// Footer-appended "generated, do not hand-edit" marker — never a header, since a header would
// break parseMdFrontmatter()'s requirement that frontmatter start at byte 0 of the file.
// `extraSources` (ADR-034) names every {{INCLUDE:<dir>/*}}-inlined module path, so a compiled
// file with build-time-composed content never under-reports its real inputs. Defaults to `[]`,
// which reproduces today's exact marker string byte-for-byte — every pre-#719 call site is
// unaffected.
export const generatedMarkerLine = (
  relSrcPath: string,
  style: 'html' | 'yaml',
  extraSources: string[] = []
): string => {
  const sourcesText = extraSources.length ? ` (includes: ${extraSources.join(', ')})` : '';
  const text = `GENERATED by scripts/build.ts from ${relSrcPath}${sourcesText} — do not hand-edit`;
  return style === 'yaml' ? `# ${text}` : `<!-- ${text} -->`;
};

export const processFile = (
  srcPath: string,
  destPath: string,
  agentDir: string,
  rulesPath: string,
  target: Target,
  isVcodesMdc = false,
  isAgent = false,
  isSkill = false,
  isolatedBundleRoot?: string
) => {
  const extraSources: string[] = [];
  const originalContent = expandIncludes(fs.readFileSync(srcPath, 'utf-8'), srcPath, extraSources);
  const relSrcPath = path.relative(root, srcPath).split(path.sep).join('/');

  const destDir = path.dirname(destPath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  // Codex agents: parse frontmatter from original source; compile body only
  if (isAgent && target === 'codex') {
    const yaml = buildCodexAgentYaml(originalContent, agentDir, rulesPath);
    const markedYaml = `${yaml}\n${generatedMarkerLine(relSrcPath, 'yaml', extraSources)}\n`;
    fs.writeFileSync(destPath, markedYaml, 'utf-8');
    return;
  }

  let content = isAgent && target !== 'claude' ? stripClaudeOnlyAgentFrontmatter(originalContent) : originalContent;

  if (target === 'cursor') {
    // Cursor: enrich vcodes .mdc with glob patterns
    if (isVcodesMdc) {
      content = enrichVcodesMdcGlobs(content);
    }
  } else if ((isAgent && (target === 'claude' || target === 'gemini' || target === 'codex' || target === 'skills')) || path.basename(srcPath) === 'SKILL.md') {
    // Claude/Gemini/Codex/skills.sh agents: preserve YAML frontmatter (name, description, …)
    // — do not strip; Codex serializes frontmatter into YAML separately
  } else if (target === 'codex' && isSkill) {
    // Codex skill: preserve skill frontmatter (disable-model-invocation, name, description)
  } else {
    // Claude rules / skills.sh / Gemini rules: strip Cursor-only MDC frontmatter entirely
    content = stripCursorFrontmatter(content);
  }

  content = applyPlatformConditionals(content, target);
  const compiled = rewriteRelativeMarkdownLinks(
    compileContent(content, agentDir, rulesPath, target, isAgent),
    srcPath,
    destPath,
    isolatedBundleRoot ? { isolatedBundleRoot } : undefined
  );
  const separator = compiled.endsWith('\n') ? '' : '\n';
  const marked = `${compiled}${separator}${generatedMarkerLine(relSrcPath, 'html', extraSources)}\n`;
  fs.writeFileSync(destPath, marked, 'utf-8');
};

// ADR-034: true when `srcPath` (absolute) falls under a declared BUILD_INPUT_ONLY_DIRS entry —
// compared relative to `srcDir`, the same anchor expandIncludes resolves a marker's <dir>
// against, so a declared entry means the same directory to both sides of the primitive.
const isBuildInputOnlyPath = (srcPath: string): boolean => {
  const relToSrcRoot = path.relative(srcDir, srcPath).split(path.sep).join('/');
  return BUILD_INPUT_ONLY_DIRS.some(
    (dir) => relToSrcRoot === dir || relToSrcRoot.startsWith(`${dir}/`)
  );
};

// ADR-007 R6: recurses via the one shared tree-walker (scripts/lib/fs.ts) instead of a local
// readdirSync/stat recursion — after this migration, zero recursive directory walkers remain
// outside scripts/lib/fs.ts (V-INT-02).
export const compileFolder = (srcSub: string, destParent: string, agentDir: string, rulesPath: string, target: Target, isAgent = false, isolatedBundleRoot?: string) => {
  const fullSrc = path.join(srcDir, srcSub);
  if (!fs.existsSync(fullSrc)) return;
  for (const srcPath of walkFilesAbs(fullSrc)) {
    // ADR-034: build-input-only dirs are consumed only via {{INCLUDE:<dir>/*}}, never mirrored.
    if (isBuildInputOnlyPath(srcPath)) continue;
    const relFile = path.relative(fullSrc, srcPath);
    const destFile = (isAgent && target === 'codex' && relFile.endsWith('.md')) ? relFile.replace(/\.md$/, '.yaml') : relFile;
    processFile(srcPath, path.join(destParent, destFile), agentDir, rulesPath, target, false, isAgent, false, isolatedBundleRoot);
  }
};
