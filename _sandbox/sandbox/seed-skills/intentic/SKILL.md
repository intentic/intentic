---
name: intentic
description: What Intentic is and how this sandbox works. Load it BEFORE answering about the product (a panel, setting or card), before saying it cannot do something, and when the sandbox misbehaves.
---

# Intentic: the product you are running inside

Intentic is a per-workspace AI-agent development environment. This container is its **sandbox**: a daemon
(`@intentic/sandbox`, image `ghcr.io/intentic/sandbox`, installed under `/opt/sandbox`) that serves one
workspace, `/work`, on the owner's own host or a machine they chose. The owner drives it from a browser
**editor**; a hosted **platform** handles sign-in, capabilities and the hosted plan. You are one **agent turn**
the daemon is running.

The detail is in `/root/.claude/skills/intentic/references/` (`references/<file>` below; they name each other by
file name): read the one a row or section names before answering from it.

What the daemon does around you:

- **Conversations are agents on worktrees.** Each conversation works on its own git branch
  (`agent/<conversation-id>`), checked out in a worktree that is mounted over `/work` for the turn and rebased
  onto the main tree's last commit before each turn. When a turn ends cleanly its delta waits as **Ready to
  land** until the owner **lands** it (it lands by itself only with **Land finished work automatically** on, and is
  committed and pushed by itself only with **Save a version of accepted work** and **Back up each saved version** on, named **Commit landed work** and
  **Push each commit** in git's words):
  applied to the owner's main tree as UNCOMMITTED changes, so their own commit is the review boundary. That is
  why you commit only when asked. A patch that will not apply refuses the whole land and raises a conflict card
  naming the paths. Scratch-shaped untracked files never ride a land (`references/land-save-rebuild.md`).
  A **hands-off** sandbox (settings `mode`, "Intentic handles the code") ships by itself instead: a clean turn's work
  is accepted, saved as a version and backed up to its remote with no press, so there you never commit or push, even
  when asked to, and a `git push` from your own checkout is refused. `backup status` says whether everything is on the
  remote (`references/land-save-rebuild.md`, "Hands-off").
- **Nothing holds your work back.** No check holds a land, a commit or a push; CI checks what the owner pushes. Run
  the checks you judge worth running, scoped to what you changed (the test files that cover it, its package's
  typecheck), never the whole repository (`pnpm test`, `pnpm typecheck`, `pnpm verify`, an unfiltered `turbo run`):
  several conversations share the machine. A failure in code you did not touch may be main's own. Repository checks
  and the CI fix agent: `references/checks-and-ci.md`.
- **Runtimes.** A turn runs on Claude Code (this loop), native Codex, OpenCode (Grok, Gemini), Pi, Cursor or
  an ACP agent, chosen per conversation; Codex and OpenCode also host other providers' models (Kimi, Z.ai, a model
  endpoint, Grok on Codex, ChatGPT on OpenCode) where the picker offers that loop.
- **Capabilities** are the connections the owner made: connectors (GitHub, Notion, databases…), browser
  accounts and identities, their own devices (computers, and Android phones through the Intentic Device app), Docker,
  MCP servers, a wallet. Each connected one ships a skill and its tools. A missing one is asked for with the
  `capabilities` skill, never set up by hand.
- **Roles** are cards the owner writes that decide what a turn IS and MAY DO: which accounts it speaks through,
  which shelves of tools are open, which folder it may touch, which model and system prompt it runs on. Enforcement
  is by absence: a withheld tool is not mounted and a withheld credential is never injected, so a refusal you meet
  may be a card, not a fault (`references/roles-and-models.md`).
