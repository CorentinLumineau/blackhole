import ts from 'typescript';
import { parseFlags } from './argv-flags.ts';
import { BASELINE_FILE, FLOOR_CONFIG } from './improvement-loop/diff-guard.ts';
import { gitIo, type GitIo } from './improvement-loop/git-io.ts';
import { filesFromNameStatus, isTestPath } from './merge-gate/merge-risk.ts';

/**
 * A new lint starts empty: a change that adds a check may not add the violations it already accepts. The rule goes by
 * name, so it sees baseline files and the lists named like one; a list with another name is for the reviewer.
 */
const LIST_NAME = /(?:^|_)(?:BASELINE|ALLOWLIST|EXEMPTIONS|EXEMPT_(?:REL_)?(?:PATHS|FILES)|GRANDFATHERED|DIVERGENCES)$/;
const CODE_FILE = /^scripts\/.*\.[cm]?[jt]s$/;
/** Seed data of the end-to-end scenarios, which is no baseline of this repository. */
const SEED_DIR = 'e2e/scenarios/';
/** Keys that describe a baseline. Everything under another key is an entry or holds some. */
const ABOUT_KEYS = new Set(['$schema', 'version', 'schema_version', 'note', 'description', 'comment', 'meta']);
/** The numbers of these files are scores to keep, not counts of accepted violations. */
const isScoreFile = (file: string): boolean => FLOOR_CONFIG.test(file) || /(?:^|[/-])score-baseline\.json$/.test(file);

/** Whether a value below the top of a baseline accepts anything: any value does, except zero, `false` and an empty collection. */
const isEntry = (value: unknown, numbersAreScores: boolean): boolean => {
  if (typeof value === 'number') return value !== 0 && !numbersAreScores;
  if (value === null || typeof value !== 'object') return value !== false;
  return acceptsAny(value, numbersAreScores);
};

const acceptsAny = (value: unknown, numbersAreScores = false): boolean => {
  if (Array.isArray(value)) return value.length > 0;
  if (value === null || typeof value !== 'object') return typeof value === 'number' && isEntry(value, numbersAreScores);
  return Object.entries(value).some(([key, v]) => !ABOUT_KEYS.has(key) && isEntry(v, numbersAreScores));
};

export const isSeededBaselineFile = (file: string, content: string): boolean => {
  if (file.endsWith('.txt')) return content.split('\n').some((l) => l.trim() && !/^\s*(?:#|\/\/)/.test(l));
  return acceptsAny(file.endsWith('.json') ? JSON.parse(content) : Bun.YAML.parse(content), isScoreFile(file));
};

/** The value `node` writes out, following names declared in the same file; `undefined` when only running it would tell. */
const literalValue = (node: ts.Expression, names: ReadonlyMap<string, ts.Expression>, seen: readonly string[] = []): unknown => {
  const read = (n: ts.Expression): unknown => literalValue(n, names, seen);
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return read(node.expression);
  if (ts.isIdentifier(node)) {
    const declared = seen.includes(node.text) ? undefined : names.get(node.text);
    return declared && literalValue(declared, names, [...seen, node.text]);
  }
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) return [...node.elements];
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(
      node.properties.map((p, i) => [p.name && 'text' in p.name ? p.name.text : `#${i}`, ts.isPropertyAssignment(p) ? read(p.initializer) : undefined]),
    );
  }
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  // new Set([...]), Object.freeze([...]), [...].map(...): the list is the argument or what the method is called on.
  const parts = [ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : undefined, node.arguments?.[0]];
  const collections = parts.map((part) => part && read(part)).filter((value) => typeof value === 'object');
  return collections.find((value) => acceptsAny(value)) ?? collections[0];
};

/** Every list `source` declares under a baseline name, with whether it starts filled. */
export const declaredLists = (source: string): Map<string, boolean> => {
  const names = new Map<string, ts.Expression>();
  const declared: [string, ts.Expression][] = [];
  const visit = (node: ts.Node): void => {
    const isVariable = ts.isVariableDeclaration(node);
    if ((isVariable || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && ts.isIdentifier(node.name) && node.initializer) {
      if (isVariable) names.set(node.name.text, node.initializer);
      if (LIST_NAME.test(node.name.text)) declared.push([node.name.text, node.initializer]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest));
  const lists = new Map<string, boolean>();
  for (const [name, value] of declared) lists.set(name, lists.get(name) || acceptsAny(literalValue(value, names)));
  return lists;
};

/** One finding per baseline the change adds with entries in it. A renamed file and a moved list are not new. */
export const findSeededBaselines = (io: Pick<GitIo, 'nameStatus' | 'read'>): string[] => {
  const files = filesFromNameStatus(io.nameStatus());
  const isJudgedFile = (file: string): boolean => BASELINE_FILE.test(file) && !file.startsWith(SEED_DIR);
  const seededFiles = files
    .filter((f) => f.status !== 'D' && f.status !== 'M' && isJudgedFile(f.path) && !(f.previousPath && isJudgedFile(f.previousPath)))
    .flatMap(({ path }) => {
      try {
        return isSeededBaselineFile(path, io.read('head', path)) ? [`${path}: a new baseline must start empty (settings go under "meta")`] : [];
      } catch (error) {
        return [`${path}: cannot be read as a baseline: ${error instanceof Error ? error.message : String(error)}`];
      }
    });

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
