import * as fs from 'fs';
import * as path from 'path';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { loadManifest } from './carry-staged-artifacts.ts';
import { isCarryTargetAllowed } from './carry-target-allowlist.ts';
import { analysisTargetPath, deriveConcernSlug, planTargetPath } from './concern-slug.ts';
import { resolveDocContract } from './doc-contract.ts';
import { unquote } from './doc-status-vocabulary.ts';
import { readJsonFile } from './fs.ts';
import { parseMemberCriteria } from './member-criteria.ts';
import { appendManifestEntry } from './stage-manifest.ts';

/**
 * Stages the durable copy of a campaign working document: `.blackhole/staged/<issue>/<name>` plus its
 * manifest entry. The issue's pull request carries it into `documentation/`. The working copy in
 * `.blackhole/plans/` is left as it is.
 */

/** Keys only the campaign's gates read; they mean nothing once the plan is a document. `track` stays: the review's audit triggers read it from the committed plan too. */
const CAMPAIGN_KEYS = ['plan_base_commit', 'task_type', 'threat_screen_passed', 'ui_gate', 'package_root'];

export const NOTE_KINDS = {
  research: { file: 'research', route: 'research' },
  investigate: { file: 'investigation', route: 'investigate' },
  analyze: { file: 'analysis', route: 'analyze' },
} as const;
export type NoteKind = keyof typeof NOTE_KINDS;

export type Staged = { staged_path: string; target_path: string; entry: 'added' | 'kept' };
type Context = { campaignDir: string; repoRoot: string; issue: number; now: string };
type Document = { route: string; sub_mode: string | null; produced_by: string; target_path: string; content: string; summary?: string };

/** The frontmatter as `[key, raw lines]`, so a list or a quoted value is carried through unparsed. */
function blocks(frontmatter: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const line of frontmatter.split(/\r?\n/)) {
    const key = /^([A-Za-z_][\w-]*):/.exec(line)?.[1];
    if (key) out.push([key, line]);
    else if (out.length && line.trim()) out[out.length - 1][1] += `\n${line}`;
  }
  return out;
}

/** `content` with the lifecycle keys of the resolved doc contract. A value the document already has wins, except `status` and `last_updated`. */
function withLifecycle(content: string, repoRoot: string, today: string, defaults: { type: string; summary: string; review_trigger: string; extra?: Record<string, string> }): string {
  const { frontmatter, body } = parseMdFrontmatter(content);
  const kept = new Map(blocks(frontmatter).filter(([key]) => !CAMPAIGN_KEYS.includes(key)));
  const fields = parseFrontmatterFields(frontmatter);
  const own = (key: string, value: string): string => (fields[key] && unquote(fields[key]) !== 'null' ? kept.get(key)! : `${key}: ${value}`);
  const lines = new Map<string, string>([
    ['type', `type: ${defaults.type}`],
    ['summary', own('summary', JSON.stringify(defaults.summary))],
    ['status', 'status: current'],
    ['review_trigger', own('review_trigger', JSON.stringify(defaults.review_trigger))],
    ['created', own('created', today)],
    ['last_updated', `last_updated: ${today}`],
    ...Object.entries(defaults.extra ?? {}).map(([key, value]): [string, string] => [key, `${key}: ${value}`]),
  ]);
  for (const [key, line] of kept) if (!lines.has(key)) lines.set(key, line);
  const missing = resolveDocContract(repoRoot).contract.lifecycle.required_keys.filter((key) => !lines.has(key));
  if (missing.length) throw new Error(`the doc contract of this repo also requires ${missing.join(', ')}: add it to the document's frontmatter and run this again`);
  return `---\n${[...lines.values()].join('\n')}\n---\n${body.startsWith('\n') ? body : `\n${body}`}`;
}

function read(file: string): string {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  if (!text.trim()) throw new Error(`nothing to stage: ${file} is missing or empty`);
  return text;
}

