import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { root, templatesDir } from './paths.ts';
import { DEFAULT_PLUGIN_ROOT_SHELL_EXPR, finalizePluginRuntimeBundle } from './plugin-runtime.ts';

export const MINIMAL_ROOT_NOTE =
  '\nPaths that start with `${BLACKHOLE_PLUGIN_ROOT}` mean this install directory (the directory that holds this `SKILL.md`). ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` to it so every `bun run "${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/...` ' +
  'command resolves to the bundled scripts. This tree ships no hooks: run each script by hand.\n';

const TEMPLATE_LINK_TARGET_RE = /\]\(\$\{BLACKHOLE_PLUGIN_ROOT:-\.\}\/(templates\/[^)\s]+)\)/g;

/** Where the minimal tree ships the sensitive-filename pattern data. A `hooks/` directory is forbidden
 * in this tree, so it sits under `templates/`; the staging gate prose is pointed here. */
export const MINIMAL_PATTERNS_REL = 'templates/patterns/file-patterns.json';
export const MINIMAL_PATTERNS_CITED = `\${BLACKHOLE_PLUGIN_ROOT}/${MINIMAL_PATTERNS_REL}`;

const PATTERN_CITATIONS = ['/hooks/patterns/file-patterns.json', 'templates/hooks/pretooluse/patterns/file-patterns.json'] as const;

/** Copies the pattern data into the tree and rewrites both candidate paths the staging gate prose
 * names to the shipped copy, so the gate resolves without a hooks directory. */
const shipSensitivePatterns = (destRoot: string, repoRoot: string): void => {
  const src = path.join(repoRoot === root ? templatesDir : path.join(repoRoot, 'templates'), 'hooks', 'pretooluse', 'patterns', 'file-patterns.json');
  const dest = path.join(destRoot, MINIMAL_PATTERNS_REL);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  for (const file of walkFilesAbs(destRoot)) {
    if (!file.endsWith('.md')) continue;
    const before = fs.readFileSync(file, 'utf-8');
    const after = PATTERN_CITATIONS.reduce((text, cited) => text.replaceAll(`\`${cited}\``, `\`${MINIMAL_PATTERNS_CITED}\``), before);
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** In the flat minimal tree a markdown link target `${BLACKHOLE_PLUGIN_ROOT:-.}/templates/x` (what the
 * bundled-template rewrite makes of a bare `templates/x` link) is a dead link; point it at the file relatively. */
const relativizeBundledTemplateLinks = (destRoot: string): void => {
  for (const file of walkFilesAbs(destRoot)) {
    if (!file.endsWith('.md')) continue;
    const before = fs.readFileSync(file, 'utf-8');
    const after = before.replace(TEMPLATE_LINK_TARGET_RE, (_m, rel: string) => {
      const target = path.relative(path.dirname(file), path.join(destRoot, rel)).split(path.sep).join('/');
      return `](${target.startsWith('.') ? target : `./${target}`})`;
    });
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** Finalizes `plugins/blackhole-minimal/`: bundles scripts and templates, rewrites invocations. Ships no hooks, so no file-patterns.json. */
export const finalizeMinimalBundle = (destRoot: string, repoRoot: string = root): void => {
  finalizePluginRuntimeBundle({
    destRoot,
    shellExpr: DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-.}',
    skillPath: path.join(destRoot, 'SKILL.md'),
    skillNote: MINIMAL_ROOT_NOTE,
  });
  relativizeBundledTemplateLinks(destRoot);
  shipSensitivePatterns(destRoot, repoRoot);
};
