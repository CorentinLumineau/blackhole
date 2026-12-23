import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';
import { issueLabels, titleFiler, type PromotionAdapter, type PromotionConfig } from './finding-promotion.ts';
import { adapterForCampaign } from './forge-adapter/for-campaign.ts';
import { readJsonFile } from './fs.ts';
import { formatParetoLine } from './pareto.ts';

/** Who approved each exception to a check, and until when, relative to the repository root. */
export const REGISTER_PATH = 'scripts/lib/exceptions-register.json';

/** The approver of the entries that were there before the register: nobody. A person replaces it, or the entry goes. */
export const MIGRATION = { approver: 'migration', until: '2027-03-23' };

export type ExceptionRow = { list: string; key: string; 'approved-by': string; until: string };
export type ExceptionsRegister = { exceptions: ExceptionRow[]; not_exceptions: { list: string; file: string; reason: string }[] };
/** A list of exceptions as the code declares it in `file`, one key for each entry. */
export type LiveList = { list: string; file: string; keys: string[] };

/** One name may be declared in two files, so a list is known by both. */
export const listId = ({ file, list }: { file: string; list: string }): string => `${file} ${list}`;

const SCORE = { gain: 5, effort: 2 };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const time = Date.parse(value);
  // Date.parse moves a day that does not exist, such as February 30, to the next month in some runtimes.
  return !Number.isNaN(time) && utcDay(new Date(time)) === value;
};
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** An entry is valid through its last day. */
const isExpired = (row: ExceptionRow, today: string): boolean => isDay(row.until) && row.until < today;

const rowFindings = (row: ExceptionRow, today: string): string[] => {
  const at = `${row.list} "${row.key}"`;
  const { 'approved-by': approver, until } = row;
  if (!isText(approver)) return [`${at}: no approved-by`];
  if (!isDay(until)) return [`${at}: until is not a date (YYYY-MM-DD)`];
  if (approver === MIGRATION.approver && until > MIGRATION.until) return [`${at}: a migration row ends on ${MIGRATION.until} at the latest; a person approves a longer one`];
  return isExpired(row, today) ? [`${at}: ended on ${until}; a person approves it again, or the exception goes`] : [];
};

/**
 * What is wrong with the register: a row without an approver or a real end date, a row past it, an entry without a row, a
 * row without an entry, and a filled list (`filled`, as `listId` writes it) that is neither registered nor named as no exception.
 */
export const registerFindings = (
  { exceptions, not_exceptions: others }: ExceptionsRegister,
  { lists, filled, today }: { lists: readonly LiveList[]; filled: readonly string[]; today: string },
): string[] => {
  const id = (list: string, key: string): string => JSON.stringify([list, key]);
  const rows = exceptions.map((row) => id(row.list, row.key));
  const live = new Set(lists.flatMap(({ list, keys }) => keys.map((key) => id(list, key))));
  const known = new Set([...lists, ...others].map(listId));
  return [
    ...exceptions.flatMap((row) => rowFindings(row, today)),
    ...exceptions.filter((row, i) => rows.indexOf(id(row.list, row.key)) !== i).map((row) => `${row.list} "${row.key}": registered twice`),
    ...exceptions.filter((row) => !live.has(id(row.list, row.key))).map((row) => `${row.list} "${row.key}": the exception is gone, remove its row`),
    ...lists.flatMap(({ list, keys }) => keys.filter((key) => !rows.includes(id(list, key))).map((key) => `${list} "${key}": no row in ${REGISTER_PATH}`)),
    ...filled.filter((list) => !known.has(list)).map((list) => `${list}: a new list; register its entries, or say in not_exceptions why it holds none`),
    ...others.filter((o) => !isText(o.reason)).map((o) => `${listId(o)}: not_exceptions gives no reason`),
    ...others.filter((o) => !filled.includes(listId(o))).map((o) => `${listId(o)}: named in not_exceptions but not in the code, remove it`),
  ];
};

export const readRegister = (repoRoot: string): ExceptionsRegister => {
  const register = readJsonFile(path.join(repoRoot, REGISTER_PATH), REGISTER_PATH) as Partial<ExceptionsRegister>;
  if (!Array.isArray(register.exceptions) || !Array.isArray(register.not_exceptions)) throw new Error(`${REGISTER_PATH}: needs exceptions and not_exceptions`);
  return register as ExceptionsRegister;
};

export const expiryTitle = (list: string, until: string): string => `[Kaizen] expired exceptions: ${list} until ${until}`;

/** Files one issue for each list and end date that has passed. With nothing expired no forge is called. */
export const fileExpired = async (
  register: ExceptionsRegister,
  { today, config, openAdapter }: { today: string; config: PromotionConfig; openAdapter: () => PromotionAdapter },
): Promise<{ title: string; number: number; reused: boolean }[]> => {
  const groups = new Map<string, { row: ExceptionRow; keys: string[] }>();
  for (const row of register.exceptions.filter((r) => isExpired(r, today))) {
    const title = expiryTitle(row.list, row.until);
    groups.set(title, { row, keys: [...(groups.get(title)?.keys ?? []), row.key] });
  }
  if (groups.size === 0) return [];
  const file = await titleFiler(openAdapter());
  const done = [];
  for (const [title, { row, keys }] of groups) {
    const body = [
      `These exceptions of \`${row.list}\` ended on ${row.until}, and \`verify\` fails until each one is settled in \`${REGISTER_PATH}\`:`,
      '',
      ...keys.map((key) => `- \`${key}\``),
      '',
      'For each one, remove the reason for the exception and its row, or have a person approve it: their name in `approved-by` and a new `until`. An agent does not approve.',
      '',
      formatParetoLine(SCORE),
    ].join('\n');
    done.push({ title, ...(await file({ title, body, labels: issueLabels(config, SCORE) })) });
  }
  return done;
};

const USAGE = 'Usage: bun run scripts/lib/exceptions.ts --file-expired --campaign-dir <abs repo-root>/.blackhole';

const main = async (argv: string[]): Promise<number> => {
  const flags = parseFlags(argv);
  const campaignDir = flags['campaign-dir'];
  if (flags['file-expired'] !== true || typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir) || unknownFlagKeys(flags, ['file-expired', 'campaign-dir']).length > 0) {
    console.error(USAGE);
    return 2;
  }
  try {
    const repoRoot = path.dirname(path.resolve(campaignDir));
    if (!fs.existsSync(path.join(repoRoot, REGISTER_PATH))) {
      console.log(`No ${REGISTER_PATH} in this repository.`);
      return 0;
    }
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as PromotionConfig & { repo?: unknown; forge?: string };
    const { repo, forge } = config;
    if (!isText(repo)) throw new Error(`${configPath} has no repo`);
    const issues = await fileExpired(readRegister(repoRoot), { today: utcDay(), config, openAdapter: () => adapterForCampaign(campaignDir, { repo, forge }) });
    if (issues.length === 0) console.log('No exception has expired.');
    for (const { title, number, reused } of issues) console.log(`${reused ? 'Already filed' : 'Filed'} #${number}: ${title}`);
    return 0;
  } catch (error) {
    console.error(`exceptions: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
