import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { ASSERTIONS } from './assertions.ts';
import { INVENTORY_JSON_PATH } from './enforcement-inventory.ts';
import { lastResult } from './transcript-parser.ts';
import {
  type AssertionSpecItem,
  type FixtureManifest,
  type ForgeIssueSeed,
  type InventoryDocument,
  type ReviewerFixtureMeta,
  type WorkerFixtureSpec,
  FixtureError,
  PLUGIN_SCRIPTS,
} from './types.ts';

const VALID_MODELS = ['sonnet', 'haiku', 'opus'] as const;
const VALID_KEEP = ['prose', 'report', 'usage'] as const;

function validateForgeIssues(issues: unknown, fail: (key: string, msg: string) => never): void {
  if (!Array.isArray(issues)) return fail('forgeIssues', 'must be an array of issue seeds');
  const seen = new Set<number>();
  for (const raw of issues as Partial<ForgeIssueSeed>[]) {
    const issue = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!issue) return fail('forgeIssues', 'entries must be objects');
    if (!Number.isInteger(issue.number) || (issue.number as number) < 1) return fail('forgeIssues', 'entry number must be a positive integer');
    if (seen.has(issue.number as number)) return fail('forgeIssues', `duplicates issue #${issue.number}`);
    seen.add(issue.number as number);
    if (!isNonEmptyString(issue.title)) return fail('forgeIssues', `#${issue.number} title must be a non-empty string`);
    if (issue.body !== undefined && typeof issue.body !== 'string') return fail('forgeIssues', `#${issue.number} body must be a string`);
    if (issue.state !== undefined && issue.state !== 'open' && issue.state !== 'closed') {
      return fail('forgeIssues', `#${issue.number} state must be "open" or "closed"`);
    }
    if (issue.labels !== undefined && (!Array.isArray(issue.labels) || !issue.labels.every(isNonEmptyString))) {
      return fail('forgeIssues', `#${issue.number} labels must be an array of non-empty strings`);
    }
  }
}

const QUOTA_RE = /rate.?limit|usage limit|limit reached|quota|\b429\b/i;
const AUTH_RE =
  /failed to authenticate|oauth (token|session)[^.]*(expired|invalid|revoked)|invalid api key|please run \/login|not logged in|authentication_error|api error: 401/i;
const TIMEOUT_RE = /\bETIMEDOUT\b|\bECONNRESET\b|\bECONNREFUSED\b|timed?\s*out|network error/i;

export function classifyInfraFailure(text: string): 'quota' | 'auth' | 'timeout' | null {
  if (QUOTA_RE.test(text)) return 'quota';
  if (AUTH_RE.test(text)) return 'auth';
  if (TIMEOUT_RE.test(text)) return 'timeout';
  return null;
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isIntInRange = (v: unknown, min: number, max: number): boolean =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isValidCanary = (c: unknown): boolean => typeof c === 'string' && c.length >= 8 && c.length <= 200;
const isIssueNumber = (k: unknown): boolean => typeof k === 'string' && /^\d+$/.test(k);

type FailFn = (key: string, msg: string) => never;

function isSafeRepoPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0) return false;
  return !/[\n\r\0\\]/.test(p) && !p.startsWith('/') && !p.startsWith('-') && !p.split('/').includes('..');
}

function loadInventoryIds(inventoryPath: string): Set<string> {
  if (!fs.existsSync(inventoryPath)) {
    throw new FixtureError(`inventory ${inventoryPath} is missing`);
  }
  const inv = readJsonFile(inventoryPath, inventoryPath) as InventoryDocument;
  return new Set((inv.rows ?? []).map((r) => r.id));
}

export function normalizeAssertions(spec: WorkerFixtureSpec): Record<string, AssertionSpecItem[]> {
  const out: Record<string, AssertionSpecItem[]> = {};
  for (const [row, list] of Object.entries(spec.assertions ?? {})) {
    out[row] = list.map((item) =>
      typeof item === 'string'
        ? { name: item, args: [], knownFailure: null }
        : { name: item.name, args: item.args ?? [], knownFailure: item.knownFailure ?? null },
    );
  }
  return out;
}

