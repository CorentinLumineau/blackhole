import * as fs from 'fs';
import * as path from 'path';
import { escapeRegExp, walkMdFilesAbs } from './check-common.ts';
import { isArchivedDocPath } from './doc-contract.ts';
import { fencedLineMask } from './markdown-headings.ts';

/**
 * The documents whose citations must resolve: those that describe the repository as it is now. Plans and milestones
 * name files that work will create; decision records, audits, reviews and investigations describe the day they were
 * written; the generated ones repeat their source. None of those can drift, so none is judged. The hand-written files of
 * the tool folders (`.claude/`, `.github/`) are left out too: they follow the layout of their host.
 */
export const LIVING_DOCS = {
  /** Judged with everything below them, except archived paths. */
  trees: ['src', 'documentation/architecture', 'documentation/reference', 'documentation/runbooks'],
  /** Judged for the markdown files directly inside. */
  flat: ['.', 'documentation', 'e2e'],
  /** Generated, or append-only history. */
  except: ['SKILL.md', 'documentation/INDEX.md', 'documentation/reference/decision-log.md'],
} as const;

/** Cited paths that are not files of this repository, each with what it is instead. */
export const PATHS_OUTSIDE_THIS_REPO: Readonly<Record<string, string>> = {
  'documentation/README.md': 'a consumer repository may own it',
  'documentation/audits/some-audit.md': 'invented example of a hunt finding',
  'documentation/decisions/ADR-014-new-approach.md': 'invented example of a hunt finding',
  'documentation/plans/roadmap.md': 'example value of a consumer setting',
  'documentation/reference/journeys.md': 'instantiated from a template in a consumer repository',
  'documentation/schema/doc-contract.json': 'a consumer repository may override the bundled contract there',
  'schemas/doc-contract.json': 'relative to the root of the mercure plugin',
  'scripts/gh-budget.sh': 'a consumer repository may own it',
  'scripts/lib/sync.ts': 'invented example of a hunt finding',
  'src/components/': 'frontend signal looked for in a consumer repository',
  'src/references/hunt/legacy-kind.md': 'invented example of a hunt finding',
};

const ROOTS = ['src', 'scripts', 'documentation', 'e2e', 'templates', 'fixtures', 'schemas', 'workflows', '.github'];
const ROOT_PATTERN = `(?:${ROOTS.map(escapeRegExp).join('|')})/`;
const CITATION_RE = new RegExp(`\`(${ROOT_PATTERN}[^\`\\s]*)\`(?: \`([A-Za-z_$][\\w$]*)(?:\\(\\))?\`)?`, 'g');
/** The direct form read backwards: a name, then its file in parentheses. */
const REVERSE_CITATION_RE = new RegExp(`\`([A-Za-z_$][\\w$]*)(?:\\(\\))?\` \\(\`(${ROOT_PATTERN}[^\`\\s]*)\`\\)`, 'g');
const IN_ROOT_RE = new RegExp(`^${ROOT_PATTERN}`);
const PLACEHOLDER_RE = /[*<>{}$]|\.\.\.|…|X\.Y\.Z|\bN+\b/;

export interface Citation {
  line: number;
  path: string;
  symbol?: string;
}

/** Source files whose declarations can be read with `declares`. */
const CODE_RE = /\.[cm]?[jt]sx?$/;

/** The script right after a runner, its `run` or `test` and their flags. A package script name in that place is no file. */
const RUN_SCRIPT_RE = /^\s*(?:bun|bash|sh|node)\s+(?:(?:run|test|--cwd(?:=|\s+)(?:<[^>]+>|[^\s<-]\S*)|-(?!-cwd[=\s])\S*)\s+)*(\S+\.(?:ts|mjs|js|sh))(?:\s|$)/;

/**
 * The scripts that the backticked commands of a line execute. Nothing else in a command is read: its other arguments and
 * the scripts of any other runner may name files of a consumer repository, and so may `./` paths. Commands in fenced
 * blocks are not read either.
 */
