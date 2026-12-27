import * as fs from 'fs';
import * as path from 'path';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { resolveProjectName, templatePath } from './lib/companion-file-sync.ts';
import { activeMercureRoot } from './lib/mercure-install.ts';
import { appendRuling, parseRulingLayout, RULINGS_LEDGER_PATH, type RulingInput, type RulingLayout } from './lib/rulings-ledger.ts';

const USAGE =
  'Usage: bun run --cwd <plugin root> scripts/record-ruling.ts --repo-root <abs> --slug <kebab> --source <where> --verbatim <exact words> ' +
  '--interpretation <constraint> --surface <glob> [--surface <glob>...] --keywords <term,term> [--related <refs>] [--date YYYY-MM-DD]';
const LEDGER_TEMPLATE = 'product-principles.md';
const REQUIRED_FLAGS = ['repo-root', 'slug', 'source', 'verbatim', 'interpretation', 'surface', 'keywords'] as const;
const KNOWN_FLAGS = [...REQUIRED_FLAGS, 'related', 'date'] as const;

export type RecordedRuling = { id: string; slug: string; path: string; rulings_revision: number; template: string };
export type RecordRulingCliArgs = { repoRoot: string; input: RulingInput };

const failUsage = (message: string | null): never => {
  console.error(message ? `${message}\n${USAGE}` : USAGE);
  process.exit(2);
};

export const parseCliArgs = (
  argv: string[],
  options: { onError?: (message: string | null) => never; today?: string } = {},
): RecordRulingCliArgs => {
  const onError = options.onError ?? failUsage;
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...KNOWN_FLAGS]);
  if (unknown.length) onError(`unknown flag: ${unknown.join(', ')}`);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) onError(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--') || next.trim() === '') {
      onError(`--${key} requires a non-empty value`);
    }
    i += 1;
  }

  const required = (key: (typeof REQUIRED_FLAGS)[number]): string => {
    const value = flags[key];
    if (value === undefined) return onError(null);
    if (typeof value !== 'string' || value.trim() === '') return onError(`--${key} requires a non-empty value`);
    return value;
  };

  const optional = (key: 'related' | 'date'): string | undefined => {
    const value = flags[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.trim() === '') return onError(`--${key} requires a non-empty value`);
    return value;
  };

  const repoRoot = path.resolve(required('repo-root'));
  const slug = required('slug');
  const source = required('source');
  const verbatim = required('verbatim');
  const interpretation = required('interpretation');
  required('surface');
  const surface = flagValues(argv, 'surface').map((s) => s.trim()).filter(Boolean);
  if (surface.length === 0) onError('--surface requires a non-empty value');
  const keywords = required('keywords').split(',').map((s) => s.trim()).filter(Boolean);
  if (keywords.length === 0) onError('--keywords requires at least one non-empty keyword');

  return {
    repoRoot,
    input: {
      slug,
      source,
      verbatim,
      interpretation,
      surface,
      keywords,
      related: optional('related'),
      date: optional('date') ?? options.today ?? new Date().toISOString().slice(0, 10),
    },
  };
};

/**
 * Appends one ruling to the repo's ledger. The entry layout comes from the active mercure's companion
 * template, or from the bundled one when mercure is absent or its template lacks a needed field. A
 * missing ledger is created from the same template.
 */
export const recordRuling = (repoRoot: string, input: RulingInput, options: { mercureRoot?: string | null } = {}): RecordedRuling => {
  const mercureRoot = options.mercureRoot === undefined ? activeMercureRoot(repoRoot) : options.mercureRoot;
  // `env: {}`: a plugin-root variable can name an older install, whose template has no readable layout.
  const candidates = [...new Set([mercureRoot, null])].map((root) => templatePath(repoRoot, LEDGER_TEMPLATE, { mercureRoot: root, env: {} }));
  let found: { file: string; template: string; layout: RulingLayout } | null = null;
  for (const file of candidates) {
    const template = fs.readFileSync(file, 'utf-8');
    const layout = parseRulingLayout(template);
    if (layout && !found) found = { file, template, layout };
  }
  if (!found) throw new Error(`no usable ruling layout in ${candidates.join(' or ')}`);

  const target = path.join(repoRoot, RULINGS_LEDGER_PATH);
  const current = fs.existsSync(target)
    ? fs.readFileSync(target, 'utf-8')
    // The scaffold's revision counts no ruling yet, so the first append must land on 1.
    : found.template.replaceAll('{project-name}', resolveProjectName(repoRoot)).replace(/^(created|last_updated): "?\{YYYY-MM-DD\}"?$/gm, `$1: ${input.date}`).replace(/^rulings_revision: .*$/m, 'rulings_revision: 0');
  const { text, id, revision } = appendRuling(current, input, found.layout);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(`${target}.tmp`, text);
  fs.renameSync(`${target}.tmp`, target);
  return { id, slug: input.slug, path: RULINGS_LEDGER_PATH, rulings_revision: revision, template: found.file };
};

export const main = (argv: string[] = process.argv.slice(2)): void => {
  const { repoRoot, input } = parseCliArgs(argv);
  try {
    // The template's path differs per machine and is of no use to the caller.
    const { template: _template, ...recorded } = recordRuling(repoRoot, input);
    console.log(JSON.stringify(recorded));
  } catch (err) {
    console.error(`record-ruling: ${(err as Error).message}\n${USAGE}`);
    process.exit(1);
  }
};

if (import.meta.main) main();