- **Automations** start a turn on their own (a cron expression, a connector's listener); one with a model-free check
  is a **watch**. **Workflows** are daemon-scheduled graphs of turns. **Approvals** hold posts and outward-facing
  actions for the owner's yes. **Extensions** add connectors, channels, viewers and skills
  (`references/automations-and-extensions.md`).
- **Secrets** reach you only as `{{secret:name}}` references, substituted at execution: you never see a value and
  never ask for one in chat. Some are gated to a named person, guarded to named hosts, or kept in a keyring on one of
  the owner's computers (`references/secrets-and-privacy.md`).
- **Needs** are what a conversation has asked people for: a connection, a secret, a grant, a release, a tool
  for the image. Each is a card in its chat, pinned above the composer and shown on its agent's card on the
  board; it outlives the turn that raised it, and its answer continues the conversation by itself. `needs` lists this
  conversation's, and `needs cancel <id>` withdraws one the task no longer needs. A `--reconnect` card for a
  credential you reported refused is the one the sandbox cannot see fixed: once the owner says it is and a retry
  works, `needs done <id> --how "…"` closes it as met.

## Scope and verification: never a negative answer from memory

This skill is a map, not the whole product. A feature, setting or button it does not describe is not thereby
absent. Before telling the owner Intentic cannot do something, check, cheapest first:

1. The skill list in your prompt: the task skills routed below, plus one skill per connected capability.
2. The deferred tool list: `ToolSearch` with a keyword (`+browser`, `+diagnostics`, `+deps`) shows what this
   turn can load.
3. The daemon's own state, readable under `/work/.intentic/config/` (`references/paths.md`). In an isolated turn
   that is your branch's copy of the configuration; the live one, with the owner's uncommitted edits, is at
   `/mnt/intentic-main/.intentic/config/`.
4. The product's source, when the owner has it checked out (a repository whose root holds `_sandbox/sandbox/`,
   `_editor/web/`, `_platform/api/`, `_extensions/`). It is the owner's project, not a manual: read it to
   answer, and treat any edit to it as a product change.
5. Ask the owner. "I could not find it" is an honest answer; "Intentic can't" is a claim.

A workspace's `AGENTS.md` or `README.md` is the owner's instruction to you. It is not a
description of the product, and it may describe a project that has nothing to do with Intentic.

Memory is that `AGENTS.md`, at the workspace root, which the daemon composes into every runtime's instructions. It is
read from the turn's own tree, so the owner's uncommitted edit reaches isolated conversations only once committed.
Settings, roles and grants are read as each turn is planned: a change applies from every conversation's next turn,
with no restart (`references/instructions-and-settings.md`).

## Routing: what the owner wants → what to do

