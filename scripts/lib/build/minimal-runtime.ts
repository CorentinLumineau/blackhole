import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { root } from './paths.ts';
import { DEFAULT_PLUGIN_ROOT_SHELL_EXPR, finalizePluginRuntimeBundle } from './plugin-runtime.ts';

export const MINIMAL_ROOT_NOTE =
  '\nPaths that start with `${BLACKHOLE_PLUGIN_ROOT}` mean this install directory (the directory that holds this `SKILL.md`). ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` to it so every `bun run "${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/...` ' +
  'command resolves to the bundled scripts. This tree ships no hooks: run each script by hand.\n';

const TEMPLATE_LINK_TARGET_RE = /\]\(\$\{BLACKHOLE_PLUGIN_ROOT:-\.\}\/(templates\/[^)\s]+)\)/g;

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
};
