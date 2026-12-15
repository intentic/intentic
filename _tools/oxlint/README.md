# oxlint

The repository's lint setup: the per-edit linter hook, the added-only tier for rules with a backlog, and the vendored anti-slop rules, all driving oxlint from configs at the repo root.

```mermaid
flowchart LR
    edit["an edited file"] --> hook(["lint-edit.mjs"])
    hook --> root[".oxlintrc.json"]
    lint["pnpm lint<br/>CI quick job"] --> root
    hook --> extra[".oxlintrc.plugins.json"]
    hook --> added(["added.mjs<br/>what an edit added"])
    added --> extra
    extra -->|"extends"| root
    extra --> rules["anti-slop<br/>cognitive complexity"]
```

- `.oxlintrc.json` is the rule set: `pnpm lint` runs it with `--deny-warnings`. Nothing lints at a push itself (there is no pre-push hook); CI's `quick` job lints the files a push changed and reports what it finds as annotations without failing; on main the `autofix` job applies `oxlint --fix` to those files and commits it. Beyond the correctness, suspicious and perf categories, rules are enumerated one by one, which pins the rule set across oxlint upgrades.
- `lint-edit.mjs` runs after every agent edit call (`.intentic/checks.json`; files a shell command writes are not linted one by one). It autofixes the file silently with the root rules, then reports only diagnostics the HEAD version lacked under the root rules and the plugin tier, matched by rule and message with numbers blanked, so an old finding is never blamed on the edit. The fixing passes run the plugin tier itself, whose rules have no fixes, so the pass that changes nothing is also the report: one oxlint run an edit where there were two. The HEAD version's diagnostics are kept between edits by that version's bytes, the configs, the anti-slop source and the installed plugins (`../checks/lib/kept.mjs`), so only the first edit of a file since its last commit lints it. oxlint starts on its package's entry, not through the `.bin` shell shim (`added.mjs`'s `oxlintCommand`), on one thread, since it lints one file (`threadsFor`: 0.47 s of CPU at oxlint's default of one thread per core, 0.28 s at one), and with node's compile cache on (`../checks/lib/compile-cache.mjs`), so its JS and the plugins load as kept bytecode after the first edit. It leaves complexity findings out: the `code-shape` check (`_tools/checks/code-shape.mjs`) reports those for the same edit, and ratchets them in CI. It exits 2 with a report and 0 whenever it cannot measure. The report rides back with the edit and never stops the turn. `no-unused-vars` is left to `pnpm lint`, since a file mid-edit trips it.
- `.oxlintrc.plugins.json` adds the JS plugins (anti-slop, cognitive complexity), which carry a large backlog on main. It is a tidy tier: `added.mjs` holds anti-slop to what an edit adds, and the per-edit hook is the one place it is enforced; complexity is held by the `code-shape` check, which runs this config's rule and options. `pnpm lint:plugins` lists the whole backlog. A file the root config ignores is not judged. `@oxlint/plugins` must match the `oxlint` version exactly.
- There is no type-aware tier: `.oxlintrc.json` says why and what bringing one back takes.
- `anti-slop/` is upstream source from dmmulroy/anti-slop under its MIT licence. The root config ignores it, so it stays byte-identical and diffable against upstream.

## Key files

- [lint-edit.mjs](lint-edit.mjs) — the per-edit hook: fix, then report what the edit introduced.
- [../../.oxlintrc.json](../../.oxlintrc.json) — the enforced rule set, with the reasoning for each exception in comments.
- [../../.oxlintrc.plugins.json](../../.oxlintrc.plugins.json) — the plugin rules and their thresholds.
- [added.mjs](added.mjs) — what an edit added to the lint, read against the file as it was.
- [anti-slop/index.ts](anti-slop/index.ts) — the vendored anti-slop plugin and its rule list.

## Commands

```sh
node _tools/oxlint/lint-edit.mjs <file>
pnpm lint
pnpm lint:plugins    # the plugin tier's whole backlog
```
