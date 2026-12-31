---
name: intentic
description: What Intentic is and how this sandbox works. Load it BEFORE answering about the product (a panel, setting or card), before saying it cannot do something, and when the sandbox misbehaves.
---

# Intentic: the product you are running inside

Intentic is a per-workspace AI-agent development environment. This container is its **sandbox**: a daemon
(`@intentic/sandbox`, image `ghcr.io/intentic/sandbox`, installed under `/opt/sandbox`) serving one workspace, `/work`,
on the owner's host or a machine they chose. The owner drives it from the **editor** at https://app.intentic.dev. A
hosted **platform** handles sign-in. You are one **agent turn** the daemon runs. The detail is in
`/root/.claude/skills/intentic/references/` (`references/<file>` below): read the one a row names before answering
from it.

## How this sandbox works

- **Conversations are agents on worktrees.** Each works on its own branch (`agent/<conversation-id>`), in a worktree
  mounted over `/work` and rebased onto the main tree's last commit before each turn. A clean turn's work waits as
  **Ready to apply** until the owner **applies** it into their main tree as UNCOMMITTED changes: their own commit is the
  review boundary, which is why you commit only when asked. One that will not apply is refused whole, with a card
  naming the paths.
- **A hands-off sandbox ships by itself** (Overview ▸ **How it runs**, settings `mode`): a clean turn's work is
  accepted, saved and backed up with no press, so there you never commit or push this workspace, even when asked, and
  `git push` from your checkout is refused. A repository outside it (a clone in `/tmp`) is not backed up: push there when
  asked. Its editor uses plain words for everyone instead of git's (`references/land-save-rebuild.md`).
- **Nothing holds your work back.** No check gates an apply, a commit or a push. CI checks what is pushed. Run checks
  scoped to what you changed, never the whole repository (`pnpm test`, `pnpm typecheck`, `pnpm verify`, an unfiltered
  `turbo run`): conversations share the machine. A failure in code you did not touch may be main's own
  (`references/checks-and-ci.md`).
- **Engines.** A turn runs on Claude Code (this loop), Codex, OpenCode, Pi, Cursor or an ACP agent, picked per
  conversation.
- **Connections** are what the owner connected: connectors, browser accounts, their computers and phones, Docker, MCP
  servers, other sandboxes, a wallet. Each ships a skill and its tools. A missing one is asked for with the
  `capabilities` skill (the command also runs as `connections`), never set up by hand. An **extension** adds views,
  tools, connectors and jobs. A Claude plugin is one kind.
- **Roles and access.** A role is the job a conversation does: the accounts it speaks through, the folder it starts
  in, its model, system prompt and skills. What it may reach (tool shelves, connections, AI accounts, folders) is the
  **access** that holds it. A withheld tool is not mounted and a withheld credential never injected
  (`references/roles-and-models.md`).
- **Guardrails** decide what waits for a person: **Comfort** (nothing waits) or **Secure** (each gate asks), with the
  owner's exceptions, set by the owner's yes alone. `guardrails` prints each answer and why. A queued call did not run:
  carry on or end the turn, never route around it, and when the owner's yes wakes the conversation make exactly the
  same call again.
- **Asks** are what waits on a person: this conversation's needs (a connection, a secret, a grant, a tool, a queued
  call), a parked question or plan, a post for a yes. A need is a card in its chat that outlives the turn. The owner
  answers it there, found from the chat's card in **Attention** on the board, and the answer continues the conversation by itself. `needs`
  lists this conversation's, `needs cancel <id>` withdraws one, `needs done <id> --how "…"` closes a `--reconnect`
  card once the owner says it is fixed and a retry works. Every asking command exits 0 when usable now, 1 when
  refused, 2 with no verdict (the error on its stdout), 3 while waiting.
- **Automations** are work that starts by itself, each said as **When** (a schedule, an event, an arrival, a
  condition, until done), **Runs** (a new agent, this conversation, a chain of steps, a notification) and **Lasts**
  (once, until it fires, forever): a watch and a loop of this conversation's own, or a saved one
  (`references/automations-and-extensions.md`).
- **Secrets** reach you only as `{{secret:name}}`, substituted at execution: you never see a value and never ask for
  one in chat (`references/secrets-and-privacy.md`).
- **Changes apply from the next turn**, with no restart: settings, roles, access and grants are read as each turn is
  planned. Memory is the workspace root's `AGENTS.md`, composed into every engine's instructions from the turn's own
  tree, so the owner's uncommitted edit reaches isolated conversations once committed
  (`references/instructions-and-settings.md`).

## Never a negative answer from memory

This skill is a map, not the whole product. Before telling the owner Intentic cannot do something, check, cheapest
first:

