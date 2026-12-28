import path from 'node:path';

// Pure glob, brace-expansion, and segment-overlap matching for declared touch_paths.

// A bracket is no wildcard: a plan names dynamic routes such as `app/[id]/page.tsx`. In a config it may also be a character
// class, and nothing tells the two apart, so a match by either reading counts: a wrong yes only delays an issue.
const WILDCARD = /[*?{]/;
const BRACE_GROUP = /\{([^{}]*,[^{}]*)\}/;
/** Brace groups multiply: past this many spellings a glob is not compared. */
const MAX_SPELLINGS = 256;

const globMatches = (glob: string, file: string): boolean =>
  new Bun.Glob(glob).match(file) || (glob.includes('[') && new Bun.Glob(glob.replace(/[[\]]/g, '\\$&')).match(file));

const stripLeadingPath = (value: string): string => value.replace(/^(?:\.?\/+)+/, '');

export const staticPrefix = (glob: string): string => {
  const clean = stripLeadingPath(glob);
  const cut = clean.search(WILDCARD);
  return (cut === -1 ? clean : clean.slice(0, cut)).replace(/\/+$/, '');
};

const hasWildcard = (glob: string): boolean => WILDCARD.test(glob);

/** Broad = a wildcard with at most one literal path segment before it (`**`, `*.md`, `src/**`). */
export const isBroad = (glob: string): boolean =>
  hasWildcard(glob) && !staticPrefix(glob).includes('/');

/** The directories before the first wildcard, or before the file name. */
const literalDir = (glob: string): string => /^[^*?[{]*\//.exec(glob)?.[0].slice(0, -1) ?? '';
const contains = (dir: string, target: string): boolean => dir === '' || dir === target || target.startsWith(`${dir}/`);
const looksLikeFile = (target: string): boolean => /[^/]\.[^/.]+$/.test(target);
const normalizePath = (name: string): string =>
  path.posix.normalize(name).replace(/^\/+|\/+$/g, '').replace(/^\.$/, '').toLowerCase();

/**
 * Whether a declared path can reach a file that `glob` matches. It says yes when it cannot tell: a pattern or a directory
 * reaches the glob when the literal directories of either lie inside the other. A glob that names a directory means all of
 * it, and case is not looked at, since a disk may ignore it.
 */
export const mayTouch = (declared: string, pattern: string): boolean => {
  const [file, glob] = [normalizePath(declared), normalizePath(pattern)];
  const zone = literalDir(glob);
  if (hasWildcard(file) || !looksLikeFile(file)) {
    const from = hasWildcard(file) ? literalDir(file) : file;
    return contains(from, zone) || contains(zone, from);
  }
  return [glob, `${glob}/**`].some((g) => globMatches(g, file)) || contains(file, zone);
};

/** A path that names one file, not a pattern or a directory. */
export const isFilePath = (declared: string): boolean => !hasWildcard(declared) && looksLikeFile(declared);

/** True when every path is one somebody narrowed: none is a config default (`default_touch_paths`) or broad, and there is at least one. */
export const narrowPaths = (paths: string[], defaults: string[] = []): boolean => {
  const normalizedDefaults = new Set(defaults.map(stripLeadingPath));
  return paths.length > 0 && paths.every((g) => !normalizedDefaults.has(stripLeadingPath(g)) && !isBroad(g));
};

/** Every alternative of a glob's brace groups; null when there are too many to compare. */
export const expandBraces = (glob: string): string[] | null => {
  const seen = new Set([glob]);
  // A Set's iteration also visits what is added during it.
  for (const spelling of seen) {
    const group = BRACE_GROUP.exec(spelling);
    if (!group) continue;
    for (const alt of group[1].split(',')) {
      seen.add(spelling.slice(0, group.index) + alt + spelling.slice(group.index + group[0].length));
    }
    if (seen.size > MAX_SPELLINGS) return null;
  }
  return [...seen].filter((s) => !BRACE_GROUP.test(s));
};

const wildcardsMeet = (a: string, b: string): boolean => {
  const head = (s: string): string => s.slice(0, s.search(/[*?{[]/));
  const tail = (s: string): string => s.split(/[*?}\]]/).at(-1)!;
  return (head(a).startsWith(head(b)) || head(b).startsWith(head(a)))
    && (tail(a).endsWith(tail(b)) || tail(b).endsWith(tail(a)));
};

/** Whether one path segment can stand for both. Two patterns are apart only when their literal heads or tails differ. */
export const segmentsMeet = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [wa, wb] = [hasWildcard(a), hasWildcard(b)];
  if (!wa && !wb) return globMatches(a, b) || globMatches(b, a);
  if (!wa) return globMatches(b, a);
  if (!wb) return globMatches(a, b);
  return wildcardsMeet(a, b);
};

const prefixlessPathsMeet = (a: string, b: string): boolean => {
  const [root, other] = staticPrefix(a) === '' ? [a, b] : [b, a];
  return !hasWildcard(other) && root !== '**' && globMatches(root, other);
};

/** Whether two brace-free globs can reach one file. A path that ends first names a directory, so all of it. */
export const pathsMeet = (a: string, b: string): boolean => {
  const [na, nb] = [stripLeadingPath(a), stripLeadingPath(b)];
  if (na === nb) return true;
  // A pattern with no literal head reaches only a named file it matches; a bare `**` says nothing.
  if (staticPrefix(na) === '' || staticPrefix(nb) === '') return prefixlessPathsMeet(na, nb);
  const [sa, sb] = [na, nb].map((g) => g.replace(/\/+$/g, '').split('/'));
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    if (sa[i] === '**' || sb[i] === '**') return true;
    if (!segmentsMeet(sa[i], sb[i])) return false;
  }
  return true;
};

/** Overlap between two glob lists, segment by segment; used only when no concrete files are known. */
export const touchPathsOverlap = (a: string[], b: string[]): boolean => {
  const [left, right] = [a.map(expandBraces), b.map(expandBraces)];
  // A glob too large to compare counts as overlapping: a wrong yes only delays an issue.
  if (left.includes(null) || right.includes(null)) return a.length > 0 && b.length > 0;
  const spellings = right.flat() as string[];
  return (left.flat() as string[]).some((ga) => spellings.some((gb) => pathsMeet(ga, gb)));
};

const namedPathMatchesFile = (named: string, file: string): boolean =>
  file === named
  || file.startsWith(`${named}/`)
  || (named.includes('[') && [named, `${named}/**`].some((n) => globMatches(n, file)));

/** True when any of `globs` matches any concrete file path. A path without a wildcard may name a directory: it covers every file below it. */
export const globsMatchFiles = (globs: string[], files: string[]): boolean => {
  const normalizedFiles = files.map(stripLeadingPath);
  return globs.some((raw) => {
    const g = stripLeadingPath(raw);
    if (!hasWildcard(g)) {
      const named = g.replace(/\/+$/, '');
      return normalizedFiles.some((f) => namedPathMatchesFile(named, f));
    }
    return normalizedFiles.some((f) => globMatches(g, f));
  });
};
