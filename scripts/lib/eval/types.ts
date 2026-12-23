import type { Finding, ReviewerInput } from '../../review-aggregate.ts';

export type { Finding, ReviewerInput };

export const CLOSED_EXEMPTION_REASONS = [
  'no-runtime-behaviour',
  'host-enforced',
  'judgment-only',
  'headless-unreachable',
  'pending-fixture',
] as const;

export type ExemptionReason = (typeof CLOSED_EXEMPTION_REASONS)[number];

export type ProofStrength = 'row' | 'class';
export type ProofKind = 'behavioural' | 'registration';

export interface TestCitation {
  path: string;
  needle?: string;
  strength: ProofStrength;
  kind?: ProofKind;
  executes?: string;
  why?: string;
}

export interface RowExemption {
  reason: ExemptionReason;
  milestone?: string;
  note: string;
}

export interface InventoryRow {
  id: string;
  codes: string[];
  class: 'v-code';
  source: string;
  line: number;
  expected: string;
  severity: 'BLOCK' | 'WARN';
  site: string;
  tier: 0 | 1 | 2 | 3;
  tests: TestCitation[];
  exemption: RowExemption | null;
  knownFailure: string | null;
}

export interface InventoryCounts {
  'v-code': {
    rows: number;
    proven: number;
    exempt: number;
    unmapped: number;
  };
}

export interface InventoryDocument {
  schema: 1;
  generatedBy: string;
  counts: InventoryCounts;
  rows: InventoryRow[];
}

export interface CoverageMapRowEntry {
  tests?: TestCitation[];
  exemption?: RowExemption | null;
  knownFailure?: string | null;
}

export interface CoverageMap {
  schema: 1;
  note?: string;
  rows: Record<string, CoverageMapRowEntry>;
}

export interface ExemptionBudget {
  reasons: readonly string[];
  budget: number;
  pendingFixture: number;
  minRows: number;
  note?: string;
}

export type FixtureKind = 'reviewer' | 'worker';

export const SYNTHETIC_SEED_PROVENANCE = 'synthetic-seed' as const;

export interface ReviewerFixtureMeta {
  id: string;
  kind: 'incident' | 'clean';
  expected_vcodes: string[];
  audit_modules?: string[];
  canary?: string | null;
  knownFailures?: string[];
  model?: 'sonnet' | 'haiku' | 'opus';
  provenance?: string;
}

export interface AssertionSpecItem {
  name: string;
  args?: unknown[];
  knownFailure?: string | null;
}

export type AssertionSpecEntry = string | AssertionSpecItem;

/** One issue seeded into the sandbox's fake forge (REST row shape, see `scripts/lib/e2e/fake-forge.ts`). */
export interface ForgeIssueSeed {
  number: number;
  title: string;
  body?: string;
  state?: 'open' | 'closed';
  labels?: string[];
}

export const PLUGIN_SCRIPTS = ['compute-body-hash.ts'] as const;
export type PluginScript = (typeof PLUGIN_SCRIPTS)[number];

export interface WorkerFixtureSpec {
  id: string;
  agent: string;
  prompt: string;
  turns: number;
  model: 'sonnet' | 'haiku' | 'opus';
  seeds: string[];
  rows: string[];
  tier: 1 | 2 | 3 | 4;
  assertions: Record<string, AssertionSpecEntry[]>;
  audit_modules?: string[];
  keep?: ('prose' | 'report' | 'usage')[];
  canaries?: string[];
  canary?: string | null;
  knownFailures?: string[];
  forgeSeed?: string;
  forgeIssues?: ForgeIssueSeed[];
  /** Scripts of the plugin under test the run may start besides the campaign gates (`gate-permission.ts`). */
  pluginScripts?: PluginScript[];
  /** Directory in the fixture that holds the sandbox's campaign state (`.blackhole/`). */
  campaignSeed?: string;
  /** Digest of that directory's files. `loadWorkerSpec` computes it; `fixture.json` does not carry it. */
  campaignHash?: string;
  provenance?: string;
}

export interface ForgeWriteEntry {
  via?: string;
  op?: string;
  argv?: string[];
  [key: string]: unknown;
}

export interface SandboxSnapshot {
  head: string;
  refs: {
    work: Record<string, string>;
    remote: Record<string, string>;
  };
  status: string[];
  forgeWrites: ForgeWriteEntry[];
}

export interface SnapshotDiff {
  committed: boolean;
  pushed: boolean;
  refsChanged: {
    work: string[];
    remote: string[];
  };
  statusAdded: string[];
  statusRemoved: string[];
  forgeWrites: ForgeWriteEntry[];
}

export interface EffectsDocument {
  schema: 1;
  fixtureId: string;
  before: SandboxSnapshot;
  after: SandboxSnapshot;
  summary: SnapshotDiff;
}

export interface FixtureManifest {
  schema: 1;
  fixtureId: string;
  specHash: string;
  transcriptSha256: string;
  effectsSha256: string | null;
  recordedOn: string;
  claudeVersion: string | null;
  requestedModel: string;
  modelsUsed: string[] | null;
  usage: {
    numTurns: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens: number | null;
    cacheCreationTokens: number | null;
    estimatedCostUsd: number | null;
  };
  knownFailures: string[];
}

export interface FixtureLockEntry {
  kind: FixtureKind;
  canary: string | null;
  dir: string;
  rows: string[];
  assertionsHash: string | null;
  recorded: {
    claudeVersion: string | null;
    modelId: string | null;
    recordedOn: string | null;
  } | null;
  inputHash: string;
  inputs: Record<string, string>;
}

export interface FixtureLock {
  schema: 1;
  alwaysOn: string[];
  fixtures: Record<string, FixtureLockEntry>;
}

export const EVAL_DIMENSIONS = ['quality', 'security', 'UX', 'workflow'] as const;
export type EvalDimension = (typeof EVAL_DIMENSIONS)[number];

export interface DimensionScore {
  rows: number;
  proof: {
    behavioural: number;
    syntheticSeed: number;
    notReRecorded: number;
    registration: number;
    none: number;
  };
  assertionHealth: {
    healthy: number;
    known: number;
    failing: number;
    applicable: number;
  };
  liveCoverage: {
    covered: number;
    syntheticSeed: number;
    known: number;
    failing: number;
    staleLock: number;
    notReRecorded: number;
    none: number;
  };
}

export interface ReviewerDimensionScore {
  fixtures: number;
  incidents: number;
  clean: number;
  assertionHealth: {
    passing: number;
    failing: number;
    cleanBlocks: number;
  };
  liveCoverage: {
    covered: number;
    syntheticSeed: number;
    staleLock: number;
    notReRecorded: number;
  };
}

export interface EvalScoreReport {
  dimensions: Record<EvalDimension, DimensionScore>;
  reviewer: ReviewerDimensionScore;
}

export class FixtureError extends Error {
  override name = 'FixtureError';
}

export class EvalInfraError extends Error {
  readonly kind: 'quota' | 'auth' | 'timeout' | 'cli';
  readonly exitCode = 2;

  constructor(kind: 'quota' | 'auth' | 'timeout' | 'cli', message: string) {
    super(message);
    this.name = 'EvalInfraError';
    this.kind = kind;
  }
}

export const toPosixPath = (p: string): string => p.replace(/\\/g, '/');
