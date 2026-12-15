import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { QUEUE_TRANSITIONS } from '../campaign-status/queue.ts';
import {
  behaviourIds,
  buildInventory,
  expandVcodeIds,
  scriptIds,
  type Baseline,
  type ScenarioCoverage,
  type Unit,
} from './coverage.ts';

// The I/O half of the coverage model: reads each unit kind from its source of truth under `root`.

export const BASELINE_REL = 'e2e/coverage-baseline.json';

export const loadInventory = (root: string): Unit[] => {
  const patterns = readJsonFile(path.join(root, 'templates/hooks/pretooluse/patterns/file-patterns.json'), 'file-patterns.json') as {
    sensitiveFiles: { id: string }[];
  };
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
  return buildInventory({
    scripts: scriptIds(fs.readdirSync(path.join(root, 'scripts'))),
    vcodes: expandVcodeIds(read('src/references/blackhole-vcodes.md')),
    hooks: patterns.sensitiveFiles.map((p) => p.id),
    transitions: QUEUE_TRANSITIONS,
    behaviours: behaviourIds(read('e2e/behaviours.md')),
  });
};

export const loadScenarios = (root: string): ScenarioCoverage[] => {
  const dir = path.join(root, 'e2e', 'scenarios');
  return fs
    .readdirSync(dir)
    .filter((id) => fs.existsSync(path.join(dir, id, 'scenario.json')))
    .sort()
    .map((id) => readJsonFile(path.join(dir, id, 'scenario.json'), `${id}/scenario.json`) as ScenarioCoverage);
};

export const loadBaseline = (root: string): Baseline => readJsonFile(path.join(root, BASELINE_REL), BASELINE_REL) as Baseline;
