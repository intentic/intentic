# Key paths

```
/work                                the workspace (your worktree is mounted here during an isolated turn)
/work/refs/                          reference shelf: read, cite by path, clone a studied codebase into it (blobless),
                                     never edit what is there. Read-only in a fenced conversation, which clones under
                                     $TMPDIR instead
                                     A runner's own shelf holds only what was copied there: `bring ls refs`, `bring refs/<name>`
/work/public/                        every file in it is on the public internet, served from here only while this
                                     sandbox runs (Share's Live, of a file or folder). For a link that opens while the sandbox is off,
                                     `share-links create <path>` (a Snapshot)
/work/AGENTS.md                      the owner's standing instructions (memory), composed into every turn
/work/.intentic/config/settings.json this sandbox's agent settings (mode, systemPromptMode, systemPrompt, modelSetups,
                                     roleSetups, roleRouting, whenAway, turnBreaks, skills, rules…); it names only
                                     what differs from the defaults
/work/.intentic/config/              connections (capabilities.json), roles.json and roles/<id>/ (each role's
                                     PROMPT.md and skills/), automations.json, workflows.json, environment.custom.Dockerfile
                                     (the approved part of the overlay; environment.d/ and environment.Dockerfile hold
                                     proposed steps), skills/,
                                     approvals/ (items waiting for a yes), extension-enablement.json, sandbox.toml (what
                                     a new sandbox is made from: the repositories, the Nix packages; the daemon writes
                                     it, once the workspace has a remote). TRACKED: in an
                                     isolated turn this is your branch's copy, and a file you write here reaches the
                                     daemon when the turn lands. The live copy is /mnt/intentic-main/.intentic/config/
<repo>/.intentic/run.json            the repository's apps (the `panels` skill)
<repo>/.intentic/checks.json         what that repository asks to have run on its own code (checks-and-ci.md)
<repo>/.intentic/heavy.json          its own heavy scripts (heavy-commands.md)
<repo>/.intentic/stacks.json         its deployable stacks (the Deployments extension)
<repo>/.intentic/sync.json           what the owner's computers leave out of file sync beside the built-in list:
                                     {"ignore": ["/runs"]}, paths from the repo root, `*` within one name, no `**`/`!`
/work/.intentic/records/             sessions/, artifacts/browser/ (screenshots), artifacts/pages/<conversation>/,
                                     artifacts/glance/, artifacts/subagents/<id>/. Shared live
/work/.intentic/local/               cache/, tmp/, environment.approved.Dockerfile (the composed overlay). Shared live
/work/.intentic/local/extensions/    installed extensions, run live: never edit them (sources: `extension list`)
/work/.agents/skills/                the loaded skills every engine reads (Claude via the .claude/skills link)
/root/.claude/skills/                the image's skills (this one among them) and a link to each loaded one
/opt/sandbox/package.json            the daemon's version ("0.0.0": an unreleased build, e.g. from a checkout)
/history/logs/                       the daemon's logs (diagnostics.md)
/history/conversations/<id>/         each conversation's record (transcript.jsonl.zst: read with `zstd -dc`)
```

## Where things live

Never walk the filesystem from `/`, `/history` or the home directory: `/history/worktrees` holds every conversation's
checkout with its own `node_modules`. Instead:

- a skill: your skill tool, or `/root/.claude/skills/<name>/`
- a program: `command -v <name>`
- SDKs and models baked into the image: `/opt/<name>`. Engines: `/history/engines/<name>`
- a dependency's source: the project's `node_modules/<package>` (pnpm: `node_modules/.pnpm/`),
  `~/.cargo/registry/src/*/<crate>-<version>/`, or what `python3 -c 'import m; print(m.__file__)'` prints
- another conversation's files: the worktree `agents show <handle>` names

## What runs under a turn

- **Restarts.** A restart (an update, a crash) empties `/tmp` and ends every terminal, background job and server: keep
  what a later step needs (a venv, a downloaded model, a built tool) in `/work/.intentic/local/cache/<tool>/`, which
  survives and lands nowhere.
- **Checkpoints.** The sandbox commits your work on your branch and rebases it onto main when main moves, so
  `git status` can list fewer files than you changed: `git diff $(git merge-base HEAD main)` is your whole change.
- **Stash.** Every conversation's checkout shares one `git stash`: save a patch (`git diff > /tmp/mine.patch`) instead.
- **Builds.** Build output belongs to the checkout that built it: never run or copy a binary from another
  conversation's checkout. Where `RUSTC_WRAPPER` is set, every checkout's cargo shares one compiler cache, and a new
  checkout's `target/` is seeded in the background of its first turn from one with the same `Cargo.lock`: never copy
  a `target/` in by hand.
- **Before and after.** `base run <command>` runs a command in a read-only checkout of where your work started
  (`--at main` or `--at <commit>` for another), at the folder matching yours, exiting with its code (125: no base).
  `base path` prints the folder. It is shared per commit with its builds warm and never touches your own checkout: no
  `git archive`, no reverted tree, no copied binary. Never edit a base. A JavaScript command there sees
  your checkout's `node_modules` and `dist`; for dependencies that differ, `base run pnpm install --offline` gives the
  base its own. `base --help`.
- **Python** has only the standard library, PyYAML and Pillow: `uv run --with <package> python …` for more.
