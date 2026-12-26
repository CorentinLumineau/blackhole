import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { resolveDocContract } from './lib/doc-contract.ts';
import { buildDecisionJournal, filterRecords, type DecisionRecord, type RecordFilters } from './lib/decision-journal.ts';

// Read-only search over the campaign's decision stores, projected into the shared decision record
// shape. Opens no file for writing.

const KNOWN_FLAGS = [
  'campaign-dir',
  'json',
  'kind',
  'issue',
  'pr',
  'actor',
  'since',
  'text',
  'include-archives',
  'include-security-text',
];

const USAGE =
  'Usage: bun run --cwd <plugin root> scripts/decision-journal.ts [--campaign-dir <dir>] [--json] [--kind <kind>] ' +
  '[--issue <n>] [--pr <n>] [--actor <name>] [--since <date>] [--text <substring>] [--include-archives] [--include-security-text]';

const fail = (message: string): never => {
  console.error(`decision-journal: ${message}\n${USAGE}`);
  process.exit(2);
};

const stringFlag = (flags: Flags, name: string): string | undefined => {
  const v = flags[name];
  if (v === undefined) return undefined;
  return typeof v === 'string' ? v : fail(`--${name} needs a value`);
};

const numberFlag = (flags: Flags, name: string): number | undefined => {
  const v = stringFlag(flags, name);
  if (v === undefined) return undefined;
  return /^[1-9]\d*$/.test(v) ? Number(v) : fail(`--${name} must be a positive integer, got ${v}`);
};

const row = (r: DecisionRecord): string =>
  [r.at.slice(0, 10), r.kind.padEnd(6), r.id, r.actor, r.outcome ?? '-', r.text.length > 80 ? `${r.text.slice(0, 77)}...` : r.text].join('  ');

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const includeArchives = booleanFlag(flags, 'include-archives', fail);
  const includeSecurityText = booleanFlag(flags, 'include-security-text', fail);
  const json = booleanFlag(flags, 'json', fail);

  const campaignDir = path.resolve(stringFlag(flags, 'campaign-dir') ?? '.blackhole');
  const repoRoot = path.dirname(campaignDir);
  const contract = resolveDocContract(repoRoot).contract.decision_record;

  const kind = stringFlag(flags, 'kind');
  if (kind !== undefined && !contract.kinds.includes(kind)) fail(`unknown --kind ${kind}; expected one of ${contract.kinds.join(', ')}`);
  const since = stringFlag(flags, 'since');
  if (since !== undefined && Number.isNaN(Date.parse(since))) fail(`--since must be an ISO date, got ${since}`);
  const filters: RecordFilters = {
    kind, issue: numberFlag(flags, 'issue'), pr: numberFlag(flags, 'pr'),
    actor: stringFlag(flags, 'actor'), since, text: stringFlag(flags, 'text'),
  };

  const journal = buildDecisionJournal(campaignDir, {
    repoRoot, contract,
    includeArchives,
    includeSecurityText,
  });
  const records = filterRecords(journal.records, filters);
  if (json) {
    console.log(JSON.stringify({ records, skipped: journal.skipped }, null, 2));
    return;
  }
  for (const r of records) console.log(row(r));
  console.log(`${records.length} record(s), ${journal.skipped} skipped`);
}

if (import.meta.main) {
  main();
}
