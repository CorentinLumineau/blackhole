import * as fs from 'fs';
import * as path from 'path';

const IMPORT_META_PATH_RE = /path\.(?:join|resolve)\(\s*import\.meta\.dir(?:name)?\s*((?:,\s*['"][^'"]*['"]\s*)+),?\s*\)/g;

/** Files a shipped script reads by an `import.meta`-relative literal path that the source repo has and
 * the bundle lacks. */
export const importMetaReadErrors = (destRoot: string, label: string, repoRoot: string, scripts: string[]): string[] =>
  scripts.flatMap((script) =>
    [...fs.readFileSync(path.join(repoRoot, script), 'utf-8').matchAll(IMPORT_META_PATH_RE)].flatMap((match) => {
      const segments = [...match[1].matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]);
      const source = path.resolve(repoRoot, path.dirname(script), ...segments);
      const rel = path.relative(repoRoot, source).split(path.sep).join('/');
      if (!fs.existsSync(source) || !fs.statSync(source).isFile() || fs.existsSync(path.join(destRoot, rel))) return [];
      return [`${label}: ${script} reads ${rel}, which the bundle lacks`];
    }),
  );