const issueOf = (file: string): number => Number(unquote(parseFrontmatterFields(parseMdFrontmatter(fs.readFileSync(file, 'utf-8')).frontmatter).issue ?? '').replace(/^#/, ''));

/** Whether another issue has a document staged to go to `target_path`. */
function isStagedElsewhere(ctx: Context, target_path: string): boolean {
  const stagedRoot = path.join(ctx.campaignDir, 'staged');
  const others = fs.existsSync(stagedRoot) ? fs.readdirSync(stagedRoot).filter((name) => name !== String(ctx.issue)) : [];
  return others.some((name) => loadManifest(path.join(stagedRoot, name, 'manifest.json'))?.entries.some((e) => e.target_path === target_path));
}

/** `target_path`, or the same name ending in `-<issue>` when a document of another issue is there or is staged to go there: two issues can share a title. */
function freeTarget(ctx: Context, target_path: string): string {
  const landed = path.join(ctx.repoRoot, target_path);
  const numbered = target_path.endsWith(`-issue-${ctx.issue}.md`);
  const taken = (!numbered && fs.existsSync(landed) && issueOf(landed) !== ctx.issue) || isStagedElsewhere(ctx, target_path);
  return taken ? target_path.replace(/\.md$/, `-${ctx.issue}.md`) : target_path;
}

/** Writes the staged file and its entry. A document already staged under the same route is refreshed where it is, so a second run never leaves two. */
function stage(ctx: Context, doc: Document): Staged {
  const dir = path.join(ctx.campaignDir, 'staged', String(ctx.issue));
  const manifestPath = path.join(dir, 'manifest.json');
  const before = loadManifest(manifestPath)?.entries.find((e) => e.route === doc.route && e.target_kind === 'new_file' && (doc.route !== 'hunt' || e.target_path === doc.target_path));
  const target_path = before?.target_path ?? (doc.route === 'hunt' ? doc.target_path : freeTarget(ctx, doc.target_path));
  const name = path.posix.basename(target_path);
  const staged_path = before?.staged_path ?? `.blackhole/staged/${ctx.issue}/${name}`;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.posix.basename(staged_path));
  const created = (text: string): string | undefined => blocks(parseMdFrontmatter(text).frontmatter).find(([key]) => key === 'created')?.[1];
  const [now, first] = [created(doc.content), before && fs.existsSync(file) ? created(fs.readFileSync(file, 'utf-8')) : undefined];
  fs.writeFileSync(`${file}.tmp`, now && first ? doc.content.replace(now, () => first) : doc.content);
  fs.renameSync(`${file}.tmp`, file);
  if (before) return { staged_path, target_path, entry: 'kept' };
  const { route, sub_mode, produced_by, summary } = doc;
  appendManifestEntry(manifestPath, ctx.issue, { route, sub_mode, produced_by, declared_at: ctx.now, staged_path, target_path, target_kind: 'new_file', ...(summary ? { summary } : {}) });
  return { staged_path, target_path, entry: 'added' };
}

/** The issue's title in the campaign queue; `given` wins. */
export function issueTitle(campaignDir: string, issue: number, given?: string): string {
  if (given) return given;
  const file = path.join(campaignDir, 'queue.json');
  const title = fs.existsSync(file) ? (readJsonFile(file, file) as { issues?: Record<string, { title?: string }> }).issues?.[String(issue)]?.title : undefined;
  if (!title) throw new Error(`issue #${issue} has no title in queue.json: pass --title`);
  return title;
}

/** Stages `plans/issue-<N>.md`. A plan of a sub-package that keeps its own `documentation/` goes there. */
export function stagePlan(ctx: Context, title: string): Staged {
  const content = read(path.join(ctx.campaignDir, 'plans', `issue-${ctx.issue}.md`));
  const fields = parseFrontmatterFields(parseMdFrontmatter(content).frontmatter);
  const root = unquote(fields.package_root ?? '').replace(/^\.?\/+|\/+$/g, '');
  const own = root !== '' && root !== 'null' && fs.existsSync(path.join(ctx.repoRoot, root, 'documentation'));
  const target_path = own ? `${root}/${planTargetPath(title, ctx.issue)}` : planTargetPath(title, ctx.issue);
  if (!isCarryTargetAllowed(target_path, own ? root : undefined)) throw new Error(`package_root ${JSON.stringify(root)} is not a directory a document can land in`);
  const durable = withLifecycle(content, ctx.repoRoot, ctx.now.slice(0, 10), { type: 'plan', summary: title, review_trigger: `on issue-close #${ctx.issue}`, extra: { issue: `"#${ctx.issue}"` } });
  return stage(ctx, { route: 'plan', sub_mode: null, produced_by: 'planner', target_path, content: durable });
}

/** Stages an investigator note as it is: the carry step rewrites its frontmatter. */
export function stageNote(ctx: Context, kind: NoteKind, title: string): Staged {
  const content = read(path.join(ctx.campaignDir, 'plans', `issue-${ctx.issue}-${NOTE_KINDS[kind].file}.md`));
  const slug = deriveConcernSlug(title, ctx.issue);
  const target_path = kind === 'analyze' ? analysisTargetPath(ctx.repoRoot, title, ctx.issue) : `documentation/investigations/${kind === 'research' ? 'research-' : ''}${slug}.md`;
  return stage(ctx, { route: NOTE_KINDS[kind].route, sub_mode: kind, produced_by: 'investigator', target_path, content, summary: title });
}

/** Stages `plans/hunt-<kind>-wave-<n>.md` on `issue`, one the wave filed: its pull request lands the report. */
export function stageHuntReport(ctx: Context, kind: string, wave: number): Staged {
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(kind)) throw new Error(`hunt kind ${JSON.stringify(kind)} is not kebab-case`);
  const content = read(path.join(ctx.campaignDir, 'plans', `hunt-${kind}-wave-${wave}.md`));
  const durable = withLifecycle(content, ctx.repoRoot, ctx.now.slice(0, 10), { type: 'analysis', summary: `Improvement hunt report: ${kind}, wave ${wave}`, review_trigger: 'on release' });
  // `scripts/hunt-wave.ts` numbers a wave from the local ledger and notes. A checkout that lost both can give a number whose report has landed or is staged.
  const name = `documentation/audits/hunt-${kind}-wave-${wave}`;
  const isTaken = fs.existsSync(path.join(ctx.repoRoot, `${name}.md`)) || isStagedElsewhere(ctx, `${name}.md`);
  const target_path = isTaken ? `${name}-${ctx.issue}.md` : `${name}.md`;
  return stage(ctx, { route: 'hunt', sub_mode: null, produced_by: 'orchestrator', target_path, content: durable });
}

