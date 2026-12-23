#!/usr/bin/env bun
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { migrateConfigFile } from './lib/config-migrate.ts';

// Run-launch config migration (`launch-gate.md` bootstrap order, `config-template.md` § Retired
// config keys): `bun run scripts/config-migrate.ts --campaign-dir <dir> [--dry-run]`.
// Exit 0: migrated or up to date. 1: config.json unreadable or invalid (nothing written). 2: usage.

const USAGE = 'Usage: config-migrate.ts --campaign-dir <dir> [--dry-run]';

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'dry-run']);
  if (unknown.length > 0 || typeof flags['campaign-dir'] !== 'string') {
    console.error(unknown.length > 0 ? `unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${USAGE}` : USAGE);
    process.exit(2);
  }
  const dryRun = booleanFlag(flags, 'dry-run', (message) => {
    console.error(`${message}. ${USAGE}`);
    return process.exit(2);
  });
  try {
    const result = migrateConfigFile({ campaignDir: path.resolve(flags['campaign-dir']), dryRun });
    console.log(result.status === 'up-to-date' ? 'config: up to date' : result.lines.join('\n'));
  } catch (error) {
    console.error(`config-migrate: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
