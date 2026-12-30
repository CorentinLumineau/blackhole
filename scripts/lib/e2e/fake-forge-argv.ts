import { UNSCRIPTED_STATUS, type ForgeContext, type ForgeState, type HandleResult } from './fake-forge-state.ts';

// CLI argv parsing, read/write classification, porcelain flag specs, `--help` usage, and `--jq` evaluation.

export type ParsedApiArgv = { method: string; path: string[]; params: URLSearchParams; input: boolean; fields?: Record<string, unknown>; jq?: string };

export const JQ_PATH = /^(\.[A-Za-z_][A-Za-z0-9_]*)+$/;
export const JQ_FLAGS = new Set(['--jq', '-q']);

/** gh's `-F` value: `true`, `false`, `null` and integers are typed, anything else is a string. A `@file` value is not
 *  read, so it makes the argv unscripted. */
const typedField = (value: string): unknown | null => {
  if (value.startsWith('@')) return null;
  if (value === 'true' || value === 'false') return value === 'true';
  if (value === 'null') return 'null';
  return /^-?\d+$/.test(value) ? Number(value) : value;
};

/** `gh api [-X METHOD] [--allow-escape-sequences] [--jq|-q <filter>] <endpoint> [--input - | -f/-F key=value...]`;
 *  anything else is null. As in gh, a field or `--input` with no `-X` makes the method POST, and a GET's fields are
 *  sent as query parameters. A `key[]` or `key[sub]` field, which gh nests into an array or object, is not built, so
 *  it is null; dangling or repeated `-X`, `--input`, or `--jq`/`-q` flags are also null. */
export const parseArgv = (argv: string[]): ParsedApiArgv | null => {
  if (argv[0] !== 'api') return null;
  let method: string | null = null;
  let endpoint: string | null = null;
  let input = false;
  let jq: string | undefined;
  let fields: Record<string, unknown> | undefined;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '-X') {
      if (method !== null || i + 1 >= argv.length || argv[i + 1] === '') return null;
      method = argv[++i];
    } else if (argv[i] === '--allow-escape-sequences') continue;
    else if (argv[i] === '--input') {
      if (input || argv[++i] !== '-') return null;
      input = true;
    } else if (JQ_FLAGS.has(argv[i])) {
      if (jq !== undefined || i + 1 >= argv.length) return null;
      jq = argv[++i];
    } else if (['-f', '--raw-field', '-F', '--field'].includes(argv[i])) {
      const typed = argv[i] === '-F' || argv[i] === '--field';
      const pair = argv[++i] ?? '';
      const at = pair.indexOf('=');
      if (at <= 0 || /[[\]]/.test(pair.slice(0, at))) return null;
      const value = typed ? typedField(pair.slice(at + 1)) : pair.slice(at + 1);
      if (value === null) return null;
      fields = { ...fields, [pair.slice(0, at)]: value === 'null' && typed ? null : value };
    } else if (endpoint === null) endpoint = argv[i];
    else return null;
  }
  if (endpoint === null || (input && fields)) return null;
  const url = new URL(endpoint, 'http://forge.invalid/');
  const verb = method ?? (fields || input ? 'POST' : 'GET');
  if (verb === 'GET' && fields) {
    for (const [key, value] of Object.entries(fields)) url.searchParams.append(key, String(value));
    fields = undefined;
  }
  return { method: verb, path: url.pathname.split('/').filter(Boolean).map(decodeURIComponent), params: url.searchParams, input, fields, ...(jq !== undefined ? { jq } : {}) };
};

const READ_VERBS = new Set(['view', 'list', 'checks', 'diff', 'status']);
/** The `gh api` flags a read may carry, by whether they take a value. A field flag is a read's query parameter only
 *  under an explicit `-X GET|HEAD`. */
const API_READ_VALUED = new Set(['--jq', '-q', '-H', '--header', '--cache', '--hostname', '-t', '--template']);
const API_READ_SWITCHES = new Set(['--paginate', '--slurp', '-i', '--include', '--silent', '--verbose']);
const API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field']);
const API_HELP_VALUED = new Set(['-X', '--method', '--input', ...API_FIELD_FLAGS, ...API_READ_VALUED]);
const API_HELP_SWITCHES = new Set(['--allow-escape-sequences', ...API_READ_SWITCHES]);

