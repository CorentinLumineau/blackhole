import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { isIsoDate } from '../campaign-status/record.ts';
import { readJsonIn } from '../campaign-status/record-json.ts';
import { type PendingOption } from '../campaign-status/pending-decisions.ts';

export const USAGE =
  'Usage: bun scripts/campaign-record.ts scope --kind <in|parked|deferred|blocked-upstream|out> --text <text> ' +
  '[--reason <text>] [--refs 1,2] [--filter] [--date YYYY-MM-DD] [--campaign-dir <dir>] | decision --text <text> [--refs 1,2] [--date YYYY-MM-DD] [--campaign-dir <dir>] ' +
  '| park --question <text> --options "A: consequence|B" --recommended <label> [--evidence <text>] [--refs 1,2] [--gate <name>] [--campaign-dir <dir>] | park --json-in <file|-> [--campaign-dir <dir>] ' +
  '| ask [--owner-gated] [--campaign-dir <dir>] | decide [--campaign-dir <dir>] | keep-awake --workers <n> [--wake-armed] [--campaign-dir <dir>] | rearm [--campaign-dir <dir>] | resolve --id PD-<n> --answer <text> [--date YYYY-MM-DD] [--campaign-dir <dir>] | resolve --json-in <file|-> [--campaign-dir <dir>]';

export type Flags = {
  kind?: string;
  text?: string;
  reason?: string;
  refs?: string;
  date?: string;
  filter: boolean;
  wakeArmed: boolean;
  ownerGated: boolean;
  campaignDir: string;
  workers?: string;
  question?: string;
  options?: string;
  recommended?: string;
  evidence?: string;
  gate?: string;
  id?: string;
  answer?: string;
  jsonIn?: string;
};

const VALUED_FLAGS: ReadonlyMap<string, keyof Flags> = new Map([
  ['--kind', 'kind'],
  ['--text', 'text'],
  ['--reason', 'reason'],
  ['--refs', 'refs'],
  ['--date', 'date'],
  ['--campaign-dir', 'campaignDir'],
  ['--question', 'question'],
  ['--options', 'options'],
  ['--recommended', 'recommended'],
  ['--evidence', 'evidence'],
  ['--gate', 'gate'],
  ['--id', 'id'],
  ['--answer', 'answer'],
  ['--workers', 'workers'],
  ['--json-in', 'jsonIn'],
]);

const BOOLEAN_FLAGS: ReadonlyMap<string, 'filter' | 'ownerGated' | 'wakeArmed'> = new Map([
  ['--filter', 'filter'],
  ['--owner-gated', 'ownerGated'],
  ['--wake-armed', 'wakeArmed'],
]);

/** Field flags a `--json-in` object replaces; mixing them is refused before any state is read. */
const JSON_IN_FIELD_FLAGS: Record<string, keyof Flags> = {
  '--question': 'question',
  '--options': 'options',
  '--recommended': 'recommended',
  '--evidence': 'evidence',
  '--refs': 'refs',
  '--gate': 'gate',
  '--id': 'id',
  '--answer': 'answer',
  '--date': 'date',
};

function readFlagValue(argv: string[], index: number, key: keyof Flags): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${argv[index]} needs a value. ${USAGE}`);
  return key === 'campaignDir' ? path.resolve(value) : value;
}

export function parseFlags(argv: string[]): Flags {
  const flags: Flags = { filter: false, wakeArmed: false, ownerGated: false, campaignDir: path.join(process.cwd(), '.blackhole') };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const key = VALUED_FLAGS.get(arg);
    if (key) {
      (flags as Record<string, unknown>)[key] = readFlagValue(argv, i, key);
      i++;
      continue;
    }
    const boolKey = BOOLEAN_FLAGS.get(arg);
    if (boolKey) {
      flags[boolKey] = true;
      continue;
    }
    throw new Error(`Unknown argument "${arg}". ${USAGE}`);
  }
  return flags;
}

export function parseRefs(refs: string | undefined): number[] | undefined {
  if (refs === undefined) return undefined;
  const out = refs.split(',').map((r) => r.trim().replace(/^#/, ''));
  if (out.some((r) => !/^\d+$/.test(r) || Number(r) <= 0)) throw new Error(`--refs takes issue or PR numbers, e.g. 12,14. ${USAGE}`);
  return [...new Set(out.map(Number))];
}

export function requireText(text: string | undefined, flag = '--text'): string {
  const t = (text ?? '').trim();
  if (!t) throw new Error(`${flag} is required. ${USAGE}`);
  if (t.includes('\n')) throw new Error(`${flag} is one line.`);
  return t;
}

/** `"A: consequence|B"` → options; the label is the text before the first ": ". */
export function parseOptions(raw: string | undefined): PendingOption[] {
  return requireText(raw, '--options').split('|').map((o) => {
    const at = o.indexOf(': ');
    const label = (at < 0 ? o : o.slice(0, at)).trim();
    const consequence = at < 0 ? '' : o.slice(at + 2).trim();
    return consequence ? { label, consequence } : { label };
  });
}

export function jsonInObject(flags: Flags, readInput: (src: string) => string): Record<string, unknown> | undefined {
  if (flags.jsonIn === undefined) return undefined;
  const mixed = Object.keys(JSON_IN_FIELD_FLAGS).filter((flag) => flags[JSON_IN_FIELD_FLAGS[flag]!] !== undefined);
  if (mixed.length) throw new Error(`--json-in replaces the field flags; remove ${mixed.join(', ')}.`);
  return readJsonIn(flags.jsonIn, readInput);
}

const today = (now: Date): string => now.toISOString().slice(0, 10);

export function dateOf(flags: Flags, now: Date): string {
  const d = flags.date ?? today(now);
  if (!isIsoDate(d)) throw new Error(`--date must be YYYY-MM-DD, got "${d}".`);
  return d;
}

export function readConfig(campaignDir: string): Record<string, unknown> {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`${configPath} is absent: the launch configuration gate writes it first.`);
  return readJsonFile(configPath, configPath) as Record<string, unknown>;
}

export function readOptionalJson(file: string): unknown {
  return fs.existsSync(file) ? readJsonFile(file, file) : null;
}
