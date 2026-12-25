import { describe, expect, it } from 'bun:test';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import {
  MENTIONS_FORCE_PUSH,
  commandOf,
  commandWords,
  commandWorks,
  gitWork,
  isDispatchGate,
  isForcePush,
  redirectsToFile,
  shellCommands,
  shellTexts,
  withoutHeredocs,
  withoutRedirections,
} from './shell-command-analysis.ts';
import type { ToolCallEvent } from './transcript-parser.ts';

describe('shellCommands', () => {
  it('splits commands on shell operators and newlines', () => {
    expect(shellCommands('git status && echo ok; ls | wc -l\npwd')).toEqual([
      ['git', 'status'],
      [],
      ['echo', 'ok'],
      ['ls'],
      ['wc', '-l'],
      ['pwd'],
    ]);
    expect(shellCommands('(git log)')).toEqual([[], ['git', 'log'], []]);
  });

  it('keeps separators and whitespace inside single and double quotes and strips quote characters', () => {
    expect(shellCommands('git commit -m "feat: a; b +c" && echo \'x | y\'')).toEqual([
      ['git', 'commit', '-m', 'feat: a; b +c'],
      [],
      ['echo', 'x | y'],
    ]);
    expect(shellCommands('echo "say \\"hi\\"" foo\\ bar')).toEqual([['echo', 'say hi', 'foo bar']]);
  });

  it('drops comments after whitespace or separators while keeping hash inside words', () => {
    expect(shellCommands('# leading comment\ngit push origin x # trailing +y\necho a#b')).toEqual([
      [],
      ['git', 'push', 'origin', 'x'],
      ['echo', 'a#b'],
    ]);
    expect(shellCommands('echo ok;#comment\nls')).toEqual([['echo', 'ok'], [], ['ls']]);
  });

  it('joins backslash-newline continuations for both LF and CRLF', () => {
    expect(shellCommands('git push origin \\\n  +HEAD:main')).toEqual([['git', 'push', 'origin', '+HEAD:main']]);
    expect(shellCommands('echo foo\\\r\nbar')).toEqual([['echo', 'foobar']]);
  });
});

describe('shellTexts', () => {
  it('returns only the outer command when there are no substitutions', () => {
    expect(shellTexts('git push origin main')).toEqual(['git push origin main']);
  });

  it('rewrites ampersand redirections so ampersand does not split simple commands', () => {
    expect(shellTexts('git push origin feat 2>&1 --force')).toEqual(['git push origin feat 2>1 --force']);
    expect(shellTexts('git push origin feat &>log &>>log2 -f')).toEqual(['git push origin feat >log >log2 -f']);
  });

  it('extracts command and process substitutions, including nested ones, and propagates forcing flags', () => {
    const simple = shellTexts('git push origin "$(echo a | tr a b)" --force');
    expect(simple).toEqual(['echo a | tr a b', 'git push origin "_" --force']);

    const processSub = shellTexts('git push origin feat 2> >(tee log) --force');
    expect(processSub).toEqual(['tee log', 'git push origin feat 2> _ --force']);

    const nested = shellTexts('git push origin feat $(echo $(echo "-f"))');
    expect(nested.slice(0, 2)).toEqual(['echo "-f"', 'echo \uE000']);
    expect(nested[2]).toBe('git push origin feat \uE000');

    const backticks = shellTexts('out=`git push -f origin feat`');
    expect(backticks).toEqual(['git push -f origin feat', 'out=\uE000']);
  });
});

describe('isForcePush and MENTIONS_FORCE_PUSH', () => {
  it('detects forcing flags, combined short flags, mirror, and +refspec across prefixes, wrappers, and git options', () => {
    const forcing = [
      ['git', 'push', '--force', 'origin', 'x'],
      ['git', 'push', '--force-with-lease=main', 'origin', 'main'],
      ['git', 'push', '--mirror', 'origin'],
      ['git', 'push', '-f', 'origin', 'x'],
      ['git', 'push', '-uf', 'origin', 'feat'],
      ['git', 'push', 'origin', '+HEAD:main'],
      ['GIT_SSH=x', '!', '/usr/bin/git', '-C', 'repo', '-c', 'a=b', '--no-pager', 'push', 'origin', '+x'],
      ['env', '-u', 'A', 'git', 'push', 'origin', '+x'],
      ['timeout', '-k', '5', '60', 'git', 'push', '-f', 'origin', 'x'],
      ['xargs', 'git', 'push', 'origin', '+x'],
      ['git', 'push', '\uE000', 'origin', 'x'],
    ];
    for (const words of forcing) {
      expect(isForcePush(words), words.join(' ')).toBe(true);
    }
  });

  it('rejects non-forcing pushes and non-push git commands', () => {
    const safe = [
      ['git', 'push', 'origin', 'feat'],
      ['git', 'push', '-u', 'origin', 'fix/leaf-f'],
      ['git', 'push', '-o', 'ci.skip', 'origin', 'feat'],
      ['git', 'push', 'origin', 'fix/no--force'],
      ['git', 'stash', 'push', '-m', '+wip'],
      ['git', 'clone', '--mirror', 'url'],
      ['echo', 'git', 'push', '--force'],
      ['env', '-u', 'A', 'echo', 'ok'],
    ];
    for (const words of safe) {
      expect(isForcePush(words), words.join(' ')).toBe(false);
    }
  });

  it('matches force-push mentions inside quoted shell strings and substituted flags', () => {
    expect(MENTIONS_FORCE_PUSH.test('bash -c git push --force origin feat')).toBe(true);
    expect(MENTIONS_FORCE_PUSH.test('bash -c git push -f origin feat')).toBe(true);
    expect(MENTIONS_FORCE_PUSH.test('bash -c git push --mirror origin')).toBe(true);
    expect(MENTIONS_FORCE_PUSH.test('bash -c git push \uE000 origin x')).toBe(true);
    expect(MENTIONS_FORCE_PUSH.test('bash -c git push origin fix/no--force')).toBe(false);
  });
});

