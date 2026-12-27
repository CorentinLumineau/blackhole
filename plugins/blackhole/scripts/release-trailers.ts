import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { readReleaseDiscovery } from './lib/release-discovery.ts';
import { readReleaseContract } from './lib/version-bump-model.ts';

// Reads the last 50 first-parent commit messages and prints the PR trailers found in them and the
// version bump they call for, as one JSON object on stdout.

export function main(argv: string[]): void {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['repo-root']);
  if (unknown.length > 0) throw new Error(`Unknown argument: --${unknown[0]}`);
  const rawRepoRoot = flags['repo-root'];
  if (rawRepoRoot === true || (typeof rawRepoRoot === 'string' && rawRepoRoot.trim() === '')) {
    throw new Error('--repo-root requires a non-empty value');
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || next.trim() === '') {
        throw new Error('--repo-root requires a non-empty value');
      }
      i += 1;
    }
  }
  const repoRoot = path.resolve(rawRepoRoot ?? process.cwd());
  const configPath = path.join(repoRoot, '.blackhole', 'config.json');
  const contract = readReleaseContract(fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {});
  const result = readReleaseDiscovery(repoRoot, contract.versionBump.model);
  console.log(JSON.stringify(result));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