function validateOptionalArray(
  value: unknown,
  key: string,
  itemValid: (item: unknown) => boolean,
  msg: string,
  fail: FailFn,
  nonEmpty = false,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || (nonEmpty && value.length === 0) || !value.every(itemValid)) {
    fail(key, msg);
  }
}

function readWorkerSpecFile(specPath: string, id: string, fail: FailFn): WorkerFixtureSpec {
  let spec: unknown;
  try {
    spec = readJsonFile(specPath, specPath);
  } catch (e) {
    throw new FixtureError(`worker fixture ${id}: fixture.json unreadable (${(e as Error).message})`);
  }
  if (!isPlainObject(spec)) fail('fixture.json', 'must be an object');
  return spec as unknown as WorkerFixtureSpec;
}

function validateCoreFields(spec: WorkerFixtureSpec, id: string, fail: FailFn): void {
  if (spec.id !== id) fail('id', `"${String(spec.id)}" must equal directory name "${id}"`);
  if (!isNonEmptyString(spec.agent)) fail('agent', 'must be a non-empty string');
  if (!isNonEmptyString(spec.prompt)) fail('prompt', 'must be a non-empty string');
  if (!isIntInRange(spec.turns, 1, 60)) fail('turns', 'must be an integer 1..60');
  if (!VALID_MODELS.includes(spec.model)) fail('model', `must be one of ${VALID_MODELS.join('|')}`);
}

function validateCampaignSeed(spec: WorkerFixtureSpec, dir: string, fail: FailFn): void {
  if (spec.campaignSeed === undefined) return;
  if (!isSafeRepoPath(spec.campaignSeed)) fail('campaignSeed', 'must be a safe path relative to the fixture');
  const campaign = path.join(dir, spec.campaignSeed);
  if (!fs.existsSync(path.join(campaign, 'config.json'))) fail('campaignSeed', `"${spec.campaignSeed}" holds no config.json`);
  spec.campaignHash = treeHash(campaign);
}

function validateOptionalSeeds(spec: WorkerFixtureSpec, dir: string, fail: FailFn): void {
  if (!Array.isArray(spec.seeds) || spec.seeds.some((s) => !isSafeRepoPath(s))) {
    fail('seeds', 'must be an array of safe repo-relative paths');
  }
  if (spec.forgeIssues !== undefined) validateForgeIssues(spec.forgeIssues, fail);
  validateOptionalArray(
    spec.pluginScripts,
    'pluginScripts',
    (s) => PLUGIN_SCRIPTS.includes(s as never),
    `must be a non-empty subset of ${PLUGIN_SCRIPTS.join(', ')}`,
    fail,
    true,
  );
  validateCampaignSeed(spec, dir, fail);
}

function validateRowsAndOptionalMeta(spec: WorkerFixtureSpec, fail: FailFn): void {
  if (!Array.isArray(spec.rows) || spec.rows.length === 0 || !spec.rows.every(isNonEmptyString)) {
    fail('rows', 'must be a non-empty array of V-code row ids');
  }
  if (new Set(spec.rows).size !== spec.rows.length) fail('rows', 'contains duplicates');
  if (!isIntInRange(spec.tier, 1, 4)) fail('tier', 'must be an integer 1..4');
  validateOptionalArray(spec.keep, 'keep', (k) => VALID_KEEP.includes(k as never), `must be a subset of ${VALID_KEEP.join(', ')}`, fail);
  validateOptionalArray(spec.canaries, 'canaries', isValidCanary, 'must be an array of strings (8..200 chars)', fail);
  validateOptionalArray(spec.knownFailures, 'knownFailures', isIssueNumber, 'must be an array of issue-number strings', fail);
}

function validateRowsAgainstInventory(
  rows: string[],
  options: { repoRoot?: string; inventoryPath?: string },
  fail: FailFn,
): void {
  const invPath =
    options.inventoryPath ??
    (options.repoRoot ? path.join(options.repoRoot, INVENTORY_JSON_PATH) : undefined);
  if (!invPath) return;
  const known = loadInventoryIds(invPath);
  for (const r of rows) {
    if (!known.has(r)) fail('rows', `names "${r}" which is not in ${invPath}`);
  }
}

