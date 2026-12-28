import { describe, expect, test } from 'bun:test';
import {
  callMatchesCli,
  collectDynamicSpawnSites,
  findDynamicWrappers,
  findNamedBodies,
  isExecAt,
  literalBinaryAt,
  parseArrowVarBody,
  parseFunctionDeclBody,
  resolveAssignedIdentifierBeforeEquals,
  tokensHaveBareForgeCliSpawn,
} from './forge-adapter-routing-tokens.ts';
import { tokenizeTsSource } from './ts-tokens.ts';

describe('isExecAt', () => {
  test('matches bare execSync, bare exec, and child_process/cp.exec, rejecting regex.exec', () => {
    const syncTokens = tokenizeTsSource(`execSync('gh api')`);
    expect(isExecAt(syncTokens, 0)).toBe(true);

    const bareExec = tokenizeTsSource(`exec('gh api')`);
    expect(isExecAt(bareExec, 0)).toBe(true);

    const cpExec = tokenizeTsSource(`child_process.exec('gh api')`);
    expect(isExecAt(cpExec, 2)).toBe(true);

    const shortCpExec = tokenizeTsSource(`cp.exec('gh api')`);
    expect(isExecAt(shortCpExec, 2)).toBe(true);

    const regexExec = tokenizeTsSource(`re.exec('gh api')`);
    expect(isExecAt(regexExec, 2)).toBe(false);
  });
});

describe('literalBinaryAt', () => {
  test('extracts binary from direct string, argv array, and top-level cmd object property', () => {
    const strTokens = tokenizeTsSource(`spawnSync('gh', ['pr'])`);
    expect(literalBinaryAt(strTokens, 1)).toBe('gh');

    const arrTokens = tokenizeTsSource(`Bun.spawnSync(['glab', 'mr'])`);
    expect(literalBinaryAt(arrTokens, 3)).toBe('glab');

    const objTokens = tokenizeTsSource(`Bun.spawnSync({ nested: { cmd: ['ignore'] }, cwd: '.', cmd: ['gt', 'api'] })`);
    expect(literalBinaryAt(objTokens, 3)).toBe('gt');
  });

  test('returns null for dynamic identifier arguments or missing cmd array string', () => {
    const dynTokens = tokenizeTsSource(`spawnSync(bin, args)`);
    expect(literalBinaryAt(dynTokens, 1)).toBeNull();

    const dynArr = tokenizeTsSource(`Bun.spawnSync([bin, 'api'])`);
    expect(literalBinaryAt(dynArr, 3)).toBeNull();

    const dynObj = tokenizeTsSource(`Bun.spawnSync({ cmd: argv })`);
    expect(literalBinaryAt(dynObj, 3)).toBeNull();
  });
});

describe('callMatchesCli', () => {
  test('matches argv mode strictly on binary and shell mode on env-prefixed or chained commands', () => {
    const argvTokens = tokenizeTsSource(`spawnSync('gh', ['api'])`);
    expect(callMatchesCli(argvTokens, 1, 'argv', 'gh')).toBe(true);
    expect(callMatchesCli(argvTokens, 1, 'argv', 'gt')).toBe(false);

    const envShellTokens = tokenizeTsSource(`execSync('FOO=1 gh pr list')`);
    expect(callMatchesCli(envShellTokens, 1, 'shell', 'gh')).toBe(true);
    expect(callMatchesCli(envShellTokens, 1, 'argv', 'gh')).toBe(false);

    const chainedShellTokens = tokenizeTsSource(`execSync('echo ok && glab mr list')`);
    expect(callMatchesCli(chainedShellTokens, 1, 'shell', 'glab')).toBe(true);

    const anyTokens = tokenizeTsSource(`run('gh api user')`);
    expect(callMatchesCli(anyTokens, 1, 'any', 'gh')).toBe(true);
  });
});

