import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { OAuthUsageError, readOAuthCredentials } from '../claude-oauth-usage.ts';
import { walkFilesAbs } from '../fs.ts';
import { type DiscoveredFixture } from './fixture-lock.ts';
import { fileSha256 } from './fixture-spec.ts';
import { EvalInfraError } from './types.ts';

/** What `scripts/build.ts` reads. */
export const BUILD_INPUTS = ['src', 'scripts', 'templates', 'vendor', 'schemas', 'workflows', 'package.json'];
export const DEFAULT_PLUGIN_REL = path.join('plugins', 'blackhole-claude');

export function verifyOAuthAvailable(
  env: NodeJS.ProcessEnv = process.env,
  nowSec: number = Math.floor(Date.now() / 1000),
): void {
  if (env.CLAUDE_CODE_OAUTH_TOKEN && env.CLAUDE_CODE_OAUTH_TOKEN.trim() !== '') return;
  try {
    readOAuthCredentials(nowSec, env);
  } catch (e) {
    const msg = e instanceof OAuthUsageError ? e.message : 'Claude OAuth credentials unavailable';
    throw new EvalInfraError('auth', msg);
  }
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
 * A session runs the built plugin, `recordedInputs` hashes `src/`: refuse when the two differ. The build cleans the
 * generated trees under its own root, so it runs on a copy, never in the checkout. A repo with no build script has
 * nothing to compare.
 */
export function assertPluginBuilt(repoRoot: string, pluginDir: string): void {
  if (!fs.existsSync(path.join(repoRoot, 'scripts', 'build.ts'))) return;
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-build-'));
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

function listFixturesInDir(
  parentDir: string,
  kind: 'worker' | 'reviewer',
  markerFile: string,
): DiscoveredFixture[] {
  if (!fs.existsSync(parentDir)) return [];
  const found: DiscoveredFixture[] = [];
  for (const name of fs.readdirSync(parentDir).sort()) {
    const dir = path.join(parentDir, name);
    if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, markerFile))) {
      found.push({ id: name, kind, dir });
    }
  }
  return found;
}

export function listAllRecordableFixtures(evalsRoot: string): DiscoveredFixture[] {
  return [
    ...listFixturesInDir(path.join(evalsRoot, 'workers'), 'worker', 'fixture.json'),
    ...listFixturesInDir(path.join(evalsRoot, 'incidents'), 'reviewer', 'meta.json'),
    ...listFixturesInDir(path.join(evalsRoot, 'clean'), 'reviewer', 'meta.json'),
  ];
}

function readOptionalFile(filePath: string): string {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : '';
}

export function buildReviewerPrompt(dir: string): string {
  const context = readOptionalFile(path.join(dir, 'context.md'));
  const diff = readOptionalFile(path.join(dir, 'diff.patch'));
  return [
    'Review the following PR diff as the Blackhole reviewer agent and output ONLY valid ReviewerInput JSON ({status, findings, loaded_modules}).',
    context ? `\n<PLAN_CONTEXT>\n${context}\n</PLAN_CONTEXT>` : '',
    diff ? `\n<DIFF>\n${diff}\n</DIFF>` : '',
  ].join('\n');
}
