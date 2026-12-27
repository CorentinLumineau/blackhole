import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';

/**
 * The repo part of a campaign unit key or Gitea instance qualifier: `repo` from the campaign's
 * `config.json`, else the folder that holds the campaign dir (as `wave-plan.ts` derives it).
 * Throws on a config that cannot be read so callers never silently fall back to the folder name.
 */
export function campaignRepo(campaignDir: string): string {
  const resolved = path.resolve(campaignDir);
  const configPath = path.join(resolved, 'config.json');
  if (fs.existsSync(configPath)) {
    const repo = (readJsonFile(configPath, configPath) as { repo?: unknown }).repo;
    if (typeof repo === 'string' && repo !== '') return repo;
  }
  return path.basename(path.dirname(resolved));
}
