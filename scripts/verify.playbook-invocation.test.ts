import { describe, expect, test } from 'bun:test';
import {
  checkPlaybookInvocation,
  findAliasInvocations,
  findExpandedScopeArgs,
  findForgeTextArguments,
  findHardcodedPluginRootInvocations,
  findUnbundledBareCalls,
  findUnguardedSubstitutions,
  flaggedAliases,
  runChecks,
} from './checks/playbook-invocation.check.ts';

const PACKAGE_SCRIPTS = {
  build: 'bun run scripts/build.ts',
  verify: 'bun run scripts/verify.ts',
  test: 'bun test',
  'test:workflows': 'bun test --timeout 60000 workflows/',
  status: 'bun run scripts/campaign-status.ts',
  doctor: 'bun run scripts/doctor.ts',
};

describe('flaggedAliases', () => {
  test('flags every package.json script key outside the maintainer exemption set', () => {
    expect(flaggedAliases(PACKAGE_SCRIPTS)).toEqual(['doctor', 'status']);
  });

  test('a newly added alias is flagged without editing the check', () => {
    expect(flaggedAliases({ ...PACKAGE_SCRIPTS, 'new-thing': 'bun run scripts/new-thing.ts' })).toContain(
      'new-thing',
    );
  });
});

describe('findAliasInvocations', () => {
  const aliases = flaggedAliases(PACKAGE_SCRIPTS);
  const flags = (content: string) => findAliasInvocations(content, 'fixture.md', aliases);

  test.each([
    ['bun run status', 'Run `bun run status` for the dashboard.'],
    ['bun run status with arguments', '`bun run status config-summary`'],
    ['bun run doctor', 'Run `bun run doctor` before launch.'],
    ['bun run --cwd pinned alias', '`bun run --cwd . status --data`'],
    ['bun run --cwd placeholder alias', '`bun run --cwd <repo root> doctor`'],
    ['bun shorthand', '`bun status`'],
    ['npm run', '`npm run status`'],
  ])('flags %s', (_name, line) => {
    expect(flags(line)).toEqual(['fixture.md:1']);
  });

  test.each([
    ['source-path invocation', '`bun run scripts/campaign-status.ts --data`'],
    ['exempt maintainer alias build', '`bun run build`'],
    ['exempt maintainer alias verify', '`bun run verify`'],
    ['consumer repo script', '`bun run setup`'],
    ['longer word sharing the prefix', '`bun run status-page`'],
    ['prose mention without an invocation', 'the status command and the doctor report'],
  ])('does not flag %s', (_name, line) => {
    expect(flags(line)).toEqual([]);
  });

  test('reports the line number of each offending line', () => {
    const content = ['ok line', 'run `bun run doctor`', 'ok', '`npm run status`'].join('\n');
    expect(flags(content)).toEqual(['fixture.md:2', 'fixture.md:4']);
  });
});

// Rationale: findForgeTextArguments in playbook-invocation.check.ts.
describe('findForgeTextArguments', () => {
  const flags = (content: string) => findForgeTextArguments(content, 'fixture.md');

  test.each([
    ['a quoted title', 'run `bun run --cwd "$ROOT" scripts/a.ts --title "<issue title>" --issue <N>`'],
    ['a bare title on a wrapped line', 'run `bun run scripts/a.ts --issue <N>\n  --title <title> --pr <P>`'],
    ['a body', 'bun scripts/a.ts --text "<body>"'],
  ])('flags %s', (_name, content) => {
    expect(flags(content)).toEqual(['fixture.md:1']);
  });

  test.each([
    ['a call with no forge text', '`bun run scripts/a.ts --issue <N> --body-file <path>`'],
    ['a title outside the call', '`bun run scripts/a.ts --issue <N>` prints <title>'],
    ['the next command of a block', 'bun scripts/a.ts --issue <N>\n\nprint <title>'],
  ])('allows %s', (_name, content) => {
    expect(flags(content)).toEqual([]);
  });
});

// Rationale: findExpandedScopeArgs in playbook-invocation.check.ts.
describe('findExpandedScopeArgs (#2905)', () => {
  const flags = (content: string) => findExpandedScopeArgs(content, 'fixture.md');

  test.each([
    ['hoisted list-args', 'scope_args=$(bun scripts/forge-scope.ts list-args) || exit 1'],
    ['create-args with an env prefix', '`a=$(CAMPAIGN_CONFIG=/tmp/c bun scripts/forge-scope.ts create-args) || exit 1; gh issue create $a`'],
    ['inline substitution', 'gh issue list $(bun scripts/forge-scope.ts list-args)'],
  ])('flags %s', (_name, line) => {
    expect(flags(line)).toEqual(['fixture.md:1']);
  });

  test.each([
    ['the run form', 'bun scripts/forge-scope.ts list gh issue list --state open'],
    ['the run form captured', 'open=$(bun scripts/forge-scope.ts list gh issue list --json number) || exit 1'],
    ['a citation of the flags', 'bun scripts/forge-scope.ts list-args   # one flag per line'],
  ])('does not flag %s', (_name, line) => {
    expect(flags(line)).toEqual([]);
  });
});

