// Git wire-format parsers for `--name-status` output and unified diffs (`git diff` / `gh pr diff`).
// Pure functions shared by the merge-risk classifier and diff guards.

export type ChangedFile = {
  path: string;
  status: string;
  previousPath?: string;
};

export type FilePatch = { path: string; patch: string; previousPath?: string };

export const SINGLE_PATH_STATUS = /^[AMDTUXB]$/;
export const RENAME_OR_COPY_STATUS = /^[RC][0-9]*$/;

const C_ESCAPES: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

/** Git writes a path with a quote, a control character or a non-ASCII byte as a C string (`core.quotePath`). */
export const gitPath = (raw: string): string => {
  if (!/^".*"$/.test(raw)) return raw;
  const bytes = raw.slice(1, -1).replace(/\\([0-7]{3}|.)|[^\x00-\x7f]/gu, (all, esc?: string) => {
    if (esc === undefined) return Buffer.from(all, 'utf-8').toString('latin1');
    return esc.length === 3 ? String.fromCharCode(parseInt(esc, 8)) : (C_ESCAPES[esc] ?? esc);
  });
  return Buffer.from(bytes, 'latin1').toString('utf-8');
};

export const filesFromNameStatus = (text: string): ChangedFile[] => {
  const files: ChangedFile[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    const lineNo = i + 1;
    const parts = line.split('\t');
    const code = parts[0] ?? '';
    if (RENAME_OR_COPY_STATUS.test(code)) {
      if (parts.length !== 3 || !parts[1].trim() || !parts[2].trim()) {
        throw new Error(
          `malformed --name-status line ${lineNo}: expected "<R|C>[score]\\t<old>\\t<new>", got ${JSON.stringify(line)}`,
        );
      }
      files.push({ path: gitPath(parts[2]), status: code.charAt(0), previousPath: gitPath(parts[1]) });
    } else if (SINGLE_PATH_STATUS.test(code)) {
      if (parts.length !== 2 || !parts[1].trim()) {
        throw new Error(
          `malformed --name-status line ${lineNo}: expected "<status>\\t<path>", got ${JSON.stringify(line)}`,
        );
      }
      files.push({ path: gitPath(parts[1]), status: code });
    } else {
      throw new Error(
        `malformed --name-status line ${lineNo}: invalid status or missing tab delimiter in ${JSON.stringify(line)}`,
      );
    }
  }
  return files;
};

/** The paths of a `diff --git a/<old> b/<new>` line. Both sides are equal unless the file moved, which settles a path that holds ` b/`; a moved one is settled by its `rename` lines. */
const diffHeader = (line: string): Omit<FilePatch, 'patch'> | null => {
  const sides = line.match(/^diff --git ("(?:[^"\\]|\\.)*"|a\/.+) ("(?:[^"\\]|\\.)*"|b\/.+)$/);
  if (!sides) return null;
  const both = line.slice('diff --git '.length);
  const half = (both.length - 1) / 2;
  const equal = both.slice(1, half) === both.slice(half + 2);
  const [before, after] = (equal ? [both.slice(0, half), both.slice(half + 1)] : sides.slice(1)).map((side) => gitPath(side).slice(2));
  return before === after ? { path: after } : { path: after, previousPath: before };
};

const EMPTY_BLOB = '(?:e69de29|473a0f4)[0-9a-f]*';
/** The lines git ends a section without hunks on, next to the `rename to` or `copy to` of an unchanged file. An `index` line is one only for an empty file that is added or deleted. */
const HUNKLESS_END = new RegExp(`^(?:new mode \\d{6}|index (?:0{7,}\\.\\.${EMPTY_BLOB}|${EMPTY_BLOB}\\.\\.0{7,})|Binary files .+ differ)$`);

/** Whether a section stops before the hunks git writes, in its header or in the middle of a line. */
const isCutHeader = (patch: string): boolean => {
  if (/^(?:@@|GIT binary patch$)/m.test(patch)) return false;
  const last = patch.trimEnd().split('\n').at(-1) ?? '';
  if (/^(?:rename|copy) to /.test(last)) return !/^similarity index 100%$/m.test(patch);
  return !HUNKLESS_END.test(last);
};

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/** Whether a hunk holds fewer or other lines than its header announces. An empty line counts as a blank context line
 * (`diff.suppressBlankEmpty`), so the reader of the patch drops the line break that ends the text. */
const isCutHunk = (patch: string): boolean => {
  let before = 0;
  let after = 0;
  for (const line of patch.split('\n')) {
    if (before > 0 || after > 0) {
      const sign = line.charAt(0) || ' ';
      if (sign === '\\') continue;
      if (!' +-'.includes(sign)) return true;
      if (sign !== '+') before--;
      if (sign !== '-') after--;
    } else if (line.startsWith('@')) {
      const counts = line.match(HUNK_HEADER);
      if (!counts) return true;
      [before, after] = [Number(counts[1] ?? 1), Number(counts[2] ?? 1)];
    }
  }
  return before !== 0 || after !== 0;
};

/** The listed files a diff holds no change of, or only a cut one. A listed rename is covered by its new path, and a deletion by the rename it became. */
export const filesWithoutPatch = (files: ChangedFile[], patches: FilePatch[]): string[] => {
  const isWhole = (p: FilePatch): boolean => !isCutHeader(p.patch) && !isCutHunk(p.patch);
  const paths = (p: FilePatch): string[] => [p.path, ...(p.previousPath ? [p.previousPath] : [])];
  const covered = new Set(patches.flatMap(paths));
  const cut = new Set(patches.filter((p) => !isWhole(p)).flatMap(paths));
  // A file that changes type has two sections, its deletion and then its addition, and one does not make up for the other.
  const withMode = (mode: RegExp): Set<string> => new Set(patches.filter((p) => mode.test(p.patch)).map((p) => p.path));
  const deleted = withMode(/^deleted file mode /m);
  const added = withMode(/^new file mode /m);
  const isHalf = ({ path, status }: ChangedFile): boolean =>
    status === 'T' ? deleted.has(path) !== added.has(path) : status !== 'D' && deleted.has(path) && !added.has(path);
  return files.filter((f) => !covered.has(f.path) || cut.has(f.path) || isHalf(f)).map((f) => f.path);
};

/** Splits a `git diff` / `gh pr diff` unified patch into per-file hunks. A blob with no
 * `diff --git` headers is one patch at path `(patch)` so a raw SQL snippet still classifies. */
export const patchesFromUnifiedDiff = (text: string): FilePatch[] => {
  const patches: FilePatch[] = [];
  let current: Omit<FilePatch, 'patch'> | null = null;
  let buf: string[] = [];
  const flush = (): void => {
    if (current !== null) patches.push({ ...current, patch: buf.join('\n') });
    buf = [];
  };
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const header = diffHeader(line);
    if (header) {
      flush();
      current = header;
    }
    // Content lines start with a sign or a space, so these are the header's own, and exact where its split is a guess.
    const moved = line.match(/^(?:rename|copy) (from|to) (.+)$/);
    if (moved && current) current = { ...current, [moved[1] === 'to' ? 'path' : 'previousPath']: gitPath(moved[2]) };
    buf.push(line);
  }
  if (current !== null) {
    flush();
  } else if (text.trim()) {
    patches.push({ path: '(patch)', patch: text });
  }
  return patches;
};
