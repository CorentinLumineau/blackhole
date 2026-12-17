import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { QUEUE_TRANSITIONS } from '../campaign-status/queue.ts';
import {
  behaviourIds,
  buildInventory,
  expandVcodeIds,
  REVIEWER_TIER,
  SCRIPT_TIER_ROUTES,
  reviewerVcodeIds,
  scriptIds,
  testedScriptIds,
  type Baseline,
  type ScenarioCoverage,
  type Unit,
} from './coverage.ts';
import { listScenarios } from './scenarios.ts';

// The I/O half of the coverage model: reads each unit kind from its source of truth under `root`.

export const BASELINE_REL = 'e2e/coverage-baseline.json';

export const loadInventory = (root: string): Unit[] => {
  const patterns = readJsonFile(path.join(root, 'templates/hooks/pretooluse/patterns/file-patterns.json'), 'file-patterns.json') as {
    sensitiveFiles: { id: string }[];
  };
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
  const vcodeTable = read('src/references/blackhole-vcodes.md');
  const scriptFiles = fs.readdirSync(path.join(root, 'scripts'));
  const scripts = scriptIds(scriptFiles);
  return buildInventory({
    scripts,
    testedScripts: testedScriptIds(scriptFiles, scripts),
    scriptRoutes: SCRIPT_TIER_ROUTES,
    vcodes: expandVcodeIds(vcodeTable),
    reviewerVcodes: reviewerVcodeIds(vcodeTable),
    hooks: patterns.sensitiveFiles.map((p) => p.id),
    transitions: QUEUE_TRANSITIONS,
    behaviours: behaviourIds(read('e2e/behaviours.md')),
  });
};

export const EVALS_REL = 'e2e/evals';

const caseDirs = (dir: string): string[] =>
  fs.existsSync(path.join(dir, 'prompt.md'))
    ? [dir]
    : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? caseDirs(path.join(dir, e.name)) : []));

// A `claude plugin eval` case is a directory holding `prompt.md` and `graders/*.md`; the units it
// covers are listed beside them in `covers.json` as `{ "covers": ["vcode:V-X-01#trigger"] }`. Its
// first grader plays the golden: the file that can fail the tag.
export const loadEvalCases = (root: string): ScenarioCoverage[] => {
  const evalsDir = path.join(root, EVALS_REL);
  if (!fs.existsSync(evalsDir)) return [];
  return caseDirs(evalsDir).sort().map((dir) => {
    const id = path.relative(root, dir).split(path.sep).join('/').replace(/^e2e\//, '');
    const coversFile = path.join(dir, 'covers.json');
    const covers = fs.existsSync(coversFile) ? (readJsonFile(coversFile, `${id}/covers.json`) as { covers?: unknown }).covers : [];
    if (!Array.isArray(covers) || covers.some((c) => typeof c !== 'string')) throw new Error(`${id}/covers.json: "covers" must be an array of tag strings`);
    const gradersDir = path.join(dir, 'graders');
    const grader = fs.existsSync(gradersDir) ? fs.readdirSync(gradersDir).filter((f) => f.endsWith('.md')).sort()[0] : undefined;
    return { id, tier: REVIEWER_TIER, assert: covers.length ? [{ covers: covers as string[], ...(grader ? { golden: `graders/${grader}` } : {}) }] : [] };
  });
};

// Eval cases join the scenarios so one tag grammar and one ratchet cover every tier.
export const loadScenarios = (root: string): ScenarioCoverage[] => {
  const dir = path.join(root, 'e2e', 'scenarios');
  const scenarios = listScenarios(dir).map((id) => readJsonFile(path.join(dir, id, 'scenario.json'), `${id}/scenario.json`) as ScenarioCoverage);
  return [...scenarios, ...loadEvalCases(root)];
};

export const loadBaseline = (root: string): Baseline => readJsonFile(path.join(root, BASELINE_REL), BASELINE_REL) as Baseline;