// Rationale: findUnguardedSubstitutions in playbook-invocation.check.ts.
describe('findUnguardedSubstitutions', () => {
  const flags = (content: string) => findUnguardedSubstitutions(content, 'fixture.md');

  test.each([
    ['inline argument substitution', '`gh issue list --state open $(bun scripts/forge-scope.ts list-args)`'],
    ['continuation-line substitution', '  $(bun scripts/forge-scope.ts create-args)'],
    ['bun run form', 'gh issue create $(bun run scripts/forge-scope.ts create-args)'],
    ['bun run --cwd form', 'gh issue create $(bun run --cwd <root> scripts/forge-scope.ts create-args)'],
    ['nested inside an assignment', 'N=$(gh issue list $(bun scripts/forge-scope.ts list-args) | jq length) || exit 1'],
    ['assignment with no failure guard', 'scope_args=$(bun scripts/forge-scope.ts list-args)'],
    ['assignment feeding a pipe', 'scope_args=$(bun scripts/forge-scope.ts list-args | tr -d x) || exit 1'],
    ['assignment guarded only by a later &&', 'scope_args=$(bun scripts/forge-scope.ts list-args) && gh issue list $scope_args'],
    ['assignment whose guard is || true', 'x=$(bun scripts/a.ts) || true'],
    ['assignment whose guard only echoes', 'x=$(bun scripts/a.ts) || echo oops'],
    ['export assignment', 'export X=$(bun scripts/a.ts) || exit 1'],
    ['local assignment', 'local X=$(bun scripts/a.ts) || exit 1'],
    ['readonly assignment', 'readonly X=$(bun scripts/a.ts) || exit 1'],
    ['declare with a flag', 'declare -g X=$(bun scripts/a.ts) || exit 1'],
    ['inline substitution with an env prefix', 'gh issue list $(CAMPAIGN_CONFIG=/tmp/c.json bun scripts/forge-scope.ts list-args)'],
    ['inline substitution after a cd', 'gh issue list $(cd /tmp && bun scripts/forge-scope.ts list-args)'],
  ])('flags %s', (_name, line) => {
    expect(flags(line)).toEqual(['fixture.md:1']);
  });

  test.each([
    ['hoisted guarded assignment', 'scope_args=$(bun scripts/forge-scope.ts list-args) || exit 1'],
    ['hoisted assignment then use', '`scope_args=$(bun scripts/forge-scope.ts create-args) || exit 1; gh issue create $scope_args`'],
    ['hoisted bun run --cwd assignment', 'X=$(bun run --cwd . scripts/campaign-status.ts --data) || exit 1'],
    ['plain invocation', '`bun run scripts/campaign-status.ts --data`'],
    ['guard that returns', 'x=$(bun scripts/a.ts) || return 1'],
    ['guard group that exits', 'x=$(bun scripts/a.ts) || { echo "scope failed" >&2; exit 1; }'],
    ['hoisted assignment with an env prefix', 'scope_args=$(CAMPAIGN_CONFIG=/tmp/c.json bun scripts/forge-scope.ts list-args) || exit 1'],
    ['substitution of a non-script command', 'N=$(gh pr list --json number | jq length)'],
  ])('does not flag %s', (_name, line) => {
    expect(flags(line)).toEqual([]);
  });

  test('reports every offending line', () => {
    const content = ['ok', 'gh issue list $(bun scripts/forge-scope.ts list-args)', 'ok', '  $(bun scripts/a.ts)'].join('\n');
    expect(flags(content)).toEqual(['fixture.md:2', 'fixture.md:4']);
  });
});

// Rationale: findUnbundledBareCalls in playbook-invocation.check.ts.
describe('findUnbundledBareCalls', () => {
  const bundled = new Set(['scripts/campaign-status.ts']);
  const flags = (content: string) => findUnbundledBareCalls(content, 'fixture.md', bundled);

  const finding = (script: string, line = 1) =>
    `fixture.md:${line} (bare \`${script}\` call ships no script: prefix it with \`bun run \`)`;

  test.each([
    ['bare call with a flag', 'then run `scripts/new-thing.ts --apply`.', 'scripts/new-thing.ts'],
    ['bare call with a subcommand', '`scripts/new-thing.ts record`', 'scripts/new-thing.ts'],
    ['bare call under scripts/lib', '`scripts/lib/new-thing.ts --repo-root <path>`', 'scripts/lib/new-thing.ts'],
  ])('flags %s', (_name, line, script) => {
    expect(flags(line)).toEqual([finding(script)]);
  });

  test('flags a call whose backtick span wraps onto the next line, at its first line', () => {
    const content = ['intro', 'then run `scripts/new-thing.ts --added-files <added>', '--touched-files <touched>` and read it'].join('\n');
    expect(flags(content)).toEqual([finding('scripts/new-thing.ts', 2)]);
  });

  test.each([
    ['bun run call', '`bun run scripts/new-thing.ts --apply`'],
    ['bun shorthand call', '`bun scripts/new-thing.ts --apply`'],
    ['bare citation without arguments', 'see `scripts/new-thing.ts` for the rule'],
    ['bare call of a bundled script', '`scripts/campaign-status.ts --data` prints the dashboard'],
    ['maintainer-only script', 'refresh with `scripts/eval-lock.ts write`'],
    ['shell script', '`scripts/setup.sh --force`'],
  ])('does not flag %s', (_name, line) => {
    expect(flags(line)).toEqual([]);
  });
});

