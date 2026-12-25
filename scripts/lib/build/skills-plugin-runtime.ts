import * as fs from 'fs';
import * as path from 'path';
import { rewritableFiles, unrewrittenTemplatePathErrors } from './bundled-templates.ts';
import { root, SKILLS_PLUGIN_ROOT_TOKEN } from './paths.ts';
import { injectSkillRootNote, rewriteDirScriptInvocations } from './plugin-runtime.ts';
import { unrewrittenInvocationErrorsForDir } from './plugin-runtime-checks.ts';

// skills.sh / Unharnessed root-tree constants, finalizer, and parity validator (mirroring
// `claude-plugin-runtime.ts`, `antigravity-plugin-runtime.ts`, and `cursor-plugin-runtime.ts`).

export const SKILLS_PLUGIN_ROOT_SHELL_EXPR = `"${SKILLS_PLUGIN_ROOT_TOKEN}"`;

/** Repo-root outputs a skills.sh (or Unharnessed) install loads. */
export const SKILLS_ROOT_TREES = ['SKILL.md', 'references', 'agents', 'rules', 'skills/blackhole'] as const;

export const SKILLS_PLUGIN_ROOT_NOTE =
  '\nScript invocations default to the project install, `.agents/skills/blackhole`. For any other install ' +
  '(`-g`, Unharnessed), export `BLACKHOLE_PLUGIN_ROOT` as the directory that holds this `SKILL.md`.\n';

/** Points the root trees' script commands at the skills.sh install directory and notes the override in SKILL.md. */
export const finalizeSkillsRootTrees = (repoRoot: string = root): void => {
  for (const tree of SKILLS_ROOT_TREES) {
    rewriteDirScriptInvocations(path.join(repoRoot, tree), SKILLS_PLUGIN_ROOT_SHELL_EXPR, SKILLS_PLUGIN_ROOT_TOKEN);
  }
  injectSkillRootNote(path.join(repoRoot, 'SKILL.md'), SKILLS_PLUGIN_ROOT_NOTE);
};

/** A `/hooks/…` path at the start of a word: a plugin-root placeholder that compiled to nothing. */
const FILESYSTEM_ROOT_HOOKS_RE = /(?<![^\s`(])\/hooks\//;

const filesystemRootHooksErrors = (target: string, label: string, repoRoot: string): string[] =>
  rewritableFiles(target).flatMap((file) =>
    fs.readFileSync(file, 'utf-8').split('\n').flatMap((line, i) =>
      FILESYSTEM_ROOT_HOOKS_RE.test(line)
        ? [`${label}: ${path.relative(repoRoot, file).split(path.sep).join('/')}:${i + 1} cites /hooks/ at the filesystem root`]
        : [],
    ),
  );

export const skillsRootInvocationErrors = (repoRoot: string = root): string[] => {
  const label = 'skills.sh root';
  return SKILLS_ROOT_TREES.flatMap((tree) => {
    const target = path.join(repoRoot, tree);
    return [
      ...unrewrittenInvocationErrorsForDir(target, label, repoRoot),
      ...unrewrittenTemplatePathErrors(target, label, repoRoot),
      ...filesystemRootHooksErrors(target, label, repoRoot),
    ];
  });
};
