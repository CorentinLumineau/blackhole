// merge-risk.md — whether a green campaign PR is low-risk enough for blackhole to squash-merge
// itself. Pure function of the PR's changed files (and optional patches / head ref); the
// label, comment, and `gh pr merge` call stay in phase-loop.md.

import { parseCampaignWorkerBranch } from '../campaign-branch.ts';
import { NEEDS_CHEF_LABEL } from '../campaign-status/queue.ts';
import { DEFAULT_VERSION_BUMP, normalizeHoldPath, type VersionBumpModel } from '../version-bump-model.ts';
import {
  filesFromNameStatus,
  filesWithoutPatch,
  patchesFromUnifiedDiff,
  RENAME_OR_COPY_STATUS,
  SINGLE_PATH_STATUS,
  type ChangedFile,
  type FilePatch,
} from './git-diff-parse.ts';

export { filesFromNameStatus, filesWithoutPatch, patchesFromUnifiedDiff, type ChangedFile, type FilePatch };

export const RISK_CATEGORIES = [
  'auth-login',
  'secrets-env',
  'prod-db',
  'migrations',
  'github-workflows',
  'release-tag',
  'deletes-data',
] as const;

export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export const NEEDS_CHEF_COMMENT_PREFIX = 'needs-chef:';

export const hasNeedsChefLabel = (labels: Array<{ name: string } | string> | undefined): boolean =>
  (labels ?? []).some((l) => (typeof l === 'string' ? l : l.name).toLowerCase() === NEEDS_CHEF_LABEL);

const CATEGORY_LABEL: Record<RiskCategory, string> = {
  'auth-login': 'auth/login',
  'secrets-env': 'secrets or env',
  'prod-db': 'prod DB',
  migrations: 'migrations',
  'github-workflows': '.github/workflows or .github/actions',
  'release-tag': 'release/tag tooling',
  'deletes-data': 'deletes data',
};

export type MergeRiskReason = { category: RiskCategory; paths: string[] };

export type MergeRiskVerdict = {
  low_risk: boolean;
  own_pr: boolean;
  automerge: boolean;
  reasons: MergeRiskReason[];
  comment: string;
};

const posix = normalizeHoldPath;

export const isTestPath = (p: string): boolean =>
  /(^|\/)(test|tests|__tests__|spec|fixtures)\//i.test(p) || /\.(test|spec)\.[jt]sx?$/.test(p);

/** Documentation paths: any markdown file (this repo's docs are source, and its build copies them into several trees). */
export const isDocPath = (p: string): boolean => /\.mdx?$/i.test(p);

/** The classifier quotes the destructive keywords as regex data; matched by suffix so the built copies are exempt too. */
const MATCHER_SOURCE_SUFFIX = 'scripts/lib/merge-gate/merge-risk.ts';
const isMatcherSource = (p: string): boolean => p === MATCHER_SOURCE_SUFFIX || p.endsWith(`/${MATCHER_SOURCE_SUFFIX}`);

type PathRule = { category: RiskCategory; test: (p: string) => boolean };

const PATH_RULES: PathRule[] = [
  {
    category: 'auth-login',
    test: (p) =>
      /(^|\/)(auth|login|signin|sign-in|oauth|sso|passport)(\/|$)/i.test(p) ||
      /(^|\/)[^/]*(login|oauth|password|jwt)[^/]*$/i.test(p),
  },
  {
    category: 'secrets-env',
    test: (p) =>
      /(^|\/)\.env(\.|$)/i.test(p) ||
      /(^|\/)(secrets?|credentials)(\.|\/|$)/i.test(p) ||
      /\.(pem|key|p12|pfx)$/i.test(p) ||
      /(^|\/)\.ssh\//i.test(p) ||
      /(^|\/)\.aws\/credentials$/i.test(p) ||
      /(^|\/)(id_rsa|id_ed25519)/i.test(p) ||
      /(^|\/)\.(npmrc|pypirc|netrc)$/i.test(p),
  },
  {
    category: 'prod-db',
    test: (p) =>
      /(prod|production).*(db|database|sql|postgres|mysql|mongo)/i.test(p) ||
      /(db|database|sql|postgres|mysql|mongo).*(prod|production)/i.test(p),
  },
  {
    category: 'migrations',
    test: (p) =>
      /(^|\/)migrations?\//i.test(p) ||
      /(^|\/)migrate\//i.test(p) ||
      /(^|\/)alembic\//i.test(p) ||
      /prisma\/migrations\//i.test(p) ||
      /drizzle\/.+\.sql$/i.test(p) ||
      /(^|\/)(knexfile|flyway)/i.test(p),
  },
  {
    category: 'github-workflows',
    // A workflow runs the steps of a local action with its own token and gates.
    test: (p) => /^\.github\/(workflows|actions)\//.test(p),
  },
  {
    category: 'release-tag',
    test: (p) => /(^|\/)(\.releaserc|release-please|semantic-release)/i.test(p),
  },
];

