import ts from 'typescript';
import { parseFlags } from './argv-flags.ts';
import { BASELINE_FILE, FLOOR_CONFIG } from './improvement-loop/diff-guard.ts';
import { gitIo, type GitIo } from './improvement-loop/git-io.ts';
import { filesFromNameStatus, isTestPath } from './merge-gate/merge-risk.ts';

/**
 * A new lint starts empty: a change that adds a check may not add the violations it already accepts. The rule goes by
 * name, so it sees baseline files and the lists named like one; a list with another name is for the reviewer.
 */
const LIST_NAME = /(?:^|_)(?:BASELINE|ALLOWLIST|EXEMPTIONS|GRANDFATHERED|DIVERGENCES)$/;
const CODE_FILE = /^scripts\/.*\.[cm]?[jt]s$/;
/** Seed data of the end-to-end scenarios, which is no baseline of this repository. */
const SEED_DIR = 'e2e/scenarios/';
const VERSION_KEYS = new Set(['version', 'schema_version']);

/** Whether a parsed baseline accepts anything: a list item, a count above zero, or a reason given for a nested key. */
const accepts = (value: unknown, numbersAreFloors: boolean, depth = 0): boolean => {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'number') return value !== 0 && !numbersAreFloors;
  // A string at the top of the file is a note about the file.
  if (typeof value === 'string') return depth > 1;
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, v]) => !VERSION_KEYS.has(key) && accepts(v, numbersAreFloors, depth + 1));
};

export const isSeededBaselineFile = (file: string, content: string): boolean => {
  if (file.endsWith('.txt')) return content.split('\n').some((l) => l.trim() && !/^\s*(?:#|\/\/)/.test(l));
  return accepts(file.endsWith('.json') ? JSON.parse(content) : Bun.YAML.parse(content), FLOOR_CONFIG.test(file));
};

const isFilled = (node: ts.Expression): boolean => {
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return isFilled(node.expression);
  // new Set([...]), new Map([...]), Object.freeze([...])
  if (ts.isNewExpression(node) || ts.isCallExpression(node)) return node.arguments?.[0] !== undefined && isFilled(node.arguments[0]);
  if (ts.isArrayLiteralExpression(node)) return node.elements.length > 0;
  return ts.isObjectLiteralExpression(node) && node.properties.length > 0;
};

/** Every list `source` declares under a baseline name, with whether it starts filled. */
export const declaredLists = (source: string): Map<string, boolean> => {
  const lists = new Map<string, boolean>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && LIST_NAME.test(node.name.text) && node.initializer) {
      lists.set(node.name.text, lists.get(node.name.text) || isFilled(node.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest));
  return lists;
};

/** One finding per baseline the change adds with entries in it. A renamed file and a moved list are not new. */
export const findSeededBaselines = (io: Pick<GitIo, 'nameStatus' | 'read'>): string[] => {
  const files = filesFromNameStatus(io.nameStatus());
  const isJudgedFile = (file: string): boolean => BASELINE_FILE.test(file) && !file.startsWith(SEED_DIR);
  const seededFiles = files
    .filter((f) => f.status !== 'D' && f.status !== 'M' && isJudgedFile(f.path) && !(f.previousPath && isJudgedFile(f.previousPath)))
    .filter((f) => isSeededBaselineFile(f.path, io.read('head', f.path)))
    .map((f) => `${f.path}: a new baseline must start empty`);

  const isCode = (file: string): boolean => CODE_FILE.test(file) && !isTestPath(file);
  // Only the changed files are read at the base: a moved list left one of them.
  const known = new Set(files.map((f) => f.previousPath ?? f.path).filter(isCode).flatMap((file) => [...declaredLists(io.read('base', file)).keys()]));
  const seededLists = files
    .filter((f) => f.status !== 'D' && isCode(f.path))
    .flatMap((f) => [...declaredLists(io.read('head', f.path))].filter(([name, filled]) => filled && !known.has(name)).map(([name]) => `${f.path}: ${name} is new and must start empty`));
  return [...seededFiles, ...seededLists];
};

if (import.meta.main) {
  const { base, 'repo-root': repoRoot } = parseFlags(process.argv.slice(2));
  if (typeof base !== 'string') {
    console.error('Usage: bun run scripts/lib/baseline-launch.ts --base <ref> [--repo-root <dir>]');
    process.exit(2);
  }
  try {
    const findings = findSeededBaselines(gitIo(typeof repoRoot === 'string' ? repoRoot : process.cwd(), base, 'HEAD'));
    for (const finding of findings) console.error(finding);
    process.exit(findings.length > 0 ? 1 : 0);
  } catch (error) {
    console.error(`could not compare with ${base}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
