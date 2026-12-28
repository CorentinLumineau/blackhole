import { describe, expect, test } from 'bun:test';
import { findHeredocDocWrites, runChecks } from './checks/prose-heredoc.check.ts';

// A step whose output is a pure function of files/JSON belongs in a `scripts/<name>.ts`
// invocation, not agent prose (ADR-003) — this is the mechanical enforcement that a literal
// fenced `cat <<` heredoc doc-write never sneaks back into agent prose.

describe('findHeredocDocWrites', () => {
  test('same-line cat <<EOF > documentation/foo.md inside a fence flags the cat << line', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > documentation/foo.md",
      'body content',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([2]);
  });

  test('cat << to /tmp then later mv to .blackhole/staged/ inside one fence flags the cat << line', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/x.md",
      'body content',
      'EOF',
      'mv /tmp/x.md .blackhole/staged/1/foo.md',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([2]);
  });

  test('heredoc redirected only to a non-flagged path (no later mv to a flagged prefix) is 0 hits', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/scratch.md",
      'body content',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([]);
  });

  test('heredoc body prose containing "documentation/" with redirect targeting /tmp/ only is 0 hits (redirect-line scoping)', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/report.md",
      'See documentation/foo.md for details.',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([]);
  });

  test('cat << and documentation/ co-occurring only in plain prose outside any fence is 0 hits (fence scoping)', () => {
    const md = [
      'Use a Bash heredoc + atomic `mv` (e.g. `cat <<EOF` writing under `documentation/`) as the mechanism description.',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([]);
  });

  test('issue-3851: safe /tmp heredoc with markdown blockquote referencing documentation/ in body is 0 hits', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/msg.md",
      '> documentation/guide.md was updated',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([]);
  });

  test('issue-3851: safe /tmp heredoc followed by offending heredoc in same fence reports second heredoc line', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/ok.md",
      'ok',
      'EOF',
      "cat <<'EOF' > documentation/bad.md",
      'bad',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([5]);
  });

  test('issue-3851: <<-EOF indented delimiter ignores body blockquote and ends heredoc on trimmed delimiter', () => {
    const safeMd = [
      '```bash',
      'cat <<-EOF > /tmp/msg.md',
      '\t> documentation/guide.md was updated',
      '\tEOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(safeMd)).toEqual([]);

    const flaggedAfterMd = [
      '```bash',
      'cat <<-EOF > /tmp/msg.md',
      '\t> documentation/guide.md was updated',
      '\tEOF',
      'mv /tmp/msg.md documentation/guide.md',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(flaggedAfterMd)).toEqual([2]);
  });

  test('issue-3851: << (non-dash) requires exact delimiter match and does not end on indented delimiter', () => {
    const md = [
      '```bash',
      "cat <<'EOF' > /tmp/msg.md",
      '  EOF',
      '> documentation/guide.md was updated',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([]);
  });

  test('issue-3851: in an indented fence the delimiter ends the heredoc and a later offending one is reported', () => {
    const md = [
      '1. Write both files:',
      '   ```bash',
      "   cat <<'EOF' > /tmp/ok.md",
      '   > documentation/guide.md was updated',
      '   EOF',
      "   cat <<'EOF' > documentation/bad.md",
      '   bad',
      '   EOF',
      '   ```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([6]);
  });

  test('issue-3851: multiline continuation on cat << header checks redirect before entering heredoc body', () => {
    const md = [
      '```bash',
      "cat <<'EOF' \\",
      '  > documentation/foo.md',
      'body',
      'EOF',
      '```',
    ].join('\n');
    expect(findHeredocDocWrites(md)).toEqual([2]);
  });

  const fence = (...body: string[]): string => ['```bash', ...body, '```'].join('\n');

  test('a misread opener never hides a later write', () => {
    const write = ["cat <<'EOF' > documentation/a.md", 'b', 'EOF'];
    const move = 'mv /tmp/a documentation/a.md';
    for (const text of ['# never use cat <<EOF', 'true;# cat <<EOF', 'echo "never cat <<EOF"', "grep -n 'cat <<EOF' file"]) {
      expect(findHeredocDocWrites(fence(text, ...write))).toEqual([3]);
      expect(findHeredocDocWrites(fence(text, move, 'tee /tmp/b <<EOF', 'b', 'EOF'))).toEqual([2]);
    }
    expect(findHeredocDocWrites(fence('ls # not cat <<EOF', move))).toEqual([2]);
    expect(findHeredocDocWrites(fence("cat <<'EOF' > /tmp/a", 'body without its closing delimiter', move))).toEqual([2]);
  });

  test('a # inside quotes before the opener does not stop the body from being skipped', () => {
    expect(findHeredocDocWrites(fence(`echo "a # b" && cat <<'EOF' > /tmp/a`, '> documentation/x', 'EOF'))).toEqual([]);
  });

  test('a heredoc after escaped double quotes opens a body', () => {
    expect(findHeredocDocWrites(fence(`echo "a \\"b\\" c" && cat <<'EOF' > /tmp/a`, '> documentation/x', 'EOF'))).toEqual([]);
  });

  test('a quoted cat << after an escaped double quote does not hide a later write', () => {
    expect(findHeredocDocWrites(fence('echo "say \\"cat <<done now"', 'mv /tmp/a documentation/a.md', 'done'))).toEqual([2]);
  });

  test('a quoted cat << after a closed command substitution does not hide a later write', () => {
    const move = 'mv /tmp/a documentation/a.md';
    expect(findHeredocDocWrites(fence('echo "$(date) see cat <<done"', move, 'done'))).toEqual([2]);
    expect(findHeredocDocWrites(fence('echo "`date` see cat <<done"', move, 'done'))).toEqual([2]);
    expect(findHeredocDocWrites(fence('echo "$(echo "a") see cat <<done"', move, 'done'))).toEqual([2]);
  });

  test('a $$ before a parenthesis in a string opens no substitution', () => {
    const move = 'mv /tmp/a documentation/a.md';
    expect(findHeredocDocWrites(fence('echo "pid $$( cat <<done"', move, 'done'))).toEqual([2]);
    expect(findHeredocDocWrites(fence(`echo "it's pid $$( cat <<done"`, move, 'done'))).toEqual([2]);
    expect(findHeredocDocWrites(fence(`echo "$$ $(cat <<'EOF'`, '> documentation/x', 'EOF', ')"'))).toEqual([]);
  });

  test('a # after an escaped character starts no comment, and one after an escaped backslash and a space does', () => {
    expect(findHeredocDocWrites(fence(`echo a\\ #b; cat <<'EOF' > /tmp/a`, '> documentation/x', 'EOF'))).toEqual([]);
    expect(findHeredocDocWrites(fence('echo a\\\\ # cat <<done', 'mv /tmp/a documentation/a.md', 'done'))).toEqual([2]);
  });

  test('a heredoc in an open command substitution inside double quotes opens a body', () => {
    expect(findHeredocDocWrites(fence(`gh pr comment 1 --body "$(cat <<'EOF'`, '> documentation/x', 'EOF', ')"'))).toEqual([]);
    expect(findHeredocDocWrites(fence(`echo "$(echo "a" && cat <<'EOF'`, '> documentation/x', 'EOF', ')"'))).toEqual([]);
    expect(findHeredocDocWrites(fence('echo "`cat <<\'EOF\'', '> documentation/x', 'EOF', '`"'))).toEqual([]);
  });

  test('a string that spans lines does not hide a later write', () => {
    expect(findHeredocDocWrites(fence('echo "', 'cat <<EOF', '"', "cat <<'EOF' > documentation/a.md", 'b', 'EOF'))).toEqual([5]);
  });

  test('a body with a heredoc of its own stays checked, and a later write is reported at its own line', () => {
    const outer = ["cat <<'EOF' > /tmp/a", 'cat <<B > /tmp/b', 'B', '> documentation/x', 'EOF'];
    expect(findHeredocDocWrites(fence(...outer))).toEqual([3]);
    expect(findHeredocDocWrites(fence(...outer, "cat <<'EOF' > documentation/a.md", 'b', 'EOF'))).toEqual([3, 7]);
  });

  test('two heredocs opened on one continued command: both bodies are skipped, the later move is reported', () => {
    const md = fence("cat <<'A' > /tmp/a && \\", "cat <<'B' > /tmp/b", '> documentation/x', 'A', '> documentation/y', 'B', 'mv /tmp/a documentation/a.md');
    expect(findHeredocDocWrites(md)).toEqual([3]);
  });

  test.each([
    ['<<"EOF"', 'EOF'],
    ['<<\\EOF', 'EOF'],
    ['<<E"O"F', 'EOF'],
    ['<<EOF.md', 'EOF.md'],
    ['<<1', '1'],
    ['<<$TAG', '$TAG'],
  ])('delimiter form %s: the body is skipped and a write is reported', (opener, end) => {
    expect(findHeredocDocWrites(fence(`cat ${opener} > /tmp/a`, '> documentation/x', end))).toEqual([]);
    expect(findHeredocDocWrites(fence(`cat ${opener} > documentation/a.md`, 'b', end))).toEqual([2]);
    expect(findHeredocDocWrites(fence(`cat ${opener} > /tmp/a`, 'b', end, 'mv /tmp/a documentation/a.md'))).toEqual([2]);
  });

  test('a here-string into documentation/ is reported', () => {
    expect(findHeredocDocWrites(fence('cat <<< "$text" > documentation/a.md'))).toEqual([2]);
  });

  test('CRLF line endings read like LF', () => {
    const crlf = (md: string): string => md.replaceAll('\n', '\r\n');
    expect(findHeredocDocWrites(crlf(fence("cat <<'EOF' > /tmp/a", 'b', 'EOF', 'mv /tmp/a documentation/a.md')))).toEqual([2]);
    expect(findHeredocDocWrites(crlf(fence("cat <<'EOF' > /tmp/a", '> documentation/x', 'EOF')))).toEqual([]);
  });
});

describe('prose-heredoc runChecks() live tree', () => {
  test('returns one CheckResult entry', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results.map((r) => r.id)).toEqual(['V-PROSE-01']);
  });

  test('issue-718: zero live findings after R-10 removed the last fenced heredoc doc-write', () => {
    const result = runChecks().find((r) => r.id === 'V-PROSE-01');
    expect(result!.ok).toBe(true);
  });
});