// Rationale: findHardcodedPluginRootInvocations in playbook-invocation.check.ts (#3254).
describe('findHardcodedPluginRootInvocations', () => {
  const flags = (content: string) => findHardcodedPluginRootInvocations(content, 'fixture.md');
  const finding = (line = 1) =>
    `fixture.md:${line} (hardcoded $BLACKHOLE_PLUGIN_ROOT/scripts/... bypasses bundling and target rewrite: use bare scripts/...)`;

  test.each([
    ['quoted $BLACKHOLE_PLUGIN_ROOT bun run', 'run `bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/plan-critic.ts due`'],
    ['unquoted $BLACKHOLE_PLUGIN_ROOT bun run', 'bun run $BLACKHOLE_PLUGIN_ROOT/scripts/plan-critic.ts due'],
    ['braced default expansion', 'bun run "${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}"/scripts/lib/state-write-guard.ts'],
    ['nested braced default expansion', 'bun run "${BLACKHOLE_PLUGIN_ROOT:-${PWD}}"/scripts/plan-critic.ts due'],
    ['nested Claude root expansion', 'bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?unset}}"/scripts/plan-critic.ts due'],
    ['whole path quoted', 'bun run "$BLACKHOLE_PLUGIN_ROOT/scripts/design-aggregate.ts"'],
    ['bun shorthand', 'bun "$BLACKHOLE_PLUGIN_ROOT"/scripts/unharnessed-worker.ts'],
    ['bun run with --cwd pin and hardcoded root', 'bun run --cwd <dir> "$BLACKHOLE_PLUGIN_ROOT"/scripts/plan-critic.ts due'],
    ['bash shell script invocation', 'bash "$BLACKHOLE_PLUGIN_ROOT"/scripts/detect-frontend.sh'],
    ['bash with braced default', 'bash "${BLACKHOLE_PLUGIN_ROOT:-.cursor}"/scripts/detect-doc-schema.sh'],
  ])('flags %s', (_name, line) => {
    expect(flags(line)).toEqual([finding()]);
  });

  test.each([
    ['canonical bare bun run', 'run `bun run scripts/plan-critic.ts due --campaign-dir <abs .blackhole> --issue <N>`'],
    ['canonical --cwd with $BLACKHOLE_PLUGIN_ROOT and bare scripts/', 'bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/stage-document.ts plan'],
    ['canonical --cwd with fallback and bare scripts/', 'bun run --cwd "${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}" scripts/migrate-ledger-schema.ts'],
    ['canonical bare bash', 'bash scripts/detect-frontend.sh'],
    ['different variable sharing prefix', 'bun run "${BLACKHOLE_PLUGIN_ROOT_CUSTOM}"/scripts/plan-critic.ts due'],
    ['prose mention without invocation', 'export `BLACKHOLE_PLUGIN_ROOT` so scripts resolve'],
  ])('allows %s', (_name, line) => {
    expect(flags(line)).toEqual([]);
  });

  test('reports every offending line number', () => {
    const content = [
      'ok line',
      'bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/plan-critic.ts due',
      'bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/stage-document.ts plan',
      'bash "$BLACKHOLE_PLUGIN_ROOT"/scripts/detect-frontend.sh',
    ].join('\n');
    expect(flags(content)).toEqual([finding(2), finding(4)]);
  });
});

describe('runChecks', () => {
  test('the live playbook tree carries no package.json alias invocation', () => {
    const [result] = runChecks();
    expect(result.id).toBe('V-INVOKE-01');
    expect(result.detail).toBeUndefined();
    expect(result.ok).toBe(true);
  });
});

describe('checkPlaybookInvocation fails closed', () => {
  test('a missing sweep directory fails instead of sweeping nothing', () => {
    const result = checkPlaybookInvocation(PACKAGE_SCRIPTS, ['src/agents', 'src/no-such-dir']);
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('sweep dir src/no-such-dir is missing or has no .md files');
  });

  test('a directory with no markdown files fails', () => {
    const result = checkPlaybookInvocation(PACKAGE_SCRIPTS, ['scripts/checks']);
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('sweep dir scripts/checks is missing or has no .md files');
  });

  test('an empty flagged alias set fails instead of matching nothing', () => {
    const result = checkPlaybookInvocation({ build: 'bun run scripts/build.ts' }, ['src/agents']);
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('no package.json script alias left to guard (scripts missing or all exempt)');
  });

  test('a healthy sweep with live aliases passes', () => {
    expect(checkPlaybookInvocation(PACKAGE_SCRIPTS, ['src/agents'])).toEqual({ id: 'V-INVOKE-01', ok: true });
  });

  test('a swept bare call to an unbundled script fails', () => {
    const result = checkPlaybookInvocation(PACKAGE_SCRIPTS, ['src/agents'], new Set());
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('call ships no script');
  });
});
