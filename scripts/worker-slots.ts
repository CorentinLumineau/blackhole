import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { campaignConfig, hashedRepoName, sharedRepoName } from './lib/boundary.ts';
import { acquireSlot, releaseSlots, resolveStore, slotStatus, DEFAULT_SLOT_LEASE_MINUTES } from './lib/worker-slots.ts';

// Usage: bun run scripts/worker-slots.ts acquire --cap <n> --session <id> --repo <name> --issue <n> [--lease-minutes <m>] [--campaign-dir <dir>]
//        bun run scripts/worker-slots.ts release --session <id> [--repo <name> --issue <n>] [--campaign-dir <dir>]
//        bun run scripts/worker-slots.ts status
// Every form takes [--json] (the output is always JSON), [--dir <path>] [--account <id>] [--host <name>] [--now <epoch s>].
// Every campaign of the machine reads the pool, so one with a boundary (`profiles.md`) is in it under a hash of its repository name.
// The pool is one lock file per account and host, outside any repo (lib/worker-slots.ts), so every
// campaign session on this workstation draws from the same `--cap`. `acquire` exits 0 with the slot,
// or 1 when `cap` live slots are held (nothing is taken); 2 on bad usage or when the slot file
// cannot be read or written.
const USAGE = 'usage: worker-slots.ts acquire|release|status [flags]; see the header of scripts/worker-slots.ts';
const fail = (message: string): never => {
  console.error(`worker-slots: ${message}\n${USAGE}`);
  process.exit(2);
};

const positiveInt = (flags: Flags, name: string): number => {
  const value = Number(flags[name]);
  if (typeof flags[name] !== 'string' || !Number.isInteger(value) || value < 1) return fail(`--${name} must be a positive integer`);
  return value;
};
const text = (flags: Flags, name: string): string => (typeof flags[name] === 'string' ? (flags[name] as string) : fail(`--${name} is required`));

const main = (): void => {
  const argv = process.argv.slice(2);
  const mode = argv[0];
  const flags = parseFlags(argv.slice(1));
  const unknown = unknownFlagKeys(flags, ['cap', 'session', 'repo', 'issue', 'lease-minutes', 'json', 'dir', 'account', 'host', 'now', 'campaign-dir']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const store = resolveStore({
    ...(typeof flags.dir === 'string' ? { dir: flags.dir } : {}),
    ...(typeof flags.account === 'string' ? { account: flags.account } : {}),
    ...(typeof flags.host === 'string' ? { host: flags.host } : {}),
  });
  const campaignDir = path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  if (flags['campaign-dir'] !== undefined && !fs.existsSync(path.join(campaignDir, 'config.json'))) fail(`no config.json in --campaign-dir ${campaignDir}`);
  const nowMs = flags.now === undefined ? Date.now() : positiveInt(flags, 'now') * 1000;

  if (mode === 'acquire') {
    const result = acquireSlot(
      store,
      {
        session: text(flags, 'session'),
        repo: sharedRepoName(campaignConfig(campaignDir), text(flags, 'repo')),
        issue: positiveInt(flags, 'issue'),
        cap: positiveInt(flags, 'cap'),
        leaseMinutes: flags['lease-minutes'] === undefined ? DEFAULT_SLOT_LEASE_MINUTES : positiveInt(flags, 'lease-minutes'),
      },
      nowMs,
    );
    console.log(JSON.stringify({ key: `${store.account}@${store.host}`, ...result }));
    process.exit(result.acquired ? 0 : 1);
  } else if (mode === 'release') {
    const session = text(flags, 'session');
    const issue = flags.issue === undefined ? undefined : positiveInt(flags, 'issue');
    const repo = flags.repo === undefined ? undefined : text(flags, 'repo');
    if ((issue === undefined) !== (repo === undefined)) fail('--repo and --issue go together');
    // Either name `acquire` may have used, so a slot is freed whatever the config says by now.
    const names = repo === undefined ? [undefined] : [repo, hashedRepoName(repo)];
    console.log(JSON.stringify({ released: names.flatMap((name) => releaseSlots(store, { session, repo: name, issue }, nowMs)) }));
  } else if (mode === 'status') {
    console.log(JSON.stringify(slotStatus(store, nowMs)));
  } else {
    fail('first argument must be acquire, release or status');
  }
};

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