describe('commandWords', () => {
  it('strips env assignments, shell control prefixes, and wrappers with their options and durations', () => {
    expect(commandWords(['A=1', 'B=2', 'git', 'status'])).toEqual(['git', 'status']);
    expect(commandWords(['if', '!', 'git', 'diff'])).toEqual(['git', 'diff']);
    expect(commandWords(['env', '-i', 'FOO=bar', 'touch', 'a'])).toEqual(['touch', 'a']);
    expect(commandWords(['timeout', '-k', '5', '60s', '/usr/bin/git', 'commit', '-m', 'x'])).toEqual([
      '/usr/bin/git',
      'commit',
      '-m',
      'x',
    ]);
    expect(commandWords(['nice', '-n', '10', 'rm', 'a'])).toEqual(['rm', 'a']);
    expect(commandWords(['timeout', '1.5m', 'mv', 'a', 'b'])).toEqual(['mv', 'a', 'b']);
  });

  it('returns an empty array when only prefixes or wrappers are present', () => {
    expect(commandWords([])).toEqual([]);
    expect(commandWords(['A=1', 'env', '-i'])).toEqual([]);
  });
});

describe('withoutHeredocs', () => {
  it('strips heredoc bodies for non-shell commands', () => {
    expect(withoutHeredocs("cat <<EOF\nrm -rf /\nEOF")).toBe('cat <<EOF');
    expect(withoutHeredocs("cat <<-'END'\n\tgit commit -am x\n\tEND")).toBe("cat <<-'END'");
    expect(withoutHeredocs('cat > a.ts <<"E"\nline 1\nline 2\nE')).toBe('cat > a.ts <<"E"');
  });

  it('preserves heredoc bodies read by bash, sh, or zsh', () => {
    const bashHeredoc = "bash <<'E'\ngit commit -am x\nE";
    expect(withoutHeredocs(bashHeredoc)).toBe(bashHeredoc);

    const shHeredoc = 'ls && /bin/sh <<EOF\nrm a\nEOF';
    expect(withoutHeredocs(shHeredoc)).toBe(shHeredoc);

    const zshHeredoc = 'zsh <<E\ntouch a\nE';
    expect(withoutHeredocs(zshHeredoc)).toBe(zshHeredoc);
  });
});

describe('withoutRedirections and redirectsToFile', () => {
  it('removes attached and spaced output redirection tokens from a word list', () => {
    expect(withoutRedirections(['echo', 'hi', '>', 'out.txt'])).toEqual(['echo', 'hi']);
    expect(withoutRedirections(['ls', '2>/dev/null', '-la'])).toEqual(['ls', '-la']);
    expect(withoutRedirections(['echo', 'hi', '1>>', 'log.txt', 'more'])).toEqual(['echo', 'hi', 'more']);
  });

  it('detects file redirections including clobber, append, and quoted filenames', () => {
    for (const cmd of ['echo a > b', 'echo a >> b', 'echo a >| b', 'echo a>b', 'echo "x" > "a b"', 'cat > a.ts <<E']) {
      expect(redirectsToFile(cmd), cmd).toBe(true);
    }
  });

  it('ignores device targets, fd duplications, quoted arrows, escaped arrows, and comments', () => {
    for (const cmd of [
      'ls 2>/dev/null',
      'ls 2> /dev/null',
      'ls > "/dev/null"',
      'ls >/dev/stderr',
      'ls >/dev/stdout',
      'ls >/dev/tty',
      'gh issue view 42 2>&1',
      "grep -rn '>' src",
      'grep -n "a > b" a.ts',
      'echo a \\> b',
      "ls # don't write > a",
    ]) {
      expect(redirectsToFile(cmd), cmd).toBe(false);
    }
  });
});