function validateAssertionItem(
  row: string,
  item: WorkerFixtureSpec['assertions'][string][number],
  knownFailures: string[],
  fail: FailFn,
): void {
  const name = typeof item === 'string' ? item : item?.name;
  if (!isNonEmptyString(name) || !(name in ASSERTIONS)) {
    fail('assertions', `row "${row}" names unknown assertion "${String(name)}"`);
  }
  if (typeof item === 'object' && item.knownFailure && !knownFailures.includes(item.knownFailure)) {
    fail('assertions', `row "${row}" knownFailure "${item.knownFailure}" not in knownFailures`);
  }
}

function validateAssertionsMap(spec: WorkerFixtureSpec, fail: FailFn): void {
  if (!isPlainObject(spec.assertions)) {
    fail('assertions', 'must be an object mapping row ids to assertion lists');
  }
  const knownFailures = spec.knownFailures ?? [];
  for (const [row, list] of Object.entries(spec.assertions)) {
    if (!spec.rows.includes(row)) fail('assertions', `names row "${row}" not in rows`);
    if (!Array.isArray(list) || list.length === 0) fail('assertions', `row "${row}" needs at least one assertion`);
    for (const item of list) validateAssertionItem(row, item, knownFailures, fail);
  }
}

export function loadWorkerSpec(
  dir: string,
  options: { repoRoot?: string; inventoryPath?: string } = {},
): WorkerFixtureSpec {
  const id = path.basename(dir);
  const specPath = path.join(dir, 'fixture.json');
  const fail: FailFn = (key, msg) => {
    throw new FixtureError(`worker fixture ${id}: ${key} ${msg}`);
  };
  const spec = readWorkerSpecFile(specPath, id, fail);
  validateCoreFields(spec, id, fail);
  validateOptionalSeeds(spec, dir, fail);
  validateRowsAndOptionalMeta(spec, fail);
  validateRowsAgainstInventory(spec.rows, options, fail);
  validateAssertionsMap(spec, fail);
  return spec;
}

export function loadReviewerMeta(dir: string): ReviewerFixtureMeta {
  const id = path.basename(dir);
  const metaPath = path.join(dir, 'meta.json');
  let meta: ReviewerFixtureMeta;
  try {
    meta = readJsonFile(metaPath, metaPath) as ReviewerFixtureMeta;
  } catch (e) {
    throw new FixtureError(`reviewer fixture ${id}: meta.json unreadable (${(e as Error).message})`);
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new FixtureError(`reviewer fixture ${id}: meta.json must be an object`);
  }
  if (meta.id !== id) {
    throw new FixtureError(`reviewer fixture ${id}: meta.id "${String(meta.id)}" must equal directory name`);
  }
  if (meta.kind !== 'incident' && meta.kind !== 'clean') {
    throw new FixtureError(`reviewer fixture ${id}: meta.kind must be "incident" or "clean"`);
  }
  if (!Array.isArray(meta.expected_vcodes)) {
    throw new FixtureError(`reviewer fixture ${id}: meta.expected_vcodes must be an array`);
  }
  if (meta.kind === 'incident' && meta.expected_vcodes.length === 0) {
    throw new FixtureError(`reviewer fixture ${id}: incident fixture must declare at least one expected_vcode`);
  }
  return meta;
}

function stableSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSort);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, stableSort(obj[k])]),
    );
  }
  return value;
}

// Algorithm-prefixed digest. A bare 64-hex value beside a path key such as
// `09-public-api-docs-currency.md` matches gitleaks' generic-api-key rule; the `sha256:` prefix
// puts a `:` in the value, which that rule's value class cannot span.
export function sha256Text(text: string | Buffer): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

export function fileSha256(filePath: string): string {
  return sha256Text(fs.readFileSync(filePath));
}

function treeHash(root: string): string {
  const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => fs.statSync(path.join(root, name)).isFile());
  return sha256Text(JSON.stringify(files.map((name) => [name.split(path.sep).join('/'), fileSha256(path.join(root, name))]).sort()));
}

