import type { CheckpointMeta } from './types.ts';

export function parseCheckpointFrontmatter(content: string): CheckpointMeta {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};

  const meta: CheckpointMeta = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key === 'orchestrator_turn_id') {
      const turn = Number(val);
      if (val !== '' && Number.isFinite(turn)) meta.orchestrator_turn_id = turn;
    }
    else if (key === 'last_completed_phase') meta.last_completed_phase = val;
    else if (key === 'refreshed_at') meta.refreshed_at = val;
  }
  return meta;
}

const headingLine = (heading: string) => (line: string): boolean => line.trimEnd() === `## ${heading}`;

/** Whether the checkpoint has a `## <heading>` line. A heading named inside a sentence is prose, not a section. */
export function hasCheckpointSection(checkpointBody: string | undefined, heading: string): boolean {
  return checkpointBody?.split('\n').some(headingLine(heading)) ?? false;
}

/** Trimmed body of the checkpoint's `## <heading>` section, or null when absent or empty. The heading must start its line, and the section ends at the next line that starts with `## `. */
export function checkpointSection(checkpointBody: string | undefined, heading: string): string | null {
  const lines = checkpointBody?.split('\n') ?? [];
  const start = lines.findIndex(headingLine(heading));
  if (start < 0) return null;
  const next = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start + 1, next < 0 ? undefined : next).join('\n').trim() || null;
}

const BULLET = /^[-*]\s+/;
/** What a checkpoint writes for an empty section, a note in brackets allowed (`none (barrier cleared)`). */
const EMPTY_MARKER = /^(?:none|\(none\)|[-–—]|n\/a|nothing)(?:\s+\([^)]*\))?\.?$/i;

const sectionLines = (checkpointBody: string | undefined, heading: string): string[] =>
  (checkpointSection(checkpointBody, heading) ?? '').split('\n').map((line) => line.trim());

const itemsOf = (lines: string[]): string[] => lines.map((line) => line.replace(BULLET, '')).filter((line) => line !== '' && !EMPTY_MARKER.test(line));

/** The lines of a checkpoint section without their bullets, blank lines and empty markers. */
export const checkpointItems = (checkpointBody: string | undefined, heading: string): string[] => itemsOf(sectionLines(checkpointBody, heading));

/** The workers of `## In-flight workers`: one bullet each (`checkpoint-protocol.md`), so a sentence or a wrapped line there is no worker. */
export const checkpointWorkers = (checkpointBody: string | undefined): string[] =>
  itemsOf(sectionLines(checkpointBody, 'In-flight workers').filter((line) => BULLET.test(line)));
