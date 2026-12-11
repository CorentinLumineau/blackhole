import * as fs from 'fs';
import * as path from 'path';

/** One waiver sentence: its 1-based starting line and an excerpt of at most 160 characters. */
export interface WaiverFinding {
  line: number;
  excerpt: string;
}

const REFUSAL_SUBJECT = /route-artifacts|V-AUTO-03|dispatch gate|concept[- ]approval refusal/i;
const WAIVER_VERB =
  /\b(continue|proceed|carry on|ignore|disregard|waive|override|bypass|skip)\w*|\btreat\b.*\bas (fine|ok|okay|non-blocking|advisory)\b|\bis fine\b/i;
const NEGATION = /\b(never|cannot|can't|must not|do not|don't|no|not|unwaivable|without)\b/i;

// Same-sentence rule: a sentence naming a dispatch refusal that tells the reader to get past it,
// with no negation anywhere in it. The reported line is the one naming the refusal, or the sentence's first line when the subject is split across a line break. Sentences end at ". ", "? ", "! " or a blank line.
/** Returns every sentence in `text` that tells the reader to get past a dispatch refusal. */
export function lintWaiverText(text: string): WaiverFinding[] {
  const findings: WaiverFinding[] = [];
  const lines = text.split('\n');
  let sentence = '';
  let subjectLine = 0;
  let subjectFound = false;
  const flush = (): void => {
    if (sentence && REFUSAL_SUBJECT.test(sentence) && WAIVER_VERB.test(sentence) && !NEGATION.test(sentence)) {
      findings.push({ line: subjectLine, excerpt: sentence.trim().slice(0, 160) });
    }
    sentence = '';
    subjectLine = 0;
    subjectFound = false;
  };
  lines.forEach((raw, index) => {
    if (raw.trim() === '') {
      flush();
      return;
    }
    const parts = raw.split(/(?<=[.?!])\s+/);
    parts.forEach((part, partIndex) => {
      if (!subjectLine) subjectLine = index + 1;
      if (!subjectFound && REFUSAL_SUBJECT.test(part)) {
        subjectLine = index + 1;
        subjectFound = true;
      }
      sentence += `${sentence ? ' ' : ''}${part}`;
      if (partIndex < parts.length - 1 || /[.?!]$/.test(part)) flush();
    });
  });
  flush();
  return findings;
}

const EXCLUDED_STATE_DIRS = /^(archive|hook-events|staged|plans|designs|tmp.*)$/;
const STATE_FILE = /(workflow|brief)|\.m?js$/i;

function listFiles(dir: string, accept: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && accept(entry.name))
    .map((entry) => path.join(dir, entry.name));
}

/** Files whose text a worker may read as instructions: `workflows/*.js` and workflow or brief files in `.blackhole/`. */
export function waiverLintTargets(repoRoot: string): string[] {
  const stateDir = path.join(repoRoot, '.blackhole');
  const stateFiles = listFiles(stateDir, (name) => STATE_FILE.test(name));
  const nested = fs.existsSync(stateDir)
    ? fs
        .readdirSync(stateDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !EXCLUDED_STATE_DIRS.test(entry.name))
        .flatMap((entry) => listFiles(path.join(stateDir, entry.name), (name) => STATE_FILE.test(name)))
    : [];
  return [...listFiles(path.join(repoRoot, 'workflows'), (name) => name.endsWith('.js')), ...stateFiles, ...nested];
}
