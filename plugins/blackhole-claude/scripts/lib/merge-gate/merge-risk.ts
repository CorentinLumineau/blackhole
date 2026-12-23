// merge-risk.md — whether a green campaign PR is low-risk enough for blackhole to squash-merge
// itself. Pure function of the PR's changed files (and optional patches / head ref); the
// label, comment, and `gh pr merge` call stay in phase-loop.md.

import { isBlackholeBranchName, parseCampaignWorkerBranch } from '../campaign-branch.ts';
import { NEEDS_CHEF_LABEL } from '../campaign-status/queue.ts';
import { DEFAULT_VERSION_BUMP, normalizeHoldPath, type VersionBumpModel } from '../version-bump-model.ts';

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
  'github-workflows': '.github/workflows',
  'release-tag': 'release/tag tooling',
  'deletes-data': 'deletes data',
};

export type ChangedFile = {
  path: string;
  status: string;
  previousPath?: string;
};

export type FilePatch = { path: string; patch: string };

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
    test: (p) => /^\.github\/workflows\//.test(p),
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

const SINGLE_PATH_STATUS = /^[AMDTUXB]$/;
const RENAME_OR_COPY_STATUS = /^[RC][0-9]*$/;

export const filesFromNameStatus = (text: string): ChangedFile[] => {
  const files: ChangedFile[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    const lineNo = i + 1;
    const parts = line.split('\t');
    const code = parts[0] ?? '';
    if (RENAME_OR_COPY_STATUS.test(code)) {
      if (parts.length !== 3 || !parts[1].trim() || !parts[2].trim()) {
        throw new Error(
          `malformed --name-status line ${lineNo}: expected "<R|C>[score]\\t<old>\\t<new>", got ${JSON.stringify(line)}`,
        );
      }
      files.push({ path: parts[2], status: code.charAt(0), previousPath: parts[1] });
    } else if (SINGLE_PATH_STATUS.test(code)) {
      if (parts.length !== 2 || !parts[1].trim()) {
        throw new Error(
          `malformed --name-status line ${lineNo}: expected "<status>\\t<path>", got ${JSON.stringify(line)}`,
        );
      }
      files.push({ path: parts[1], status: code });
    } else {
      throw new Error(
        `malformed --name-status line ${lineNo}: invalid status or missing tab delimiter in ${JSON.stringify(line)}`,
      );
    }
  }
  return files;
};

/** Splits a `git diff` / `gh pr diff` unified patch into per-file hunks. A blob with no
 * `diff --git` headers is one patch at path `(patch)` so a raw SQL snippet still classifies. */
export const patchesFromUnifiedDiff = (text: string): FilePatch[] => {
  const patches: FilePatch[] = [];
  let currentPath: string | null = null;
  let buf: string[] = [];
  const flush = (): void => {
    if (currentPath !== null) patches.push({ path: currentPath, patch: buf.join('\n') });
    buf = [];
  };
  for (const line of text.split('\n')) {
    const git = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) {
      flush();
      currentPath = git[2];
      buf.push(line);
      continue;
    }
    buf.push(line);
  }
  if (currentPath !== null) {
    flush();
  } else if (text.trim()) {
    patches.push({ path: '(patch)', patch: text });
  }
  return patches;
};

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
    `${NEEDS_CHEF_COMMENT_PREFIX} left open for Chef (orchestrator) — not eligible for autonomous squash-merge.`,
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
      if (file.status.startsWith('D') && !isTestPath(p) && (DATA_DIR.test(p) || DATA_EXT.test(p))) {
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

export const parseMergeRiskSnapshot = (raw: unknown): { files: ChangedFile[]; patches?: FilePatch[]; headRef?: string; headIsFork?: boolean } => {
  if (raw === null || typeof raw !== 'object') throw new Error('merge-risk snapshot must be an object');
  const snap = raw as { files?: unknown; patches?: unknown; headRef?: unknown; headIsFork?: unknown };
  if (!Array.isArray(snap.files)) throw new Error('merge-risk snapshot.files must be an array');
  const files = snap.files.map((entry, i) => {
    if (entry === null || typeof entry !== 'object') throw new Error(`files[${i}] must be an object`);
    const f = entry as { path?: unknown; status?: unknown; previousPath?: unknown };
    if (typeof f.path !== 'string' || typeof f.status !== 'string') {
      throw new Error(`files[${i}] needs string path and status`);
    }
    return {
      path: f.path,
      status: f.status,
      ...(typeof f.previousPath === 'string' ? { previousPath: f.previousPath } : {}),
    };
  });
  const patches = Array.isArray(snap.patches)
    ? snap.patches.map((entry, i) => {
        if (entry === null || typeof entry !== 'object') throw new Error(`patches[${i}] must be an object`);
        const p = entry as { path?: unknown; patch?: unknown };
        if (typeof p.path !== 'string' || typeof p.patch !== 'string') {
          throw new Error(`patches[${i}] needs string path and patch`);
        }
        return { path: p.path, patch: p.patch };
      })
    : undefined;
  const headRef = typeof snap.headRef === 'string' ? snap.headRef : undefined;
  const headIsFork = typeof snap.headIsFork === 'boolean' ? snap.headIsFork : undefined;
  return { files, patches, headRef, headIsFork };
};
