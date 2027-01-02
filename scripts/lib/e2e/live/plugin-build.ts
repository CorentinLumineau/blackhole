import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { walkFilesAbs } from '../../fs.ts';

/** What `scripts/build.ts` reads. */
export const BUILD_INPUTS = ['src', 'scripts', 'templates', 'vendor', 'schemas', 'workflows', 'package.json'];

function fileSha256(filePath: string): string {
  return `sha256:${createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')}`;
}

function digestDir(dir: string): string {
  if (!fs.existsSync(dir)) return '';
  return JSON.stringify(walkFilesAbs(dir).map((f) => [path.relative(dir, f), fileSha256(f)]).sort());
}

function stageBuildCopy(repoRoot: string, copy: string): void {
  for (const input of BUILD_INPUTS) {
    const from = path.join(repoRoot, input);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(copy, input), { recursive: true });
  }
  const modules = path.join(repoRoot, 'node_modules');
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(copy, 'node_modules'), 'junction');
}

/**
 * A live run executes the built plugin, so refuse when `pluginDir` differs from a fresh build of `src/`.
 * The build cleans generated trees under its own root, so it runs on a temp copy, never in the checkout.
 * A repo with no `scripts/build.ts` has nothing to compare.
 */
export function assertPluginBuilt(repoRoot: string, pluginDir: string): void {
  if (!fs.existsSync(path.join(repoRoot, 'scripts', 'build.ts'))) return;
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-e2e-build-'));
  try {
    stageBuildCopy(repoRoot, copy);
    const build = spawnSync(process.execPath, ['run', 'scripts/build.ts'], { cwd: copy, encoding: 'utf-8' });
    if (build.status !== 0) throw new Error(`build failed: ${build.stderr || build.stdout}`);
    const relative = path.relative(repoRoot, pluginDir);
    const built = digestDir(path.join(copy, relative));
    if (!built || built !== digestDir(pluginDir)) {
      throw new Error(`${relative} is out of sync with src/. Run \`bun run build\`, then retry.`);
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
