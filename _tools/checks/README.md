# checks

The repository's invariant checks: one Node script per rule, listed once in `manifest.mjs` and run by `run.mjs` after each edit, as an agent's turn ends and in CI.

```mermaid
flowchart LR
    edit["Each edited file<br/>.intentic/checks.json"] -->|"--paths"| run(["run.mjs"])
    turn["An agent's turn ending<br/>verify-turn.mjs"] --> run
    verify["By hand<br/>pnpm verify"] --> run
    ci["CI and nightly<br/>ci.yml · nightly.yml"] --> run
    push["CI's push check<br/>verify-push.mjs"] --> run
    manifest["manifest.mjs<br/>CHECKS"] --> run
    run --> procs["One process per check<br/>(--paths: all in run.mjs's own)<br/>exit 0 · 1 · 2"]
```

- Checks run before `pnpm install`, so they read the tree by shape (regex, `lib/repo.mjs`) instead of importing the
  code they judge, and each runs as its own process, except under `--paths` (below).
- The runner bounds concurrent checks by CPU and memory capacity, up to four. On Linux, `flock` slots in the shared
  `INTENTIC_QUEUE_DIR` (or the normal temporary queue directory) enforce that budget across invocations and worktrees;
  other hosts retain the per-invocation bound. Results stay in manifest order. A scoped entry can declare an `applies`
  regex covering every file kind it reads; unrelated edits then skip it. Entries without it always run.
  (2026-10-26) Per-invocation limits alone were rejected because concurrent conversations would multiply the budget.
  Check suites under this directory run recursively in CI; `knip.json` names the same test glob as entry points.