/** The committed plan document of `issue`, else of the group plan that lists it as a member, for a reader whose working copy is gone; `null` when there is none. A workspace package can keep its own. */
export function landedPlan(repoRoot: string, issue: number): string | null {
  const files = ['documentation/plans/*.md', '{apps,services,packages}/*/documentation/plans/*.md'].flatMap((pattern) => [...new Bun.Glob(pattern).scanSync(repoRoot)].sort());
  const listsMember = (f: string): boolean => Object.hasOwn(parseMemberCriteria(fs.readFileSync(path.join(repoRoot, f), 'utf-8')) ?? {}, issue);
  const found = files.find((f) => issueOf(path.join(repoRoot, f)) === issue) ?? files.find(listsMember);
  return found ? path.join(repoRoot, found) : null;
}

/** What a plan says, without the frontmatter that staging and carrying rewrite and the line endings git may convert. */
export const planBody = (text: string): string => parseMdFrontmatter(text).body.replace(/\r\n/g, '\n').trim();

/** Whether the staged plan of `issue` misses an edit made to the working plan since. */
export function stagedPlanIsStale(campaignDir: string, issue: number, stagedPath: string): boolean {
  const body = (file: string): string | null => (fs.existsSync(file) ? planBody(fs.readFileSync(file, 'utf-8')) : null);
  const working = body(path.join(campaignDir, 'plans', `issue-${issue}.md`));
  const staged = body(path.join(campaignDir, 'staged', String(issue), path.posix.basename(stagedPath)));
  return !!working && staged !== null && working !== staged;
}