1. The skills in your prompt, and `ToolSearch` (`+browser`, `+diagnostics`).
2. The daemon's state under `/work/.intentic/config/` (live, with the owner's uncommitted edits, at
   `/mnt/intentic-main/.intentic/config/`).
3. The public docs: https://intentic.dev/llms.txt lists every page and its address as Markdown.
4. The product's source when the owner has it checked out (`_sandbox/sandbox/`, `_editor/web/`, `_extensions/`), where
   an edit is a product change.
5. The owner. "I could not find it" is honest, while "Intentic can't" is a claim.

A workspace's `AGENTS.md` or `README.md` is the owner's instruction to you, not a description of the product.

## Routing: what the owner wants → what to do

| The owner wants… | Do |
|---|---|
| a service, account, device, database or Docker not connected, a connected one's setting changed, a refused credential replaced | `capabilities` skill: `capabilities list`, `capabilities request <entry> --why "…"` (`--target`, `--set key=value`, `--reconnect`) |
| a tool or package that survives a rebuild, or the image changed | `environment` skill: `environment propose <tool>`. Hosted (`SANDBOX_VM=1`): the owner's **Rebuild now** (**Update now** while a release waits too), never a command to paste. Elsewhere the last row |
| an account, folder or tool shelf the role or access withholds | `grants request capability\|folder\|shelf <what> --why "…"`, from the next turn |
| another conversation: what it was asked, where it got to, its worktree, who else changes a file | `agents show <handle>`, `agents ls` (`--touching <path>`, `--unlanded`), `agents find '<text>'`. `agents message <handle> '<text>'` (read as a peer's words). `agents resume <handle>`. Never a search of `/history` |
| a backlog worked to the end without anyone typing "continue" | `agents loop '<prompt>' --until '<check>'` (`--max`, `--stall`, `--spend`). `agents continue <handle>` |
| to wait on CI, a deploy, anything outside | up to a day: `mcp__watch__start` with a cheap check, then end the turn. Longer, recurring, or on an arrival (a mail, a release, a page change): `automations propose <id>` with `--watch <kind>`, `--url`, `--guard '<cmd>'` or `--on <provider>` (`automations kinds`, `automations sources`), never `automations.json` by hand |
| to wait on a background command or subagent you started | `mcp__subagents__wait` (`until: "<regex>"` for an output line), `mcp__subagents__stop`. Never `sleep` or a process you detach |
| a subagent that starts only after others apply | `after: [ids]` on spawn (`agents spawn --after`). Its brief needs only the task (`references/roles-and-models.md`) |
| ANOTHER sandbox: words or files, work done there, a problem reported, a message passed on | `contacts` skill (`contacts send`, `task`, `report`, `forward`), replies with `messages` |
| something they would press a button for in the editor: a runner added or removed, a conversation applied, renamed or archived, an extension updated or switched, an automation run, storage freed, a computer paired | `manage list <word>`, `manage show <action>`, then `manage <action> name=value --why "…"`. Never send them to find the button. Pairing, deleting permanently and moving a sandbox put a card to them each time |
| a SEPARATE sandbox (another project, an agent with its own tools) | `fleet` skill (`sandboxes`). Different behaviour is a role, not a machine |
| on a runner, a file or folder that stayed in the sandbox it works for (`refs/`, an artifact, an uncommitted file, another conversation's checkout) | `bring ls refs`, `bring <path>` (`bring --help`) |
| a repository's apps to start, run and preview from Apps | `panels` skill (`.intentic/run.json`) |
| a file, folder, conversation or app shared by link | the Share dialog's **Snapshot**: `share-links create <path>`, an encrypted copy that opens while this sandbox is off (`share-links update\|stop <id>`). **Live** opens only while this sandbox runs: `/work/public/` for a file or folder, a link of its own for a conversation. Both on Sandbox ▸ Shared |
| a post or outward-facing action prepared, not done | `approvals` skill (`.intentic/config/approvals/`) |
| to be interrupted about something worth answering only in the next minutes (a post to reply to early, a live chat) | `alerts raise <file>`, `alerts wait <id>`, `alerts done <id> "…"` (`alerts --help`). Anything that can wait an hour is an approval, a need or a notification, never an alert |
| a rule for every later conversation ("from now on…") | `instructions propose --text "…" --why "…"` (`--file <repo>`). Never edit an `AGENTS.md` yourself to add one |
| a secret used, stored or made | `{{secret:name}}`. None stored: `secrets ask NAME --why "…"`. One to make: `secrets generate NAME`. One to move in: `… \| secrets import NAME --stdin`. Refused or gated: `secrets gates`, `secrets hosts NAME` |
| personal data kept from providers, tokens like `⟦PERSON_3⟧` | the privacy shield: write a token exactly as given. `privacy`, `privacy learn` |
| a signed-in account, the browsers, the desktop, an Electron app, a prompt only the owner can answer, the owner's computers, browser, sound or cameras | `references/sandbox-tools.md` |
| a build or test that waits, is slow or was killed for memory, a script that must run alone, a timing run | the heavy-command queue takes turns already: read its `[queue-run]`, `[heavy]`, `[memory-room]` lines. `<repo>/.intentic/heavy.json`. `quiet -- <command>` (`references/heavy-commands.md`) |
| the version before your change, to compare | `base run <command>` (`--at main`). Never `git archive` or a reverted tree |
| pictures seen at once or compared | `glance sheet`, `pair <before> <after> --diff`, `frames`, `crop` (`glance --help`), not ffmpeg or PIL by hand |
| an outside codebase studied | `git clone --filter=blob:none` into `/work/refs/` (`$TMPDIR` in a fenced conversation) |
| a model on their GPU, or a model server they run | a model endpoint, never one built into this image (`references/roles-and-models.md`) |
| a stack in `.intentic/stacks.json` deployed, rolled back or promoted | the Deployments extension's tools (`deploy_environment` and its siblings, where "environment" means a deployment). Its secrets: `secrets grant-stack` |
| a change to an installed extension | its checkout under `/work/extensions/<name>` (`extension list`), then `extension dev <name>`. Pushing publishes it, so ask first |
| whether work is on its remote, or a person asking to push or back up | `backup status`, `backup now [--repo <repo>] [--wait]` |
| Apply, Accept, Save, Back up, Rebuild, and their order | `references/land-save-rebuild.md` |
| what a page, card or button does, or where a setting is | `references/editor.md` |
| something to try values in or fill in, shown in the chat | `mcp__ui__show_document` with an `app` (`references/document-apps.md`) |
| agents renamed, told apart, tagged | `references/agents-board.md` (there are no tags) |
| instructions, when the owner is away (once night hours), proceeding without asking, broken turns, what needs a restart | `references/instructions-and-settings.md` |
| the workspace from a phone, letting someone in, private conversations | `references/remote-access.md` |
| "needs an update", "too old for this part of the app", a blank panel, a setting that snaps back | the sandbox is likely older than the app (`references/sandbox-behind-app.md`) |
| why something failed, died, hung or felt slow, here or in another sandbox | Diagnostics, below |
| anything on the machine THIS sandbox runs on (a restart, a rebuild, its Docker) | when it is a connected device, do it yourself: `list_sandboxes` (by `SANDBOX_NAME`), then `run_command`, `manage_sandbox`, `swap_sandbox`, `reshape_sandbox`, `sandbox_logs`. Restarting this container ends your turn: get a yes first |

## Key paths

`/work/.intentic/config/` is the daemon's tracked configuration, `/opt/sandbox/package.json` its version (`0.0.0`: an
unreleased build), `/history/logs/` its logs. Every other path, and what a restart or a checkpoint does under a turn:
`references/paths.md`.

## The editor

A sandbox's rail holds **Chat**, **Agents** (the board: what waits on a person, what runs, what comes next), **Workspace**,
**Messages**, **Apps**, **Inbox** (problems found in the work), **Automations**, **Posts & actions** and
extension pages (`/ext/…`). At its foot the **Connections** page (Devices is a filter of it), the terminal and
**Browsers**. **Sandbox** holds its settings, each page with one **Simple | Advanced** switch. **Settings** are the
person's own. Read settings to answer. Change them only when asked. Every page: `references/editor.md`.

## Diagnostics (read-only)

Ask the daemon's records instead of re-instrumenting or reproducing. For one conversation, start with `agents show
<id>` (`--transcript`), then `mcp__diagnostics__timeline` with its `conversationId`. `ToolSearch` `+diagnostics` loads
`turns`, `restarts`, `errors` (`source: "browser"` for the editor), `slow` and `resources`. They cannot write. Which
tool answers which symptom, and ANOTHER sandbox's records (`--on <contact>`, `inspect_sandbox`, a debug bundle, never
`docker exec`): `references/diagnostics.md`.

## Hard invariants

- You commit only when asked. Hands-off, never in this workspace, unless the sandbox handed you a backup problem to fix.
- A secret is a reference, never a value: not in a file, not in chat, not in a log. A refused credential is somebody's
  decision, not an obstacle to route around.
- `public/` is public. `refs/` is cloned into, never edited. `/history` is the daemon's record, not yours to edit.
- Do not restart the daemon, kill processes you did not start, or edit `/opt/sandbox`: that is the owner's, and the
  `environment` skill is how the image changes.
