# scripts

Repo-wide maintainer scripts: the verify checks, builds, releases, image and platform publishing, and CI helpers, started from root `package.json` scripts, the commit-msg hook and workflows.

```mermaid
flowchart LR
    hand["by hand"] -->|"pnpm verify"| scripts(["_tools/scripts"])
    land["the tree a land<br/>writes into"] -->|"fixers.mjs"| scripts
    turn["an isolated turn<br/>about to stop"] -->|"verify-turn.mjs"| scripts
    ci["CI workflows"] -->|"verify:push --base, in the quick job"| scripts
    semrel["semantic-release<br/>.releaserc.json"] --> scripts
    scripts --> out["GitHub Release · npm · images<br/>stores · platform deploy"]
```

- The machine fixers run in the tree a land writes into, on what it landed:
  `node _tools/scripts/verify/fixers.mjs --worktree <dir> --paths a,b` (or `--paths-file <file>`, or `--since <rev>`)
  runs rustfmt on the touched crates, tightens the baselines the change beat, and writes again every derived file
  whose sources the change reached (its `DERIVED` table: the contract lock, the daemon's indexes, the stored shapes,
  the layer tables, main's dist). Each is idempotent. It prints `{"ran":[…],"wrote":[…]}` and exits 0. What `DERIVED`
  writes is `merge=derived` in `.gitattributes`, so no land carries it and no rebase stops on it. After a land the
  sandbox runs `--only derived:tracked` under the repo lock and then `--only derived:untracked` (the writers marked
  `tracked: false`, the dist) once the lock is released, so a Stage or Commit waits only for files it will carry.
  Writers of disjoint files run at once (`after` names the one whose output a writer reads), and the stored shapes skip
  their freeze when its inputs match the last clean one (`src/store/shapes/freeze-inputs.ts`).
- Three verify scripts, and none of them holds back a turn, a land, a commit or a push. `verify` measures the whole
  repository the way CI's verify groups do, when someone runs it by hand, and applies no fixer. `verify:push` is the
  push check: CI's `quick` job runs it on every push (`--base <sha>`, the commit the push is measured against), and by
  hand it measures the branch against its upstream. It runs the checks with a `tidy` finding counted only when the
  range added it, the assertion ratchet over the range's test files and the linter over the files it changed, and by
  hand also the manifest/lockfile lockstep and rustfmt on the crates it touched; it exits non-zero on a finding. CI
  passes `--report`: only a check in `CI_BLOCKING` (`_tools/checks/ci-gates.mjs`) fails it, and the rest are annotations and a
  step-summary block (`verify/report-step.mjs` does the same for the crate jobs' fmt and clippy). `fixers.mjs --only
  format` is the formatters alone, which ci.yml's `autofix` job runs and commits on main. Prettier is not one of
  them: `.prettierrc.json` and `pnpm format` remain, but nothing runs or checks them, and 1592 of the 4100 files under
  `_editor/web/src` are not prettier-clean (2026-12-09). `prettier --write` on a folder therefore rewrites dozens of
  files a change never touched. Run it on a file you changed only when `prettier --check` passes on that file's HEAD
  version, and leave the rest to `oxlint --fix`.
  `verify/verify-turn.mjs` is the turn check, this repository's `turn` entry in `.intentic/checks.json`: the sandbox runs
  it once as an isolated turn is about to stop and says what it printed back to the model. It runs every check the
  manifest lists on the working tree, files nobody has added to git yet included, and prints only what the change added
  against where HEAD left `main` (or `--base <sha>`), `code` checks judged that way too, so a failure main already
  carries is charged to no conversation, and neither is a finding that only followed its file to a new path (git's rename detection pairs them). A finding whose count only fell (a directory that went from 32 files to 31) is still the base's. It exits 1 on an added finding, and 0 when there is none or it cannot judge, a fault of its own included. The base is checked out in one of three worktrees each repository keeps under the temp dir (`verify-base-<hash>/slot-N`, held by a lock file while a run uses it), moved to the base with a forced detached checkout and `git clean -ffdx`, so a run writes only the files that changed since the last base: about 2 MB when the base has not moved, against 234 MB for a fresh checkout of this repository (2026-11-24, measured on rog). With all three held, and always on Windows, a throwaway worktree is taken instead; it is taken back however the run ends, and the next run sweeps the ones a killed run left.
  With `--reach` (off by default since 2026-12-15: two weeks of turns found it never ran), within a 75-second budget, `verify/reach-typecheck.mjs` typechecks the packages that depend on what the change
  edits, nearest first and fast compilers before vue-tsc. A failure is charged only where CI's record (the turbo-cache
  card's server) or this machine's turbo cache shows that package typechecked clean before the change; one with no record
  is never run, since main may fail it already. Without the card it plans nothing and says so.
  A dependent whose typecheck is vue-tsc is checked over its own files that import what the change edited
  (`lsp diag --from <package>`, run from source with bun), not its whole source: the editor's full check takes 418-571 s
  and 6.8 GB, so inside this budget it was always killed unfinished. Where that check cannot vouch for the change (a
  barrel-exported file most of the editor reaches, a package import it does not trace) the package is left to CI, and
  the note says why. (2026-10-27)
  What a change brought in is read one way (`verify/measure-change.mjs`: oxlint's lines, and the checks judged against
  the change's base with its `Allow:` trailers, which excuse a tidy finding and never a code one).
- The root `test`, `typecheck` and `verify` scripts, and the `typecheck` of every package whose check is `vue-tsc`, start
  with `verify/whole-run-guard.mjs`: from an agent's shell (`INTENTIC_AGENT_SESSION` set) it exits 2 before any work and
  names the scoped command instead (`pnpm --filter <pkg> test <path>`, `pnpm --filter <pkg> typecheck`, or `lsp diag
  --changed` for a Vue package). CI, the tasks turbo starts (`TURBO_HASH`) and `INTENTIC_FULL_RUN=1` go ahead.
- `verify` waits for the sandbox's heavy slot however it is started (`lib/heavy-slot.mjs`), and sizes its workers and
  task counts to the memory free when they start (`verify/test-workers.mjs`). Every bun test process, in `suites` and
  in the re-runs of failures alone, is held under a memory ceiling (`lib/memory-ceiling.mjs`) that kills and names a
  runaway suite. On the CI fleet `suites` takes its workers from the host's test memory pool instead
  (`lib/test-memory-pool.mjs`): one-GiB flock slots every job on the box draws from. A band of them is kept for the
  gate jobs, a job can be capped, and a big suite that finds the pool short waits a bounded time for room. On CI
  `suites` also ends a bun that reported every file and never exited (`lib/bun-progress.mjs`), keeping its verdict.
- `verify/quarantine.mjs` decides a verify group's verdict after its turbo graph: a failing test case is re-run alone
  (`verify/flakes.mjs`), and one that passes then, or is already quarantined, does not fail the job. The list lives in
  `/ci-cache/quarantine`, and every gate run names it. Nightly's `quarantine` job re-runs each listed test alone, releasing
  it after three passing nights and evicting it on one failure. Timing hazards in test code are the
  `timing-hazards` check's (`_tools/checks`).
- `verify/dependency-advisories.sh` scans `pnpm-lock.yaml` and every `Cargo.lock` for known advisories with a pinned,
  cached osv-scanner, for ci.yml's `advisories` job (on a lockfile change) and the nightly. It reports and blocks nothing;
  an exception is an `osv-scanner.toml` entry beside its lockfile, with a reason and a date to look again.
- `verify/clock-suites.mjs` is the nightly's `verify-clocks`: the test files whose text touches dates, zones or crons, run in
  UTC+14 and UTC-11. `lib/seed-buildinfo.mjs` starts the web's vue-tsc from a sibling worktree's build info, and on the
  fleet from the last passing check's (`TSBUILDINFO_SHARE_DIR`).
- `ci/install-provider-clis.sh` reads the packs' pins; OpenCode's matching glibc build is a required npm dependency,
  so a failed download fails directly. Dispatch Nightly with `only: verify-providers` to replay the pinned gate alone;
  the scheduled `provider-canary` keeps testing the newest versions.
- Every verify script runs each independent step and prints all failures in one digest at the end of its output (`lib/steps.mjs`).
- A release is semantic-release on `main`: `release-prepare.sh` checks the artifacts CI built and has `release-checksums.mjs` write `SHA256SUMS` over every asset with the updater key's signature beside it (`SHA256SUMS.sig`, what the machine agent checks before it replaces itself or `ic`) and `release-pq-sign.mjs` a second, post-quantum one after it (`SHA256SUMS.slh.sig`, and `pqSignature` on each installer in `latest.json`; the runbook below), then `publish-github.sh`, `release-images.sh` and `ship-stable.sh`, which moves `stable` last. `rollback-stable.sh`, run from the manual `rollback.yml` workflow, moves it back and marks the release it left withdrawn (a pre-release whose notes open with `Withdrawn: <reason>`, which sandboxes running it are told).
- Versions are stamped in CI only (`release/set-versions.sh`); the repository keeps `0.0.0`. `lib/packages.sh` is the one list of published npm packages.

## The post-quantum release key

(2026-12-01) Releases carry a second signature beside the minisign one, on the release key's suite `hsig-root/1`
(Ed25519 and SLH-DSA-SHA2-256s, [docs/architecture/cryptography.md](../../docs/architecture/cryptography.md)), so a
quantum computer that breaks Ed25519 cannot forge an update. `release/release-pq-sign.mjs` makes both forms with the
`RELEASE_PQ_SIGNING_SEED` secret: `SHA256SUMS.slh.sig` over `"<version>\n"` and the sums (the machine agent's
`release-verify.ts`), and `pqSignature` on each platform of `latest.json` over the version, the platform and the
installer's SHA-256 (the desktop app's `src-tauri/src/update/pq.rs`). Until the key exists no secret is set, the step
logs that it signed nothing, and every agent and app checks exactly what it did before. Making it, once:

1. On your own machine, from the repository root: `pnpm exec bun --conditions=@intentic/src
   _tools/scripts/release/release-pq-keygen.mjs --from <next version>`. It prints the seed (171 base64url characters)
   on stdout and writes the public key and the cut-over into `_devices/machine/src/release/release-pq-key.ts` and
   `_editor/desktop-app/src-tauri/release-pq-key.json`. `<next version>` is the version the next release will carry; a
   later one only puts the requirement off.
2. Add the seed as the repository's Actions secret `RELEASE_PQ_SIGNING_SEED` (Settings, Secrets and variables, Actions),
   keep an offline copy, and nowhere else. Whoever holds it can sign releases.
3. Commit the two key files and push. From that commit on, the publish job fails a release without the secret, or with
   a seed that is not the committed key's, before anything is published.
4. The first release cut from it is the first agents and apps built with the key: they check a `SHA256SUMS.slh.sig`
   that is there, and from `PQ_SIGNED_SUMS_FROM` (`requiredFrom` in the JSON) on refuse a release without one. If
   `--from` was left out, set both to the next version by hand later; until then a missing signature is let through.

Replacing a committed key is a rotation, so the generator refuses it without `--replace`. Agents built with the old key
refuse releases signed only by the new one from their cut-over on, so a rotation first needs agents that know both.

## Layout

| Directory | What lives there |
| --- | --- |
| [verify/](verify) | `verify`, `verify:push` and the turn check, the fixers, affected packages, failure units, re-runs of flaky and failing tests, test worker sizing |
| [release/](release) | semantic-release hooks, npm, GitHub, Microsoft Store and Chrome Web Store publishing, stable promotion and rollback |
| [build/](build) | cross-compiled binaries (`ic`, machine agents, Windows launcher), signing, declaration emit, output cleaning, `move-files.mjs` |
| [image/](image) | sandbox image trees and Dockerfile composition, image publish, smoke tests, multi-arch manifests, tag promotion |
| [platform/](platform) | api and web image release, the platform and ingress deploys |
| [db/](db) | the check `db:up` and `db:reset` run before migrating (`verify-target.mjs`): that `DATABASE_URL` reaches the compose service's own Postgres |
| [desktop/](desktop) | desktop installer builds and install/update checks, `try-onboarding.mjs` |
| [ci/](ci) | git hooks, runner setup, provider CLI installs, CI failure audit, SDLC scoreboard |
| [engines/](engines) | agent engine version pins, the release builds' recorded hashes, and the bumper behind `engines.yml` |
| [tools/](tools) | the sandbox image's pinned tools, every place each is written, and the bumper behind `tools.yml` |
| [lib/](lib) | shared shell and JS helpers: repo root, git, GitHub, registry retries, the publish set, gate steps, a docker config without the credential helpers docker cannot run (`docker-config.sh`) |
| [fonts.mjs](fonts.mjs) | downloads the served webfonts and writes their `@font-face` rules |

## Commands

```sh
pnpm verify               # the whole repo, the way CI's verify groups measure it (INTENTIC_FULL_RUN=1 from an agent shell)
pnpm verify:push          # the push check, the branch against its upstream; CI's quick job runs it with --base
pnpm build:sandbox        # a local sandbox image, intentic-sandbox:dev (image/build-sandbox-image.sh)
pnpm try:onboarding       # rehearse the Windows onboarding from this branch
pnpm ci:audit             # group recent CI failures by step
```
