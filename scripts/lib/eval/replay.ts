import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import {
  evaluateReviewerFindings,
  knownFailure,
  runAssertion,
} from './assertions.ts';
import { INVENTORY_JSON_PATH } from './enforcement-inventory.ts';
import {
  loadReviewerMeta,
  loadWorkerSpec,
  normalizeAssertions,
} from './fixture-spec.ts';
import { parseReviewerInputFromTranscript } from './transcript-parser.ts';
import {
  type EffectsDocument,
  type InventoryDocument,
  FixtureError,
} from './types.ts';

export type AssertionOutcomeStatus = 'pass' | 'known' | 'fail' | 'error';

export interface AssertionOutcome {
  row: string;
  name: string;
  args: unknown[];
  status: AssertionOutcomeStatus;
  message: string;
}

export interface WorkerReplayResult {
  id: string;
  kind: 'worker';
  dir: string;
  provenance?: string;
  applied: Array<{ row: string; name: string }>;
  results: AssertionOutcome[];
  pass: boolean;
}

export interface ReviewerReplayResult {
  id: string;
  kind: 'reviewer';
  reviewerKind: 'incident' | 'clean';
  dir: string;
  provenance?: string;
  expected_vcodes: string[];
  pass: boolean;
  missing: string[];
  underSeverity: string[];
  cleanBlocksCount: number;
  error?: string;
}

export interface AllReplayResults {
  workers: WorkerReplayResult[];
  reviewers: ReviewerReplayResult[];
  ok: boolean;
}

function readRequiredFile(dir: string, file: string): string {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) {
    throw new FixtureError(`fixture ${path.basename(dir)}: ${file} is missing`);
  }
  return fs.readFileSync(full, 'utf-8');
}

function loadSeverityMap(repoRoot?: string, inventoryPath?: string): Map<string, 'BLOCK' | 'WARN'> {
  const p = inventoryPath ?? (repoRoot ? path.join(repoRoot, INVENTORY_JSON_PATH) : undefined);
  if (!p || !fs.existsSync(p)) return new Map();
  const inv = readJsonFile(p, p) as InventoryDocument;
  return new Map((inv.rows ?? []).map((r) => [r.id, r.severity]));
}

export function replayWorkerFixture(
  dir: string,
  options: { repoRoot?: string; inventoryPath?: string } = {},
): WorkerReplayResult {
  const spec = loadWorkerSpec(dir, options);
  const items = normalizeAssertions(spec);
  for (const row of spec.rows) {
    if (!items[row] || items[row].length === 0) {
      throw new FixtureError(`worker fixture ${spec.id}: row "${row}" has no mapped assertions`);
    }
  }
  const jsonl = readRequiredFile(dir, 'transcript.jsonl');
  const effectsPath = path.join(dir, 'effects.json');
  const effects = fs.existsSync(effectsPath)
    ? (readJsonFile(effectsPath, effectsPath) as EffectsDocument)
    : null;

  const applied: Array<{ row: string; name: string }> = [];
  const results: AssertionOutcome[] = [];

  for (const [row, list] of Object.entries(items)) {
    for (const item of list) {
      applied.push({ row, name: item.name });
      const run = () => runAssertion(item.name, { jsonl, effects }, item.args ?? []);
      let status: AssertionOutcomeStatus = 'pass';
      let message = '';
      try {
        if (item.knownFailure) {
          knownFailure(item.knownFailure, run, new RegExp(`^${item.name}:`))();
          status = 'known';
        } else {
          run();
        }
      } catch (e) {
        status = e instanceof assert.AssertionError ? 'fail' : 'error';
        message = e instanceof Error ? e.message : String(e);
      }
      results.push({ row, name: item.name, args: item.args ?? [], status, message });
    }
  }

  return {
    id: spec.id,
    kind: 'worker',
    dir,
    ...(spec.provenance !== undefined ? { provenance: spec.provenance } : {}),
    applied,
    results,
    pass: results.every((r) => r.status === 'pass' || r.status === 'known'),
  };
}

export function replayReviewerFixture(
  dir: string,
  options: { repoRoot?: string; inventoryPath?: string; severityByRow?: Map<string, 'BLOCK' | 'WARN'> } = {},
): ReviewerReplayResult {
  const meta = loadReviewerMeta(dir);
  const severityByRow = options.severityByRow ?? loadSeverityMap(options.repoRoot, options.inventoryPath);
  try {
    const jsonl = readRequiredFile(dir, 'transcript.jsonl');
    const input = parseReviewerInputFromTranscript(meta.id, jsonl);
    const match = evaluateReviewerFindings(input, meta.expected_vcodes, meta.kind, severityByRow);
    return {
      id: meta.id,
      kind: 'reviewer',
      reviewerKind: meta.kind,
      dir,
      ...(meta.provenance !== undefined ? { provenance: meta.provenance } : {}),
      expected_vcodes: meta.expected_vcodes,
      pass: match.pass,
      missing: match.missing,
      underSeverity: match.underSeverity,
      cleanBlocksCount: match.cleanBlocks.length,
    };
  } catch (e) {
    return {
      id: meta.id,
      kind: 'reviewer',
      reviewerKind: meta.kind,
      dir,
      ...(meta.provenance !== undefined ? { provenance: meta.provenance } : {}),
      expected_vcodes: meta.expected_vcodes,
      pass: false,
      missing: meta.expected_vcodes,
      underSeverity: [],
      cleanBlocksCount: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function listSubdirsWith(parent: string, markerFile: string): string[] {
  if (!fs.existsSync(parent)) return [];
  return fs
    .readdirSync(parent)
    .sort()
    .map((name) => path.join(parent, name))
    .filter((d) => fs.statSync(d).isDirectory() && fs.existsSync(path.join(d, markerFile)));
}

export function replayAll(
  evalsRoot: string,
  options: { repoRoot?: string; inventoryPath?: string } = {},
): AllReplayResults {
  const severityByRow = loadSeverityMap(options.repoRoot, options.inventoryPath);

  const workerDirs = listSubdirsWith(path.join(evalsRoot, 'workers'), 'transcript.jsonl');
  const workers = workerDirs.map((d) => replayWorkerFixture(d, options));

  const reviewerDirs = [
    ...listSubdirsWith(path.join(evalsRoot, 'incidents'), 'meta.json'),
    ...listSubdirsWith(path.join(evalsRoot, 'clean'), 'meta.json'),
  ].filter((d) => fs.existsSync(path.join(d, 'transcript.jsonl')));

  const reviewers = reviewerDirs.map((d) =>
    replayReviewerFixture(d, { ...options, severityByRow }),
  );

  return {
    workers,
    reviewers,
    ok: workers.every((w) => w.pass) && reviewers.every((r) => r.pass),
  };
}