const commandScripts = (text: string): string[] =>
  [...text.matchAll(/`([^`]+)`/g)]
    .flatMap(([, span]) => span.split(/&&|\|\|?|;/))
    .flatMap((command) => command.replace(/["']/g, '').match(RUN_SCRIPT_RE)?.[1] ?? [])
    // The plugin root is this repository.
    .map((script) => script.replace(/^\$(?:\{(?:CLAUDE|BLACKHOLE)_PLUGIN_ROOT\}|(?:CLAUDE|BLACKHOLE)_PLUGIN_ROOT)\//, ''))
    .filter((script) => IN_ROOT_RE.test(script));

/**
 * Every backticked repository path outside fenced blocks, and the script a backticked command runs. `` `file.ts` `name` ``
 * and `` `name` (`file.ts`) `` also cite the symbol.
 */
export const extractCitations = (content: string): Citation[] => {
  const lines = content.split('\n');
  const fenced = fencedLineMask(lines);
  const citationsOf = (text: string): Omit<Citation, 'line'>[] => [
    ...[...text.matchAll(CITATION_RE)].map((m) => ({ path: m[1], symbol: m[2] })),
    ...[...text.matchAll(REVERSE_CITATION_RE)].map((m) => ({ path: m[2], symbol: m[1] })),
    ...commandScripts(text).map((script) => ({ path: script })),
  ];
  return lines.flatMap((text, i) =>
    fenced[i]
      ? []
      : citationsOf(text)
          .filter((c) => !PLACEHOLDER_RE.test(c.path))
          .map((c) => ({ ...c, line: i + 1, path: c.path.replace(/(?:::|#|:\d).*$/, '').replace(/[.,;:)]+$/, '') })),
  );
};

/**
 * Whether `source` declares `name`. It need not export it: a document may point at an internal function. `type` alone
 * also starts a line of a multi-line import, so it declares only with a `=` or a `<` after the name.
 */
export const declares = (source: string, name: string): boolean =>
  new RegExp(`^\\s*(?:(?:export|default|declare|async|abstract)\\s+)*(?:function\\*?|const|let|var|class|interface|enum|type(?=\\s+[\\w$]+\\s*[=<]))\\s+${escapeRegExp(name)}(?![\\w$])`, 'm').test(source);

export const livingDocs = (repoRoot: string): string[] => {
  const toRel = (abs: string): string => path.relative(repoRoot, abs).split(path.sep).join('/');
  const flat = LIVING_DOCS.flat.flatMap((dir) => {
    const abs = path.join(repoRoot, dir);
    return fs.existsSync(abs) ? fs.readdirSync(abs).filter((f) => f.endsWith('.md')).map((f) => path.join(abs, f)) : [];
  });
  const except: readonly string[] = LIVING_DOCS.except;
  return [...flat, ...LIVING_DOCS.trees.flatMap((dir) => walkMdFilesAbs(path.join(repoRoot, dir)))]
    .map(toRel)
    .filter((rel) => !except.includes(rel) && !isArchivedDocPath(rel));
};

/** One finding per citation in a living document that does not resolve, and per `foreign` entry that is not needed. */
export const findUnresolvedCitations = (repoRoot: string, foreign: Readonly<Record<string, string>> = PATHS_OUTSIDE_THIS_REPO): string[] => {
  const errors: string[] = [];
  const cited = new Set<string>();
  for (const doc of livingDocs(repoRoot)) {
    for (const { line, path: target, symbol } of extractCitations(fs.readFileSync(path.join(repoRoot, doc), 'utf-8'))) {
      cited.add(target);
      if (Object.hasOwn(foreign, target)) continue;
      const abs = path.join(repoRoot, target);
      if (!fs.existsSync(abs)) errors.push(`${doc}:${line}: cited path does not exist -> ${target}`);
      else if (symbol && CODE_RE.test(target) && !declares(fs.readFileSync(abs, 'utf-8'), symbol)) {
        errors.push(`${doc}:${line}: ${target} does not declare ${symbol}`);
      }
    }
  }
  for (const target of Object.keys(foreign)) {
    if (!cited.has(target)) errors.push(`PATHS_OUTSIDE_THIS_REPO: no living document cites ${target}, remove the entry`);
    else if (fs.existsSync(path.join(repoRoot, target))) errors.push(`PATHS_OUTSIDE_THIS_REPO: ${target} exists here, remove the entry`);
  }
  // A line may cite one file in two forms.
  return [...new Set(errors)];
};
