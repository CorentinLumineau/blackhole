import * as fs from 'fs';
import * as path from 'path';
import { splitUnescapedPipes, unescapeTableCell } from '../check-common.ts';
import { WITHHELD_TEXT, dateOf, type Sink } from './schema.ts';

export const DECISION_LOG_RELATIVE = 'documentation/reference/decision-log.md';
const DECISION_LOG_ARCHIVE_DIR = 'documentation/reference/_archive';

const logDate = (file: string, text: string): string => {
  const declared = /^last_updated:\s*(\S+)/m.exec(text.slice(0, 600))?.[1];
  return dateOf(declared, fs.statSync(file).mtime.toISOString());
};

function collectImplLogFiles(repoRoot: string, includeArchives: boolean): string[] {
  const logs = [path.join(repoRoot, DECISION_LOG_RELATIVE)];
  if (includeArchives) {
    const dir = path.join(repoRoot, DECISION_LOG_ARCHIVE_DIR);
    const archived = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^decision-log-.*\.md$/.test(n)).sort() : [];
    logs.push(...archived.map((n) => path.join(dir, n)));
  }
  return logs.filter((file) => fs.existsSync(file));
}

function parseImplTableRow(line: string, columns: readonly string[]): string[] | 'ignore' | 'malformed' {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return 'ignore';
  const cells = splitUnescapedPipes(trimmed.replace(/^\|/, '').replace(/\|$/, '')).map((c) => unescapeTableCell(c.trim()));
  if (cells.every((c) => /^:?-+:?$/.test(c)) || cells[0].toLowerCase() === columns[0].toLowerCase()) return 'ignore';
  return cells.length === columns.length ? cells : 'malformed';
}

function parseImplIssueCell(issueCell: string): { issues: number[]; prs: number[] } {
  // A cell reads `PR #428 / #421` (PR first, then the issue) or a bare issue number.
  const prPart = /PR\s*#?(\d+)/i.exec(issueCell);
  const prs = prPart ? [Number(prPart[1])].filter((n) => n > 0) : [];
  const issues = [...new Set((issueCell.replace(/PR\s*#?\d+/gi, '').match(/\d+/g) ?? []).map(Number))].filter((n) => n > 0);
  return { issues, prs };
}

function nextImplId(nativeId: string | null, lineNo: number, perIssue: Map<string, number>): string {
  const key = nativeId ?? '';
  const seen = (perIssue.get(key) ?? 0) + 1;
  perIssue.set(key, seen);
  return nativeId ? `impl:${nativeId}#${seen}` : `decision-log#${lineNo}`;
}

function projectImplLogLine(
  line: string,
  lineNo: number,
  ctx: { at: string; store: string; columns: readonly string[]; perIssue: Map<string, number> },
  sink: Sink,
): void {
  const parsed = parseImplTableRow(line, ctx.columns);
  if (parsed === 'ignore') return;
  if (parsed === 'malformed') return void sink.skip();
  const [issueCell, kind, , decision, why] = parsed;
  const refs = parseImplIssueCell(issueCell);
  const nativeId = refs.issues[0] !== undefined ? String(refs.issues[0]) : null;
  const redacted = sink.withheld(refs.issues);
  sink.add({
    id: nextImplId(nativeId, lineNo, ctx.perIssue),
    kind: 'impl',
    at: ctx.at,
    actor: 'implementer',
    refs,
    text: redacted ? WITHHELD_TEXT : decision,
    reason: redacted ? null : why || null,
    outcome: kind,
    pareto: null,
    source: { store: ctx.store, locator: `line ${lineNo + 1}` },
  });
}

/** Implementation decision records: the live log, then the rotated archives on request. */
export function projectImplLog(sink: Sink): void {
  const perIssue = new Map<string, number>();
  const columns = sink.section.decision_log_columns;
  for (const file of collectImplLogFiles(sink.repoRoot, Boolean(sink.opts.includeArchives))) {
    const text = fs.readFileSync(file, 'utf-8');
    const ctx = { at: logDate(file, text), store: path.relative(sink.repoRoot, file), columns, perIssue };
    text.split('\n').forEach((line, lineNo) => projectImplLogLine(line, lineNo, ctx, sink));
  }
}
