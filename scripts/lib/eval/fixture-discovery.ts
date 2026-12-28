import * as fs from 'fs';
import * as path from 'path';
import type { FixtureKind } from './types.ts';

export interface DiscoveredFixture {
  id: string;
  kind: FixtureKind;
  dir: string;
}

export type FixtureDiscoveryMode = 'recordable' | 'recorded' | 'replayable';

interface FixtureCategory {
  subDir: string;
  kind: FixtureKind;
  matches: (dir: string, mode: FixtureDiscoveryMode) => boolean;
}

const has = (dir: string, file: string): boolean => fs.existsSync(path.join(dir, file));

const matchesWorker = (dir: string, mode: FixtureDiscoveryMode): boolean => {
  if (!has(dir, 'fixture.json')) return false;
  if (mode === 'recordable') return true;
  if (mode === 'recorded') return has(dir, 'transcript.jsonl') || has(dir, 'manifest.json');
  return has(dir, 'transcript.jsonl');
};

const matchesReviewer = (dir: string, mode: FixtureDiscoveryMode): boolean =>
  has(dir, 'meta.json') && (mode === 'recordable' || has(dir, 'transcript.jsonl'));

const FIXTURE_CATEGORIES: readonly FixtureCategory[] = [
  { subDir: 'workers', kind: 'worker', matches: matchesWorker },
  { subDir: 'incidents', kind: 'reviewer', matches: matchesReviewer },
  { subDir: 'clean', kind: 'reviewer', matches: matchesReviewer },
];

export function discoverEvalFixtures(
  evalsRoot: string,
  mode: FixtureDiscoveryMode,
): DiscoveredFixture[] {
  const found: DiscoveredFixture[] = [];
  if (!fs.existsSync(evalsRoot)) return found;

  for (const { subDir, kind, matches } of FIXTURE_CATEGORIES) {
    const parent = path.join(evalsRoot, subDir);
    if (!fs.existsSync(parent)) continue;
    for (const name of fs.readdirSync(parent).sort()) {
      const dir = path.join(parent, name);
      if (fs.statSync(dir).isDirectory() && matches(dir, mode)) {
        found.push({ id: name, kind, dir });
      }
    }
  }

  return found;
}
