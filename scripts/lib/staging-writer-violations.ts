import { readComposedAgentDoc, readPlannerWithTracks } from './check-common.ts';
import { markdownHeadings, sectionEnd } from './markdown-headings.ts';

// V-STAGE-04: `scripts/stage-manifest.ts append` is the sole manifest writer
// (`blackhole-state.md` § Staging). A producer prompt must never instruct a hand-written write:
// (a) a manifest-entry append instruction in a paragraph that never names the writer, in that
// paragraph or its heading section, (b) a
// redirect, heredoc or `tee` into `manifest.json`, (c) a fenced JSON manifest example whose top
// level is a bare array (the shape every reader refuses).
const WRITER_NAME = 'stage-manifest.ts';
const APPEND_INSTRUCTION_RE = /\b(?:append|write)s?\s+(?:one|an?|the|each)\s+manifest\s+entr/i;
const MANIFEST_REDIRECT_RE = /(?:^|\s)\d?>>?\s*[^\s>]*manifest\.json|<<-?\s*['"]?\w+['"]?[^\n]*manifest\.json|\btee\b[^\n]*manifest\.json/;

// A paragraph is a blank-line-delimited run of lines. The enclosing heading section also counts
// as naming the writer, so a track module's second append sentence may point back at the writer
// named earlier in the same section.
const appendWithoutWriter = (content: string): number[] => {
  const lines = content.split('\n');
  const headings = markdownHeadings(lines);
  const sectionNamesWriter = (line: number): boolean => {
    const heading = headings.filter((h) => h.line <= line).pop();
    const [from, to] = heading ? [heading.line, sectionEnd(headings, heading, lines.length)] : [0, lines.length];
    return lines.slice(from, to).some((l) => l.includes(WRITER_NAME));
  };
  const flagged: number[] = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && lines[i].trim() !== '') continue;
    const paragraph = lines.slice(start, i).join('\n');
    if (APPEND_INSTRUCTION_RE.test(paragraph) && !paragraph.includes(WRITER_NAME) && !sectionNamesWriter(start)) {
      flagged.push(start + 1);
    }
    start = i + 1;
  }
  return flagged;
};

export const findManifestWriterViolations = (content: string, source: string): string[] => {
  const violations: string[] = appendWithoutWriter(content).map(
    (line) => `${source}:${line}: manifest-entry append instruction but ${WRITER_NAME} is named in neither its paragraph nor its section`,
  );

  for (const line of content.split('\n')) {
    if (MANIFEST_REDIRECT_RE.test(line)) {
      violations.push(`${source}: shell redirect/heredoc/tee into manifest.json (${line.trim().slice(0, 80)})`);
    }
  }

  for (const m of content.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    const body = m[1].trimStart();
    if (body.startsWith('[') && /"(?:staged_path|target_kind)"/.test(body)) {
      violations.push(`${source}: fenced JSON manifest example is a bare array; the manifest is an object {issue, updated_at, entries}`);
    }
  }
  return violations;
};

const GATE_MODULE_SOURCE = 'src/references/gate-modules/11-promote-review-artifact.md';

// `readSource` is injected so this module never imports the check harness's file reader.
export const findScannedManifestWriterViolations = (readSource: (rel: string) => string): string[] =>
  [
    { source: 'src/agents/planner.md', content: readPlannerWithTracks() },
    { source: 'src/agents/investigator.md', content: readComposedAgentDoc('src/agents/investigator.md') },
    { source: 'src/agents/implementer.md', content: readComposedAgentDoc('src/agents/implementer.md') },
    { source: GATE_MODULE_SOURCE, content: readSource(GATE_MODULE_SOURCE) },
  ].flatMap(({ source, content }) => findManifestWriterViolations(content, source));
