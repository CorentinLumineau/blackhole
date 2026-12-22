/**
 * The owner-rulings ledger (`documentation/reference/product-principles.md`), read and appended.
 * Two entry shapes are live: `### <slug>` under `## Rulings` (what is written now, shared with mercure)
 * and the older `## Ruling: <slug>`. Existing entries are never rewritten or renumbered.
 */
export const RULINGS_LEDGER_PATH = 'documentation/reference/product-principles.md';

export type Ruling = { slug: string; id: string | null; status: string | null };
export type RulingInput = {
  slug: string;
  date: string;
  source: string;
  verbatim: string;
  interpretation: string;
  surface: string[];
  keywords: string[];
  related?: string;
};
type LayoutLine = { kind: 'field'; name: string; dated: boolean } | { kind: 'quote' } | { kind: 'blank' };
export type RulingLayout = LayoutLine[];

type Entry = { slug: string; start: number; end: number; body: string; placeholder: boolean };

const RULINGS_HEADING = /^## Rulings[ \t]*$/m;
const REQUIRED_FIELDS = ['Id', 'Status', 'Date', 'Source', 'Interpretation', 'Surface', 'Keywords'];
const blankOut = (s: string): string => s.replace(/[^\n]/g, ' ');
/** Comments and code fences blanked at equal length: they hold sample entries whose ids and headings are not real. */
const mask = (text: string): string => text.replace(/^<!--[\s\S]*?-->/gm, blankOut).replace(/^(```|~~~)[\s\S]*?^\1/gm, blankOut);
const idNumber = (id: string | null): number => Number(/^R-(\d+)/.exec(id ?? '')?.[1] ?? 0);
/** Only field, quote and continuation lines: an entry somebody wrote prose under is theirs, not a sample. */
const isSample = (slug: string, body: string): boolean =>
  /^\{[^{}]*\}$/.test(slug) && idNumber(fieldOf(body, 'Id')) === 0 && body.split('\n').slice(1).every((l) => /^(?:$|- \*\*|>|[ \t])/.test(l));

/** `[start, end)` of the `## Rulings` section body, or null. */
const rulingsSection = (masked: string): { start: number; end: number } | null => {
  const m = RULINGS_HEADING.exec(masked);
  if (!m) return null;
  const start = m.index + m[0].length;
  const next = masked.slice(start).search(/^#{1,2} /m);
  return { start, end: next < 0 ? masked.length : start + next };
};

const entriesOf = (text: string): Entry[] => {
  const masked = mask(text);
  const section = rulingsSection(masked);
  const headings = [...masked.matchAll(/^(#{1,6}) (.*)$/gm)];
  return headings.flatMap((h, i) => {
    const inSection = section !== null && h.index >= section.start && h.index < section.end;
    const slug = h[1] === '###' && inSection ? h[2].trim() : h[1] === '##' ? /^Ruling:\s*(.+)$/.exec(h[2])?.[1].trim() : undefined;
    if (!slug) return [];
    const next = headings.slice(i + 1).find((n) => n[1].length <= h[1].length)?.index ?? text.length;
    // A comment after a sample entry is the template's guidance, not part of the entry.
    const comment = /^<!--/m.exec(text.slice(h.index, next));
    const cut = comment ? h.index + comment.index : next;
    const placeholder = isSample(slug, masked.slice(h.index, cut));
    const end = placeholder ? cut : next;
    return [{ slug, start: h.index, end, body: masked.slice(h.index, end), placeholder }];
  });
};

const fieldOf = (body: string, name: string): string | null => new RegExp(`^- \\*\\*${name}\\*\\*[^:\\n]*:[ \\t]*(.*)$`, 'm').exec(body)?.[1].trim() ?? null;

/** Every real ruling of either shape, in file order; `id` is null on an entry written without one. */
export const parseRulings = (text: string): Ruling[] =>
  entriesOf(text).filter((e) => !e.placeholder).map((e) => ({ slug: e.slug, id: fieldOf(e.body, 'Id'), status: fieldOf(e.body, 'Status') }));

/** The entry layout a companion template shows in its placeholder entry, or null when it lacks a field the ledger needs. */
export const parseRulingLayout = (template: string): RulingLayout | null => {
  const entry = entriesOf(template).find((e) => e.placeholder);
  if (!entry) return null;
  const lines: RulingLayout = [];
  for (const line of entry.body.split('\n').slice(1)) {
    const field = /^- \*\*([^*]+)\*\*([^:]*):/.exec(line);
    if (field) lines.push(field[1] === 'Verbatim' ? { kind: 'quote' } : { kind: 'field', name: field[1], dated: field[2].includes('(') });
    else if (line.startsWith('>')) lines.push({ kind: 'quote' });
    else if (line.trim() === '' && lines.at(-1)?.kind !== 'blank') lines.push({ kind: 'blank' });
  }
  const has = (name: string): boolean => lines.some((l) => l.kind === 'field' && l.name === name);
  return REQUIRED_FIELDS.every(has) && lines.filter((l) => l.kind === 'quote').length === 1 ? lines : null;
};

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

const renderEntry = (layout: RulingLayout, input: RulingInput, id: string): string => {
  const values: Record<string, string | undefined> = {
    Id: id,
    Status: 'active',
    Date: input.date,
    Source: oneLine(input.source),
    Interpretation: oneLine(input.interpretation),
    Surface: input.surface.map((s) => `\`${s}\``).join(', '),
    Keywords: `\`${input.keywords.join(', ')}\``,
    Related: input.related === undefined ? undefined : oneLine(input.related),
  };
  const quote = `"${input.verbatim.replace(/\r\n?/g, '\n').trim()}"`.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
  const body = layout.flatMap((l) => {
    if (l.kind === 'blank') return [''];
    if (l.kind === 'quote') return [quote];
    return values[l.name] ? [`- **${l.name}**${l.dated ? ` (${input.date})` : ''}: ${values[l.name]}`] : [];
  });
  return `### ${input.slug}\n${body.join('\n').trimEnd()}\n`;
};

const inputError = (input: RulingInput): string | null => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug)) return 'slug must be kebab-case';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return 'date must be YYYY-MM-DD';
  for (const key of ['source', 'verbatim', 'interpretation'] as const) if (input[key].trim() === '') return `${key} is empty`;
  for (const key of ['surface', 'keywords'] as const) {
    if (input[key].length === 0) return `${key} is empty`;
    if (input[key].some((v) => /[`\r\n]/.test(v))) return `${key} holds a backtick or a line break`;
  }
  return null;
};

const setFrontmatter = (text: string, key: string, update: (old: string | null) => string): string => {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) throw new Error('the rulings ledger has no frontmatter');
  const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm');
  const block = line.test(m[1]) ? m[1].replace(line, (_, old: string) => `${key}: ${update(old)}`) : `${m[1]}\n${key}: ${update(null)}`;
  return `---\n${block}\n---${text.slice(m[0].length)}`;
};

const revisionOf = (old: string | null): number => {
  const value = (old ?? '0').replace(/["']/g, '').trim();
  if (!/^\d+$/.test(value)) throw new Error(`rulings_revision ${JSON.stringify(old)} is not a number`);
  return Number(value);
};

/**
 * `text` with the ruling appended under `## Rulings` (created at the end when absent), the next free
 * id across both shapes, `rulings_revision` + 1 and `last_updated` set. A template's placeholder entry
 * is replaced by the first real one. A file in CRLF stays in CRLF. Throws on bad input or a slug already in the ledger. Pure.
 */
export const appendRuling = (source: string, input: RulingInput, layout: RulingLayout): { text: string; id: string; revision: number } => {
  const crlf = /\r\n/.test(source);
  if (crlf && /(?:^|[^\r])\n/.test(source)) throw new Error('the rulings ledger mixes CRLF and LF line endings');
  const text = crlf ? source.replaceAll('\r\n', '\n') : source;
  const bad = inputError(input);
  if (bad) throw new Error(bad);
  const rulings = parseRulings(text);
  if (rulings.some((r) => r.slug === input.slug)) throw new Error(`ruling "${input.slug}" already exists`);
  const id = `R-${String(Math.max(0, ...rulings.map((r) => idNumber(r.id))) + 1).padStart(3, '0')}`;
  const entry = renderEntry(layout, input, id);

  let body = text;
  const placeholder = entriesOf(body).find((e) => e.placeholder);
  if (placeholder) body = body.slice(0, placeholder.start) + body.slice(placeholder.end);
  const section = rulingsSection(mask(body));
  if (!section) body = `${body.trimEnd()}\n\n## Rulings\n\n${entry}`;
  else {
    const at = placeholder && placeholder.start >= section.start && placeholder.start <= section.end ? placeholder.start : section.end;
    const rest = body.slice(at).trimStart();
    body = `${body.slice(0, at).trimEnd()}\n\n${entry}${rest ? `\n${rest}` : ''}`;
  }

  let revision = 0;
  body = setFrontmatter(body, 'rulings_revision', (old) => String((revision = revisionOf(old) + 1)));
  body = setFrontmatter(body, 'last_updated', (old) => (old?.startsWith('"') ? `"${input.date}"` : input.date));
  return { text: crlf ? body.replaceAll('\n', '\r\n') : body, id, revision };
};
