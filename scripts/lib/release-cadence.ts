// Pure release-cadence helpers (ADR-003): semver, deterministic notes, Paris skip.
// Side-effecting cut/prepare live in scripts/release-cadence.ts.
import {
  publicEntries,
  renderGroupedBullets,
} from './release-notes.ts';
import { ATTESTATION_REL } from './release-gate.ts';
import { CADENCE_THRESHOLD, type PendingCommit } from './release-policy.ts';

export { CADENCE_THRESHOLD };

const NOTES_HEADING = (tag: string): string => `## Release — backlog-campaign ${tag}`;
const NOTES_WHATS_NEW = (tag: string): string => `### ✨ What's new in ${tag}`;
export const NOTES_FOOTER =
  '**Full feature overview:** see [v0.1.0 release notes](https://github.com/CorentinLumineau/blackhole/releases/tag/v0.1.0) · [README](https://github.com/CorentinLumineau/blackhole#readme)';

export type MergedPr = {
  number: number;
  title: string;
  body: string;
  mergedAt: string;
};

export type SemverBump = 'major' | 'minor' | 'patch';

/** CI cuts unless the owner's kill switch, repo variable `RELEASE_CADENCE_ENABLED`, is the string `false`. Local cuts skip this. */
export function cadenceEnvAllowsCut(env: NodeJS.ProcessEnv): boolean {
  if (env.CI !== 'true') return true;
  return env.RELEASE_CADENCE_ENABLED !== 'false';
}

/** GitHub Actions cron is UTC. Saturday 22:17 UTC is Sunday 00:17 in Europe/Paris under CEST. */
export function isEuropeParisSunday(now: Date): boolean {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Paris',
    weekday: 'long',
  }).format(now);
  return weekday === 'Sunday';
}

/** Automatic cuts skip Paris Sunday; `--force` is the maintainer emergency button. */
export function shouldSkipCadenceForParisSunday(now: Date, force: boolean): boolean {
  return !force && isEuropeParisSunday(now);
}

/** The subject of the cadence prepare commit for `tag`; `orphanReleaseTag` is its inverse. */
export function releasePrepareSubject(tag: string): string {
  return `chore(release): prepare ${tag} [skip release]`;
}

/**
 * The commit a resumed cut tags: the prepare commit, or the newest pending commit when every commit on top of
 * it changes only `ATTESTATION_REL`. The release gate reads the attestation at the tagged revision, and one made at
 * the bumped version can only be committed after the prepare commit. Any other change on top stays out of the
 * release its notes describe. `commits` is newest first; undefined when no commit has the prepare subject.
 */
export function preparedReleaseTagRev(commits: PendingCommit[], tag: string): string | undefined {
  const at = commits.findIndex((c) => c.subject === releasePrepareSubject(tag));
  if (at < 0) return undefined;
  const onTop = commits.slice(0, at);
  const attestationOnly = onTop.length > 0 && onTop.every((c) => c.paths.length > 0 && c.paths.every((p) => p === ATTESTATION_REL));
  return attestationOnly ? commits[0].sha : commits[at].sha;
}

/** The tag named by a cadence prepare commit subject, or null for any other subject. */
export function orphanReleaseTag(subject: string): string | null {
  const match = /^chore\(release\): prepare (v\d+\.\d+\.\d+) \[skip release\]$/.exec(subject);
  return match ? match[1]! : null;
}

export function headHasSkipRelease(subject: string): boolean {
  return subject.includes('[skip release]');
}

export function selectBatch(prs: MergedPr[], limit = CADENCE_THRESHOLD): MergedPr[] {
  return prs.slice(0, limit);
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** The package version when it is strictly above the tag version, else null. Never throws. */
export function earlyCutVersion(pkgVersion: string, tagVersion: string): string | null {
  const pkg = SEMVER.exec(pkgVersion);
  const tag = SEMVER.exec(tagVersion);
  if (!pkg || !tag) return null;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pkg[i]) - Number(tag[i]);
    if (diff !== 0) return diff > 0 ? pkgVersion : null;
  }
  return null;
}

/** The higher of the bumped package version and the classified version; never below the classification. */
export function higherCutVersion(early: string, classified: string): string {
  return earlyCutVersion(classified, early) ?? early;
}

function bumpSemver(base: string, bump: SemverBump): string {
  const match = SEMVER.exec(base);
  if (!match) {
    throw new Error(`Invalid semver base "${base}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  switch (bump) {
    case 'major':
      return `${major + 1}.0.0`;
    case 'minor':
      return `${major}.${minor + 1}.0`;
    case 'patch':
      return `${major}.${minor}.${patch + 1}`;
    default: {
      const exhaustive: never = bump;
      throw new Error(`Unhandled bump: ${exhaustive}`);
    }
  }
}

const MAJOR_TITLE = /^[a-z]+(\([^)]*\))?!:/i;
const MAJOR_BODY = /^BREAKING[ -]CHANGE:/m;
const MINOR_TITLE = /^feat(\([^)]*\))?:/i;

function classifySubjects(
  items: ReadonlyArray<{ title: string; body: string }>,
  baseVersion: string,
): { bump: SemverBump; nextVersion: string } {
  let bump: SemverBump = 'patch';
  for (const item of items) {
    if (MAJOR_TITLE.test(item.title) || MAJOR_BODY.test(item.body)) {
      bump = 'major';
      break;
    }
    if (MINOR_TITLE.test(item.title)) {
      bump = 'minor';
    }
  }
  return { bump, nextVersion: bumpSemver(baseVersion, bump) };
}

export function classifyBatch(
  prs: MergedPr[],
  baseVersion: string,
): { bump: SemverBump; nextVersion: string } {
  const sorted = [...prs].sort((a, b) => a.number - b.number);
  return classifySubjects(sorted, baseVersion);
}

export function buildDeterministicNotes(tag: string, prs: MergedPr[]): string {
  const entries = publicEntries(prs);
  const sections: string[] = [NOTES_HEADING(tag), '', NOTES_WHATS_NEW(tag), ''];
  if (entries.length > 0) {
    sections.push(...renderGroupedBullets(entries));
  } else {
    sections.push(
      'This release bundles maintenance and internal work only — nothing that changes the campaign protocol for users.',
      '',
    );
  }
  sections.push('---', '', NOTES_FOOTER, '');
  return sections.join('\n');
}

export const TRACKING_ISSUE_TITLE = 'release-cadence cut is failing on main';