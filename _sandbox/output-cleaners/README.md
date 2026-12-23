# output-cleaners

Trims a coding agent's Bash output before the model reads it, keeps the raw text retrievable, and ledgers what each cleaner saved.

It also masks secrets, turns test runs into a short failure list compared with the main branch, and trims long MCP results.

## Rules

- Plain `.mjs` using only Node builtins, because the sandbox image copies the files as written. A new module needs a place on the Dockerfile's COPY line, or the filter dies at load and every command silently prints raw output.
- Every path redacts, and a filter error answers with the raw text.
- A command that bounds its own output (`head`, `sed -n`, `--budget`) skips the cleaners and only gets a middle cut past 40,000 characters.
- The repeat cache is kept per agent, not per session: subagents share their parent's session id.
- Secret patterns, the token estimate and the search probes are copies of code this package cannot import. Tests hold each to its original.

## Key files

- [src/agent-output-filter.mjs](src/agent-output-filter.mjs): one command's whole pass.
- [src/cleaners.mjs](src/cleaners.mjs): the cleaners, the secret stores and the repeat cache.
- [src/short-secrets.mjs](src/short-secrets.mjs): redaction.
- [src/test-digest.mjs](src/test-digest.mjs): the failure summary of a test run.
- [src/stats/filter-stats.mjs](src/stats/filter-stats.mjs): the savings summary.
- [bench/cleaner-bench.mjs](bench/cleaner-bench.mjs): replays real transcripts through the cleaners.

## Commands

```sh
pnpm --filter @intentic/output-cleaners test
pnpm --filter @intentic/output-cleaners bench corpus ~/.claude/projects
```