- To add one, write `<name>.mjs` and answer through `lib/report.mjs`: `finish` prints problems to stderr and exits
  1, or prints what it vouched for and exits 0; `cannotMeasure` exits 2 when the check could not look. Then add an
  entry to `CHECKS` in `manifest.mjs`. A scoped check also runs inside `run.mjs`'s own process (below), where
  `process.exit`, `process.exitCode`, its argv and its streams behave as a child's, but the modules it imports are
  shared with the checks before and after it: it never changes what it imports (`lib/repo.mjs`'s `packages`).
- An entry's `needs` says what it may read (`checkout`, `git` history, or `node_modules` when installed). A `code`
  gate fails every run that reads it. A `tidy` gate fails only what a pushed range adds. A new check enters as `tidy`.
- CI asks a narrower question with `--report`: only the checks `CI_BLOCKING` in `manifest.mjs` names (a broken or
  unsafe product, an unreproducible build, a wrong release, each with its reason) fail a job. Every other check is in
  `CI_REPORTED`, with why its finding should not fail main: it prints, becomes warning annotations on the lines it
  names and a block in the step summary (`lib/ci-report.mjs`), and the job passes. `checks-ci.test.mjs` keeps every
  check in exactly one of the two.
- `scoped: true` means the check takes `--paths a,b` and reaches the same verdict on those files as on the whole
  tree. A check that can repair the tree itself (`lockfile`, `i18n`) says so in its failure, with the `--fix` that
  does it.
- After each edit, `.intentic/checks.json` runs `run.mjs --paths {file}`: scoped checks only, silent unless one
  fails. What it prints returns with the edit and never stops the turn. As an isolated agent turn ends, its `turn`
  entry runs `_tools/scripts/verify/verify-turn.mjs`: every check on the turn's tree, new files included, and only
  what the change added against where it left `main` is said back to the agent, once. Nothing runs them at a push.
  CI's preflight runs them all with `--report`, and its `quick` job's push check
  (`_tools/scripts/verify/verify-push.mjs --report`) runs them again and reports the lines the pushed range added. The
  turn check and the push check judge a change the same way (`measure-change.mjs`), so what one charges the other
  does. `pnpm verify` runs them all when asked, and the nightly with `--gate=tidy --report`.
- A `--paths` run judges every scoped check in `run.mjs`'s own process, one after another (`lib/in-process.mjs`),
  with each git listing asked once (`lib/repo.mjs`'s `rememberGit`), in a lane of `flock` slots of its own
  (`lib/check-pool.mjs`'s `editLane`, under the same budget), so it waits for other edits but never for a whole-tree
  run's checks. vue-i18n's verdict on each catalog is kept by the catalog's content between runs (`lib/kept.mjs`).
  (2026-11-06) It ran one child per check through the shared slots: on one daemon `.ts` file, 34 node children and 146
  git processes an edit, ~4.7 s of CPU, and with a whole-tree run holding the slots a wait as long as that run's checks,
  up to the edit's 60 s ceiling. In one process it is 23 processes and ~1.4 s of CPU. A worker thread per check was
  rejected: each reloads every module, and cost as much CPU as the children.
  (2026-11-24) The rest of that 1.4 s was module compiling, git and stats: `run.mjs` and `lint-edit.mjs` now turn on
  node's compile cache (`lib/compile-cache.mjs`, for the oxlint they start too), a `--paths` run answers every
  `ls-files -z` pathspec it can model from the one whole listing (`pathspecTest`, held to git's own answers by
  `lib/repo.integration.test.mjs`), and a check's subjects by looking the scoped files up in it rather than walking it
  (`subjectFiles`), with each `*` pattern matched in one pass instead of by a backtracking regex: about 600 ms an edit
  to about 390. It stats the tracked files once and reads the workspace graph once (`workspaceGraph`),
  code-shape takes its listing from those and loads typescript only for a file that can hold a function over the cap,
  and `code-shape` and `runtime-deps` declare `applies`, so a catalog or a README edit skips them. A long-lived worker
  process was rejected: a check's module state (`packages`, the kept listings) would outlive the tree it read.
- Ratcheted checks (`ratchet: true`) keep their standing backlog in `baselines/` (`lib/ratchet.mjs`), which may
  shrink and never grow unasked. A check run never writes one: it fails on growth and only says where the tree beats
  it. Before a conversation's work lands, the fixers in its worktree (`_tools/scripts/verify/fixers.mjs`) run each
  ratcheted check with `--tighten <the change's paths>`, which lowers only the entries those paths touch. Growth is
  declared with a reason, which the baseline records:
  `layout.mjs --allow <dir> --reason "<why>"` for one entry, from any checkout, or
  `<check>.mjs --write-baseline --reason "<why>"` to adopt every finding, which runs only in the primary checkout.
- A pushed range is judged against the commit it is built on, as a multiset of findings keyed by path, rule and the
  source line each anchors to (`_tools/scripts/verify/turn-findings.mjs`), so a second copy of a standing finding is
  the change's. The count baselines stay: the per-edit run and the nightly tidy job judge a tree, not a change, and on
  a sample of 15 recent lands, judging with the baselines removed changed 5 verdicts (an edited line carrying a
  standing finding, and the per-file totals the checks print, both read as new).

## Code shape

`code-shape` holds file length, function length and complexity where the tree stands, in CI as well as after each
edit: a file new to the tree may run to 600 lines, and a file over that, a function over 100 lines or a function over
the cyclomatic or cognitive cap of `.oxlintrc.plugins.json` may not grow past its entry in `baselines/code-shape.json`.
Complexity is oxlint-plugin-complexity's score under that config's options, so it is the number the linter prints (the
per-edit linter no longer reports it, so one voice speaks); function names and spans come from nav's parser, over
nav's source files less suite fixtures (`testing.ts`), vendored copies and what the plugins config ignores. Without an
install it measures file length alone and says so. Entries are keyed per function (`path#symbol#metric`, with `~2` for
a second function of one name in a file, and an anonymous one named after its enclosing function), and a function
pairs with its own name's entries by score, so a reorder moves nothing. A function with no entry may take over an
orphaned one of its metric that holds its score: in its own file (a rename) or of its own name elsewhere (a move, a
`git mv`). A file past what it may hold takes the excess from a file entry the tree now holds less of: the same name
gone (a `git mv`), else one in its own directory (a split), never one elsewhere, so the excess over the cap never grows
and a file's growth is never paid for, or reported, on a file it did not touch. `--tighten`
writes what was taken under the new key and drops or lowers the old (`lib/ratchet.mjs`'s `lent`). Per-file sums of
excess were the other option (2026-10-16): simpler to key, but a function could then grow on what its neighbour gave
up.

Complexity plugin 4 changes nested-function cognitive scoring. Its baseline migration compares both
plugin versions on the same source, carries recorded allowance deltas with each function, and records the reason
on raised entries. The complexity caps and the cyclomatic and length entries are unchanged.

## Door checks

Most tier checks answer one question: does this file reach past a concern's one door? `crypto-primitives`, `clipboard-tiers`,
`modifier-tiers`, `format-tiers`, `primitive-tiers`, `process-tiers`, `home-dir`, `tones` and `run-settings` are each one entry in
`doors.rules.mjs` (the subjects, what counts as prose, the patterns or a `find`, the door, an optional baseline, the
report) run by `lib/doors.mjs`; their `<check>.mjs` only names the entry. `buttons`, `inputs` and `rows` walk a tag
stack and `recipes` parses call arguments, so they keep their own loops over `lib/templates.mjs`.

## Exceptions

A finding that is right where it stands is excused in one of three ways, and no other:

- `allow(<check>): <reason>` at the site, where `<check>` is the manifest id: `// allow(…)` (or `/* … */`) in code,
  `<!-- allow(…) -->` in markup, `{/* allow(…) */}` in JSX, on the flagged line or in the comment block right above
  it. In a template a finding inside a tag's attributes is excused above the tag itself. It sits on what it excuses,
  so a rename carries it and a deletion takes it away. `lib/allow.mjs` reads it (parsed in
  `@intentic/constants/allow`). The door checks report an `allow(<id>)` comment that excuses nothing, so a stale one
  cannot linger.
- A baseline in `baselines/`, for the standing backlog only (`lib/ratchet.mjs`, above): it may shrink and never grows
  unasked, with a reason on each entry that grew.
- `Allow: <check> — <reason>` as a commit trailer, for a whole change: CI's push check (`verify-push.mjs`) accepts what
  that range adds to a tidy check with that manifest id.

A reason is required in all three. A table that says what a rule IS is not an exception and stays in its check: the
door modules (`OWNERS`, `HOME`, `SUPERVISORS`), `licences`' `REVIEWED`, `extension-siblings`' list, the `marks`
selectors, `layout`'s `INDEX_DIRS`, and the exceptions `shared-boundary` and `i18n-shared` name. `Test-Note:` and
`Breaking-Note:` are not check exceptions either: they are declarations the land writes into its commit and CI's
checks, the release notes and the assertion ratchet read (a weakened test, a removed behaviour), and they keep their
own names.

## Commands

```sh
node _tools/checks/run.mjs --list            # every check: needs, gate, per-file or whole-tree
node _tools/checks/run.mjs --only paths,md-links
node _tools/checks/run.mjs --paths _tools/README.md
pnpm checks                                  # all of them; pnpm checks:tidy for the tidy gate
```

## The checks

| Check | Refuses |
| --- | --- |
| [control-chars](control-chars.mjs) | literal control bytes in tracked text |
| [skill-descriptions](skill-descriptions.mjs) | a skill description over its catalog budget |
| [lockfile](lockfile-drift.mjs) | a lockfile that has drifted from the manifests |
| [peer-deps](peer-deps.mjs) | an unmet, missing or conflicting peer dependency |
| [licences](licences.mjs) | a shipped dependency whose licence forbids handing it on |
| [test-programs](test-programs.mjs) | a test outside a type-check program, its budget or build order |
| [workflows](workflow-policy.mjs) | a workflow crossing the fork boundary or a permission ceiling |
| [release-notes](release-headings.mjs) | release headings the writer and parsers spell differently |
| [contract-shrink](contract-shrink.mjs) | a shrunk wire contract with no breaking-change declaration; and, against the last release tag with no waiver, a shrunk door whose far end lags in the field (machine agent, phone app, browser extension, runner, netd wires: `lib/release-doors.mjs`) |
| [remoted-protocol](remoted-protocol.mjs) | remoted's control protocol moved without keeping the one main speaks, or remoted and the machine agent declare different ones |
| [compat-tags](compat-tags.mjs) | a `compat(peer<x.y.z): why` tag at or below that peer's floor (a dead fallback), naming a peer with no floor (`lib/peer-floors.mjs`), or malformed |
| [hooks-armed](hooks-armed.mjs) | a non-executable git hook, re-armed in place |
| [invariant-registry](invariant-registry.mjs) | a daemon subsystem with no runtime invariant or stated reason (ratcheted: `baselines/invariant-registry.json`) |
| [daemon-boundaries](daemon-boundaries.mjs) | a new whole-`Services` taker, cycle between daemon subsystems, or cycle between the subunits of a unit `layers.json` lists in `subunits` (`agent/`, `conversations/`: `daemon-subunits.json`) |
| [editor-boundaries](editor-boundaries.mjs) | a static import cycle between web editor modules, a new cycle between its subsystems, or a new cycle between the subunits of a unit `layers.json` lists in `subunits` (`editor-subunits.json`) |
| [shared-boundary](shared-boundary.mjs) | a `_shared/` package depending on another part |
| [extension-deps](extension-deps.mjs) | an extension manifest naming an `@intentic/*` package outside the extension SDK |
| [runtime-deps](runtime-deps.mjs) | shipped code importing a package its manifest names only as a devDependency |
| [contract-paths](contract-paths.mjs) | a contract route, or a platform route the daemon calls, called by spelling its path |
| [route-literal](route-literals.mjs) | an address of the editor (`/agents`, `/s/<sb>/settings/models`, `/settings/billing`…) typed as a string instead of built from `@intentic/sandbox-contract/app-routes` (`page.*`, `here`, `toInside`…, `api.links` in an extension); the roots it looks for are read from that table, so a page added there is guarded at once |
| [publish-set](publish-set.mjs) | a publish list that is not dependency-closed and ordered |
| [publish-retry](publish-retry.mjs) | retry patterns that ride out the wrong release failures |
| [release-api](release-api.mjs) | a `github.sh` helper that masks a failed write |
| [engines](engines-blessed.mjs) | an `engines.json` version this repository does not pin, or a blessed release engine missing a build's `sha256` or recording one its pack does not verify |
| [tool-pins](tool-pins.mjs) | a tool the sandbox image pins (ripgrep, gh, cloudflared, pnpm…) at two versions in two places |
| [daemon-indexes](daemon-indexes.mjs) | the daemon's generated `state-registry.ts`, `app-raw-routes.ts` or `slice-registry.ts` drifted from the definitions in its source (`--fix` rewrites them) |
| [scripts-kit](scripts-kit.mjs) | an install script whose generated kit or download region drifted from its source in `_site/site/scripts-kit/` (`--fix` rewrites it) |
| [layer-tables](layer-tables.mjs) | a layered package's README table drifted from its `layers.json` or its `src/` directories (`--fix` rewrites it) |
| [build-cache](build-cache-mounts.mjs) | a sandbox image fragment without BuildKit cache mounts |
| [mirror-roots](mirror-roots.mjs) | replacing a directory an agent turn overlays instead of emptying it |
| [paths](path-literals.mjs) | hand-spelled roots and `../..`-counted ones |
| [vocabulary](vocabulary.mjs) | a retired word spelled again |
| [terminal-output](terminal-output.mjs) | `ic` or `intentic-machine` printing to a person around its renderer, `ui.rs` or `ui.ts` (ratcheted) |
| [daemon-sync-io](daemon-sync-io.mjs) | a new synchronous `node:fs` or `child_process` call in a daemon module `main.ts` reaches (worker-only modules and suites excluded; ratcheted) |
| [timing-hazards](timing-hazards.mjs) | a new real sleep, wall-clock assertion, fixed port, polling loop, in-test import or unexplained per-test timeout in test code (ratcheted) |
| [silent-catch](silent-catch.mjs) | a new handler that throws an error away unnarrowed |
| [code-shape](code-shape.mjs) | a new file over 600 lines, or a file, a function over 100 lines or a function over the complexity caps growing past its baseline (ratcheted: `baselines/code-shape.json`) |
| [daemon-doors](daemon-doors.mjs) | the editor reaching the daemon's JSON routes around `sandboxRaw`: a path spelled to `sandboxJson`/`sandboxRequest`, or a fetch of a `rawRouteUrl` path (ratcheted: `baselines/daemon-doors.json`, empty) |
| [sandbox-scope](sandbox-scope.mjs) | an editor file above the client reading the active sandbox without naming it: `activeSandboxId`, a `sandboxRpc` call with no `context: { at }`, an `rpcQuery` with no `at`, where `useSandboxScope()` names the sandbox the component stands in (ratcheted per file: `baselines/sandbox-scope.json`; `sandbox-scope.mjs --allow <file> --reason "<why>"` records one) |
| [process-tiers](process-tiers.mjs) | a daemon process started by hand instead of through `runCheck`, `spawnAs` or `@intentic/base/git`'s `exec` (ratcheted: `baselines/process-tiers.json`) |
| [quote-splices](quote-splices.mjs) | a value spliced into a command between bare quotes instead of through `@intentic/sandbox-run/quote`, or a file carrying secrets to a host that stopped importing it |
| [crypto-primitives](crypto-primitives.mjs) | a raw public-key primitive (node:crypto's curves, RSA and one-shot signatures, WebCrypto's classical keys, `@noble/curves`, `@noble/post-quantum` and the like; ring's and aws-lc-rs's agreement, signature and kem, the dalek and post-quantum crates; BouncyCastle's and JCA's) outside the suites' homes and tests, with no `allow(crypto-primitives)` saying what fixes the algorithm ([cryptography](../../docs/architecture/cryptography.md), rules 1 and 7) |
| [home-dir](home-dir.mjs) | `homedir()` in the device agent (`_devices/machine/src`) instead of `homeDir()` from `@intentic/local-agent` |
| [primitive-tiers](primitive-tiers.mjs) | a hand-rolled copy of a job with one shared door: a header-only body cap, a local hop-by-hop list, a `..` prefix containment test, an inline sleep, a card deadline, raw browser storage, a promisified `execFile`, and, in a package that depends on `@intentic/base`, an inline `errorMessage`, a local `isRecord` or a hand-rolled write-then-rename for `writeFileAtomic` ([conventions](../../docs/architecture/conventions.md#one-door-per-concern); ratcheted: `baselines/primitive-tiers.json`) |
| [dependency-text](dependency-text.mjs) | a new branch on another program's wording (a failure's message, a child's stderr) where its structure says the same ([conventions](../../docs/architecture/conventions.md#reading-another-programs-output); ratcheted: `baselines/dependency-text.json`) |
| [time-zones](time-zones.mjs) | a cron, date format or day bucket with no zone |
| [format-tiers](format-tiers.mjs) | a number or date the editor or an extension formats by hand instead of through the kit (ratcheted: `baselines/format-tiers.json`) |
| [clipboard-tiers](clipboard-tiers.mjs) | the clipboard reached through `navigator.clipboard` in the editor or an extension instead of through the kit |
| [modifier-tiers](modifier-tiers.mjs) | a primary modifier read as "Ctrl or Cmd" in the editor or an extension instead of the kit's `primaryHeld` (⌘ on a Mac, Ctrl elsewhere) |
| [vue-model-names](vue-model-names.mjs) | a `defineModel` named with a template literal, which the TypeScript 7 Vue content mappers turn into code that does not parse |
| [reduced-motion](reduced-motion.mjs) | the OS asked about reduced motion outside `@intentic/ui/motion`, a CSS animation utility or `motion-reduce:` variant in the app shell, the kit or an extension, a skeleton that moves by CSS animation, or a skeleton sheen that holds still inside its SMIL interval instead of resting between intervals |
| [layout](layout.mjs) | ghost, over-full, twin, colliding or dead directories |
| [package-readmes](package-readmes.mjs) | a package with no `README.md`, or one with no H1 and lead sentence, found the way `intentic-docs validate` finds packages |
| [dead-code](dead-code.mjs) | a new unused export, type or file, or a new unused, unlisted or unresolved dependency, as knip reads `knip.json` (ratcheted per file in `baselines/dead-code.json`, per manifest in `baselines/dead-code-deps.json`; an export kept for something knip cannot see takes knip's `/** @public */` tag) |
| [md-links](md-links.mjs) | a relative documentation link that does not resolve |
| [metaphor-home](metaphor-home.mjs) | the four-noun picture defined twice or on the home page |
| [alias-targets](alias-targets.mjs) | a resolver alias pointing at a missing path |
| [ignored-imports](ignored-imports.mjs) | a relative import of a path `.gitignore` ignores, which lands without its file and fails every clean checkout |
| [i18n](i18n-catalogs.mjs) | translation keys, placeholders or plurals English lacks, and any English key missing in German, Spanish, French or Polish (every shipped translation must be complete) |
| [i18n-literals](i18n-literals.mjs) | English typed into a Vue template, or handed to a notice, a receipt or a failure line from a `.ts` module (ratcheted against `baselines/i18n-code-literals.json`, empty since the 2026-10 sweep, so any finding fails) |
| [i18n-keys](i18n-keys.mjs) | a missing `t()` key, an unused message, a message that does not compile |
| [i18n-shared](i18n-shared.mjs) | a `shared.*` message that is not a noun phrase: a conjunction, a pronoun, a verb, a placeholder, a fragment, a numbered twin |
| [tooltip-words](tooltip-words.mjs) | a hover label longer than a word or two, where a `Tip` card belongs (ratcheted) |
| [tailwind](tailwind-bypass.mjs) | arbitrary colours or pixel sizes in class attributes |
| [display](display-descenders.mjs) | clipped display type without descender clearance |
| [marks](mark-alignment.mjs) | a mark or an `<Icon>` placed by a hand-tuned offset instead of `.mark` / `.ui-icon` |
| [rows](row-tiers.mjs) | a list row that sets its own density, padding or height; a section header decorated at its call site; a card in a card; sections with nothing spacing them |
| [substitutes](kit-substitutes.mjs) | a kit primitive drawn by hand: the section label's look (uppercase, tracked) on anything but `<SectionHeader>` or a table's column head, a tab strip outside `<SegmentedControl>`, a search field outside `<SearchBar>`, the open row's wash outside `<DisclosureRow>` |
| [buttons](button-tiers.mjs) | a hand-styled action button instead of `<Button>`; a `<Button>` that names no tier; two bright (accent, loud) `<Button>`s that can show side by side, or one repeated by `v-for`; Cancel, Dismiss, Skip or Back on a filled tier; `tone="accent"`; an add (plus) button in the quiet tier; a glyph name in a `<Button>`'s `icon` prop, which draws nothing |
| [inputs](input-tiers.mjs) | a hand-styled field instead of `ui-field-box` |
| [recipes](recipe-tiers.mjs) | a kit recipe (`ui.iconButton`, `ui.textButton`, …) handed a size, an ink or a radius its variants own, a retired recipe name (`ui.sectionLabel` outside the kit), `ui-chip-on` by hand, or a selection marked a second way (a hand tint on a picked thing included) |
| [tones](tone-tiers.mjs) | a status colour at an opacity (`bg-danger/10`) written outside `_editor/ui/src/lib/tone.ts` |
| [run-settings](run-settings-tier.mjs) | effort, thinking or speed controls drawn outside `PickerRunSettings.vue` |
| [model-labels](model-labels.mjs) | a model named by its raw id |
| [astro-scripts](astro-scripts.mjs) | a `<script` inside an `.astro` frontmatter |
| [bun-check-scripts](bun-check-scripts.mjs) | a `check` script where `bun check` runs, which runs it instead of the type checker |
| [vue-templates](vue-templates.mjs) | a `.vue` template that does not compile |
| [submit-guards](submit-guards.mjs) | an Enter-bound async handler that accepts a second press |
| [extension-siblings](extension-siblings.mjs) | an unlisted repository under the workspace's `extensions/` |
