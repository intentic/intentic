# scripts

Repository maintainer scripts: verify checks, builds, releases, image and platform publishing and CI helpers.

## Rules

- `verify` (whole repository, by hand) and the turn check never block a turn or a land.
- From an agent's shell, root `test`, `typecheck` and `verify` refuse to run. Use `pnpm --filter <pkg> test <path>` or `typecheck`, or set `INTENTIC_FULL_RUN=1`.
- Prettier is not enforced and many files are not prettier-clean. Do not run it over folders.
- Versions are set in CI only; the repository keeps `0.0.0`.
- A change of the sandbox image's tools, start script or netd is declared: `node _tools/checks/system-part.mjs --declare "<why>" --needed|--not-needed [--urgent]`. `ic` reads there whether a release needs a new container.
- `lib/packages.sh` is the list of published npm packages.
- A test that fails once and passes alone is quarantined, not failing.

## How packages see each other

pnpm links workspace dependencies to their folders. Tests read source through the `@intentic/src` condition; type checkers read `dist` (or `src` for packages without one). A package with vue in its manifest uses `catalog:typescript6`, or there would be two vues. `pnpm deploy` needs `--config.inject-workspace-packages=true`.

## The post-quantum release key

Releases get a second signature that survives a quantum computer. Until the key exists nothing is signed or checked. Once:

1. `pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-keygen.mjs --from <next version>`
2. Store the printed seed as the Actions secret `RELEASE_PQ_SIGNING_SEED` and keep an offline copy. Whoever holds it can sign releases.
3. Commit the two key files it wrote. From then on a release without the secret fails.

Replacing a key needs `--replace`, and apps already built with the old key must first learn both.

The nightly updater drill makes a key of its own each run (`--out`), so it needs neither the seed nor a committed key.

## The harness ledger

`ledger/ledger.mjs` measures what each automatic check, hook and note costs an agent and what it catches, into `.intentic/records/harness-ledger/`. A check that cannot show both gets cheaper or goes. A new note appears as "Unclassified" until added to `ledger/catalog.mjs`.

## Commands

```sh
pnpm verify
node _tools/scripts/verify/verify-turn.mjs   # what this branch adds against main
pnpm build:sandbox       # intentic-sandbox:dev
pnpm try:onboarding      # rehearse Windows setup on this PC
pnpm try:new-pc start    # the same on a PC nobody has used (docs/ops/onboarding-vm.md)
pnpm ci:audit            # recent CI failures by step
node _tools/scripts/ledger/ledger.mjs [--days 14]
```

## Key files

- [verify/fixers.mjs](verify/fixers.mjs): regenerates derived files.
- [verify/verify-turn.mjs](verify/verify-turn.mjs): the turn check.
- [release/release-cut.sh](release/release-cut.sh): the release, step by step.
- [release/release-keep.sh](release/release-keep.sh): why a release's commit sits on a branch while it is built.