export const apiCallKind = (args: string[]): 'read' | 'write' => {
  let endpoint = false;
  let fields = false;
  let explicitGet = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-X' || a === '--method') {
      if (!/^(GET|HEAD)$/i.test(args[++i] ?? '')) return 'write';
      explicitGet = true;
    } else if (API_FIELD_FLAGS.has(a)) {
      fields = true;
      i++;
    } else if (API_READ_VALUED.has(a)) i++;
    else if (API_READ_SWITCHES.has(a)) continue;
    else if (a.startsWith('-') || endpoint) return 'write';
    else endpoint = true;
  }
  return fields && !explicitGet ? 'write' : 'read';
};

/** Whether `args` carries `--help` in flag position (before `--`, not as a valued flag's argument, and failing closed
 *  on any unknown flag outside the allowlisted valued/switch sets). */
const hasFlagHelp = (
  args: string[],
  valued: { has(k: string): boolean },
  switches: { has(k: string): boolean },
): boolean => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return false;
    if (a === '--help') return true;
    if (valued.has(a)) i++;
    else if (switches.has(a)) continue;
    else if (a.startsWith('-')) return false;
  }
  return false;
};

const NO_FLAGS = new Set<string>();

const porcelainHasHelp = (argv: string[]): boolean => {
  const form = PORCELAIN_FORMS[`${argv[0]} ${argv[1]}`];
  if (!form) return false;
  return hasFlagHelp(argv.slice(2), { has: (k) => form.valued.has(k) || REPO_FLAGS.has(k) }, new Set(form.switches));
};

const isHelpRequest = (argv: string[]): boolean => {
  if (argv[0] === '--help' || (argv[0] !== undefined && !argv[0].startsWith('-') && argv[1] === '--help')) return true;
  if (argv[0] === 'api') return hasFlagHelp(argv.slice(1), API_HELP_VALUED, API_HELP_SWITCHES);
  if (PORCELAIN_FORMS[`${argv[0]} ${argv[1]}`]) return porcelainHasHelp(argv);
  if (argv.length < 3 || argv[0].startsWith('-') || argv[1].startsWith('-')) return false;
  return hasFlagHelp(argv.slice(2), REPO_FLAGS, NO_FLAGS);
};

/** Whether a `gh` argv only reads the forge, failing closed: anything not provably a read is a write. Reads are a
 *  `--help` in flag position (before `--`, not a flag's value), `auth status`, `search`, a
 *  `<group> view|list|checks|diff|status`, and a `gh api` call `apiCallKind` passes: any flag outside its sets, a
 *  `--flag=value` or an attached `-Xvalue` included, makes it a write. */
export const forgeCallKind = (argv: string[]): 'read' | 'write' => {
  if (isHelpRequest(argv) || argv[0] === 'search' || (argv[0] === 'auth' && argv[1] === 'status')) return 'read';
  if (argv[0] === 'api') return apiCallKind(argv.slice(1));
  return argv.length > 1 && READ_VERBS.has(argv[1]) ? 'read' : 'write';
};

export const unscripted = (state: ForgeState, argv: string[]): HandleResult => ({
  state,
  status: UNSCRIPTED_STATUS,
  stdout: '',
  stderr: `e2e fake forge: unscripted argv: ${argv.join(' ')}\n`,
  write: { op: 'unscripted', kind: forgeCallKind(argv), argv },
});

export const flagValue = (argv: string[], long: string, short: string): string | undefined => {
  const at = argv.findIndex((a) => a === long || a === short);
  return at < 0 ? undefined : argv[at + 1];
};

export const REPO_FLAGS = new Set(['-R', '--repo']);
/** The value flags a porcelain form maps, keyed by every spelling to the flag's long name. */
export const flagSpec = (groups: string[][]): Map<string, string> => new Map(groups.flatMap((g) => g.map((f): [string, string] => [f, g[0]])));
export const PR_CREATE_FLAGS = flagSpec([['--title', '-t'], ['--body', '-b'], ['--head', '-H'], ['--base', '-B']]);
export const ISSUE_LIST_FLAGS = flagSpec([['--state', '-s'], ['--limit', '-L'], ['--label', '-l'], ['--json'], ['--jq', '-q']]);
export const ISSUE_VIEW_FLAGS = flagSpec([['--json'], ['--jq', '-q']]);
export const PR_VIEW_FLAGS = flagSpec([['--json'], ['--jq', '-q']]);
export const PR_LIST_FLAGS = flagSpec([['--state', '-s'], ['--limit', '-L'], ['--json'], ['--head', '-H'], ['--jq', '-q']]);
export const PR_MERGE_FLAGS = flagSpec([['--match-head-commit']]);
export const NO_VALUE_FLAGS = flagSpec([]);
export const PR_EDIT_FLAGS = flagSpec([['--title', '-t'], ['--body', '-b'], ['--base', '-B']]);
export const MERGE_METHODS = new Map([['--merge', 'merge'], ['--squash', 'squash'], ['--rebase', 'rebase']]);
export const DELETE_BRANCH_FLAGS = new Set(['--delete-branch', '-d']);