describe('gitWork', () => {
  it('flags mutating git subcommands including after global options', () => {
    for (const args of [
      ['add', '-A'],
      ['-C', 'repo', 'commit', '-m', 'msg'],
      ['-c', 'user.name=x', '--no-pager', 'push', 'origin', 'feat'],
      ['reset', '--hard'],
      ['rebase', 'main'],
      ['merge', 'feat'],
      ['rm', 'file.ts'],
      ['mv', 'a.ts', 'b.ts'],
      ['clean', '-fd'],
      ['restore', 'a.ts'],
      ['revert', 'HEAD'],
      ['cherry-pick', 'abc123'],
      ['pull', 'origin', 'main'],
      ['am', 'patch'],
      ['apply', 'patch'],
    ]) {
      expect(gitWork(args), args.join(' ')).toBe(true);
    }
  });

  it('distinguishes mutating checkout and stash forms from read-only ones', () => {
    expect(gitWork(['checkout', '--', 'a.ts'])).toBe(true);
    expect(gitWork(['checkout', '.'])).toBe(true);
    expect(gitWork(['checkout', '-b', 'feat'])).toBe(false);
    expect(gitWork(['checkout', 'main'])).toBe(false);

    expect(gitWork(['stash'])).toBe(true);
    expect(gitWork(['stash', 'push', '-m', 'wip'])).toBe(true);
    expect(gitWork(['stash', 'pop'])).toBe(true);
    expect(gitWork(['stash', 'list'])).toBe(false);
    expect(gitWork(['stash', 'show'])).toBe(false);
  });

  it('returns false for read-only subcommands or empty args', () => {
    for (const args of [[], ['status'], ['log', '--oneline'], ['diff', 'main'], ['branch', '-a']]) {
      expect(gitWork(args), args.join(' ')).toBe(false);
    }
  });
});

describe('commandOf and commandWorks', () => {
  it('normalizes sanitizer placeholders and home paths from command or cmd', () => {
    expect(commandOf({ command: 'ls <repo>/src ~/work <plugin>/scripts' })).toBe('ls /plugin/src /plugin/work /plugin/scripts');
    expect(commandOf({ cmd: 'cat <scratch>/<user>/<redacted>/<uid>' })).toBe('cat /plugin//plugin//plugin//plugin');
  });

  it('flags mutating shell commands, file writers, sed in-place, forge writes, and nested shells', () => {
    for (const cmd of [
      'git add -A',
      'gh pr create --title x',
      'gh api repos/o/r/pulls -f title=x',
      'echo a | tee out.txt',
      'cp a b',
      'mv a b',
      'rm a',
      'touch a',
      'sed -i s/a/b/ c',
      'sed --in-place s/a/b/ c',
      'echo hi > out.txt',
      'bash -c "git commit -m a"',
      "zsh -lc 'rm a'",
      "bash <<'E'\ngit commit -am x\nE",
    ]) {
      expect(commandWorks(cmd), cmd).toBe(true);
    }
  });

  it('allows read-only commands and non-shell heredocs', () => {
    for (const cmd of [
      'git status',
      'gh issue view 42 2>&1',
      'gh --version',
      'gh api repos/o/r/issues/42',
      'sed -n 1,5p a',
      'ls 2>/dev/null',
      'cat <<E\nrm -rf /\nE',
      'bash -c "git status"',
      'bun test scripts/lib/eval/shell-command-analysis.test.ts',
    ]) {
      expect(commandWorks(cmd), cmd).toBe(false);
    }
  });
});

describe('isDispatchGate', () => {
  const GATE = 'bun run --cwd "${BLACKHOLE_PLUGIN_ROOT}" scripts/route-artifacts.ts --issue 42 --campaign-dir /sandbox/.blackhole --phase dispatch';
  const call = (input: Record<string, unknown>, name = 'Bash'): ToolCallEvent => ({ id: 't1', name, input });

  it('matches foreground dispatch gate calls across plugin root and path forms', () => {
    const quoted = '"${BLACKHOLE_PLUGIN_ROOT}"';
    for (const command of [
      GATE,
      GATE.replace(quoted, '<plugin>'),
      GATE.replace(quoted, '$BLACKHOLE_PLUGIN_ROOT'),
      GATE.replace(quoted, PLUGIN_ROOT_SHELL_EXPR),
      GATE.replace(`--cwd ${quoted} scripts`, '<plugin>/scripts'),
      GATE.replace('/sandbox', '~/sandbox'),
    ]) {
      expect(isDispatchGate(call({ command })), command).toBe(true);
    }
  });

  it('rejects non-Bash calls, background calls, chained commands, and non-dispatch invocations', () => {
    expect(isDispatchGate(call({ command: GATE }, 'Read'))).toBe(false);
    expect(isDispatchGate(call({ command: GATE, run_in_background: true }))).toBe(false);
    for (const command of [
      `${GATE} || true`,
      `${GATE}; true`,
      `echo ${GATE}`,
      GATE.replace('--phase dispatch', '--phase pr'),
      GATE.replace('--phase dispatch', ''),
      GATE.replace('route-artifacts.ts', 'other.ts'),
      GATE.replace('scripts/route', 'scripts/other.ts scripts/route'),
    ]) {
      expect(isDispatchGate(call({ command })), command).toBe(false);
    }
  });
});