describe('parseFunctionDeclBody, parseArrowVarBody, and findNamedBodies', () => {
  test('parses function declarations including generic parameters and return types', () => {
    const tokens = tokenizeTsSource(`function run<T>(cmd: string): Array<T> { return spawnSync(cmd); }`);
    const body = parseFunctionDeclBody(tokens, 0);
    expect(body).not.toBeNull();
    expect(body?.name).toBe('run');
    expect(tokens[body!.start].value).toBe('{');
    expect(tokens[body!.end].value).toBe('}');
    expect(parseFunctionDeclBody(tokens, 1)).toBeNull();
  });

  test('skips inline object return types (plain, nested, union, intersection, array, generic, function, conditional, predicate) to locate function body', () => {
    const cases: Array<[string, string]> = [
      ['plain object', `function run(bin: string): { ok: boolean; stdout: string } { return spawnSync(bin); }`],
      ['nested object', `function run(bin: string): { inner: { a: number; b: { c: string } } } { return spawnSync(bin); }`],
      ['object | null', `function run(bin: string): { ok: boolean } | null { return spawnSync(bin); }`],
      ['null | object', `function run(bin: string): null | { ok: boolean } { return spawnSync(bin); }`],
      ['object | object', `function run(bin: string): { ok: true } | { err: string } { return spawnSync(bin); }`],
      ['object & object', `function run(bin: string): { ok: boolean } & { code: number } { return spawnSync(bin); }`],
      ['object array', `function run(bin: string): { ok: boolean }[] { return spawnSync(bin); }`],
      ['readonly object array', `function run(bin: string): readonly { ok: boolean }[] { return spawnSync(bin); }`],
      ['parenthesized object', `function run(bin: string): ({ ok: boolean }) { return spawnSync(bin); }`],
      ['generic object arg', `function run(bin: string): Promise<{ ok: boolean }> { return spawnSync(bin); }`],
      ['nested generic object arg', `function run(bin: string): Promise<Array<{ ok: boolean }>> { return spawnSync(bin); }`],
      ['function return type returning object', `function run(bin: string): (x: { a: number }) => { b: string } { return spawnSync(bin); }`],
      ['conditional object branches', `function run<T>(bin: T): T extends { a: number } ? { s: string } : { n: number } { return spawnSync(bin); }`],
      ['type predicate object', `function run(bin: unknown): bin is { ok: boolean } { return spawnSync(bin); }`],
      ['keyof object', `function run(bin: string): keyof { ok: boolean } { return spawnSync(bin); }`],
      ['no return type', `function run(bin: string) { return spawnSync(bin); }`],
    ];

    for (const [label, src] of cases) {
      const tokens = tokenizeTsSource(src);
      const body = parseFunctionDeclBody(tokens, 0);
      expect(body, label).not.toBeNull();
      expect(body!.name, label).toBe('run');
      expect(tokens[body!.start].value, label).toBe('{');
      expect(tokens[body!.end].value, label).toBe('}');
      const slice = tokens.slice(body!.start, body!.end + 1).map((t) => t.value);
      expect(slice, label).toContain('spawnSync');
      expect(findDynamicWrappers(tokens).has('run'), label).toBe(true);
    }
  });

  test('returns null for overload and ambient signatures with inline object return types (no body)', () => {
    const semiOverload = tokenizeTsSource(`function run(bin: string): { ok: boolean };`);
    expect(parseFunctionDeclBody(semiOverload, 0)).toBeNull();

    const overloadWithImpl = tokenizeTsSource([
      `function run(bin: string): { ok: boolean };`,
      `function run(bin: string, args?: string[]): { ok: boolean } { return spawnSync(bin, args); }`,
    ].join('\n'));
    const fnIndices = overloadWithImpl.reduce<number[]>(
      (acc, tok, idx) => (tok.kind === 'ident' && tok.value === 'function' ? [...acc, idx] : acc),
      [],
    );
    expect(fnIndices).toHaveLength(2);
    expect(parseFunctionDeclBody(overloadWithImpl, fnIndices[0])).toBeNull();
    const implBody = parseFunctionDeclBody(overloadWithImpl, fnIndices[1]);
    expect(implBody).not.toBeNull();
    expect(overloadWithImpl.slice(implBody!.start, implBody!.end + 1).map((t) => t.value)).toContain('spawnSync');

    const asiAmbientFollowedByOther = tokenizeTsSource([
      `declare function helper(a: string): { ok: boolean }`,
      `function other(bin: string) { return spawnSync(bin); }`,
    ].join('\n'));
    const helperFnIdx = asiAmbientFollowedByOther.findIndex((t) => t.kind === 'ident' && t.value === 'function');
    expect(parseFunctionDeclBody(asiAmbientFollowedByOther, helperFnIdx)).toBeNull();
    expect([...findDynamicWrappers(asiAmbientFollowedByOther)]).toEqual(['other']);
  });

  test('parses async, single-param, block-body, and expression-body arrow variable declarations', () => {
    const singleParam = tokenizeTsSource(`const run = cmd => execSync(cmd);`);
    const singleBody = parseArrowVarBody(singleParam, 0);
    expect(singleBody?.name).toBe('run');
    expect(singleParam[singleBody!.start].value).toBe('execSync');
    expect(singleParam[singleBody!.end].value).toBe(';');

    const asyncTyped = tokenizeTsSource(`const runAsync: Runner = async (cmd: string) => { return spawn(cmd); };`);
    const asyncBody = parseArrowVarBody(asyncTyped, 0);
    expect(asyncBody?.name).toBe('runAsync');
    expect(asyncTyped[asyncBody!.start].value).toBe('{');
    expect(asyncTyped[asyncBody!.end].value).toBe('}');

    const nonArrow = tokenizeTsSource(`const x = 42;`);
    expect(parseArrowVarBody(nonArrow, 0)).toBeNull();
  });

  test('findNamedBodies collects both function declarations and arrow variables', () => {
    const tokens = tokenizeTsSource(`function f(a: string) { return a; }\nconst g = (b: string) => b;\nlet h = 1;`);
    expect(findNamedBodies(tokens).map((b) => b.name)).toEqual(['f', 'g']);
  });
});