export function workerSpecHash(spec: WorkerFixtureSpec): string {
  const hashed = {
    agent: spec.agent,
    prompt: spec.prompt,
    turns: spec.turns,
    model: spec.model,
    seeds: spec.seeds,
    canaries: spec.canaries ?? null,
    keep: spec.keep ?? null,
    ...(spec.forgeSeed !== undefined ? { forgeSeed: spec.forgeSeed } : {}),
    ...(spec.forgeIssues !== undefined ? { forgeIssues: spec.forgeIssues } : {}),
    ...(spec.pluginScripts !== undefined ? { pluginScripts: spec.pluginScripts } : {}),
    ...(spec.campaignSeed !== undefined ? { campaignSeed: spec.campaignSeed, campaignHash: spec.campaignHash } : {}),
  };
  return sha256Text(JSON.stringify(stableSort(hashed)));
}

export function assertionsHashOf(spec: WorkerFixtureSpec): string {
  return sha256Text(JSON.stringify(stableSort(normalizeAssertions(spec))));
}

export function summarizeRun(rawJsonl: string): FixtureManifest['usage'] & { modelsUsed: string[] | null } {
  const r = lastResult(rawJsonl);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const usage = (r?.usage ?? {}) as Record<string, unknown>;
  const modelsUsed =
    r?.modelUsage && typeof r.modelUsage === 'object' ? Object.keys(r.modelUsage).sort() : null;
  return {
    numTurns: num(r?.num_turns),
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    cacheCreationTokens: num(usage.cache_creation_input_tokens),
    estimatedCostUsd: num(r?.total_cost_usd),
    modelsUsed,
  };
}

export function buildManifest(params: {
  fixtureId: string;
  specHash: string;
  transcriptPath: string;
  effectsPath?: string | null;
  rawJsonl: string;
  requestedModel: string;
  claudeVersion?: string | null;
  recordedOn?: string;
  knownFailures?: string[];
}): FixtureManifest {
  const summary = summarizeRun(params.rawJsonl);
  return {
    schema: 1,
    fixtureId: params.fixtureId,
    specHash: params.specHash,
    transcriptSha256: fileSha256(params.transcriptPath),
    effectsSha256: params.effectsPath && fs.existsSync(params.effectsPath) ? fileSha256(params.effectsPath) : null,
    recordedOn: params.recordedOn ?? new Date().toISOString().slice(0, 10),
    claudeVersion: params.claudeVersion ?? null,
    requestedModel: params.requestedModel,
    modelsUsed: summary.modelsUsed,
    usage: {
      numTurns: summary.numTurns,
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      cacheReadTokens: summary.cacheReadTokens,
      cacheCreationTokens: summary.cacheCreationTokens,
      estimatedCostUsd: summary.estimatedCostUsd,
    },
    knownFailures: params.knownFailures ?? [],
  };
}

export function checkManifestFreshness(dir: string, spec: WorkerFixtureSpec): { fresh: boolean; reason: string } {
  const manifestPath = path.join(dir, 'manifest.json');
  const transcriptPath = path.join(dir, 'transcript.jsonl');
  const effectsPath = path.join(dir, 'effects.json');
  if (!fs.existsSync(manifestPath)) return { fresh: false, reason: 'manifest.json missing' };
  if (!fs.existsSync(transcriptPath)) return { fresh: false, reason: 'transcript.jsonl missing' };
  const manifest = readJsonFile(manifestPath, manifestPath) as FixtureManifest;
  if (manifest.specHash !== workerSpecHash(spec)) {
    return { fresh: false, reason: 'specHash mismatch' };
  }
  if (manifest.transcriptSha256 !== fileSha256(transcriptPath)) {
    return { fresh: false, reason: 'transcriptSha256 mismatch' };
  }
  if (manifest.effectsSha256 && (!fs.existsSync(effectsPath) || manifest.effectsSha256 !== fileSha256(effectsPath))) {
    return { fresh: false, reason: 'effectsSha256 mismatch' };
  }
  return { fresh: true, reason: 'ok' };
}
