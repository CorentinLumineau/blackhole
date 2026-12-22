# feat(doctor): remember the last doctor result

`bun run doctor` prints its result and forgets it, so a later session cannot tell whether the host was healthy.

## Acceptance criteria

- `bun run doctor` writes its result to `.blackhole/doctor.json` after each run.
- The file is never left half-written.