describe('collectDynamicSpawnSites, resolveAssignedIdentifierBeforeEquals, and findDynamicWrappers', () => {
  test('collects only dynamic argv/exec spawn sites and ignores static literal spawns', () => {
    const tokens = tokenizeTsSource([
      `spawnSync('gh', ['api']);`,
      `spawnSync(bin, args);`,
      `execSync('git status');`,
      `execSync(cmd);`,
    ].join('\n'));
    const sites = collectDynamicSpawnSites(tokens);
    expect(sites.map((idx) => tokens[idx].value)).toEqual(['spawnSync', 'execSync']);
  });

  test('resolves lhs identifiers across plain assignments and complex generic type annotations', () => {
    const plain = tokenizeTsSource(`const alias = run;`);
    expect(resolveAssignedIdentifierBeforeEquals(plain, plain.findIndex((t) => t.value === '='))).toBe('alias');

    const typedParam = tokenizeTsSource(`const ops = (sh: (cmd: Array<string>) => string = defaultSh) => sh(['gh']);`);
    const eqIndices = typedParam.reduce<number[]>((acc, t, idx) => (t.value === '=' ? [...acc, idx] : acc), []);
    // Second '=' is the default parameter initializer `sh: (...) => string = defaultSh`.
    expect(resolveAssignedIdentifierBeforeEquals(typedParam, eqIndices[1])).toBe('sh');
  });

  test('propagates multi-hop wrapper aliases to a fixpoint', () => {
    const tokens = tokenizeTsSource([
      `const base = (cmd: string[]) => Bun.spawnSync({ cmd });`,
      `const hop1: typeof base = base;`,
      `const use = (hop2: Runner<string, void> = hop1) => hop2(['gh', 'api']);`,
    ].join('\n'));
    const wrappers = findDynamicWrappers(tokens);
    expect([...wrappers].sort()).toEqual(['base', 'hop1', 'hop2']);
  });
});

describe('tokensHaveBareForgeCliSpawn', () => {
  test('detects direct argv, direct shell, and wrapper calls while skipping member calls on wrappers', () => {
    const wrapperSrc = tokenizeTsSource([
      `const run = (cmd: string[]) => Bun.spawnSync({ cmd });`,
      `obj.run(['gh', 'pr']);`,
    ].join('\n'));
    const wrappers = findDynamicWrappers(wrapperSrc);
    expect(tokensHaveBareForgeCliSpawn(wrapperSrc, wrappers, 'gh')).toBe(false);

    const flaggedSrc = tokenizeTsSource([
      `const run = (cmd: string[]) => Bun.spawnSync({ cmd });`,
      `run(['gh', 'pr']);`,
    ].join('\n'));
    expect(tokensHaveBareForgeCliSpawn(flaggedSrc, findDynamicWrappers(flaggedSrc), 'gh')).toBe(true);
    expect(tokensHaveBareForgeCliSpawn(flaggedSrc, findDynamicWrappers(flaggedSrc), 'glab')).toBe(false);
  });
});
