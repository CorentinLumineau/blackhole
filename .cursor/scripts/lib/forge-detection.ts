import { spawnSync } from 'child_process';
import type { ForgeType } from './forge-adapter/types.ts';

export type ForgeDetectionResult = {
  forge: ForgeType;
  host: string | null;
  source: 'config' | 'origin';
};

const FORGE_TYPES: ForgeType[] = ['github', 'gitea', 'gitlab'];

export function isForgeType(value: string): value is ForgeType {
  return (FORGE_TYPES as string[]).includes(value);
}

/** Infer forge type from a git remote URL (ADR-027 / #682). */
export function detectForgeFromOrigin(url: string): ForgeType | null {
  const lower = url.toLowerCase();
  if (lower.includes('github.com') || lower.includes('github.enterprise')) return 'github';
  if (lower.includes('gitlab.com') || /gitlab[.\/]/.test(lower)) return 'gitlab';
  // Gitea: common self-hosted patterns — conservative heuristic
  if (lower.includes('/gitea/') || lower.includes('gitea.')) return 'gitea';
  return null;
}

export function readOriginUrl(repoRoot: string): string | null {
  const result = spawnSync('git', ['-C', repoRoot, 'remote', 'get-url', 'origin'], {
    encoding: 'utf-8',
  });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

export type ResolveForgeInput = {
  configForge?: string;
  originUrl?: string | null;
};

export type ResolveForgeSuccess = ForgeDetectionResult & { ok: true };
export type ResolveForgeFailure = { ok: false; detail: string };
export type ResolveForgeOutcome = ResolveForgeSuccess | ResolveForgeFailure;

/**
 * Resolve forge type per ADR-027: explicit config wins; else infer from origin;
 * mismatch between config and origin is fatal.
 */
export function resolveForgeType(input: ResolveForgeInput): ResolveForgeOutcome {
  const detected = input.originUrl ? detectForgeFromOrigin(input.originUrl) : null;
  const configured = input.configForge;

  if (configured) {
    if (!isForgeType(configured)) {
      return { ok: false, detail: `invalid forge "${configured}" — expected github, gitea, or gitlab` };
    }
    if (detected && detected !== configured) {
      return {
        ok: false,
        detail: `forge mismatch: config says "${configured}" but origin suggests "${detected}" (${input.originUrl})`,
      };
    }
    return {
      ok: true,
      forge: configured,
      host: hostFromOrigin(input.originUrl),
      source: 'config',
    };
  }

  if (!detected) {
    return {
      ok: false,
      detail: input.originUrl
        ? `could not detect forge type from origin URL: ${input.originUrl}`
        : 'no origin remote and no forge in config — set config.json forge explicitly',
    };
  }

  return {
    ok: true,
    forge: detected,
    host: hostFromOrigin(input.originUrl),
    source: 'origin',
  };
}

const SCP_ORIGIN_RE = /^(?:[^@/:\s]+@)?([^@/:\s]+):(?![/\\])(.+)$/;

export function hostFromOrigin(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed || /^file:/i.test(trimmed)) return null;
  if (trimmed.includes('://')) {
    try {
      return new URL(trimmed).host || null;
    } catch {
      return null;
    }
  }
  const scp = SCP_ORIGIN_RE.exec(trimmed);
  return scp ? scp[1] : null;
}

/**
 * The forge-agnostic origin parser: the host and the whole repository path after it (GitLab nested
 * groups stay whole), `.git` and trailing slashes stripped, case-insensitively. Null when the origin
 * names no host (a local path or `file://`) or the path has fewer than two segments.
 */
export function repoPathFromOrigin(url: string | null | undefined): { host: string; path: string } | null {
  const trimmed = url?.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!trimmed) return null;
  const parsed = trimmed.includes('://')
    ? /^(?!file:)[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/i.exec(trimmed)
    : SCP_ORIGIN_RE.exec(trimmed);
  if (!parsed) return null;
  const path = parsed[2].split('/').filter(Boolean).join('/');
  return path.includes('/') ? { host: parsed[1], path } : null;
}

export function resolveForgeForRepo(
  repoRoot: string,
  configForge?: string,
): ResolveForgeOutcome {
  return resolveForgeType({
    configForge,
    originUrl: readOriginUrl(repoRoot),
  });
}

const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/;

/**
 * Web URL of a pull request: GitHub `https://github.com/<repo>/pull/<n>`, Gitea
 * `https://<host>/<repo>/pulls/<n>`. Null when the forge has no supported shape here (GitLab), the
 * Gitea host is unknown, or `repo` is not `owner/name` — a caller must never get a guessed link.
 */
export function prWebUrl(forge: string, host: string | null, repo: string, pr: number): string | null {
  if (!Number.isInteger(pr) || pr <= 0) return null;
  const base = repoWebUrl(forge, host, repo);
  if (!base) return null;
  return forge === 'github' ? `${base}/pull/${pr}` : `${base}/pulls/${pr}`;
}

/** Web URL of an issue (`<repo page>/issues/<n>`), under the same rules as `prWebUrl`. */
export function issueWebUrl(forge: string, host: string | null, repo: string, issue: number): string | null {
  if (!Number.isInteger(issue) || issue <= 0) return null;
  const base = repoWebUrl(forge, host, repo);
  return base ? `${base}/issues/${issue}` : null;
}

/** Web URL of the repository page (GitHub, or Gitea with a known host); null otherwise, never guessed. */
export function repoWebUrl(forge: string, host: string | null, repo: string): string | null {
  if (!REPO_SLUG.test(repo)) return null;
  if (forge === 'github') return `https://github.com/${repo}`;
  if (forge === 'gitea' && host && /^[\w.-]+(:\d+)?$/.test(host)) return `https://${host}/${repo}`;
  return null;
}
