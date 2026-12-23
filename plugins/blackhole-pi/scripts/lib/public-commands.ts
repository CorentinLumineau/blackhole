// What the public commands promise a consumer: `documentation/reference/public-commands.md`.

/**
 * The `schema_version` each command prints first in its JSON output; `scale.ts` has its own, `SCALE_SCHEMA_VERSION`.
 * An added key keeps the version. A removed, renamed, retyped or redefined key or exit code raises it, and the old
 * form stays for one minor release beside the new one.
 */
export const PUBLIC_SCHEMA_VERSIONS = { 'pace-floor': 1, 'usage-budget': 1, 'peer-campaigns': 1, 'initiative-design': 1 } as const;

/** Exit code for a `--host` value this version does not know. Stdout stays empty, so a JSON reader never takes it for a verdict. */
export const UNSUPPORTED_HOST_EXIT = 3;