/** Each mapped porcelain command's selector, value flags and switches, which its `--help` lists. A `--help` right after
 *  one of its value flags is that flag's value, as cobra reads it, not a help request. */
export const PORCELAIN_FORMS: Record<string, { selector: string; valued: Map<string, string>; switches: string[] }> = {
  'issue view': { selector: '<number>', valued: ISSUE_VIEW_FLAGS, switches: [] },
  'issue list': { selector: '', valued: ISSUE_LIST_FLAGS, switches: [] },
  'pr view': { selector: '[<number> | <branch>]', valued: PR_VIEW_FLAGS, switches: [] },
  'pr list': { selector: '', valued: PR_LIST_FLAGS, switches: [] },
  'pr merge': { selector: '<number>', valued: PR_MERGE_FLAGS, switches: [...MERGE_METHODS.keys(), ...DELETE_BRANCH_FLAGS] },
  'pr edit': { selector: '<number>', valued: PR_EDIT_FLAGS, switches: [] },
  'pr create': { selector: '', valued: PR_CREATE_FLAGS, switches: [] },
  'pr checks': { selector: '[<number> | <branch>]', valued: NO_VALUE_FLAGS, switches: [] },
  'pr diff': { selector: '[<number> | <branch>]', valued: NO_VALUE_FLAGS, switches: [] },
};

/** gh's usage for a mapped form asked for `--help` in flag position; undefined for any other argv. */
export const helpText = (argv: string[]): string | undefined => {
  const form = PORCELAIN_FORMS[`${argv[0]} ${argv[1]}`];
  if (!form || !porcelainHasHelp(argv)) return undefined;
  const flags = [...form.valued.keys(), ...form.switches].map((f) => `  ${f}\n`).join('');
  return `Usage:  gh ${argv[0]} ${argv[1]}${form.selector ? ` ${form.selector}` : ''} [flags]\n\nFLAGS\n${flags}`;
};

/** gh's `--jq` for a plain `.a.b` path, a string printing raw, null as an empty line and anything else as JSON: the
 *  fallback when the host has no jq. Undefined for any other filter, and the path yields null where it would index an
 *  array or a scalar (a jq error whose text the fallback does not reproduce), so either call stays unscripted. */
export const jqPath = (filter: string): ((stdout: string) => string | null) | undefined => {
  if (!JQ_PATH.test(filter)) return undefined;
  const keys = filter.slice(1).split('.');
  return (stdout: string): string | null => {
    let value: unknown = JSON.parse(stdout);
    for (const key of keys) {
      if (value === null || value === undefined) break;
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      value = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : null;
    }
    return `${typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value)}\n`;
  };
};

/** Runs `filter` over `stdout` with the host jq, or the `.a.b` fallback without one; gh exits 1 with jq's message when the
 *  filter fails, after any write the call made. Null when the fallback cannot answer, so the caller goes unscripted. */
export const applyJq = (res: HandleResult, stdout: string, filter: string, ctx: ForgeContext): HandleResult | null => {
  if (!ctx.jq) {
    const path = jqPath(filter);
    if (!path) throw new Error(`applyJq: no host jq for the non-path filter ${filter}; callers send such a call unscripted first`);
    const out = path(stdout);
    return out === null ? null : { ...res, stdout: out };
  }
  const out = ctx.jq(filter, stdout);
  return out.ok ? { ...res, stdout: out.out } : { ...res, status: 1, stdout: '', stderr: out.err };
};

/** The positional args of a porcelain argv whose flags are all mapped, each at most once and followed by its value; null
 *  when one is not, since `flagValue` reads one value per flag and the handler would otherwise drop a flag or a repeat
 *  silently. */
export const positionals = (args: string[], spec: Map<string, string>): string[] | null => {
  const seen = new Set<string>();
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) {
      found.push(args[i]);
      continue;
    }
    const name = spec.get(args[i]);
    if (!name || seen.has(name) || i + 1 >= args.length) return null;
    seen.add(name);
    i++;
  }
  return found;
};
