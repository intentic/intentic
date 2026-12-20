# Where instructions live, and when a change reaches agents

## Where instructions live

**Memory: `AGENTS.md` at the workspace root**, the file meant by "Intentic's AGENTS.md". Sandbox ▸ Agent ▸
Instructions ▸ **Memory** (`/sandbox/agent?section=instructions`, Advanced) lists every `AGENTS.md` in the workspace as
a chip, the root's under **Every turn** and each folder's under **Turns inside**, with a ring for its share of the
20,000-character ceiling (red when turns leave it out). A chip opens the file in the side panel. **Write memory**
appears when the root file does not exist. **Import** brings memory over from another assistant (ChatGPT, Claude,
Gemini, Grok…) into a marked block of the root file. The daemon itself composes the root file, plus an `AGENTS.md` in
each folder on the way down to where the turn starts (a role's **Starts in**), into every engine's instructions under
"Standing instructions for this workspace". A file that would cross the 20,000-character cap is left out whole and
named. A repository's own `AGENTS.md` is added only for turns that start inside it.

**A rule the owner states in chat** ("from now on…", "always…", "remember…") is kept with
`instructions propose --text "…" --why "…"` (`--file <repo>` for a repository's `AGENTS.md`, `--text -` from stdin).
A card shows the exact change. The owner's yes (under Comfort, the guardrails' at once) appends it to that file in the
main tree and commits that one file (`Instructions: remember in AGENTS.md: …`), unless the file held the owner's own
unsaved edits, which the answer says. It reaches every conversation from its next turn. It exits 0 when the file
already says it, 3 while the card waits. Only for words the owner said (`--why` quotes them): not for the task at hand,
not for a convention you worked out (that goes in the repository's docs), and never by editing an `AGENTS.md` yourself
unless asked to edit that file.

**The system prompt**: Agent ▸ Instructions ▸ **System prompt** (`systemPromptMode`, `systemPrompt`):

- **Intentic** (the default): Intentic's own prompt, updated with the app.
- **Claude**: Claude Code's own, read from the CLI in the sandbox.
- **Custom**: the owner's text (at most 20,000 characters) is the whole prompt. The product's guidance goes with the
  built-in bases, including what drives question cards, the checklist panel, browser tools and the role note. The
  owner's `AGENTS.md` still rides with it.

Claude Code, Codex and OpenCode replace their base prompt with it. Cursor appends it to its own. Pi and ACP have no
system prompt, so a custom one is not applied there and the role note and `AGENTS.md` go with the message.

**A role's own prompt**: `.intentic/config/roles/<id>/PROMPT.md`, used when the role's **What it is told** is **Its
own** (`systemPromptMode: "custom"` on its card). It replaces the sandbox's prompt on that role's turns. Empty or
missing falls back to the sandbox's (`roles-and-models.md`).

**Skills.** The owner's own are stored in `.intentic/config/skills/` and switched on as copies in
`/work/.agents/skills/` (Claude reads them through `/work/.claude/skills`, and each is linked into
`/root/.claude/skills/`, so every skill reads at one path). Agent ▸ Instructions ▸ **Skills** lists every skill on a
shelf by where it came from (the owner's own first, then each role's kit, then connections, extensions and the image),
and opens each with its instructions, its files and how many turns loaded it in the last seven days
(`/history/skill-uses.json`). A role's own are in its kit, `roles/<id>/skills/`. The image's, this one among them, are
in `/root/.claude/skills/`, which only the Claude Code loop loads.

## When a change reaches agents

No restart is needed. Each of these is read when a turn is planned, so a change applies from the NEXT turn of every
conversation, open ones included. A running turn keeps what it started with:

- `settings.json` (the Agent page's settings), read from the live main tree.
- Roles (the card, its `PROMPT.md`) and the accesses holding them. A role's **Runs on** applies when the role is
  picked and to jobs that name no model, so an open chat keeps the model its pill shows.
- Grants given to or taken from a conversation, and a switch of role from a grant card.
- Each repository's `.intentic/checks.json`.
- `AGENTS.md`, read from the turn's own tree: an isolated conversation works in a worktree rebased onto the main tree's
  last COMMIT, so the owner's uncommitted edit reaches it only once committed (**Commit** / **Save changes**), or by
  itself where **Save a version of accepted work** commits the owner's edits before each isolated turn. The owner's
  live copy is under `/mnt/intentic-main/` during an isolated turn.

Some things ride only a conversation's first message, so they show in new conversations: the **Project outline**
(`workspaceMap`, on for a sandbox made from November 2026), which lists every part of the project with its size and
purpose, and, on OpenCode, Pi, Cursor and ACP, the list of skills.

Changing the model within one provider keeps the session. Changing the provider, the engine or the account starts a
fresh session on the next turn, handed the conversation's record and a "Where the work stands" note.

What needs more than a new turn:

- a tool, package or toolchain in the image: an overlay the owner approves, then a rebuild (the `environment` skill,
  `land-save-rebuild.md`). The sandbox restarts for about half a minute and `/work` is kept.
- a newer daemon: the owner's update (`sandbox-behind-app.md`).

A restart stops running turns. They are resumed by themselves while **Resume turns after a restart** is on (Agent ▸
Finishing, on by default).

## What the engine does on its own

None of these has a setting. To measure most of them, the engine holds some conversations out, drawn by the
conversation's id, and stamps the arm on each turn's usage row. The shares are in the sandbox source's
`agent/run/decide/experiments.ts`, and a developer overrides them with `INTENTIC_EXPERIMENT_HOLDOUTS` (`*=0` runs every
conversation with all of them).

- **Tool search**: connected tools' descriptions (browsers, devices, accounts, phones) stay out of each request until
  the agent looks one up with `ToolSearch`. Claude models on the Claude Code loop.
- **Rarely used servers held back**: a Claude Code turn starts without the desktop, cameras, sound, the picture model
  and extension servers marked `onDemand`. `mcp__reach__<server>` loads one for the rest of the turn.
- **Hot set**: only the Intentic tools an agent reaches for unprompted (subagents, code, the question card) stay
  loaded. The rest load through `ToolSearch`.
- **Stable instructions**: the instructions stay identical between turns. What moves (who is watching, which computers
  and browsers are connected) rides the turn's message under "Connected right now", only when it changed.
- **Guidance on demand**: what most turns never touch (the browsers, the desktop, the daemon's records, a terminal
  hand-off, the owner's computers, browser, sound and cameras) is one line each in the instructions, pointing at
  `sandbox-tools.md` or `diagnostics.md`.
- **Cold trim**: a Claude Code follow-up above 100,000 context tokens, 30 seconds past the cache's deadline, resumes a
  copy with older tool output cleared. The chat shows it and the original session stays available.
- After each tool result, one line: `[harness] context 84.2k / 200k tokens · turn spend $1.23 · 14.2 min elapsed`, and
  the context prune tool.

A conversation another one spawned is told only what fits a turn nobody reads along with: its questions go to its
parent, and the lines about a person at the composer are left out.

## Night hours, proceeding without asking, and broken turns

**Night hours** (Agent ▸ Finishing, settings `nightHours`) run 23:00 to 07:00 on the sandbox's clock. They are on by
default for a sandbox made since 2026-12-19, and an older one keeps them off until the owner switches them on. While
they last, and also whenever nobody has been at the editor for 30 minutes, an agent's own question no longer parks its
turn until morning. The guardrails' `agents.nightQuestions` decides what it gets: allowed (Comfort) is **Go with its
pick**, the option marked "(Recommended)" or else the first, and the agent lists what it decided under "Decided while
you slept". Queued (Secure) is **Save for morning**, where the agent finishes what does not depend on the answer and
ends with the question. A plan the agent chose to make is approved under the first and waits under the second. A plan
the owner asked for, permissions, held commands and cards for a named person always wait. The frozen card says **Picked
for you** or **Saved for morning**. Someone at the editor at night is asked as usual. The moon in the Agents board's
header begins a night now (**Good night**) until the night's end, ends it (**End night**), and switches and moves the
hours.

**Proceeding without asking**: the guardrails' `agents.questions` (Comfort proceeds, Secure asks) tells every turn to
carry on with its own recommendation instead of stopping for a go-ahead, to stop only before something destructive or
outward-facing, and to end with what it decided. It is words, not a gate: permission cards, held commands and
connection requests still wait as the guardrails say. One conversation can say otherwise from its menu (**Proceed
without asking** / **Ask before going ahead**, `POST /agents/{id}/proceed`, `null` to follow again). A subagent follows
the conversation that started it. Such an answer is listed among Guardrails' **Exceptions**, where Remove undoes it.

**The guardrails** (Privacy & safety ▸ Guardrails, kept outside the workspace): what the sandbox does wherever it would
stop for a person. One posture, **Comfort** (where every sandbox starts: nothing waits) or **Secure** (each gate's
card), then the owner's answer per use case and per item (one secret, computer, connection, provider or outward
action): `allow`, `queue`, `ask` (the card, and the call waits) or `never`. A queued call is not run now and the turn
carries on. It waits for the owner as a need, and their yes wakes the conversation to make exactly the same call again,
which then runs once. Steps only a person can do, a credential gated to a named approver and an organisation's pins stay
outside it. `guardrails` prints every answer and where it came from, `guardrails --help` what each means. Only the owner
or Full access changes it. Nothing an agent writes loosens it. Under Comfort, `environment propose`, `automations
propose` and `instructions propose` apply without a card, recorded as the guardrails' yes. A workspace extension's
powers and a Claude Code hook set are allowed the same way, listed under Access ▸ Allowed. A proposal from a turn that
took in outside content still waits, and an extension still waits for **Approve** when it declares daemon routes. The
Overview, Agent page, moon and a conversation's menu show the answers and link here. Design:
`docs/architecture/guardrails.md`.

**When a turn breaks** (Agent ▸ Finishing, Advanced): a turn cut short by a spent usage limit, a provider outage or a
stop follows the mode. Hands-off sends it on by itself (once at the limit's reset, a few tries at most after an outage
or a stop). Hands-on waits for the owner. The owner can set any of the three apart from the mode (settings
`turnBreaks`, e.g. `{ "limit": "wait" }`). One conversation's own answer from its chat or card still wins.

**Carrying on past a large context** (Agent ▸ Finishing, `contextContinues`, 0 by default): a turn that ends saying it
stopped because the context is large, with work open, is carried on in a fresh session of the same conversation, at
most this many times in a row, opening with the latest messages, where the work stands and the stopped turn's closing
words. At 0 the chat records a notice. `agents continue <handle>` does it by hand. A subagent, a person's assistant and
a loop's round are left to what drives them. A turn the provider refused for overflowing its window is re-run fresh by
itself.