const DATA_DIR = /(^|\/)(data|dumps?|backups?|seeds?)\//i;
const DATA_EXT = /\.(sql|dump|csv)$/i;
// csv is a deletion signal (DATA_EXT) but not a keyword-scan target: it holds rows, not statements.
const SCANNED_DATA_EXT = /\.(sql|dump)$/i;
// `truncate` is also a shell command, an identifier prefix and English, and TABLE is optional in SQL,
// so the keyword counts only when whitespace and then a name-like token follow it (identifier char,
// quote/bracket identifier, `${`, `$N`, `:name`, ONLY, TABLE). A quote, comma, `(` or `=` right
// after it, or a longer identifier such as `truncateTargets`, does not match. Prose such as
// `truncate logs` still raises: conservative by design.
const DESTRUCTIVE_SQL = /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|DELETE\s+FROM|TRUNCATE\s+[\w"`[$:])/i;

const MIGRATIONS_RULE = PATH_RULES.find((r) => r.category === 'migrations');

/** Real data files are always keyword-scanned, even under a test or docs directory. */
const isDataFile = (p: string): boolean => SCANNED_DATA_EXT.test(p) || (MIGRATIONS_RULE?.test(p) ?? false);

const isKeywordScanExempt = (p: string): boolean =>
  !isDataFile(p) && (isTestPath(p) || isDocPath(p) || isMatcherSource(p));

/** True when `headRef` is a campaign worker branch (`<lane>/issue-N` or `<lane>/issue-N-<slug>`).
 * Absent/empty is treated as own-PR: the merge protocol already only considers campaign issues.
 * `isBlackholeBranchName` remains the blackhole-prefix predicate; this check accepts any catchup lane. */
export const isBlackholeCampaignBranch = (headRef?: string | null): boolean => {
  if (!headRef) return true;
  return parseCampaignWorkerBranch(headRef) !== null;
};

/** The status words of the forges' changed-file rows. */
const STATUS_WORDS = new Map([['added', 'A'], ['modified', 'M'], ['changed', 'M'], ['removed', 'D'], ['deleted', 'D'], ['renamed', 'R'], ['copied', 'C']]);

const versionChanged = (patch: string): boolean => {
  const minus = /^-.*["']version["']\s*:/m.test(patch);
  const plus = /^\+.*["']version["']\s*:/m.test(patch);
  return minus && plus;
};

const addPath = (bucket: Map<RiskCategory, string[]>, category: RiskCategory, path: string): void => {
  const list = bucket.get(category) ?? [];
  if (!list.includes(path)) list.push(path);
  bucket.set(category, list);
};

export const buildNeedsChefComment = (opts: {
  own_pr: boolean;
  headRef?: string | null;
  headIsFork?: boolean;
  reasons: MergeRiskReason[];
}): string => {
  const lines = [
    `${NEEDS_CHEF_COMMENT_PREFIX} left open for Chef (the owner) — not eligible for autonomous squash-merge.`,
    '',
  ];
  if (!opts.own_pr) {
    lines.push(
      opts.headIsFork
        ? '- not a blackhole campaign PR (its head branch is in a fork)'
        : `- not a blackhole campaign PR (head is \`${opts.headRef}\`, expected \`<lane>/issue-N[-slug]\`)`,
    );
  }
  for (const reason of opts.reasons) {
    lines.push(`- touches ${CATEGORY_LABEL[reason.category]}: ${reason.paths.join(', ')}`);
  }
  return lines.join('\n').trimEnd() + '\n';
};

const compileHoldPathMatchers = (holdPaths: readonly string[] = []): Array<(p: string) => boolean> =>
  holdPaths
    .map(posix)
    .filter((raw) => raw.length > 0)
    .map((raw) => {
      if (raw.endsWith('/')) return (p: string) => p.startsWith(raw);
      const glob = new Bun.Glob(raw);
      return (p: string) => glob.match(p);
    });

export const classifyMergeRisk = (input: {
  files: ChangedFile[];
  patches?: FilePatch[];
  headRef?: string | null;
  /** Whether the head branch lives in a fork: such a pull request is never the campaign's own. */
  headIsFork?: boolean;
  /** The repo's declared `release.version_bump`; a version change is release tooling only under `at-cut`. */
  versionBump?: VersionBumpModel;
  /** Optional repo-configured `release.hold_paths` held as `release-tag` under both `at-cut` and `per-pr`. */
  holdPaths?: readonly string[];
}): MergeRiskVerdict => {
  const versionBump = input.versionBump ?? DEFAULT_VERSION_BUMP;
  const holdMatchers = compileHoldPathMatchers(input.holdPaths);
  const bucket = new Map<RiskCategory, string[]>();

  for (const file of input.files) {
    const paths = [file.path, file.previousPath].filter((p): p is string => Boolean(p)).map(posix);
    for (const p of paths) {
      for (const rule of PATH_RULES) {
        if (rule.test(p)) addPath(bucket, rule.category, p);
      }
      if (holdMatchers.some((match) => match(p))) {
        addPath(bucket, 'release-tag', p);
      }
      // A rename removes its old path as a deletion does.
      const gone = file.status.startsWith('D') || (file.status.startsWith('R') && p !== paths[0]);
      if (gone && !isTestPath(p) && (DATA_DIR.test(p) || DATA_EXT.test(p))) {
        addPath(bucket, 'deletes-data', p);
      }
    }
  }

  for (const patch of input.patches ?? []) {
    const p = posix(patch.path);
    if (!isKeywordScanExempt(p) && DESTRUCTIVE_SQL.test(patch.patch)) addPath(bucket, 'deletes-data', p);
    if (versionBump === 'at-cut' && !isTestPath(p) && /(^|\/)package\.json$/.test(p) && versionChanged(patch.patch)) {
      addPath(bucket, 'release-tag', p);
    }
  }

  const reasons: MergeRiskReason[] = RISK_CATEGORIES.filter((c) => bucket.has(c)).map((category) => ({
    category,
    paths: bucket.get(category) ?? [],
  }));
  const own_pr = input.headIsFork !== true && isBlackholeCampaignBranch(input.headRef);
  const low_risk = reasons.length === 0;
  return {
    low_risk,
    own_pr,
    automerge: low_risk && own_pr,
    reasons,
    comment: buildNeedsChefComment({ own_pr, headRef: input.headRef, headIsFork: input.headIsFork, reasons }),
  };
};

const parseSnapshotFile = (entry: unknown, i: number): ChangedFile => {
  if (entry === null || typeof entry !== 'object') throw new Error(`files[${i}] must be an object`);
  const f = entry as { path?: unknown; status?: unknown; previousPath?: unknown };
  if (typeof f.path !== 'string' || typeof f.status !== 'string') {
    throw new Error(`files[${i}] needs string path and status`);
  }
  if (posix(f.path).trim() === '') throw new Error(`files[${i}].path must not be empty`);
  const status =
    STATUS_WORDS.get(f.status) ??
    (SINGLE_PATH_STATUS.test(f.status) || RENAME_OR_COPY_STATUS.test(f.status) ? f.status.charAt(0) : undefined);
  if (status === undefined) throw new Error(`files[${i}] has an unknown status ${JSON.stringify(f.status)}`);
  if (status === 'R' && typeof f.previousPath !== 'string') throw new Error(`files[${i}] is a rename and needs its previousPath`);
  if (typeof f.previousPath === 'string' && posix(f.previousPath).trim() === '') {
    throw new Error(`files[${i}].previousPath must not be empty`);
  }
  return {
    path: f.path,
    status,
    ...(typeof f.previousPath === 'string' ? { previousPath: f.previousPath } : {}),
  };
};

const parseSnapshotPatch = (entry: unknown, i: number): FilePatch => {
  if (entry === null || typeof entry !== 'object') throw new Error(`patches[${i}] must be an object`);
  const p = entry as { path?: unknown; patch?: unknown };
  if (typeof p.path !== 'string' || typeof p.patch !== 'string') {
    throw new Error(`patches[${i}] needs string path and patch`);
  }
  if (posix(p.path).trim() === '') throw new Error(`patches[${i}].path must not be empty`);
  return { path: p.path, patch: p.patch.replace(/\n$/, '') };
};

export const parseMergeRiskSnapshot = (raw: unknown): { files: ChangedFile[]; patches?: FilePatch[]; headRef?: string; headIsFork?: boolean } => {
  if (raw === null || typeof raw !== 'object') throw new Error('merge-risk snapshot must be an object');
  const snap = raw as { files?: unknown; patches?: unknown; headRef?: unknown; headIsFork?: unknown };
  if (!Array.isArray(snap.files)) throw new Error('merge-risk snapshot.files must be an array');
  const files = snap.files.map(parseSnapshotFile);
  if (snap.headRef !== undefined && typeof snap.headRef !== 'string') throw new Error('merge-risk snapshot.headRef must be a string');
  if (snap.headRef === '') throw new Error('merge-risk snapshot.headRef must not be empty');
  if (snap.headIsFork !== undefined && typeof snap.headIsFork !== 'boolean') throw new Error('merge-risk snapshot.headIsFork must be a boolean');
  if (snap.patches !== undefined && !Array.isArray(snap.patches)) throw new Error('merge-risk snapshot.patches must be an array');
  return {
    files,
    patches: Array.isArray(snap.patches) ? snap.patches.map(parseSnapshotPatch) : undefined,
    headRef: snap.headRef,
    headIsFork: snap.headIsFork,
  };
};
