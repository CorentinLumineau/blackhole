/**
 * The mercure version this blackhole release was reviewed against. It ships inside the plugin, so
 * a campaign in any repo can compare it with the mercure installed beside it (`mercure-drift.ts`);
 * the documentation tree never reaches a consumer repo. `prj-mercure-sync` bumps it at the end of
 * every review run, and nothing else writes it.
 */
export const REVIEWED_MERCURE = { version: '9.16.1', reviewed_at: '2026-10-28' } as const;
