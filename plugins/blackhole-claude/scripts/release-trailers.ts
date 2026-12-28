import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys, validateFlagShape } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { readReleaseDiscovery } from './lib/release-discovery.ts';
import { readReleaseContract } from './lib/version-bump-model.ts';

// Reads the last 50 first-parent commit messages and prints the PR trailers found in them and the
// version bump they call for, as one JSON object on stdout.

export function main(argv: string[]): void {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['repo-root']);
  if (unknown.length > 0) throw new Error(`Unknown argument: --${unknown[0]}`);
  const shapeError = validateFlagShape(argv, { valueFlags: ['repo-root'], unexpectedArgPrefix: 'Unknown argument' });
  if (shapeError) throw new Error(shapeError);
  const rawRepoRoot = flags['repo-root'];
  const repoRoot = path.resolve(typeof rawRepoRoot === 'string' ? rawRepoRoot : process.cwd());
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