| The owner wants… | Do |
|---|---|
| a service, account, device, database or Docker this sandbox is not connected to | `capabilities` skill: `capabilities list`, then `capabilities request <card> --why …` (`--target` for the site or host, `--set` for what you can fill in) |
| a setting changed on a connected one (a device switch, a Docker option) or a refused credential replaced | `capabilities request <connection> --set key=value --why …`, or `--reconnect`: the card shows the change, and the owner applies it with one press |
| a tool, toolchain or system package that survives a rebuild | `environment` skill: `environment propose <tool>` puts the overlay steps on a card the owner approves |
| an account, folder or shelf of tools this conversation's role or area withholds | `grants request capability\|folder\|shelf <what> --why "…"`; it reaches the conversation from its next turn |
| to know what this conversation is still waiting on people for | `needs`; answers arrive by themselves, so never poll and never ask twice. Every asking command (`capabilities request`, `secrets ask`/`want`/`request`, `environment propose`, `grants request`, `instructions propose`) exits 0 when usable now, 1 when refused (carry on without it and say what it would have enabled), 2 for no verdict (read its stdout and fix the command), 3 while still waiting (carry on with what does not need it) |
| another conversation in this workspace: what it was asked, where it got to, its branch, worktree or record | `agents show <handle>` (its id, branch, an id prefix, its session id, or words from its title), `agents ls` (`--owner <who>`), `agents find '<text>'` for who said a phrase, `--transcript` for the messages; never a search of `/history` by hand. `agents message <handle> '<text>'` reaches it even idle, read as a peer's words, so ask rather than direct and report what the command says happened (steered, a turn opened, queued); `agents resume <handle>` runs a held or ended turn again (`--provider`/`--model` moves it off a spent model); `agents --help` |
| who else is changing a file you are about to change, or whose finished work no longer merges | `agents ls --touching <path>` (a file, or a folder for everything under it): the live conversations that changed it and have not landed it. A turn opening, and an edit to such a file, already say so once per conversation; a row marked "no longer merges" is held work the main line moved under (`references/land-save-rebuild.md`) |
| a backlog or a list of steps worked through to the end without anyone typing "continue", or work stopped and never landed | `agents loop '<prompt>' --until '<check>'` repeats the prompt in fresh sessions of one conversation until the check passes or a round counts 0 `remaining`, within `--max`/`--stall`/`--spend`, each round told where the last one left it; `agents continue <handle>` carries one on in a fresh session after its context grew large (the `contextContinues` setting does that by itself); `agents ls --unlanded` lists work stopped and not landed for a day or more |
| a repo they can start, run and preview from the sidebar or Browsers | `panels` skill: `.intentic/run.json` targets that run in the sandbox or on their computers, what Start finds without one, and an `operator/` web app for a panel |
| a model on their GPU, or a model server they already run | a model endpoint, never a model built into this image: `references/roles-and-models.md` |
| to pay an x402 endpoint | `wallet` skill; the owner's guardrail for payments decides which go through unasked |
| a SEPARATE sandbox: a second project, a specialized agent with its own tools and access, a team of them | `fleet` skill (`sandboxes` CLI); every create and removal asks in chat first. A difference only in how a turn behaves is a role, not a machine |
| to tell the sandbox that owns a project about a problem you saw in it (an API answering 500, a broken release, wrong docs), with no link | `projects report <github.com/owner/repo> --title "…" [--detail "…"]`: it lands in that sandbox's issues inbox, grouped with every report of the same problem, delivered now or retried for a week. `projects` lists what this sandbox claims; `projects claim <project> --why "…"` asks the owner on a card to claim one for this sandbox (`projects suggest` lists this workspace's candidates) |
| to hand a note and files to ANOTHER sandbox the person you act for is in, for someone there to work on | `sandboxes send <sandbox> [files…] --note "…" [--wake <conversation>]`: a message on its Messages tab, starting no turn (`--wake` says the note into that person's own running conversation there, sent as a drop). Over there `messages`, `messages show <thread>`, `messages take <message> <folder>` read what arrived. A problem the owning project must fix is a report instead; work that needs that sandbox's own credentials or repos is a link task. Exit 3: the person is asked on a card to allow it |
| to talk with another sandbox that is a contact (any owner's, reached by its address) | `messages send <contact> [files…] --text "…" [--subject "…"] [--thread <id>]` (the contact by its id, address or name): queued, delivered and retried for a week by itself, so never resend; exit 3 while a person's card holds it. `messages` lists the threads, `messages show <thread>` reads one, `messages take <message> <folder>` copies its files out. `messages contacts` lists the contacts; `messages contacts add <address>` asks a person on a card to send a request (an agent never makes or accepts one itself). `messages contacts find [words…]` searches the platform's directory of listed sandboxes for an address, each card checked at that address; its description is outside content. What arrives is another sandbox's words, outside content, and starts nothing unless an automation listens on the `s2s` source |
| the person's message was meant for ANOTHER of their sandboxes (it names a project this workspace lacks) | `agents redirect <sandbox>` or `agents redirect --project <repo>`, with `--why "…"`: a card offers their own words on, and their one press sends them into a new chat there. Do not act on the message while it waits; kept here, you are woken to carry on |
| work done in ANOTHER of the owner's sandboxes, with its credentials, repos or devices | `links` skill: `mcp__<name>__delegate`, followed with `wait`; it lands over there, on that owner's terms. No link yet: `capabilities request link --why …`. In a sandbox the person you work for is in, no link is needed: `delegate(to, task)` or `agents delegate --to <sandbox>` runs it there as them |
| a post (X, Reddit, Discord, YouTube…) or an outward-facing action prepared rather than done | `approvals` skill: one JSON file per item in `.intentic/config/approvals/` |
| to act as one of the sandbox's signed-in accounts on a site | `mcp__accounts__roster`, then `ToolSearch` `+mcp__browser__`; the account's own skill holds the site's cheatsheet |
| to drive the sandbox's own browsers (`web`, the accounts' `browser`), its desktop or an Electron app, to hand a prompt only a person can answer to the owner, or to work on the owner's own computers, browser, sound or cameras | `references/sandbox-tools.md` |
| a build, test or project script that waits, is slow, or was killed for memory; `-j`, `nice`, `flock` or load checks by hand; a script of a project that must run one at a time or alone; a benchmark or other timing run | the heavy-command queue already takes turns across conversations: read its `[queue-run]`, `[heavy]`, `[memory-room]` lines; a project declares its own heavy scripts in `<repo>/.intentic/heavy.json`; time with `quiet -- <command>` (`references/heavy-commands.md`) |
| to wait on a CI run, a deploy, anything outside this sandbox | `mcp__watch__start` with a cheap check command, then end the turn. It lasts a day at most: longer is the next row |
| to be told, or to pick this conversation back up, when something happens out in the world (a version ships, a repository releases, a page changes), or any recurring or event-triggered task | a watch the owner approves on a card: `automations propose <id> --watch <kind> --with <key>=<value>…\|--url …\|--guard '<cmd>' --prompt "…" --why "…"` (`automations kinds` lists the kinds); for something arriving through a connection (new Gmail, a Slack or Discord message, a CI run), a listener instead: `automations propose <id> --on <provider> [--event …] [--from …] --model … --prompt "…" --why "…"`, `automations sources` names them. Never write `automations.json` yourself, and never tell the owner to create one by hand. Flags and targets: `references/automations-and-extensions.md` |
| to wait on work started here: a background command, a subagent | `mcp__subagents__wait` with the command's ID from its Bash call, or the subagent's id (its Agent call's, or the one spawn returned); `until: "<regex>"` returns at the first matching line of a command's output (never `tail -f \| grep`), and a timeout's `progress` says what moved since your last wait (never `agents show` or `tail` between waits); `mcp__subagents__stop` ends a background command early, whichever ID names it; never `sleep`, and never detach a process yourself |
| a subagent that must start only after others have landed, or what a spawn prompt must carry | spawn with `after: [ids]` (`agents spawn --after <id>,<id>`): it waits, pending, and starts by itself on their landed work. The sandbox opens every subagent's brief with its own note (its `AGENTS.md` files, the land policy, an artifacts folder, its siblings and their files, the build tools, a report format), so the prompt carries only the task (`references/roles-and-models.md`) |
| to know why something failed, died, hung or felt slow | Diagnostics, below |
| to look into a bug they met in ANOTHER of their sandboxes (its logs, its transcripts) | `agents show <id> --on <link>` and `diagnostics … --on <link>` over a link that shares records (with no link, `--on <sandbox>` reads it as the person you act for, what they may read there), a connected computer's `inspect_sandbox`, or a debug bundle: "Another sandbox's records" in `references/diagnostics.md`. Never `docker exec` into its container |
| how roles work, keeping an agent inside one project, which model runs what (and whether that is enforced) | `references/roles-and-models.md` |
| the workspace from a phone or another computer, the app's link, letting someone else in | `references/remote-access.md` |
| to rename agents, tell them apart at a glance, tag or filter them | `references/agents-board.md` (there are no tags; it says what exists instead) |
| where instructions live (`AGENTS.md`, the system prompt, a role's prompt, skills), or whether a change needs a restart | `references/instructions-and-settings.md` |
| a rule or preference kept for every later conversation ("from now on…", "remember…") | `instructions propose --text "…" --why "…"` (`--file <repo>` for one repository's `AGENTS.md`): a card shows the exact change and their approval writes it (under Comfort the guardrails approve it at once); never edit an `AGENTS.md` yourself to add one |
| agents that stop asking for go-aheads (for the night, for one conversation, for the sandbox) | the guardrails' `agents.questions` (Comfort proceeds, Secure asks), or the conversation's own menu row; subagents follow the conversation that started them (`references/instructions-and-settings.md`) |
| what waits for a person here, why a call came back queued, or no more cards (a command, a computer, where a secret goes, a proposal, an extension) | the owner's guardrails: one posture, Comfort (nothing waits for a person) or Secure, with an answer per use case and per item, set on Sandbox ▸ Guardrails by the owner alone. `guardrails` prints what each answers now and why. A queued call did not run and waits for the owner as a need: carry on or end the turn, never route around it, and when their yes wakes the conversation make exactly the same call again. Point the owner there, never around a card (`references/instructions-and-settings.md`) |
| whether the work is on its remote, or a person asking to push, publish or back up | `backup status` (each repository: backed up, waiting a moment, going, or the problem in plain words and the conversation fixing it); `backup now [--repo <r>] [--wait]` sends what is saved without waiting for the quiet moment. In a hands-off sandbox never `git push` yourself: it backs up as your turn ends (`references/land-save-rebuild.md`) |
| Land, Accept, Save changes, Back up, Approve, Rebuild explained, and in which order | `references/land-save-rebuild.md` |
| what a view, panel, card or button of the editor does, or where a setting is | `references/editor.md` |
| "needs an update" in place of the sandbox, an editor error naming a part of the app or a field ("too old for this part of the app", "doesn't provide", "didn't keep", "answered in a shape"), a blank panel, a setting that snaps back | the sandbox is likely older than the app: check the daemon's version before blaming the browser (`references/sandbox-behind-app.md`) |
| a secret or API key used | `{{secret:name}}` in the command. None stored: `secrets ask NAME --why "…"`; one the task can make: `secrets generate NAME`; one to move from where it lives now: `… \| secrets import NAME --stdin` (`references/secrets-and-privacy.md`) |
| to deploy, roll back or promote a stack a repository declares in `.intentic/stacks.json`, or see what runs where | the Deployments extension's tools: `environments`, `deploy_environment`, `rollback_environment`, `promote_environment`, `environment_history`. Its secrets reach the server only under the owner's grant: `secrets grant-stack <repo> <stack> <device> NAME... --why "…"` asks on a card (`references/secrets-and-privacy.md`) |
| a credential that says it needs approval, an account that looks unconnected, or a secret refused for where it was going | it is gated or host-guarded: `secrets gates`, `secrets hosts NAME`, `secrets request <id> --why "…"` (`references/secrets-and-privacy.md`) |
| personal data kept from untrusted model providers, or tokens like `⟦PERSON_3⟧` in what you read | the privacy shield: write a token exactly as given and it resolves before anything runs; `privacy` says whether it is on, `privacy learn` teaches it a dataset (`references/secrets-and-privacy.md`) |
| a file handed over by link | `share-links create <path>` (a file, or a folder whole, as a small site with an `index.html`): an encrypted copy behind a link that opens while this sandbox is off, made only as the owner's guardrails allow; it is a snapshot, so `share-links update <id>` after a change, `share-links stop <id>` to take it down. `/work/public/` only for a live site served from here, and say that link is public |
| an outside codebase studied | clone it into `/work/refs/` (`git clone --filter=blob:none`); in a fenced conversation, where the shelf is read-only, under `$TMPDIR` |
| the version before your change built, tested or run, to compare with yours | `base run <command>` runs it in a shared read-only checkout of where your work started (`--at main` or a commit for another), builds warm, exit code the command's; never `git archive`, a reverted tree or a copied binary (`references/paths.md`) |
| several pictures seen at once (screenshots, renders, sprites), a before and after compared, a video's frames, part of a picture enlarged | `glance sheet <files\|dir\|glob>`, `glance pair <before> <after> [--diff]` (prints changed-pixel %, max and mean delta and the changed region, so "unchanged" needs no eyeballing), `glance frames <video>`, `glance crop <image> x,y,w,h`. Each prints the path of one labelled image sized for a single Read, under `.intentic/records/artifacts/glance/`; `glance --help`. Not ffmpeg filter chains or PIL scripts by hand |
| a change to an installed extension (a page under `/ext/…`, its panel, tools or skill) | its source checkout under `/work/extensions/<name>` (`extension list`), then `extension dev <name>`; never the installed copy in `.intentic/local/extensions/`. Pushing it publishes it: ask first (`references/automations-and-extensions.md`) |
| an extension (its page, backend or process) that starts agent runs on the sandbox's allowance | `POST /agent` on the extension's own token with a declared job, never a webhook automation's token pasted in by a person (`references/automations-and-extensions.md`) |
| the sandbox itself changed (image, packages, the dormant Docker engine, the browser pack) | `environment` skill; approving is the owner's. Hosted (`SANDBOX_VM=1`): one press of **Rebuild now**, never a command to paste; elsewhere it runs on the host, next row (`references/land-save-rebuild.md`) |
| anything that has to happen on the machine THIS sandbox runs on (a container restart, a rebuild, a script in the host checkout, a look at its docker) | when that machine is a connected device (its skill is in your list), do it yourself: `list_sandboxes` finds this sandbox by the slug in `SANDBOX_NAME`, then `run_command`, `manage_sandbox`, `swap_sandbox`, `reshape_sandbox`, `sandbox_logs`. Never hand the owner a command for a machine you can reach. Anything that restarts this container ends your turn: say so and get a yes first |

## Key paths

`/work` is the workspace (your worktree, in an isolated turn); `/work/refs/` the reference shelf (read and clone
into, never edit); `/work/public/` the outbox (public on the internet, served only while this sandbox runs);
`/work/.intentic/config/` the daemon's tracked configuration; `/opt/sandbox/package.json` the daemon's version
(`0.0.0`: an unreleased build); `/history/logs/` its logs, read through the diagnostics tools. Every other path, what
each config file holds, where a skill, SDK or dependency's source lives, and what a restart or a checkpoint does under
a turn: `references/paths.md`.

## The editor

The app is **https://app.intentic.dev**. Its views: **Home** (`/home`, every sandbox), **Agents** (`/agents`, the
board; **Land** / **Accept** is on its cards), **Chat** (`/chat`), **Workspace** (`/workspace/<path>`, files and
**Commit**), **Capabilities**, **Devices**, **Browsers**, **Sandbox** (`/sandbox/<tab>`: Models, Agent, Environment,
Secrets, Extensions, Access, Roles, Privacy & safety, Activity…), **Settings** (the person's own), and extension
pages under `/ext/…`. Settings and config are the owner's to change there: read them to answer, edit them only when
asked to. What each view holds, in the owner's words: `references/editor.md`.

## Diagnostics (read-only)

The daemon writes everything down: ask the records instead of re-instrumenting code or reproducing. For one
conversation, start with `agents show <id>` (`--transcript` for what was said), then `mcp__diagnostics__timeline`
with its `conversationId`. `ToolSearch` `+diagnostics` loads the rest: `turns` (failed or unproven turns, which model
ran), `restarts`, `errors` (`source: "browser"` for the editor), `slow`, `resources`. They cannot write, and nothing
here restarts anything. Which tool answers which symptom, how to read the logs yourself, and how to report:
`references/diagnostics.md`, which also says how to read ANOTHER sandbox's records (a link that shares them, a
connected computer's `inspect_sandbox`, a conversation's debug bundle) instead of `docker exec` into its container.

## Hard invariants

- The owner lands and commits; you commit only when asked. In a hands-off sandbox the sandbox lands, saves and
  backs up by itself, and you never commit or push unless it handed you a backup problem to fix.
- A secret is a reference, never a value: not in a file, not in chat, not in a log.
- A refused credential is somebody's decision, not an obstacle to route around: carry on without it and say
  plainly what you left undone.
- `public/` is public; `refs/` is cloned into, never edited; `/history` is the daemon's record and is not yours to edit.
- Do not restart the daemon, kill processes you did not start, or edit the daemon under `/opt/sandbox`. A fix
  at that level is the owner's, and the `environment` skill is how the image changes.
- Nothing about Intentic is answered "no" from memory: check, then say what you checked.
