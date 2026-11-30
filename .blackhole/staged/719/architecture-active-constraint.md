- An agent prompt may be authored as many files but must compile to exactly one file per agent
  on every tree — compose with `{{INCLUDE:<dir>/*}}` at build time, never by per-target assembly
  or runtime module fetching, and declare every module directory in `BUILD_INPUT_ONLY_DIRS`
  (ADR-034)
