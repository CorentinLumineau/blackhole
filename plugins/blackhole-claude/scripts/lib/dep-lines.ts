import type { ForgeType } from './forge-adapter/types.ts';

/**
 * What may follow the number of a dependency line: a note in parentheses and a full stop. Any other text makes the line
 * prose, such as `After #12, the docs are out of date`.
 */
const LINE_END = String.raw`(?:\s+merges)?(?:\s*(?<note>\([^()]*(?:\([^()]*\)[^()]*)*\)))?\.?\s*$`;
const depLine = (target: string): RegExp => new RegExp(String.raw`^(?:blocked by|depends on|after)\s+${target}${LINE_END}`, 'i');

export const DEP_LINE_RE = depLine(String.raw`#(\d+)`);

const OWNER_NAME_LINE = depLine(String.raw`(?:([A-Za-z0-9][\w.-]*\/[\w.-]+))?(#)(\d+)`);
/**
 * A dependency line per forge, with the keywords of `DEP_LINE_RE`: the repo (absent for the own one), the sigil, the
 * number, and the group `note`. GitHub and Gitea name another repo as exactly `owner/name`; a GitLab project path may nest groups, and `!N` is
 * a merge request.
 */
export const FORGE_DEP_LINE_RE: Record<ForgeType, RegExp> = {
  github: OWNER_NAME_LINE,
  gitea: OWNER_NAME_LINE,
  gitlab: depLine(String.raw`(?:([A-Za-z0-9][\w.-]*(?:\/[\w.-]+)+))?([#!])(\d+)`),
};

/**
 * Splits `lines` for a write-back: `kept` is every line but the dependency lines, plus the first line with a note per
 * wanted dependency; `noted` names those, which need no canonical line. `keyOf` identifies the dependency of a match.
 */
export function splitDependencyLines(
  lines: string[],
  re: RegExp,
  keyOf: (match: RegExpMatchArray) => string,
  wanted: ReadonlySet<string>,
): { kept: string[]; noted: Set<string> } {
  const noted = new Set<string>();
  const kept = lines.filter((line) => {
    const match = line.trim().match(re);
    if (!match) return true;
    const key = keyOf(match);
    if (match.groups?.note === undefined || !wanted.has(key) || noted.has(key)) return false;
    noted.add(key);
    return true;
  });
  return { kept, noted };
}

function findDependenciesSection(lines: string[]): { start: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+dependencies\s*$/i.test(lines[i].trim())) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^##\s+/.test(lines[j])) {
          end = j;
          break;
        }
      }
      return { start: i, end };
    }
  }
  return null;
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }
  return out;
}

/**
 * Puts `depLines` at the top of the body's `## Dependencies` section (appending the section when
 * there is none) and returns the body. `nonDepLines` is the body already stripped of the lines
 * the caller owns; everything else, prose inside the section included, is kept in order.
 */
export function placeDependencyLines(nonDepLines: string[], depLines: string[]): string {
  if (depLines.length === 0) {
    return trimTrailingBlankLines(nonDepLines).join('\n');
  }

  const section = findDependenciesSection(nonDepLines);

  if (section) {
    const before = nonDepLines.slice(0, section.start + 1);
    // Everything strictly between the header and the next section that isn't
    // a dependency line (already filtered out above) — freeform prose,
    // blank lines, etc. This must be preserved, not discarded (V-FIX-01: the
    // prior slice-and-replace approach silently dropped non-dep content).
    const preserved = nonDepLines.slice(section.start + 1, section.end);
    const after = nonDepLines.slice(section.end);
    const result = [...before, ...depLines, ...preserved, ...after];
    return trimTrailingBlankLines(result).join('\n');
  }

  const result = [...nonDepLines];
  if (result.length > 0 && result[result.length - 1] !== '') {
    result.push('');
  }
  result.push('## Dependencies', ...depLines);
  return trimTrailingBlankLines(result).join('\n');
}
